import json
from datetime import timedelta
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import select

from app import rag, worker
from app.config import settings
from app.db import transaction
from app.models import BlobCleanup, BusinessInvitation, CustomerDevice, Document, now
from app.support import notify_customer
from app.worker import work_document
from test_support import API, account, guest, request, scripted_llm


def create_business(client, session, name, code, *, visibility="public", category="SaaS & Technology"):
    return request(
        client,
        "POST",
        "/workspaces",
        token=session["access_token"],
        expected=201,
        json={
            "name": name,
            "code": code,
            "category": category,
            "description": f"{name} support portal",
            "visibility": visibility,
        },
    )


def test_workspace_stays_unlisted_until_published_and_ticket_channel_is_enforced(client):
    owner = account(client, "Private workspace owner")["access_token"]
    customer = account(client, "Customer")["access_token"]
    code = f"private-{uuid4().hex[:8]}"
    created = request(client, "POST", "/workspaces", token=owner, expected=201, json={"name": "Private desk", "code": code})
    staff = f"/w/{created['id']}"
    public = f"/public/{code}"
    directory = "/public/businesses"
    assert created["visibility"] == "private"
    assert all(business["code"] != code for business in request(client, "GET", directory))
    assert request(client, "GET", public)["name"] == "Private desk"
    request(client, "PATCH", staff + "/business", token=owner,
            json={"name": "Private desk", "visibility": "public", "channels": {"tickets": False}})
    assert any(business["code"] == code for business in request(client, "GET", directory))
    request(client, "PATCH", staff + "/business", token=owner, json={"name": "Renamed desk"})
    assert request(client, "GET", staff + "/business", token=owner)["visibility"] == "public"
    base = f"/customer/businesses/{code}"
    details = {"title": "Missing item", "description": "An item was missing", "category": "Product Issue"}
    request(client, "POST", base + "/tickets", token=customer, json=details, expected=403)
    chat = {"body": "An item was missing", "action": "create_ticket"}
    conversation = request(client, "POST", base + "/conversations", token=customer, expected=201)
    request(client, "POST", f"/customer/conversations/{conversation['id']}/messages", token=customer,
            json=chat, expected=403)
    request(client, "POST", public + "/conversation/messages", token=guest(client, public)["token"],
            json=chat, expected=403)
    assert request(client, "GET", staff + "/tickets", token=owner) == []


def test_s3_document_cleanup_runs_only_after_commit_and_retries(client, monkeypatch):
    owner = account(client, "Storage owner")["access_token"]
    business = request(client, "POST", "/workspaces", token=owner, expected=201,
                       json={"name": "Storage desk", "code": f"storage-{uuid4().hex[:8]}"})
    tenant = business["id"]

    def fake_store(_tenant, _category, _kind, data):
        return {"storage_provider": "s3", "storage_key": data.decode(), "data": b"",
                "mime_type": "text/plain", "file_size": len(data), "checksum": "test"}

    deleted = []

    def fake_delete(key):
        deleted.append(key)
        if len(deleted) == 1:
            raise httpx.ConnectError("temporary storage outage")

    monkeypatch.setattr(rag, "store_blob", fake_store)
    monkeypatch.setattr(worker, "delete_blob", fake_delete)
    with transaction(tenant) as db:
        document_id = rag.stage_document(db, tenant, "Policy", "txt", b"original").id
    with pytest.raises(RuntimeError, match="rollback"):
        with transaction(tenant) as db:
            rag.stage_document(db, tenant, "Policy", "txt", b"replacement", db.get(Document, document_id))
            raise RuntimeError("rollback")
    with transaction(tenant) as db:
        assert not db.scalar(select(BlobCleanup))
        doc = db.get(Document, document_id)
        assert doc.storage_key == "original"
        rag.stage_document(db, tenant, "Policy", "txt", b"replacement", doc)
    assert deleted == []
    assert worker.work_blob_cleanup(tenant)
    assert not worker.work_blob_cleanup(tenant)
    with transaction(tenant) as db:
        job = db.scalar(select(BlobCleanup))
        assert job.storage_key == "original"
        job.retry_at = now() - timedelta(seconds=1)
    assert worker.work_blob_cleanup(tenant)
    assert deleted == ["original", "original"]
    request(client, "DELETE", f"/w/{tenant}/documents/{document_id}", token=owner, expected=204)
    with transaction(tenant) as db:
        assert db.scalar(select(BlobCleanup)).storage_key == "replacement"


def test_onboarding_invitations_and_reserved_codes(client):
    customer = account(client, "Customer A")
    assert customer["user"]["default_mode"] == "customer"
    assert request(client, "GET", "/customer/overview", token=customer["access_token"])["stats"]["total_tickets"] == 0

    owner = account(client, "Business Owner")
    request(
        client,
        "POST",
        "/workspaces",
        token=owner["access_token"],
        expected=422,
        json={"name": "Bad Demo", "code": "your-business"},
    )
    request(
        client,
        "POST",
        "/workspaces",
        token=owner["access_token"],
        expected=422,
        json={"name": "Too Short", "code": "ab"},
    )

    slug = f"acme-{uuid4().hex[:8]}"
    biz = create_business(client, owner, "Acme Corp", slug)
    assert biz["code"] == slug and biz["role"] == "owner"

    # Open invite code + revocation + expiry + wrong-email enforcement
    agent = account(client, "Agent User")
    wrong_email_invite = request(
        client,
        "POST",
        f"/w/{biz['id']}/team/invite",
        token=owner["access_token"],
        expected=201,
        json={"email": "someone-else@example.com", "role": "agent"},
    )
    request(
        client,
        "POST",
        "/workspaces/join",
        token=agent["access_token"],
        expected=403,
        json={"token": wrong_email_invite["code"]},
    )

    revoked_invite = request(
        client,
        "POST",
        f"/w/{biz['id']}/team/invite",
        token=owner["access_token"],
        expected=201,
        json={"email": "", "role": "agent"},
    )
    request(
        client,
        "DELETE",
        f"/w/{biz['id']}/team/invitations/{revoked_invite['id']}",
        token=owner["access_token"],
        expected=204,
    )
    request(
        client,
        "POST",
        "/workspaces/join",
        token=agent["access_token"],
        expected=401,
        json={"token": revoked_invite["code"]},
    )

    valid_invite = request(
        client,
        "POST",
        f"/w/{biz['id']}/team/invite",
        token=owner["access_token"],
        expected=201,
        json={"email": agent["user"]["email"], "role": "agent"},
    )
    preview = request(client, "GET", f"/workspaces/invitations/{valid_invite['code']}")
    assert preview["business_code"] == slug and preview["role"] == "agent"
    request(
        client,
        "POST",
        "/workspaces/join",
        token=agent["access_token"],
        expected=204,
        json={"token": valid_invite["code"]},
    )

    # Expired invitation is rejected
    expired_invite = request(
        client,
        "POST",
        f"/w/{biz['id']}/team/invite",
        token=owner["access_token"],
        expected=201,
        json={"email": "", "role": "agent"},
    )
    with transaction(biz["id"]) as db:
        inv = db.get(BusinessInvitation, expired_invite["id"])
        inv.expires_at = now() - timedelta(minutes=5)
    request(
        client,
        "POST",
        "/workspaces/join",
        token=customer["access_token"],
        expected=401,
        json={"token": expired_invite["code"]},
    )

    # Customer cannot access business dashboard
    request(client, "GET", f"/w/{biz['id']}/overview", token=customer["access_token"], expected=404)


def test_customer_push_is_opt_in_per_device_and_respects_account_preferences(client, monkeypatch):
    customer = account(client, "Push customer")
    other = account(client, "Other customer")
    business = create_business(client, account(client, "Push owner"), "Push support", f"push-{uuid4().hex[:8]}")
    tenant = business["id"]
    customer_id = customer["user"]["id"]
    customer_auth = customer["access_token"]
    other_auth = other["access_token"]
    device = {"token": "ExpoPushToken[customer-qa]"}
    other_device = {"token": "ExpoPushToken[other-qa]"}
    sent = []

    def send(url, *, json, **kwargs):
        sent.extend(json)
        return httpx.Response(200, request=httpx.Request("POST", url),
                              json={"data": [{"status": "ok"} for _ in json]})

    monkeypatch.setattr("app.support.httpx.post", send)

    def notify_and_dispatch():
        with transaction(tenant) as db:
            notify_customer(db, tenant, customer_id, "ticket_status", "Private ticket details", uuid4().hex)
        while worker.work_push(tenant):
            pass

    request(client, "POST", "/customer/devices", expected=401, json=device)
    request(client, "POST", "/customer/devices", token=other_auth, expected=204, json=other_device)
    notify_and_dispatch()
    assert sent == []

    for _ in range(2):
        request(client, "POST", "/customer/devices", token=customer_auth, expected=204, json=device)
    request(client, "DELETE", "/customer/devices", token=other_auth, expected=204, json=device)
    with transaction(customer=other["user"]["id"]) as db:
        if db.bind.dialect.name == "postgresql":
            assert db.get(CustomerDevice, (customer_id, device["token"])) is None
    notify_and_dispatch()
    assert sent == [{
        "to": device["token"], "title": "Relaydesk", "body": "You have a new support update.",
        "data": {"audience": "customer"},
    }]

    request(client, "PUT", "/customer/preferences", token=customer_auth, json={"push_notifications": False})
    notify_and_dispatch()
    assert len(sent) == 1
    alerts = request(client, "GET", "/customer/notifications", token=customer_auth)
    assert len(alerts) == 3 and all(row["title"] == "Private ticket details" for row in alerts)
    assert request(client, "GET", "/customer/notifications", token=other_auth) == []

    request(client, "PUT", "/customer/preferences", token=customer_auth, json={"push_notifications": True})
    request(client, "DELETE", "/customer/devices", token=customer_auth, expected=204, json=device)
    notify_and_dispatch()
    assert len(sent) == 1


def test_directory_tickets_crm_calls_and_cross_tenant_isolation(client):
    cust_a = account(client, "Customer A")
    cust_b = account(client, "Customer B")
    owner_x = account(client, "Owner X")
    owner_y = account(client, "Owner Y")
    agent_x = account(client, "Agent X")
    agent_y = account(client, "Agent Y")

    slug_x = f"bizx-{uuid4().hex[:8]}"
    slug_y = f"bizy-{uuid4().hex[:8]}"
    slug_priv = f"priv-{uuid4().hex[:8]}"
    biz_x = create_business(client, owner_x, "Business X", slug_x, visibility="public")
    biz_y = create_business(client, owner_y, "Business Y", slug_y, visibility="public")
    create_business(client, owner_y, "Private Y", slug_priv, visibility="private")

    # Invite agents to X and Y
    inv_x = request(
        client, "POST", f"/w/{biz_x['id']}/team/invite", token=owner_x["access_token"], expected=201,
        json={"email": agent_x["user"]["email"], "role": "agent"},
    )
    inv_y = request(
        client, "POST", f"/w/{biz_y['id']}/team/invite", token=owner_y["access_token"], expected=201,
        json={"email": agent_y["user"]["email"], "role": "agent"},
    )
    request(client, "POST", "/workspaces/join", token=agent_x["access_token"], expected=204, json={"token": inv_x["code"]})
    request(client, "POST", "/workspaces/join", token=agent_y["access_token"], expected=204, json={"token": inv_y["code"]})

    # Public directory lists public businesses only, never private
    directory = request(client, "GET", "/public/businesses")
    listed_codes = {b["code"] for b in directory}
    assert slug_x in listed_codes and slug_y in listed_codes
    assert slug_priv not in listed_codes

    # Customer A opens tickets with X and Y; Customer B opens a ticket with X
    t_ax = request(
        client, "POST", f"/customer/businesses/{slug_x}/tickets", token=cust_a["access_token"], expected=201,
        json={
            "title": "X billing issue",
            "description": "Double charged on invoice",
            "category": "Payment and Billing",
            "priority": "high",
            "customer_user_id": cust_b["user"]["id"],  # Must be ignored!
        },
    )
    t_ay = request(
        client, "POST", f"/customer/businesses/{slug_y}/tickets", token=cust_a["access_token"], expected=201,
        json={"title": "Y shipping delay", "description": "Package delayed", "category": "Shipping and Delivery"},
    )
    t_bx = request(
        client, "POST", f"/customer/businesses/{slug_x}/tickets", token=cust_b["access_token"], expected=201,
        json={"title": "X login bug", "description": "Cannot reset password", "category": "Technical Support"},
    )

    assert t_ax["customer_user_id"] == cust_a["user"]["id"]
    assert t_ax["reference"] == f"TKT-{t_ax['id'][-4:].upper()}"

    # Isolation: Business X sees only X tickets; Business Y sees only Y tickets
    x_tickets = request(client, "GET", f"/w/{biz_x['id']}/tickets", token=agent_x["access_token"])
    y_tickets = request(client, "GET", f"/w/{biz_y['id']}/tickets", token=agent_y["access_token"])
    assert {t["id"] for t in x_tickets} == {t_ax["id"], t_bx["id"]}
    assert {t["id"] for t in y_tickets} == {t_ay["id"]}

    # Search by TKT-XXXX reference works
    searched = request(client, "GET", f"/w/{biz_x['id']}/tickets?q={t_ax['reference']}", token=agent_x["access_token"])
    assert any(t["id"] == t_ax["id"] for t in searched)

    # Cross-business ticket/workspace access denied
    request(client, "GET", f"/w/{biz_y['id']}/tickets/{t_ax['id']}", token=agent_y["access_token"], expected=404)
    request(client, "GET", f"/w/{biz_x['id']}/tickets/{t_ay['id']}", token=agent_x["access_token"], expected=404)

    # Cross-customer ticket access denied
    request(client, "GET", f"/customer/tickets/{t_ax['id']}", token=cust_b["access_token"], expected=404)
    request(client, "POST", f"/customer/tickets/{t_ax['id']}/messages", token=cust_b["access_token"], expected=404, json={"body": "Hijack"})

    # Internal note on ticket X must NOT be visible to Customer A
    request(
        client, "POST", f"/w/{biz_x['id']}/tickets/{t_ax['id']}/notes", token=agent_x["access_token"], expected=201,
        json={"body": "SECRET INTERNAL STAFF NOTE"},
    )
    cust_a_detail = request(client, "GET", f"/customer/tickets/{t_ax['id']}", token=cust_a["access_token"])
    assert all(item["kind"] != "note" and "SECRET INTERNAL STAFF NOTE" not in item["body"] for item in cust_a_detail["activity"])

    # Agent X replies and resolves ticket -> Customer A sees reply and notification, can reopen & rate
    request(
        client, "POST", f"/w/{biz_x['id']}/conversations/{t_ax['conversation_id']}/messages",
        token=agent_x["access_token"], expected=201, json={"body": "Refund issued for duplicate charge."},
    )
    request(
        client, "PATCH", f"/w/{biz_x['id']}/tickets/{t_ax['id']}",
        token=agent_x["access_token"], json={"status": "resolved"},
    )
    cust_a_detail = request(client, "GET", f"/customer/tickets/{t_ax['id']}", token=cust_a["access_token"])
    assert cust_a_detail["status"] == "confirm_resolution"
    assert cust_a_detail["messages"][-1]["body"] == "Refund issued for duplicate charge."
    confirmation = f"/customer/tickets/{t_ax['id']}/confirmation"
    staff_ticket = f"/w/{biz_x['id']}/tickets/{t_ax['id']}"
    yes = {"status": "confirm_resolution", "accepted": True}
    request(client, "POST", confirmation, token=cust_b["access_token"], expected=404, json=yes)
    request(client, "POST", confirmation, token=cust_a["access_token"], expected=409,
            json={"status": "confirm_closure", "accepted": True})
    assert request(client, "PATCH", staff_ticket, token=agent_x["access_token"],
                   json={"status": "resolved"})["status"] == "confirm_resolution"
    assert request(client, "POST", confirmation, token=cust_a["access_token"],
                   json={**yes, "accepted": False})["status"] == "awaiting_business"
    assert request(client, "PATCH", staff_ticket, token=agent_x["access_token"],
                   json={"status": "closed"})["status"] == "confirm_closure"
    assert request(client, "POST", confirmation, token=cust_a["access_token"],
                   json={"status": "confirm_closure", "accepted": True})["status"] == "closed"
    request(client, "POST", confirmation, token=cust_a["access_token"], expected=409, json=yes)
    assert request(client, "POST", f"/customer/tickets/{t_ax['id']}/reopen", token=cust_a["access_token"])["status"] == "reopened"
    request(client, "PATCH", staff_ticket, token=agent_x["access_token"], json={"status": "resolved"})
    assert request(client, "POST", confirmation, token=cust_a["access_token"], json=yes)["status"] == "resolved"

    cust_a_alerts = request(client, "GET", "/customer/notifications", token=cust_a["access_token"])
    assert any(a["resource_id"] == t_ax["id"] for a in cust_a_alerts)
    cust_b_alerts = request(client, "GET", "/customer/notifications", token=cust_b["access_token"])
    assert all(a["resource_id"] != t_ax["id"] for a in cust_b_alerts)

    # Support Call lifecycle & isolation
    call = request(
        client, "POST", f"/customer/businesses/{slug_x}/calls", token=cust_a["access_token"], expected=201,
        json={"topic": "Billing clarification", "preferred_time": "Tomorrow 3pm", "ticket_id": t_ax["id"]},
    )
    request(client, "POST", f"/customer/calls/{call['id']}/cancel", token=cust_b["access_token"], expected=404)
    request(client, "PATCH", f"/w/{biz_y['id']}/calls/{call['id']}", token=agent_y["access_token"], expected=404, json={"status": "accepted"})
    request(client, "PATCH", f"/w/{biz_x['id']}/calls/{call['id']}", token=agent_x["access_token"],
            expected=422, json={"status": None, "resolution_notes": None})
    updated_call = request(
        client, "PATCH", f"/w/{biz_x['id']}/calls/{call['id']}", token=agent_x["access_token"],
        json={"status": "scheduled", "meeting_url": "https://meet.example.com/room-1"},
    )
    assert updated_call["status"] == "scheduled"

    # Business CRM isolation: Business X sees Customer A's X interactions ONLY, never Y
    x_customers = request(client, "GET", f"/w/{biz_x['id']}/customers", token=agent_x["access_token"])
    assert {c["user_id"] for c in x_customers} == {cust_a["user"]["id"], cust_b["user"]["id"]}
    crm_ax = request(client, "GET", f"/w/{biz_x['id']}/customers/u:{cust_a['user']['id']}", token=agent_x["access_token"])
    assert [t["id"] for t in crm_ax["tickets"]] == [t_ax["id"]]
    assert [c["id"] for c in crm_ax["calls"]] == [call["id"]]

    crm_ay = request(client, "GET", f"/w/{biz_y['id']}/customers/u:{cust_a['user']['id']}", token=agent_y["access_token"])
    assert [t["id"] for t in crm_ay["tickets"]] == [t_ay["id"]]
    assert crm_ay["calls"] == []

    # CRM internal notes stay within Business X
    request(
        client, "POST", f"/w/{biz_x['id']}/customers/u:{cust_a['user']['id']}/notes",
        token=agent_x["access_token"], expected=201, json={"body": "VIP billing check"},
    )
    crm_ay_after = request(client, "GET", f"/w/{biz_y['id']}/customers/u:{cust_a['user']['id']}", token=agent_y["access_token"])
    assert crm_ay_after["notes"] == []


def test_postgres_vector_isolation_and_cookie_session_lifecycle(client, monkeypatch):
    # Exercise durable database vector fallback (VECTOR_BACKEND=postgres) with multi-tenant isolation
    monkeypatch.setattr(settings(), "vector_backend", "postgres")
    monkeypatch.setattr(rag, "embed", lambda texts: [[1.0, 0.0] if "warranty" in t.lower() else [0.0, 1.0] for t in texts])
    queue, _ = scripted_llm(monkeypatch)

    owner_x = account(client, "Owner Vector X")
    owner_y = account(client, "Owner Vector Y")
    cust = account(client, "Customer Vector")

    slug_x = f"vecx-{uuid4().hex[:8]}"
    slug_y = f"vecy-{uuid4().hex[:8]}"
    biz_x = create_business(client, owner_x, "Vector X", slug_x)
    biz_y = create_business(client, owner_y, "Vector Y", slug_y)

    doc_x = request(
        client, "POST", f"/w/{biz_x['id']}/articles", token=owner_x["access_token"], expected=202,
        json={"title": "X Warranty", "content": "Business X warranty covers 24 months."},
    )
    request(
        client, "POST", f"/w/{biz_y['id']}/articles", token=owner_y["access_token"], expected=202,
        json={"title": "Y Warranty", "content": "Business Y warranty covers 99 years."},
    )
    assert work_document(biz_x["id"])
    assert work_document(biz_y["id"])

    hits_x = request(client, "GET", f"/w/{biz_x['id']}/knowledge/search?q=warranty", token=owner_x["access_token"])
    hits_y = request(client, "GET", f"/w/{biz_y['id']}/knowledge/search?q=warranty", token=owner_y["access_token"])
    assert len(hits_x) == 1 and "24 months" in hits_x[0]["text"]
    assert len(hits_y) == 1 and "99 years" in hits_y[0]["text"]
    with monkeypatch.context() as lexical_test:
        lexical_test.setattr(rag, "_cosine", lambda *_: 0)
        hit = request(client, "GET", f"/w/{biz_x['id']}/knowledge/search?q=warranty", token=owner_x["access_token"])
        assert len(hit) == 1 and "24 months" in hit[0]["text"]
        assert request(client, "GET", f"/w/{biz_x['id']}/knowledge/search?q=unrelated", token=owner_x["access_token"]) == []

    # Customer authenticated AI chat with Business X retrieves ONLY Business X chunks
    conv = request(
        client, "POST", f"/customer/businesses/{slug_x}/conversations", token=cust["access_token"], expected=201,
    )
    queue.extend([
        ("categorize_customer_query", {"route": "support", "category": "Product Issue"}),
        ("search_knowledge_base", {"query": "warranty"}),
        ("answer_from_sources", lambda payload: {
            "answer": "Business X warranty covers 24 months.",
            "source_ids": [json.loads(payload["messages"][-1]["content"])["evidence"][0]["id"]],
        }),
    ])
    reply = request(
        client, "POST", f"/customer/conversations/{conv['id']}/messages", token=cust["access_token"],
        json={"body": "What is your warranty?"},
    )
    assert reply["status"] == "grounded"
    assert reply["sources"] == [{"document": "X Warranty", "page": None}]

    # Deleting document removes it from retrieval immediately
    request(client, "DELETE", f"/w/{biz_x['id']}/documents/{doc_x['id']}", token=owner_x["access_token"], expected=204)
    assert request(client, "GET", f"/w/{biz_x['id']}/knowledge/search?q=warranty", token=owner_x["access_token"]) == []

    # HttpOnly cookie refresh & logout verification
    login_resp = client.post(
        API + "/auth/login",
        json={"email": cust["user"]["email"], "password": "A local passphrase with 30 chars"},
    )
    assert login_resp.status_code == 200
    assert "relay_refresh" in login_resp.cookies
    cookie_refresh = client.post(API + "/auth/refresh", json={})
    assert cookie_refresh.status_code == 200
    assert cookie_refresh.json()["user"]["id"] == cust["user"]["id"]
    cookie_logout = client.post(API + "/auth/logout", json={})
    assert cookie_logout.status_code == 204
    assert client.post(API + "/auth/refresh", json={}).status_code == 401

import json
import os
from datetime import timedelta
from io import BytesIO
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import httpx
import pymupdf
import pytest
from docx import Document as WordDocument
from openai import OpenAI
from sqlalchemy import select, text
from starlette.websockets import WebSocketDisconnect

from app import agents, auth, rag, support
from app.config import settings
from app.db import transaction
from app.models import AssistantConfig, Device, Document, Member, Notification, Ticket, VectorCleanup, now
from app.worker import work_document, work_push

API = "/api/v1"
PASSWORD = "A local passphrase with 30 chars"


def request(client, method, path, *, token=None, expected=200, **kwargs):
    response = client.request(method, API + path, headers={"Authorization": f"Bearer {token}"} if token else {}, **kwargs)
    assert response.status_code == expected, response.text
    return response.json() if response.content else None


def account(client, name="Owner", invitation=None, email=None):
    email = email or f"{uuid4().hex}@example.com"
    data = {"name": name, "email": email, "password": PASSWORD, "invitation": invitation}
    return request(client, "POST", "/auth/register", expected=201, json=data)


def workspace(client, session, name="Northwind"):
    code = f"shop-{uuid4().hex[:10]}"
    space = request(client, "POST", "/workspaces", token=session["access_token"], expected=201,
                    json={"name": name, "code": code})
    return space, f"/w/{space['id']}", f"/public/{code}"


def guest(client, public):
    return request(client, "POST", public + "/conversations", expected=201, json={"name": "Casey"})


def scripted_llm(monkeypatch):
    queue = []
    definitions = []

    def receive(http_request):
        payload = json.loads(http_request.content)
        assert queue, f"Unexpected LLM call for {payload['messages'][-1]}"
        action = queue.pop(0)
        call = None
        content = "finished"
        if action:
            name, arguments = action
            if name == "invalid_tool_response":
                return httpx.Response(400, json={"error": {"message": "Malformed tool arguments", "code": "tool_use_failed"}})
            if name == "structured_answer":
                assert payload["response_format"] == {"type": "json_object"} and "tools" not in payload
                content = json.dumps(arguments)
            else:
                assert name in {tool["function"]["name"] for tool in payload["tools"]}
                if isinstance(payload["tool_choice"], dict):
                    assert payload["tool_choice"]["function"]["name"] == name
                definitions.append(name)
                if callable(arguments):
                    arguments = arguments(payload)
                call = [{"id": f"call_{uuid4().hex[:10]}", "type": "function",
                         "function": {"name": name, "arguments": json.dumps(arguments)}}]
        return httpx.Response(200, json={
            "id": "test", "object": "chat.completion", "created": 1, "model": "integration-fixture",
            "choices": [{"index": 0, "finish_reason": "tool_calls" if call else "stop",
                         "message": {"role": "assistant", "content": None if call else content, "tool_calls": call}}],
        })

    transport = httpx.MockTransport(receive)
    provider = OpenAI(base_url="https://provider.example/v1", api_key="fixture",
                      http_client=httpx.Client(transport=transport))
    monkeypatch.setattr(agents, "llm", lambda: provider)
    return queue, definitions


def test_auth_refresh_membership_and_secrets(client):
    session = account(client)
    access = session["access_token"]
    tenant, staff, public = workspace(client, session)
    changed = request(client, "PUT", staff + "/assistant", token=access, json={
        "name": "Customer Care", "behavior": "Private preference value", "suggestions": ["Shipping times"],
    })
    assert changed["behavior"] == "Private preference value"
    listed = request(client, "GET", "/workspaces", token=access)
    assert [row["id"] for row in listed] == [tenant["id"]]
    assert "behavior" not in request(client, "GET", public)
    assert "assistant" not in request(client, "GET", staff + "/business", token=access)
    email = f"{uuid4().hex}@example.com"
    invitation = request(client, "POST", staff + "/team/invite", token=access, expected=201,
                         json={"email": email, "role": "agent"})
    agent = account(client, "Agent", invitation["link"].split("token=")[1], email)
    agent_access = agent["access_token"]
    request(client, "GET", staff + "/overview", token=agent_access)
    request(client, "PUT", staff + "/assistant", token=agent_access, expected=403, json={})
    members = request(client, "GET", staff + "/team", token=access)
    identifier = next(item["id"] for item in members if item["email"] == email)
    request(client, "DELETE", staff + "/team/" + identifier, token=access, expected=204)
    request(client, "GET", staff + "/overview", token=agent_access, expected=404)
    refreshed = request(client, "POST", "/auth/refresh", json={"token": session["refresh_token"]})
    assert refreshed["refresh_token"] != session["refresh_token"]
    request(client, "POST", "/auth/refresh", json={"token": session["refresh_token"]}, expected=401)
    request(client, "POST", "/auth/logout", json={"token": refreshed["refresh_token"]}, expected=204)
    request(client, "POST", "/auth/refresh", json={"token": refreshed["refresh_token"]}, expected=401)


def test_pdf_parsing_and_unavailable_provider(client, monkeypatch):
    monkeypatch.setattr(settings(), "llm_api_key", "")
    session = account(client)
    space, staff, public = workspace(client, session)
    token = session["access_token"]
    with pymupdf.open() as pdf:
        pdf.new_page().insert_text((72, 72), "Standard delivery takes 5 days.")
        sample = pdf.tobytes()
    assert rag.extract("pdf", sample)[0][0] == 1
    request(client, "POST", staff + "/documents", token=token, expected=422,
            files={"file": ("broken.pdf", b"fake PDF")})
    document = request(client, "POST", staff + "/documents", token=token, expected=202,
                       files={"file": ("policy.pdf", sample)})
    assert document["status"] == "pending"
    request(client, "POST", staff + f"/documents/{document['id']}/retry", token=token, expected=409)
    request(client, "DELETE", staff + f"/documents/{document['id']}", token=token, expected=204)
    assert not request(client, "GET", staff + "/documents", token=token)
    turn = request(client, "POST", public + "/conversation/messages", token=guest(client, public)["token"],
                   json={"body": "How long does delivery take?"})
    assert turn["status"] == "failed"
    assert all(len(chunk) <= 50 for chunk in rag.split_text("sample sentence " * 60, 50, 10))


def test_password_recovery_revokes_old_sessions(client, monkeypatch):
    deliveries = []
    monkeypatch.setattr(settings(), "smtp_host", "mail.example.com")
    monkeypatch.setattr(settings(), "smtp_from", "support@example.com")
    monkeypatch.setattr(auth, "send_link", lambda *args: deliveries.append(args))
    session = account(client)
    email = session["user"]["email"]
    known = request(client, "POST", "/auth/recover", json={"email": email}, expected=202)
    unknown = request(client, "POST", "/auth/recover", json={"email": "unknown@example.com"}, expected=202)
    assert known == unknown
    assert len(deliveries) == 1 and deliveries[0][0] == email
    link = urlsplit(deliveries[0][2])
    assert link.path == "/reset"
    reset_token = parse_qs(link.query)["token"][0]
    new_password = "A new unrelated password for this test"
    payload = {"password": new_password, "token": reset_token}
    request(client, "POST", "/auth/reset", json=payload, expected=204)
    request(client, "POST", "/auth/reset", json=payload, expected=401)
    request(client, "GET", "/workspaces", token=session["access_token"], expected=401)
    request(client, "POST", "/auth/refresh", json={"token": session["refresh_token"]}, expected=401)
    request(client, "POST", "/auth/login", json={"email": email, "password": PASSWORD}, expected=401)
    current = request(client, "POST", "/auth/login", json={"email": email, "password": new_password})
    profile = request(client, "PATCH", "/auth/me", token=current["access_token"], json={"name": "Updated owner"})
    assert profile["name"] == "Updated owner"


def test_staff_queue_assignment_notes_and_push(client, monkeypatch):
    owner, responder = account(client), account(client, "Responder")
    token, responder_token = owner["access_token"], responder["access_token"]
    space, staff, public = workspace(client, owner)
    email = responder["user"]["email"]
    invite = request(client, "POST", staff + "/team/invite", token=token, expected=201,
                     json={"email": email, "role": "agent"})
    invitation = parse_qs(urlsplit(invite["link"]).query)["token"][0]
    request(client, "POST", "/workspaces/join", token=responder_token, json={"token": invitation}, expected=204)
    branding = {"name": "Customer Care", "description": "Support team", "logo_url": "https://example.com/logo.png", "accent": "#114455"}
    request(client, "PATCH", staff + "/business", token=responder_token, json=branding, expected=403)
    request(client, "PATCH", staff + "/business", token=token, json=branding)
    assert request(client, "GET", public)["name"] == branding["name"]
    customer = guest(client, public)
    create = staff + f"/conversations/{customer['id']}/tickets"
    issue = {"title": "Damaged delivery", "description": "The parcel arrived torn.",
             "category": "Shipping and Delivery", "priority": "urgent"}
    ticket = request(client, "POST", create, token=responder_token, json=issue, expected=201)
    repeat = request(client, "POST", create, token=token, json=issue, expected=201)
    assert repeat["duplicate"] and repeat["id"] == ticket["id"]
    path = staff + f"/tickets/{ticket['id']}"
    request(client, "PATCH", path, token=token, json={"assignee_id": uuid4().hex}, expected=422)
    request(client, "PATCH", path, token=token,
            json={"assignee_id": responder["user"]["id"], "status": "in_progress"})
    filtered = request(client, "GET", staff + "/tickets?assigned=true&active=true&priority=urgent&q=damaged",
                       token=responder_token)
    assert [row["id"] for row in filtered] == [ticket["id"]]
    request(client, "POST", path + "/notes", token=responder_token,
            json={"body": "Internal carrier reference"}, expected=201)
    assert "Internal carrier reference" in {item["body"] for item in
        request(client, "GET", path, token=token)["activity"]}
    guest_ticket = request(client, "GET", public + f"/tickets/{ticket['id']}", token=customer["token"])
    assert guest_ticket["status"] == "in_progress" and "activity" not in guest_ticket
    alerts = request(client, "GET", staff + "/notifications", token=responder_token)
    assignment = next(alert for alert in alerts if alert["kind"] == "assignment")
    request(client, "POST", staff + f"/notifications/{assignment['id']}/read", token=token, expected=404)
    request(client, "POST", staff + f"/notifications/{assignment['id']}/read", token=responder_token, expected=204)
    device = {"token": "ExpoPushToken[relaydesk-test]"}
    request(client, "POST", staff + "/devices", token=responder_token, json=device, expected=204)
    request(client, "POST", staff + "/devices", token=responder_token, json=device, expected=204)
    receipts = [{"status": "error", "details": {"error": "MessageRateExceeded"}},
                {"status": "ok", "id": "receipt-1"}]
    sent = []

    def send(url, **options):
        sent.append(options["json"])
        return httpx.Response(200, request=httpx.Request("POST", url), json={"data": [receipts.pop(0)]})

    monkeypatch.setattr(support.httpx, "post", send)
    with transaction(space["id"]) as db:
        assert len(list(db.scalars(select(Device)))) == 1
        for item in db.scalars(select(Notification).where(Notification.id != assignment["id"])):
            item.push_status = "skipped"
    assert work_push(space["id"])
    assert not work_push(space["id"])
    with transaction(space["id"]) as db:
        record = db.get(Notification, assignment["id"])
        assert record.attempts == 1 and record.push_status == "pending"
        record.updated_at = now() - timedelta(seconds=11)
    assert work_push(space["id"])
    with transaction(space["id"]) as db:
        record = db.get(Notification, assignment["id"])
        assert record.attempts == 2 and record.push_status == "submitted"
    assert sent[0][0]["data"]["id"] == ticket["id"]
    request(client, "PUT", staff + "/preferences", token=responder_token, json={"push": False})
    with transaction(space["id"]) as db:
        alert = db.scalar(select(Notification).where(Notification.user_id == responder["user"]["id"],
                                                     Notification.kind == "urgent_ticket"))
        support.deliver_push(db, alert)
        assert alert.push_status == "skipped" and not alert.attempts
    request(client, "DELETE", staff + "/devices", token=responder_token, json=device, expected=204)


@pytest.mark.parametrize("message", [
    "greetingss", "Hellooo! 👋", "Hiya there!", "How's it going?", "Gud morning",
    "Buenos días", "Assalamu alaikum", "السلام عليكم", "你好", "Bonjour !",
])
def test_greeting_variants(message):
    assert agents.is_greeting(message)


@pytest.mark.parametrize("message", [
    "Hello, how do I reset my password?", "Greetings, open a ticket",
    "Hi, is my refund ready?", "Help", "Shipping", "Hello 123",
])
def test_greeting_does_not_consume_substantive_messages(message):
    assert not agents.is_greeting(message)


def test_assistant_preview_recognizes_unlisted_social_language(client, monkeypatch):
    queue, calls = scripted_llm(monkeypatch)
    owner = account(client)
    _, staff, _ = workspace(client, owner)
    args = {"token": owner["access_token"]}
    reply = request(client, "POST", staff + "/assistant/test", json={"body": "greetingss"}, **args)
    assert reply["status"] == "greeting" and reply["sources"] == [] and not calls
    queue.append(("categorize_customer_query", {"route": "social", "category": "General Inquiry"}))
    reply = request(client, "POST", staff + "/assistant/test", json={"body": "G'day, stranger"}, **args)
    assert reply["status"] == "greeting" and reply["sources"] == []
    assert calls == ["categorize_customer_query"] and not queue
    monkeypatch.setattr(agents, "retrieve", lambda *_: [
        {"id": "qa-policy", "document": "Reset guide", "page": None, "text": "Wait 17 minutes after a reset."},
    ])
    queue.extend([
        ("categorize_customer_query", {"route": "support", "category": "General Inquiry"}),
        ("search_knowledge_base", {"query": "wait after reset"}),
        ("answer_from_sources", {"answer": "After a reset, wait 17 minutes.", "source_ids": ["qa-policy"]}),
    ])
    reply = request(client, "POST", staff + "/assistant/test", json={"body": "Howdy! How long do I wait after a reset?"}, **args)
    assert reply["body"] == "After a reset, wait 17 minutes."
    assert reply["sources"] == [{"document": "Reset guide", "page": None}]
    queue.extend([
        ("categorize_customer_query", {"route": "support", "category": "General Inquiry"}),
        ("ask_clarifying_question", {"question": "Which connector are you asking about?"}),
    ])
    reply = request(client, "POST", staff + "/assistant/test", json={"body": "Connector"}, **args)
    assert reply["status"] == "clarification" and reply["sources"] == [] and not queue
    for source_id, expected in (("qa-policy", "grounded"), ("invented", "unsupported")):
        queue.extend([
            ("categorize_customer_query", {"route": "support", "category": "General Inquiry"}),
            ("search_knowledge_base", {"query": "wait after reset"}),
            ("invalid_tool_response", {}),
            ("structured_answer", {"answer": "After a reset, wait 17 minutes.", "source_ids": [source_id]}),
        ])
        reply = request(client, "POST", staff + "/assistant/test", json={"body": "How long after a reset?"}, **args)
        assert reply["status"] == expected and not queue


def test_ticket_intake_button_cancel_and_provider_fallback(client, monkeypatch):
    def unavailable():
        raise RuntimeError("provider is offline")

    monkeypatch.setattr(agents, "llm", unavailable)
    owner = account(client)
    _, staff, public = workspace(client, owner)
    customer = guest(client, public)["token"]
    endpoint = public + "/conversation/messages"
    for action in ("message", "create_ticket"):
        reply = request(client, "POST", endpoint, token=customer, json={"body": "Open a ticket", "action": action})
        assert "Reply with a short description" in reply["body"]
    reply = request(client, "POST", endpoint, token=customer, json={"body": "cancel"})
    assert "won’t open a ticket" in reply["body"]
    assert not request(client, "GET", staff + "/tickets", token=owner["access_token"])
    reply = request(client, "POST", endpoint, token=customer,
                    json={"body": "The invoice shows two charges", "action": "create_ticket"})
    assert reply["status"] == "ticket"
    assert request(client, "GET", staff + "/tickets", token=owner["access_token"])[0]["title"] == "The invoice shows two charges"


def test_agent_permissions_tickets_escalation_and_isolation(client, monkeypatch):
    queue, tools = scripted_llm(monkeypatch)
    a = account(client)
    b = account(client)
    space_a, staff_a, public_a = workspace(client, a)
    space_b, staff_b, public_b = workspace(client, b)
    alpha, beta = a["access_token"], b["access_token"]
    one, two = guest(client, public_a), guest(client, public_a)
    customer = one["token"]
    endpoint = public_a + "/conversation/messages"
    issue = {"title": "Wrong product arrived", "description": "I received the wrong item.",
             "category": "Product Issue", "priority": "high"}
    for greeting in ("hi", "Hlo!", "Hello, how are you?"):
        turn = request(client, "POST", endpoint, token=customer, json={"body": greeting})
        assert turn["status"] == "greeting" and turn["sources"] == []
    turn = request(client, "POST", endpoint, token=customer, json={"body": "Greetingss! Open a ticket for my wrong item"})
    assert turn["status"] == "confirmation" and "Reply with a short description" in turn["body"]
    assert not request(client, "GET", staff_a + "/tickets", token=alpha)
    queue.append(("create_support_ticket", issue))
    turn = request(client, "POST", endpoint, token=customer, json={"body": issue["description"]})
    tickets = request(client, "GET", staff_a + "/tickets", token=alpha)
    ticket = tickets[0]["id"]
    assert turn["status"] == "ticket" and turn["ticket_id"] == ticket and f"TKT-{ticket[-4:].upper()}" in turn["body"]

    request(client, "GET", public_a + f"/tickets/{ticket}", token=two["token"], expected=404)
    request(client, "GET", public_b + f"/tickets/{ticket}", token=customer, expected=404)
    request(client, "GET", staff_b + f"/tickets/{ticket}", token=beta, expected=404)
    request(client, "GET", staff_b + f"/conversations/{one['id']}", token=beta, expected=404)
    request(client, "GET", staff_a + "/overview", token=beta, expected=404)
    request(client, "GET", staff_a + "/assistant", token=beta, expected=404)
    request(client, "GET", staff_a + "/knowledge/search?q=return", token=beta, expected=404)
    request(client, "GET", staff_b + "/overview", token=beta)
    assert request(client, "GET", staff_b + "/tickets", token=beta) == []

    queue.extend([("categorize_customer_query", {"route": "ticket", "category": "Product Issue"}),
                  ("get_ticket_status", {"ticket_id": ticket}), None])
    turn = request(client, "POST", endpoint, token=two["token"], json={"body": f"What is the status of {ticket}?"})
    assert turn["status"] == "confirmation" and ticket not in turn["body"]

    queue.extend([("categorize_customer_query", {"route": "escalation", "category": "Product Issue"}),
                  ("summarize_conversation", {"reason": "Replacement needed", "summary": "Wrong item shipped"}),
                  ("escalate_to_human", issue), ("notify_support_agent", {})])
    turn = request(client, "POST", endpoint, token=customer,
                   json={"body": "Please help me get the right item", "action": "request_human"})
    assert turn["status"] == "escalated" and turn["ticket_id"] == ticket and f"TKT-{ticket[-4:].upper()}" in turn["body"]
    escalations = request(client, "GET", staff_a + "/escalations", token=alpha)
    assert escalations[0]["summary"] == "Wrong item shipped"
    alerts = request(client, "GET", staff_a + "/notifications", token=alpha)
    assert any(item["kind"] == "escalation" and item["resource_id"] == ticket for item in alerts)
    request(client, "POST", staff_a + f"/conversations/{one['id']}/messages", token=alpha, expected=201,
            json={"body": "I can help get this replaced."})
    request(client, "PATCH", staff_a + f"/tickets/{ticket}", token=alpha, json={"status": "resolved"})
    result = request(client, "GET", public_a + "/conversation", token=customer)
    assert result["mode"] == "human" and result["tickets"][0]["status"] == "resolved"
    assert result["messages"][-1]["body"] == "I can help get this replaced."
    assert len(request(client, "GET", staff_a + "/tickets", token=alpha)) == 1
    runs = request(client, "GET", staff_a + "/executions", token=alpha)
    assert "escalate_to_human" in {call["name"] for run in runs for call in run["tools"]}
    assert not queue
    if space_a["id"] and os.environ.get("RELAY_TEST_DATABASE"):
        with transaction(space_b["id"]) as db:
            assert db.get(Ticket, ticket) is None
            assert list(db.scalars(select(Member).where(Member.tenant_id == space_a["id"]))) == []
            assert not db.scalar(text("SELECT rolbypassrls OR rolsuper FROM pg_roles WHERE rolname = current_user"))


def test_postgres_notifications_and_db_isolation(client, database):
    if not database.startswith("postgresql"):
        pytest.skip("Set RELAY_TEST_DATABASE to a PostgreSQL test database")
    owner = account(client)
    foreign = account(client)
    space, staff, public = workspace(client, owner)
    other, _, _ = workspace(client, foreign)
    token = owner["access_token"]
    with client.websocket_connect(API + "/live/" + space["id"]) as socket:
        socket.send_text(token)
        assert socket.receive_text() == "ready"
        request(client, "PUT", staff + "/assistant", json={"name": "Private assistant"}, token=token)
        document = request(client, "POST", staff + "/articles", token=token, expected=202,
                           json={"title": "Returns", "content": "Only within fifteen days."})
        assert socket.receive_text() == "changed"
    with client.websocket_connect(API + "/live/" + space["id"]) as socket:
        socket.send_text(foreign["access_token"])
        with pytest.raises(WebSocketDisconnect) as error:
            socket.receive_text()
        assert error.value.code == 1008
    with transaction(other["id"]) as db:
        assert db.get(Document, document["id"]) is None
        assert db.scalar(select(AssistantConfig).where(AssistantConfig.tenant_id == space["id"])) is None
    customer = guest(client, public)
    with client.websocket_connect(API + public + "/live") as socket:
        socket.send_text(customer["token"])
        assert socket.receive_text() == "ready"
        request(client, "POST", staff + f"/conversations/{customer['id']}/takeover", token=token, expected=204)
        assert socket.receive_text() == "changed"
    attachment = request(client, "POST", staff + f"/conversations/{customer['id']}/attachments", token=token,
                         expected=201, files={"file": ("details.txt", b"Customer return instructions.")})
    path = public + f"/conversation/attachments/{attachment['id']}"
    other_customer = guest(client, public)
    request(client, "GET", path, token=other_customer["token"], expected=404)
    download = client.get(API + path, headers={"Authorization": f"Bearer {customer['token']}"})
    assert download.content == b"Customer return instructions."


@pytest.mark.skipif(not os.environ.get("RELAY_TEST_CHROMA"), reason="Set RELAY_TEST_CHROMA for live vector storage")
def test_live_chroma_index_search_source_and_delete(client, monkeypatch):
    queue, _ = scripted_llm(monkeypatch)
    if os.environ.get("RELAY_TEST_REAL_EMBEDDINGS"):
        monkeypatch.setattr(settings(), "embedding_provider", "minilm")
        monkeypatch.setattr(settings(), "embedding_cache_dir", os.environ["RELAY_TEST_REAL_EMBEDDINGS"])
    else:
        # Controlled vectors exercise actual Chroma operations without an external embedding provider.
        monkeypatch.setattr(rag, "embed", lambda texts: [[1.0, 0.0, 0.0] if "shipping" in value.lower() else
                                                          [0.0, 1.0, 0.0] for value in texts])
    session = account(client)
    space, staff, public = workspace(client, session)
    other, other_staff, _ = workspace(client, session, "Second")
    token = session["access_token"]
    with pymupdf.open() as pdf:
        pdf.new_page().insert_text((72, 72), "Standard shipping takes five business days.")
        sample = pdf.tobytes()
    first = request(client, "POST", staff + "/documents", token=token, expected=202,
                    files={"file": ("Shipping policy.pdf", sample)})
    request(client, "POST", other_staff + "/articles", token=token, expected=202,
            json={"title": "Shipping policy", "content": "Standard shipping takes forty business days."})
    assert work_document(space["id"])
    assert work_document(other["id"])
    one = request(client, "GET", staff + "/knowledge/search?q=standard+shipping", token=token)
    two = request(client, "GET", other_staff + "/knowledge/search?q=standard+shipping", token=token)
    assert [hit["page"] for hit in one] == [1]
    assert "five" in one[0]["text"] and "forty" in two[0]["text"]
    queue.extend([("categorize_customer_query", {"route": "support", "category": "Shipping and Delivery"}),
                  ("search_knowledge_base", {"query": "standard shipping"}),
                  ("answer_from_sources", lambda payload: {
                      "answer": "Standard shipping takes five business days.",
                      "source_ids": [json.loads(payload["messages"][-1]["content"])["evidence"][0]["id"]],
                  })])
    result = request(client, "POST", public + "/conversation/messages", token=guest(client, public)["token"],
                     json={"body": "How long does standard shipping take?"})
    assert result["sources"] == [{"document": "Shipping policy.pdf", "page": 1}]
    path = staff + f"/documents/{first['id']}"
    request(client, "PUT", path, token=token, expected=202, files={"file": ("Shipping policy.pdf", b"%PDF-damaged")})
    assert work_document(space["id"])
    rows = request(client, "GET", staff + "/documents", token=token)
    assert rows[0]["status"] == "failed"
    assert request(client, "GET", staff + "/knowledge/search?q=standard+shipping", token=token) == []
    request(client, "POST", path + "/retry", token=token, expected=202)
    assert work_document(space["id"])
    assert request(client, "GET", staff + "/documents", token=token)[0]["status"] == "failed"
    replacement = BytesIO()
    word = WordDocument()
    word.add_paragraph("Standard shipping takes seven business days.")
    word.save(replacement)
    request(client, "PUT", path, token=token, expected=202,
            files={"file": ("Updated Shipping.docx", replacement.getvalue())})
    assert work_document(space["id"])
    hits = request(client, "GET", staff + "/knowledge/search?q=standard+shipping", token=token)
    assert [hit["document"] for hit in hits] == ["Updated Shipping.docx"]
    assert "seven" in hits[0]["text"] and hits[0]["page"] is None
    request(client, "POST", path + "/retry", token=token, expected=202)
    assert work_document(space["id"])
    request(client, "DELETE", path, token=token, expected=204)
    assert request(client, "GET", staff + "/knowledge/search?q=standard+shipping", token=token) == []
    with transaction(space["id"]) as db:
        for job in db.scalars(select(VectorCleanup).where(VectorCleanup.document_id == first["id"])).all():
            rag.clean_vectors(db, job)
    assert rag.collection(space["id"]).count() == 0
    assert rag.collection(other["id"]).count() == 1


@pytest.mark.skipif(not os.environ.get("RELAY_TEST_LIVE_LLM"), reason="Opt in to provider requests with RELAY_TEST_LIVE_LLM")
def test_live_provider_grounded_answer_and_ticket(client):
    assert settings().llm_api_key, "Set LLM_API_KEY before enabling live provider tests"
    session = account(client)
    space, staff, public = workspace(client, session)
    token = session["access_token"]
    document = request(client, "POST", staff + "/articles", token=token, expected=202, json={
        "title": "Warehouse delivery policy",
        "content": "Standard warehouse delivery arrives in exactly nine business days.",
    })
    assert work_document(space["id"])
    path = public + "/conversation/messages"
    customer = guest(client, public)["token"]
    result = request(client, "POST", path, token=customer,
                     json={"body": "How long does standard warehouse delivery take?"})
    assert result["status"] == "grounded" and "Warehouse delivery policy" in {
        item["document"] for item in result["sources"]
    }, result
    assert "nine" in result["body"].lower() or "9" in result["body"]
    result = request(client, "POST", path, token=customer, json={
        "body": "My delivery arrived with torn packaging and a broken product. Please open a ticket for replacement.",
        "action": "create_ticket",
    })
    if result["status"] != "ticket":
        runs = request(client, "GET", staff + "/executions", token=token)
        pytest.fail(f"Confirmed ticket failed: {result['status']}; "
                    f"tools: {[(call['name'], call['outcome']) for call in runs[0]['tools']]}")
    tickets = request(client, "GET", staff + "/tickets", token=token)
    assert len(tickets) == 1
    identifier = tickets[0]["id"]
    assert request(client, "GET", public + f"/tickets/{identifier}", token=customer)["status"] == "open"
    handoff = request(client, "POST", path, token=customer, json={
        "body": "Please connect me with a human about my damaged item and replacement.",
        "action": "request_human",
    })
    if handoff["status"] != "escalated":
        runs = request(client, "GET", staff + "/executions", token=token)
        pytest.fail(f"Confirmed handoff failed: {handoff['status']}; "
                    f"tools: {[(call['name'], call['outcome']) for call in runs[0]['tools']]}")
    escalations = request(client, "GET", staff + "/escalations", token=token)
    assert len(escalations) == 1
    ticket = escalations[0]["ticket"]
    assert f"TKT-{ticket['id'][-4:].upper()}" in handoff["body"] and ticket["status"] == "escalated"
    alerts = request(client, "GET", staff + "/notifications", token=token)
    assert any(item["kind"] == "escalation" and item["resource_id"] == ticket["id"] for item in alerts)
    reply = "A support agent will help with the replacement."
    request(client, "POST", staff + f"/conversations/{ticket['conversation_id']}/messages", token=token,
            json={"body": reply}, expected=201)
    request(client, "PATCH", staff + f"/tickets/{ticket['id']}", token=token, json={"status": "resolved"})
    guest_history = request(client, "GET", public + "/conversation", token=customer)
    assert guest_history["messages"][-1]["body"] == reply
    assert request(client, "GET", public + f"/tickets/{ticket['id']}", token=customer)["status"] == "resolved"
    request(client, "DELETE", staff + f"/documents/{document['id']}", token=token, expected=204)

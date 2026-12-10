from datetime import timedelta
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa

from app import google_auth
from app.config import settings
from app.models import now
from test_support import account, request


@pytest.fixture
def google(monkeypatch):
    config = settings()
    monkeypatch.setattr(config, "google_client_id", "relaydesk.apps.googleusercontent.com")
    monkeypatch.setattr(config, "google_client_secret", "local-test-client-secret")
    monkeypatch.setattr(config, "google_redirect_uri", "http://localhost:5173/api/v1/auth/google/callback")
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setattr(google_auth, "google_keys", SimpleNamespace(
        get_signing_key_from_jwt=lambda _: SimpleNamespace(key=private_key.public_key())))
    authorizations = {}

    def post(url, *, data, timeout):
        redirect, claims = authorizations.pop(data["code"])
        assert url == "https://oauth2.googleapis.com/token"
        assert data["redirect_uri"] == redirect["redirect_uri"][0]
        assert data["client_secret"] == config.google_client_secret
        assert google_auth.s256(data["code_verifier"]) == redirect["code_challenge"][0]
        token = jwt.encode(claims, private_key, algorithm="RS256")
        return httpx.Response(200, request=httpx.Request("POST", url), json={"id_token": token})

    monkeypatch.setattr(google_auth.httpx, "post", post)

    def consent(client, verifier, platform="web", **overrides):
        response = request(client, "POST", "/auth/google/start",
                           json={"platform": platform, "challenge": google_auth.s256(verifier)})
        parsed = urlsplit(response["url"])
        assert parsed.hostname == "accounts.google.com"
        redirect = parse_qs(parsed.query)
        code = redirect["state"][0] + "-consent"
        authorizations[code] = redirect, {
            "iss": "https://accounts.google.com", "aud": config.google_client_id,
            "exp": now() + timedelta(minutes=5), "iat": now(), "nonce": redirect["nonce"][0],
            "sub": "google-subject-001", "email": "person@example.com", "email_verified": True,
            "name": "Google Person", **overrides,
        }
        query = {"code": code, "state": redirect["state"][0]}
        callback = client.get("/api/v1/auth/google/callback", params=query, follow_redirects=False)
        assert callback.status_code == 303
        assert client.get("/api/v1/auth/google/callback", params=query, follow_redirects=False).status_code == 401
        target = urlsplit(callback.headers["Location"])
        if platform == "mobile":
            assert (target.scheme, target.netloc, target.path) == ("relaydesk", "oauth", "/google")
        else:
            assert target.path == "/google/callback"
        return {key: value[0] for key, value in parse_qs(target.fragment or target.query).items()}

    return consent


def test_google_signup_and_returning_login(client, google):
    verifier = "a" * 64
    assert request(client, "GET", "/auth/google")["enabled"]
    result = google(client, verifier)
    request(client, "POST", "/auth/google/exchange", json={**result, "verifier": "x" * 64}, expected=401)
    session = request(client, "POST", "/auth/google/exchange", json={**result, "verifier": verifier})
    assert session["user"]["email"] == "person@example.com"
    request(client, "POST", "/auth/google/exchange", json={**result, "verifier": verifier}, expected=401)
    assert request(client, "GET", "/workspaces", token=session["access_token"]) == []
    mobile = google(client, verifier, platform="mobile", email="changed@example.com")
    result = request(client, "POST", "/auth/google/exchange", json={**mobile, "verifier": verifier})
    assert result["user"]["id"] == session["user"]["id"]
    request(client, "POST", "/auth/login",
            json={"email": session["user"]["email"], "password": "arbitrary password"}, expected=401)


def test_google_rejects_invalid_claims_and_never_links_by_email(client, google):
    verifier = "b" * 64
    assert google(client, verifier, nonce="invalid") == {"error": "provider"}
    assert google(client, verifier, aud="someone-elses-client") == {"error": "provider"}
    assert google(client, verifier, email_verified=False) == {"error": "provider"}
    owner = account(client)
    handoff = google(client, verifier, email=owner["user"]["email"], sub="unlinked-google-account")
    request(client, "POST", "/auth/google/exchange", json={**handoff, "verifier": verifier}, expected=409)
    assert request(client, "GET", "/workspaces", token=owner["access_token"]) == []

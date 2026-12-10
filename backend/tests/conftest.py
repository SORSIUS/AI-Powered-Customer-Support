import os
from pathlib import Path
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient

os.environ.setdefault("JWT_SECRET", "relaydesk-test-only-secret-use-a-different-value-in-production")

from app.config import settings
from app.db import engine
from app.main import app


@pytest.fixture(scope="session")
def database(tmp_path_factory):
    postgres = os.environ.get("RELAY_TEST_DATABASE")
    url = postgres or f"sqlite:///{tmp_path_factory.mktemp('db') / 'test.sqlite'}"
    engine.cache_clear()
    settings().database_url = url
    command.upgrade(Config(str(Path(__file__).parents[1] / "alembic.ini")), "head")
    yield url
    engine().dispose()
    engine.cache_clear()


@pytest.fixture
def client(database):
    with TestClient(app, client=(f"qa-{uuid4().hex}", 50000)) as client:
        yield client

from alembic import op

revision = "0003_guest_events"
down_revision = "0002_live_events"

TABLES = ("conversations", "messages", "tickets")


def upgrade():
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute("""
        CREATE FUNCTION relay_notify_chat() RETURNS trigger AS $$
        DECLARE chat_id text;
        BEGIN
            IF TG_TABLE_NAME = 'conversations' THEN
                chat_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END;
            ELSE
                chat_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.conversation_id ELSE NEW.conversation_id END;
            END IF;
            PERFORM pg_notify('relay_chat', chat_id);
            RETURN NULL;
        END;
        $$ LANGUAGE plpgsql
    """)
    for table in TABLES:
        op.execute(f'CREATE TRIGGER relay_chat AFTER INSERT OR UPDATE OR DELETE ON "{table}" '
                   "FOR EACH ROW EXECUTE FUNCTION relay_notify_chat()")


def downgrade():
    if op.get_bind().dialect.name == "postgresql":
        op.execute("DROP FUNCTION relay_notify_chat() CASCADE")

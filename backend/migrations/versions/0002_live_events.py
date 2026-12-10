from alembic import op

revision = "0002_live_events"
down_revision = "0001_initial"

TABLES = ("members", "assistant_configs", "documents", "conversations", "messages", "tickets", "activities",
          "escalations", "executions", "notifications", "preferences")


def upgrade():
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute("""
        CREATE FUNCTION relay_notify_change() RETURNS trigger AS $$
        BEGIN
            PERFORM pg_notify('relay_change', CASE WHEN TG_OP = 'DELETE' THEN OLD.tenant_id ELSE NEW.tenant_id END);
            RETURN NULL;
        END;
        $$ LANGUAGE plpgsql
    """)
    for table in TABLES:
        op.execute(f'CREATE TRIGGER relay_change AFTER INSERT OR UPDATE OR DELETE ON "{table}" '
                   "FOR EACH ROW EXECUTE FUNCTION relay_notify_change()")


def downgrade():
    if op.get_bind().dialect.name == "postgresql":
        op.execute("DROP FUNCTION relay_notify_change() CASCADE")

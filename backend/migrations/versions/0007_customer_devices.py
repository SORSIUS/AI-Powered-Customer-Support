import sqlalchemy as sa
from alembic import op

revision = "0007_customer_devices"
down_revision = "0006_release_safeguards"


def upgrade():
    op.create_table(
        "customer_devices",
        sa.Column("user_id", sa.String(32), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("token", sa.String(140), primary_key=True),
    )
    if op.get_bind().dialect.name == "postgresql":
        op.execute("ALTER TABLE customer_devices ENABLE ROW LEVEL SECURITY")
        op.execute("ALTER TABLE customer_devices FORCE ROW LEVEL SECURITY")
        op.execute("""
            CREATE POLICY customer_scope ON customer_devices
            USING (user_id = current_setting('relay.customer', true))
            WITH CHECK (user_id = current_setting('relay.customer', true))
        """)


def downgrade():
    op.drop_table("customer_devices")

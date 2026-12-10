import sqlalchemy as sa
from alembic import op

revision = "0006_release_safeguards"
down_revision = "0005_platform_expansion"


def upgrade():
    op.create_table(
        "blob_cleanup",
        sa.Column("id", sa.String(32), primary_key=True),
        sa.Column("tenant_id", sa.String(32), sa.ForeignKey("businesses.id", ondelete="CASCADE"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("storage_key", sa.String(255), nullable=False),
        sa.Column("retry_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("tenant_id", "id"),
    )
    op.create_index("ix_blob_cleanup_tenant_id", "blob_cleanup", ["tenant_id"])
    if op.get_bind().dialect.name != "postgresql":
        return
    op.alter_column("businesses", "visibility", server_default="private")
    op.execute("ALTER TABLE blob_cleanup ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE blob_cleanup FORCE ROW LEVEL SECURITY")
    op.execute("""
        CREATE POLICY tenant_scope ON blob_cleanup
        USING (tenant_id = current_setting('relay.tenant', true))
        WITH CHECK (tenant_id = current_setting('relay.tenant', true))
    """)
    op.execute("""
        CREATE POLICY invitation_token_lookup ON business_invitations FOR SELECT
        USING (
            code_digest = NULLIF(current_setting('relay.invitation_digest', true), '')
            AND NOT revoked AND expires_at > now()
        )
    """)


def downgrade():
    if op.get_bind().dialect.name == "postgresql":
        op.execute("DROP POLICY invitation_token_lookup ON business_invitations")
    op.drop_table("blob_cleanup")

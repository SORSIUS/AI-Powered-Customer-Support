import sqlalchemy as sa
from alembic import op

revision = "0005_platform_expansion"
down_revision = "0004_google_identity"

NEW_TENANT_TABLES = ("business_invitations", "call_requests", "customer_notes", "audit_logs")


def upgrade():
    op.add_column("users", sa.Column("platform_role", sa.String(20), nullable=False, server_default="user"))
    op.add_column("users", sa.Column("phone", sa.String(40), nullable=False, server_default=""))
    op.add_column("users", sa.Column("avatar_url", sa.Text(), nullable=False, server_default=""))
    op.add_column("users", sa.Column("bio", sa.Text(), nullable=False, server_default=""))
    op.add_column("users", sa.Column("default_mode", sa.String(16), nullable=False, server_default="customer"))
    op.add_column("users", sa.Column("email_verified", sa.Boolean(), nullable=False, server_default=sa.false()))

    op.create_table(
        "customer_preferences",
        sa.Column("user_id", sa.String(32), nullable=False),
        sa.Column("email_notifications", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("push_notifications", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("preferred_contact_method", sa.String(20), nullable=False, server_default="chat"),
        sa.Column("id", sa.String(32), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id"),
    )

    op.add_column("businesses", sa.Column("category", sa.String(64), nullable=False, server_default="General"))
    op.add_column("businesses", sa.Column("email", sa.String(320), nullable=False, server_default=""))
    op.add_column("businesses", sa.Column("phone", sa.String(40), nullable=False, server_default=""))
    op.add_column("businesses", sa.Column("website_url", sa.Text(), nullable=False, server_default=""))
    op.add_column("businesses", sa.Column("visibility", sa.String(16), nullable=False, server_default="private"))
    op.add_column("businesses", sa.Column("verified", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("businesses", sa.Column("support_hours", sa.String(120), nullable=False, server_default=""))
    op.add_column(
        "businesses",
        sa.Column("channels", sa.JSON(), nullable=False, server_default='{"chat": true, "tickets": true, "calls": true, "ai": true}'),
    )
    op.create_index("ix_businesses_visibility", "businesses", ["visibility"])

    op.create_table(
        "business_invitations",
        sa.Column("email", sa.String(320), nullable=False, server_default=""),
        sa.Column("role", sa.String(12), nullable=False, server_default="agent"),
        sa.Column("code_digest", sa.String(64), nullable=False),
        sa.Column("code_hint", sa.String(24), nullable=False, server_default=""),
        sa.Column("created_by", sa.String(32), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("accepted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("accepted_by", sa.String(32), nullable=True),
        sa.Column("revoked", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("tenant_id", sa.String(32), nullable=False),
        sa.Column("id", sa.String(32), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["created_by"], ["users.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["accepted_by"], ["users.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["tenant_id"], ["businesses.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("code_digest"),
        sa.UniqueConstraint("tenant_id", "id"),
    )
    op.create_index("ix_business_invitations_expires_at", "business_invitations", ["expires_at"])
    op.create_index("ix_business_invitations_tenant_id", "business_invitations", ["tenant_id"])

    op.add_column("documents", sa.Column("storage_provider", sa.String(16), nullable=False, server_default="database"))
    op.add_column("documents", sa.Column("storage_key", sa.String(255), nullable=False, server_default=""))
    op.add_column("documents", sa.Column("mime_type", sa.String(120), nullable=False, server_default="application/octet-stream"))
    op.add_column("documents", sa.Column("file_size", sa.Integer(), nullable=False, server_default="0"))
    op.add_column("documents", sa.Column("checksum", sa.String(64), nullable=False, server_default=""))
    op.add_column("documents", sa.Column("embedding_model", sa.String(120), nullable=False, server_default=""))
    op.add_column("documents", sa.Column("embedding_dim", sa.Integer(), nullable=True))

    op.add_column("chunks", sa.Column("embedding", sa.JSON(), nullable=True))
    op.add_column("chunks", sa.Column("embedding_model", sa.String(120), nullable=False, server_default=""))

    op.add_column("conversations", sa.Column("customer_user_id", sa.String(32), nullable=True))
    op.add_column("conversations", sa.Column("channel", sa.String(20), nullable=False, server_default="chat"))
    op.add_column("conversations", sa.Column("subject", sa.String(160), nullable=False, server_default=""))
    op.create_index("ix_conversations_customer_user_id", "conversations", ["customer_user_id"])

    op.add_column("messages", sa.Column("sender_user_id", sa.String(32), nullable=True))
    op.add_column("messages", sa.Column("storage_provider", sa.String(16), nullable=False, server_default="database"))
    op.add_column("messages", sa.Column("storage_key", sa.String(255), nullable=False, server_default=""))
    op.add_column("messages", sa.Column("mime_type", sa.String(120), nullable=False, server_default="application/octet-stream"))
    op.add_column("messages", sa.Column("file_size", sa.Integer(), nullable=False, server_default="0"))
    op.add_column("messages", sa.Column("checksum", sa.String(64), nullable=False, server_default=""))

    op.add_column("tickets", sa.Column("customer_user_id", sa.String(32), nullable=True))
    op.add_column("tickets", sa.Column("satisfaction_rating", sa.Integer(), nullable=True))
    op.add_column("tickets", sa.Column("satisfaction_comment", sa.Text(), nullable=False, server_default=""))
    op.create_index("ix_tickets_customer_user_id", "tickets", ["customer_user_id"])

    op.add_column("notifications", sa.Column("audience", sa.String(16), nullable=False, server_default="staff"))
    op.add_column("notifications", sa.Column("link", sa.String(255), nullable=False, server_default=""))

    op.create_table(
        "call_requests",
        sa.Column("customer_user_id", sa.String(32), nullable=True),
        sa.Column("customer_name", sa.String(120), nullable=False),
        sa.Column("customer_email", sa.String(320), nullable=False, server_default=""),
        sa.Column("customer_phone", sa.String(40), nullable=False, server_default=""),
        sa.Column("conversation_id", sa.String(32), nullable=True),
        sa.Column("ticket_id", sa.String(32), nullable=True),
        sa.Column("topic", sa.String(160), nullable=False),
        sa.Column("notes", sa.Text(), nullable=False, server_default=""),
        sa.Column("preferred_time", sa.String(120), nullable=False, server_default=""),
        sa.Column("scheduled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("meeting_url", sa.Text(), nullable=False, server_default=""),
        sa.Column("status", sa.String(20), nullable=False, server_default="requested"),
        sa.Column("assigned_agent_id", sa.String(32), nullable=True),
        sa.Column("resolution_notes", sa.Text(), nullable=False, server_default=""),
        sa.Column("tenant_id", sa.String(32), nullable=False),
        sa.Column("id", sa.String(32), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["customer_user_id"], ["users.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["assigned_agent_id"], ["users.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["tenant_id", "conversation_id"], ["conversations.tenant_id", "conversations.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["tenant_id", "ticket_id"], ["tickets.tenant_id", "tickets.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["tenant_id"], ["businesses.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("tenant_id", "id"),
    )
    op.create_index("ix_call_requests_customer_user_id", "call_requests", ["customer_user_id"])
    op.create_index("ix_call_requests_conversation_id", "call_requests", ["conversation_id"])
    op.create_index("ix_call_requests_ticket_id", "call_requests", ["ticket_id"])
    op.create_index("ix_call_requests_status", "call_requests", ["status"])
    op.create_index("ix_call_requests_tenant_id", "call_requests", ["tenant_id"])

    op.create_table(
        "customer_notes",
        sa.Column("customer_key", sa.String(64), nullable=False),
        sa.Column("author_id", sa.String(32), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("tenant_id", sa.String(32), nullable=False),
        sa.Column("id", sa.String(32), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["author_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["tenant_id"], ["businesses.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("tenant_id", "id"),
    )
    op.create_index("ix_customer_notes_customer_key", "customer_notes", ["customer_key"])
    op.create_index("ix_customer_notes_tenant_id", "customer_notes", ["tenant_id"])

    op.create_table(
        "audit_logs",
        sa.Column("actor_id", sa.String(32), nullable=True),
        sa.Column("action", sa.String(64), nullable=False),
        sa.Column("target_type", sa.String(40), nullable=False),
        sa.Column("target_id", sa.String(64), nullable=False, server_default=""),
        sa.Column("summary", sa.Text(), nullable=False, server_default=""),
        sa.Column("tenant_id", sa.String(32), nullable=False),
        sa.Column("id", sa.String(32), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["actor_id"], ["users.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["tenant_id"], ["businesses.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("tenant_id", "id"),
    )
    op.create_index("ix_audit_logs_tenant_id", "audit_logs", ["tenant_id"])

    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        op.create_foreign_key(
            "fk_conversations_customer_user", "conversations", "users", ["customer_user_id"], ["id"], ondelete="SET NULL"
        )
        op.create_foreign_key(
            "fk_messages_sender_user", "messages", "users", ["sender_user_id"], ["id"], ondelete="SET NULL"
        )
        op.create_foreign_key(
            "fk_tickets_customer_user", "tickets", "users", ["customer_user_id"], ["id"], ondelete="SET NULL"
        )

        for table in NEW_TENANT_TABLES:
            op.execute(f'ALTER TABLE "{table}" ENABLE ROW LEVEL SECURITY')
            op.execute(f'ALTER TABLE "{table}" FORCE ROW LEVEL SECURITY')
            op.execute(
                f'''
                CREATE POLICY tenant_scope ON "{table}"
                USING (tenant_id = current_setting('relay.tenant', true))
                WITH CHECK (tenant_id = current_setting('relay.tenant', true))
                '''
            )

        for table in ("conversations", "tickets", "call_requests"):
            op.execute(
                f'''
                CREATE POLICY customer_scope ON "{table}"
                USING (
                    current_setting('relay.customer', true) <> ''
                    AND customer_user_id = current_setting('relay.customer', true)
                )
                WITH CHECK (
                    current_setting('relay.customer', true) <> ''
                    AND customer_user_id = current_setting('relay.customer', true)
                )
                '''
            )

        op.execute(
            """
            CREATE POLICY customer_scope ON messages
            USING (
                current_setting('relay.customer', true) <> ''
                AND EXISTS (
                    SELECT 1 FROM conversations c
                    WHERE c.id = messages.conversation_id
                      AND c.tenant_id = messages.tenant_id
                      AND c.customer_user_id = current_setting('relay.customer', true)
                )
            )
            WITH CHECK (
                current_setting('relay.customer', true) <> ''
                AND EXISTS (
                    SELECT 1 FROM conversations c
                    WHERE c.id = messages.conversation_id
                      AND c.tenant_id = messages.tenant_id
                      AND c.customer_user_id = current_setting('relay.customer', true)
                )
            )
            """
        )

        op.execute(
            """
            CREATE POLICY customer_scope ON activities
            USING (
                current_setting('relay.customer', true) <> ''
                AND kind <> 'note'
                AND EXISTS (
                    SELECT 1 FROM tickets t
                    WHERE t.id = activities.ticket_id
                      AND t.tenant_id = activities.tenant_id
                      AND t.customer_user_id = current_setting('relay.customer', true)
                )
            )
            WITH CHECK (
                current_setting('relay.customer', true) <> ''
                AND kind <> 'note'
                AND EXISTS (
                    SELECT 1 FROM tickets t
                    WHERE t.id = activities.ticket_id
                      AND t.tenant_id = activities.tenant_id
                      AND t.customer_user_id = current_setting('relay.customer', true)
                )
            )
            """
        )

        op.execute(
            """
            CREATE POLICY customer_scope ON notifications
            USING (
                current_setting('relay.customer', true) <> ''
                AND audience = 'customer'
                AND user_id = current_setting('relay.customer', true)
            )
            WITH CHECK (
                current_setting('relay.customer', true) <> ''
                AND audience = 'customer'
                AND user_id = current_setting('relay.customer', true)
            )
            """
        )

        for table in ("call_requests", "business_invitations"):
            op.execute(
                f'CREATE TRIGGER relay_change AFTER INSERT OR UPDATE OR DELETE ON "{table}" '
                "FOR EACH ROW EXECUTE FUNCTION relay_notify_change()"
            )

        op.execute(
            """
            CREATE FUNCTION relay_notify_customer() RETURNS trigger AS $$
            DECLARE cust_id text;
            BEGIN
                IF TG_TABLE_NAME = 'notifications' THEN
                    IF (CASE WHEN TG_OP = 'DELETE' THEN OLD.audience ELSE NEW.audience END) = 'customer' THEN
                        cust_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.user_id ELSE NEW.user_id END;
                    END IF;
                ELSE
                    cust_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.customer_user_id ELSE NEW.customer_user_id END;
                END IF;
                IF cust_id IS NOT NULL AND cust_id <> '' THEN
                    PERFORM pg_notify('relay_customer', cust_id);
                END IF;
                RETURN NULL;
            END;
            $$ LANGUAGE plpgsql
            """
        )
        for table in ("tickets", "conversations", "call_requests", "notifications"):
            op.execute(
                f'CREATE TRIGGER relay_customer AFTER INSERT OR UPDATE OR DELETE ON "{table}" '
                "FOR EACH ROW EXECUTE FUNCTION relay_notify_customer()"
            )


def downgrade():
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        op.execute("DROP FUNCTION IF EXISTS relay_notify_customer() CASCADE")
        for table in ("conversations", "tickets", "call_requests", "messages", "activities", "notifications"):
            op.execute(f'DROP POLICY IF EXISTS customer_scope ON "{table}"')
        op.drop_constraint("fk_tickets_customer_user", "tickets", type_="foreignkey")
        op.drop_constraint("fk_messages_sender_user", "messages", type_="foreignkey")
        op.drop_constraint("fk_conversations_customer_user", "conversations", type_="foreignkey")

    op.drop_index("ix_audit_logs_tenant_id", table_name="audit_logs")
    op.drop_table("audit_logs")
    op.drop_index("ix_customer_notes_tenant_id", table_name="customer_notes")
    op.drop_index("ix_customer_notes_customer_key", table_name="customer_notes")
    op.drop_table("customer_notes")
    op.drop_index("ix_call_requests_tenant_id", table_name="call_requests")
    op.drop_index("ix_call_requests_status", table_name="call_requests")
    op.drop_index("ix_call_requests_ticket_id", table_name="call_requests")
    op.drop_index("ix_call_requests_conversation_id", table_name="call_requests")
    op.drop_index("ix_call_requests_customer_user_id", table_name="call_requests")
    op.drop_table("call_requests")

    op.drop_column("notifications", "link")
    op.drop_column("notifications", "audience")
    op.drop_index("ix_tickets_customer_user_id", table_name="tickets")
    op.drop_column("tickets", "satisfaction_comment")
    op.drop_column("tickets", "satisfaction_rating")
    op.drop_column("tickets", "customer_user_id")
    op.drop_column("messages", "checksum")
    op.drop_column("messages", "file_size")
    op.drop_column("messages", "mime_type")
    op.drop_column("messages", "storage_key")
    op.drop_column("messages", "storage_provider")
    op.drop_column("messages", "sender_user_id")
    op.drop_index("ix_conversations_customer_user_id", table_name="conversations")
    op.drop_column("conversations", "subject")
    op.drop_column("conversations", "channel")
    op.drop_column("conversations", "customer_user_id")
    op.drop_column("chunks", "embedding_model")
    op.drop_column("chunks", "embedding")
    op.drop_column("documents", "embedding_dim")
    op.drop_column("documents", "embedding_model")
    op.drop_column("documents", "checksum")
    op.drop_column("documents", "file_size")
    op.drop_column("documents", "mime_type")
    op.drop_column("documents", "storage_key")
    op.drop_column("documents", "storage_provider")

    op.drop_index("ix_business_invitations_tenant_id", table_name="business_invitations")
    op.drop_index("ix_business_invitations_expires_at", table_name="business_invitations")
    op.drop_table("business_invitations")
    op.drop_index("ix_businesses_visibility", table_name="businesses")
    op.drop_column("businesses", "channels")
    op.drop_column("businesses", "support_hours")
    op.drop_column("businesses", "verified")
    op.drop_column("businesses", "visibility")
    op.drop_column("businesses", "website_url")
    op.drop_column("businesses", "phone")
    op.drop_column("businesses", "email")
    op.drop_column("businesses", "category")
    op.drop_table("customer_preferences")
    op.drop_column("users", "email_verified")
    op.drop_column("users", "default_mode")
    op.drop_column("users", "bio")
    op.drop_column("users", "avatar_url")
    op.drop_column("users", "phone")
    op.drop_column("users", "platform_role")

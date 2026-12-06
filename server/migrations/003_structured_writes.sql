ALTER TABLE tasks ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS structured_write_receipts (
    tenant_id text NOT NULL,
    actor_id text NOT NULL,
    idempotency_key uuid NOT NULL,
    request_signature text NOT NULL,
    response jsonb NOT NULL,
    PRIMARY KEY (tenant_id, actor_id, idempotency_key)
);

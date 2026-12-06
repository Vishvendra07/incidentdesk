CREATE TABLE IF NOT EXISTS users (
    id text PRIMARY KEY,
    name text NOT NULL,
    email text UNIQUE NOT NULL,
    tenant_id text NOT NULL,
    role text NOT NULL
);

CREATE TABLE IF NOT EXISTS incidents (
    id text PRIMARY KEY,
    tenant_id text NOT NULL,
    title text NOT NULL,
    severity text NOT NULL,
    status text NOT NULL,
    service text NOT NULL,
    owner text NOT NULL,
    opened_at timestamptz NOT NULL DEFAULT now(),
    revision integer NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS tasks (
    id text PRIMARY KEY,
    incident_id text REFERENCES incidents(id),
    label text NOT NULL,
    done boolean NOT NULL DEFAULT false,
    assignee text
);

CREATE TABLE IF NOT EXISTS audit (
    id bigserial PRIMARY KEY,
    tenant_id text NOT NULL,
    actor text NOT NULL,
    incident_id text NOT NULL,
    event text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS docs (
    name text PRIMARY KEY,
    body bytea NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

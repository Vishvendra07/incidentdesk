import { readFile } from "node:fs/promises";
import pg, { type PoolClient } from "pg";

const { Pool } = pg;
export const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ??
    "postgres://incident:incident@localhost:5433/incidentdesk",
});

const migrations = [
  "001_initial.sql",
  "002_document_seed_state.sql",
  "003_structured_writes.sql",
] as const;

async function migrate(client: PoolClient) {
  await client.query("SELECT pg_advisory_xact_lock(7200648003::bigint)");
  await client.query(`
    CREATE TABLE IF NOT EXISTS incidentdesk_schema_migrations (
      version text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  const { rows } = await client.query<{ version: string }>(
    "SELECT version FROM incidentdesk_schema_migrations",
  );
  const applied = new Set(rows.map(({ version }) => version));
  for (const version of migrations) {
    if (applied.has(version)) continue;
    const sql = await readFile(new URL(`./migrations/${version}`, import.meta.url), "utf8");
    await client.query(sql);
    await client.query(
      "INSERT INTO incidentdesk_schema_migrations (version) VALUES ($1)",
      [version],
    );
  }
}

async function seed(client: PoolClient) {
  await client.query(`
    INSERT INTO users (id, name, email, tenant_id, role) VALUES
      ('u-avery', 'Avery Kim', 'avery@platform.test', 'platform', 'commander'),
      ('u-jordan', 'Jordan Reed', 'jordan@platform.test', 'platform', 'responder'),
      ('u-taylor', 'Taylor Singh', 'taylor@platform.test', 'platform', 'responder'),
      ('u-casey', 'Casey Park', 'casey@platform.test', 'platform', 'observer'),
      ('u-sam', 'Sam Rivera', 'sam@commerce.test', 'commerce', 'commander')
    ON CONFLICT DO NOTHING
  `);
  await client.query(`
    INSERT INTO incidents (id, tenant_id, title, severity, status, service, owner, opened_at) VALUES
      ('INC-4827', 'platform', 'Checkout latency elevated', 'SEV-1', 'Investigating',
       'Checkout', 'Avery Kim', now() - interval '26 minutes'),
      ('INC-4819', 'platform', 'Queue depth rising in order workers', 'SEV-2', 'Mitigating',
       'Order workers', 'Jordan Reed', now() - interval '2 hours'),
      ('INC-4730', 'commerce', 'Webhook delivery delay', 'SEV-2', 'Monitoring',
       'Partner API', 'Sam Rivera', now() - interval '3 hours')
    ON CONFLICT DO NOTHING
  `);
  await client.query(`
    INSERT INTO tasks (id, incident_id, label, done, assignee) VALUES
      ('t1', 'INC-4827', 'Check DB load and slow query log', false, 'Avery Kim'),
      ('t2', 'INC-4827', 'Review recent changes to checkout-api', false, 'Jordan Reed'),
      ('t3', 'INC-4827', 'Consider scaling checkout-api if DB is healthy', false, 'Taylor Singh'),
      ('t4', 'INC-4827', 'Update stakeholders with findings', false, null),
      ('t5', 'INC-4819', 'Scale queue consumers', true, 'Jordan Reed')
    ON CONFLICT DO NOTHING
  `);
}

export async function init() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await migrate(client);
    await seed(client);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

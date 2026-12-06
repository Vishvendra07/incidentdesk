import { pool } from "./db";

type Actor = { id: string; tenant_id: string; name: string };
type Value =
  | { kind: "incident"; value: string }
  | { kind: "task"; value: boolean };
type Mutation = Value & {
  id: string;
  actor: Actor;
  key: string;
  expectedRevision: number;
};
type Result =
  | { status: 200; body: Record<string, unknown> }
  | { status: 404 | 409; body: { error: string; currentRevision?: number } };

const sql = {
  incident: {
    select: "SELECT id AS incident_id, revision FROM incidents WHERE id=$1 AND tenant_id=$2 FOR UPDATE",
    update: "UPDATE incidents SET status=$1, revision=revision+1 WHERE id=$2 RETURNING *",
  },
  task: {
    select: `SELECT t.incident_id, t.revision
             FROM tasks t JOIN incidents i ON i.id=t.incident_id
             WHERE t.id=$1 AND i.tenant_id=$2 FOR UPDATE OF t`,
    update: "UPDATE tasks SET done=$1, revision=revision+1 WHERE id=$2 RETURNING *",
  },
} as const;

export function validateWrite(key: unknown, revision: unknown): { key: string; expectedRevision: number } | null {
  if (typeof key !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(key)) return null;
  if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 1 || revision > 2147483646) return null;
  return { key: key.toLowerCase(), expectedRevision: revision };
}

export async function applyStructuredWrite(mutation: Mutation): Promise<Result> {
  const { actor, kind, id, value, key, expectedRevision } = mutation;
  const signature = JSON.stringify([kind, id, expectedRevision, value]);
  const receiptScope = [actor.tenant_id, actor.id, key];
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [JSON.stringify(receiptScope)]);
    const prior = await client.query<{ request_signature: string; response: Record<string, unknown> }>(
      `SELECT request_signature, response FROM structured_write_receipts
       WHERE tenant_id=$1 AND actor_id=$2 AND idempotency_key=$3`,
      receiptScope,
    );
    if (prior.rows[0]) {
      await client.query("COMMIT");
      return prior.rows[0].request_signature === signature
        ? { status: 200, body: prior.rows[0].response }
        : { status: 409, body: { error: "Idempotency key already used for another change" } };
    }

    const target = await client.query<{ incident_id: string; revision: number }>(sql[kind].select, [id, actor.tenant_id]);
    if (!target.rows[0]) {
      await client.query("COMMIT");
      return { status: 404, body: { error: kind === "task" ? "Task not found" : "Incident not found" } };
    }
    const current = target.rows[0];
    if (current.revision !== expectedRevision) {
      await client.query("COMMIT");
      return { status: 409, body: { error: "Record changed since it was loaded", currentRevision: current.revision } };
    }

    const updated = await client.query<Record<string, unknown>>(sql[kind].update, [value, id]);
    const body = updated.rows[0];
    const event = kind === "incident" ? `incident.status:${value}` : value ? "task.completed" : "task.reopened";
    await client.query(
      "INSERT INTO audit(tenant_id, actor, incident_id, event) VALUES($1, $2, $3, $4)",
      [actor.tenant_id, actor.name, current.incident_id, event],
    );
    await client.query(
      `INSERT INTO structured_write_receipts(tenant_id, actor_id, idempotency_key, request_signature, response)
       VALUES($1, $2, $3, $4, $5)`,
      [...receiptScope, signature, JSON.stringify(body)],
    );
    await client.query("COMMIT");
    return { status: 200, body };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

import Fastify from "fastify";
import { applyStructuredWrite, validateWrite } from "./structured-writes";
import cookie from "@fastify/cookie";
import jwt from "@fastify/jwt";
import cors from "@fastify/cors";
import { Hocuspocus } from "@hocuspocus/server";
import * as Y from "yjs";
import { pool, init } from "./db";
const app = Fastify({ logger: true });
const secret = process.env.JWT_SECRET ?? "local-demo-secret-change-me";
const requireWrite = async (req: any, reply: any) => {
  if (!["commander", "responder"].includes(req.user?.role))
    return reply.code(403).send({ error: "Read-only role" });
};
async function persistYUpdate(name: string, update: Uint8Array) {
  const client = await pool.connect();
  const merged = new Y.Doc();
  try {
    await client.query("begin");
    await client.query(
      "insert into docs(name,body) values($1,$2) on conflict(name) do nothing",
      [name, Buffer.from(Y.encodeStateAsUpdate(merged))],
    );
    const locked = await client.query(
      "select body from docs where name=$1 for update",
      [name],
    );
    Y.applyUpdate(merged, new Uint8Array(locked.rows[0].body));
    Y.applyUpdate(merged, update);
    const encoded = Buffer.from(Y.encodeStateAsUpdate(merged));
    await client.query(
      "update docs set body=$2,updated_at=now() where name=$1",
      [name, encoded],
    );
    await client.query("commit");
    return encoded.byteLength;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
    merged.destroy();
  }
}
await app.register(cookie);
await app.register(jwt, {
  secret,
  cookie: { cookieName: "incident_session", signed: false },
});
await app.register(cors, {
  origin: "http://localhost:3000",
  credentials: true,
});
app.decorate("auth", async (req: any, reply: any) => {
  try {
    await req.jwtVerify();
  } catch {
    reply.code(401).send({ error: "Sign in required" });
  }
});
app.post("/auth/demo", async (req: any, reply) => {
  const { email } = req.body as { email: string };
  const q = await pool.query(
    "select id,name,email,tenant_id,role from users where email=$1",
    [email],
  );
  if (!q.rowCount)
    return reply.code(401).send({ error: "Unknown demo account" });
  const u = q.rows[0];
  const token = app.jwt.sign(u);
  reply.setCookie("incident_session", token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: false,
    maxAge: 60 * 60 * 8,
  });
  return { user: u, token };
});
app.get("/auth/me", { preHandler: (app as any).auth }, async (req: any) => ({
  user: req.user,
}));
app.post("/auth/logout", async (_, reply) => {
  reply.clearCookie("incident_session", { path: "/" });
  return { ok: true };
});
app.get("/incidents", { preHandler: (app as any).auth }, async (req: any) => {
  const q = await pool.query(
    "select * from incidents where tenant_id=$1 order by opened_at desc",
    [req.user.tenant_id],
  );
  return q.rows;
});
app.get(
  "/incidents/:id",
  { preHandler: (app as any).auth },
  async (req: any, reply) => {
    const q = await pool.query(
      "select * from incidents where id=$1 and tenant_id=$2",
      [req.params.id, req.user.tenant_id],
    );
    if (!q.rowCount)
      return reply.code(404).send({ error: "Incident not found" });
    const t = await pool.query(
      "select * from tasks where incident_id=$1 order by id",
      [req.params.id],
    );
    return { ...q.rows[0], tasks: t.rows };
  },
);
app.post(
  "/docs/save",
  { preHandler: (app as any).auth },
  async (req: any, reply) => {
    const { name, update } = req.body as { name: string; update: string };
    const match = /^([a-z0-9_-]+):(INC-\d+)$/.exec(name ?? "");
    if (
      !match ||
      match[1] !== req.user.tenant_id ||
      !["commander", "responder"].includes(req.user.role) ||
      !update ||
      update.length > 8_000_000
    )
      return reply.code(400).send({ error: "Invalid document update" });
    const incident = await pool.query(
      "select 1 from incidents where id=$1 and tenant_id=$2",
      [match[2], req.user.tenant_id],
    );
    if (!incident.rowCount)
      return reply.code(404).send({ error: "Incident not found" });
    const bytes = Buffer.from(update, "base64");
    const size = await persistYUpdate(name, new Uint8Array(bytes));
    return {
      saved: true,
      bytes: size,
      acknowledgedAt: new Date().toISOString(),
    };
  },
);
app.patch(
  "/incidents/:id",
  { preHandler: [(app as any).auth, requireWrite] },
  async (req: any, reply) => {
    const { status, expectedRevision } = (req.body ?? {}) as {
      status?: string;
      expectedRevision?: unknown;
    };
    if (!status || !["Investigating", "Mitigating", "Monitoring", "Resolved"].includes(status)) {
      return reply.code(400).send({ error: "Invalid status" });
    }
    const identity = validateWrite(req.headers["idempotency-key"], expectedRevision);
    if (!identity) {
      return reply.code(400).send({ error: "Expected a UUID Idempotency-Key and a record revision" });
    }
    const result = await applyStructuredWrite({
      ...identity, kind: "incident", actor: req.user, id: req.params.id, value: status,
    });
    return reply.code(result.status).send(result.body);
  },
);
app.patch(
  "/tasks/:id",
  { preHandler: [(app as any).auth, requireWrite] },
  async (req: any, reply) => {
    const { done, expectedRevision } = (req.body ?? {}) as {
      done?: boolean;
      expectedRevision?: unknown;
    };
    if (typeof done !== "boolean") {
      return reply.code(400).send({ error: "Expected a boolean done value" });
    }
    const identity = validateWrite(req.headers["idempotency-key"], expectedRevision);
    if (!identity) {
      return reply.code(400).send({ error: "Expected a UUID Idempotency-Key and a record revision" });
    }
    const result = await applyStructuredWrite({
      ...identity, kind: "task", actor: req.user, id: req.params.id, value: done,
    });
    return reply.code(result.status).send(result.body);
  },
);
app.get("/logs", { preHandler: (app as any).auth }, async (req: any) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const total = 100000;
  return {
    total,
    items: Array.from({ length: limit }, (_, i) => {
      const n = offset + i;
      return {
        id: n + 1,
        time: new Date(Date.now() - n * 7000).toISOString(),
        level: n % 29 === 0 ? "ERROR" : n % 9 === 0 ? "WARN" : "INFO",
        service: ["checkout-api", "order-worker", "payments-gateway"][n % 3],
        message:
          n % 29 === 0
            ? "upstream request exceeded 2500ms"
            : n % 9 === 0
              ? "connection pool utilization above 80%"
              : "request completed",
        trace: `tr-${(n * 9787).toString(16).padStart(8, "0")}`,
      };
    }),
  };
});
app.get("/events", { preHandler: (app as any).auth }, async (req: any) => {
  const q = await pool.query(
    "select event,actor,created_at,incident_id from audit where tenant_id=$1 order by created_at desc limit 50",
    [req.user.tenant_id],
  );
  return q.rows;
});
const collab = new Hocuspocus({
  port: Number(process.env.COLLAB_PORT ?? 1234),
  async onAuthenticate({ token, documentName }) {
    if (!token) throw new Error("Missing session token");
    let claims: any;
    try {
      claims = app.jwt.verify(token);
    } catch {
      throw new Error("Invalid collaboration token");
    }
    const match = /^([a-z0-9_-]+):(INC-\d+)$/.exec(documentName);
    if (
      !match ||
      match[1] !== claims?.tenant_id ||
      !["commander", "responder"].includes(claims?.role)
    )
      throw new Error("Tenant access denied");
    const permitted = await pool.query(
      "select 1 from incidents where id=$1 and tenant_id=$2",
      [match[2], claims.tenant_id],
    );
    if (!permitted.rowCount) throw new Error("Incident access denied");
  },
  async onLoadDocument({ document, documentName }) {
    const { rows } = await pool.query(
      "select body,seeded from docs where name=$1",
      [documentName],
    );
    if (rows[0]) Y.applyUpdate(document, new Uint8Array(rows[0].body));
    if (!rows[0]?.seeded) {
      seedInvestigation(document);
      await persistYUpdate(documentName, Y.encodeStateAsUpdate(document));
      await pool.query("update docs set seeded=true where name=$1", [
        documentName,
      ]);
    }
  },
  async onStoreDocument({ document, documentName }) {
    await persistYUpdate(documentName, Y.encodeStateAsUpdate(document));
  },
});
function seedInvestigation(doc: Y.Doc) {
  const fragment = doc.getXmlFragment("default");
  if (fragment.length) return;
  const block = (
    name: string,
    text: string,
    attrs?: Record<string, string | number>,
  ) => {
    const node = new Y.XmlElement(name);
    for (const [key, value] of Object.entries(attrs ?? {}))
      node.setAttribute(key, value as string);
    const value = new Y.XmlText();
    value.insert(0, text);
    node.insert(0, [value]);
    return node;
  };
  fragment.insert(0, [
    block("heading", "Investigation", { level: 2 }),
    block(
      "paragraph",
      "Checkout p95 latency increased from ~420 ms to ~3,200 ms starting at 10:18 AM. Error rate remains normal. Currently investigating potential database and downstream dependency issues.",
    ),
    block("heading", "Findings", { level: 3 }),
    block(
      "paragraph",
      "Latency is isolated to checkout-api; error rate remains stable at 0.1%; DB query duration increased.",
    ),
    block("heading", "Next steps", { level: 3 }),
    block(
      "paragraph",
      "Check DB load and slow query log. Review recent checkout-api changes.",
    ),
  ]);
}
await init();
await collab.listen();
await app.listen({
  port: Number(process.env.API_PORT ?? 4000),
  host: "0.0.0.0",
});
console.log(
  `Hocuspocus collaboration server listening on ${collab.webSocketURL}`,
);

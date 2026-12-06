"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCursor from "@tiptap/extension-collaboration-cursor";
import { HocuspocusProvider } from "@hocuspocus/provider";
import * as Y from "yjs";
import { IndexeddbPersistence } from "y-indexeddb";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  overlayPendingWrites,
  useStructuredWrites,
} from "./structured-writes";
type User = {
  id: string;
  name: string;
  email: string;
  tenant_id: string;
  role: string;
};
type Inc = {
  id: string;
  title: string;
  severity: string;
  status: string;
  revision?: number;
  service: string;
  owner: string;
  tasks?: {
    id: string;
    label: string;
    done: boolean;
    assignee: string;
    revision?: number;
  }[];
};
const API = "http://localhost:4000";
function encodeBase64(bytes: Uint8Array) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
}
function Icon({ name }: { name: string }) {
  const paths: Record<string, string> = {
    home: "M3 10 12 3l9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z",
    bolt: "m13 2-9 12h7l-1 8 10-13h-7z",
    book: "M4 4h12a4 4 0 0 1 4 4v12H8a4 4 0 0 1-4-4z M8 4v16",
    layers: "m12 3 9 5-9 5-9-5z M3 12l9 5 9-5 M3 16l9 5 9-5",
    pulse: "M3 12h4l3-8 4 16 3-8h4",
    gear: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2m0-14-2 2M7 17l-2 2",
  };
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name] ?? paths.layers} />
    </svg>
  );
}
export default function Home() {
  const incidentRef = useRef<Inc | null>(null);
  const incidentHeadingRef = useRef<HTMLHeadingElement>(null);
  const focusIncidentHeading = useRef(false);
  const [user, setUser] = useState<User | null>(null),
    [token, setToken] = useState(""),
    [incidents, setIncidents] = useState<Inc[]>([]),
    [incident, setIncident] = useState<Inc | null>(null),
    [tab, setTab] = useState("Investigation"),
    [section, setSection] = useState("Incidents"),
    [logs, setLogs] = useState<any[]>([]),
    [query, setQuery] = useState(""),
    [online, setOnline] = useState(true),
    [saved, setSaved] = useState(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const storeIncident = useCallback((next: Inc | null) => {
    incidentRef.current = next;
    setIncident(next);
    if (next) {
      sessionStorage.setItem("incident-current", JSON.stringify(next));
      setIncidents((rows) =>
        rows.map((row) => (row.id === next.id ? { ...row, ...next } : row)),
      );
    }
  }, []);
  const applyCanonicalWrite = useCallback(
    (
      incidentId: string,
      row: Record<string, unknown>,
      kind: "incident-status" | "task-done" | "incident-row",
    ) => {
      // A delayed response for an incident the user has left must not switch
      // the visible workspace back to that incident.
      const current = incidentRef.current;
      if (!current || current.id !== incidentId) return;
      if (kind === "task-done") {
        if (!current || typeof row.id !== "string") return;
        const next: Inc = {
          ...current,
          tasks: (current.tasks ?? []).map((task) =>
            task.id === row.id ? { ...task, ...row } : task,
          ),
        };
        storeIncident(next);
        return;
      }
      const next = { ...(current ?? {}), ...row, id: incidentId } as Inc;
      storeIncident(next);
    },
    [storeIncident],
  );
  const structuredWrites = useStructuredWrites({
    user,
    token,
    apiBase: API,
    onCanonical: applyCanonicalWrite,
    onMessage: setMessage,
  });
  const saveIncident = useCallback(
    (next: Inc) => {
      storeIncident(next);
    },
    [storeIncident],
  );
  useEffect(() => {
    const t = sessionStorage.getItem("incident-token");
    if (t) {
      setToken(t);
      const cachedUser = sessionStorage.getItem("incident-user");
      const cachedIncident = sessionStorage.getItem("incident-current");
      if (cachedUser) setUser(JSON.parse(cachedUser));
      if (cachedIncident) storeIncident(JSON.parse(cachedIncident));
      fetch(API + "/auth/me", { credentials: "include" })
        .then((r) => r.json())
        .then((x) => {
          if (x.user) setUser(x.user);
        })
        .catch(() => {});
    }
  }, [storeIncident]);
  useEffect(() => {
    if (!user) return;
    fetch(API + "/incidents", { credentials: "include" })
      .then((r) => r.json())
      .then((rows: Inc[]) => {
        setIncidents(rows);
        if (rows[0]) {
          const scope = { tenantId: user.tenant_id, actorId: user.id };
          storeIncident(overlayPendingWrites(rows[0], scope) as Inc);
        }
      })
      .catch(() => setMessage("API unavailable — start the local stack"));
  }, [storeIncident, user]);
  useEffect(() => {
    if (!focusIncidentHeading.current || !user || !incident) return;
    focusIncidentHeading.current = false;
    requestAnimationFrame(() => incidentHeadingRef.current?.focus());
  }, [user, incident?.id]);
  useEffect(() => {
    if (!user || !incident) return;
    fetch(API + `/incidents/${incident.id}`, { credentials: "include" })
      .then((r) => r.json())
      .then((row: Inc) => {
        if (incidentRef.current?.id !== incident.id) return;
        const scope = { tenantId: user.tenant_id, actorId: user.id };
        storeIncident(overlayPendingWrites(row, scope) as Inc);
      })
      .catch(() => {});
    fetch(API + "/logs?offset=0&limit=200", { credentials: "include" })
      .then((r) => r.json())
      .then((x) => setLogs(x.items ?? []))
      .catch(() => {});
  }, [storeIncident, user, incident?.id]);
  useEffect(() => {
    const f = () => setOnline(navigator.onLine);
    window.addEventListener("online", f);
    window.addEventListener("offline", f);
    return () => {
      window.removeEventListener("online", f);
      window.removeEventListener("offline", f);
    };
  }, []);
  const login = async (email: string) => {
    setBusy(true);
    try {
      const r = await fetch(API + "/auth/demo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ email }),
      });
      const x = await r.json();
      if (!r.ok) throw Error(x.error);
      sessionStorage.setItem("incident-token", x.token);
      sessionStorage.setItem("incident-user", JSON.stringify(x.user));
      focusIncidentHeading.current = true;
      setToken(x.token);
      setUser(x.user);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Unable to sign in");
    } finally {
      setBusy(false);
    }
  };
  if (!user)
    return (
      <main className="login">
        <div className="login-card">
          <div className="brand-mark">ID</div>
          <h1>IncidentDesk</h1>
          <p>Choose a seeded team to open the incident room.</p>
          {[
            "Avery Kim",
            "Jordan Reed",
            "Taylor Singh",
            "Casey Park",
            "Sam Rivera",
          ].map((n, i) => (
            <button
              className="login-choice"
              key={n}
              onClick={() =>
                login(
                  [
                    "avery@platform.test",
                    "jordan@platform.test",
                    "taylor@platform.test",
                    "casey@platform.test",
                    "sam@commerce.test",
                  ][i],
                )
              }
              disabled={busy}
            >
              <span className={"avatar a" + i}>
                {n
                  .split(" ")
                  .map((w) => w[0])
                  .join("")}
              </span>
              <span>
                <b>{n}</b>
                <small>
                  {i === 4
                    ? "Commerce team"
                    : i === 3
                      ? "Platform team · observer"
                      : "Platform team"}{" "}
                  · demo access
                </small>
              </span>
              <span className="arrow">→</span>
            </button>
          ))}
          {message && <p role="alert">{message}</p>}
          <small>
            Local demo accounts · tenant scoped · no external services
          </small>
        </div>
      </main>
    );
  const current = incident ?? incidents[0];
  return (
    <main className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">ID</span>
          <b>IncidentDesk</b>
        </div>
        <nav aria-label="Main navigation">
          {[
            ["Overview", "home"],
            ["Incidents", "bolt"],
            ["Runbooks", "book"],
            ["Services", "layers"],
            ["Activity", "pulse"],
          ].map(([n, i]) => (
            <button
              key={n}
              className={"nav-item " + (section === n ? "active" : "")}
              onClick={() => setSection(n)}
            >
              <Icon name={i} />
              {n}
            </button>
          ))}
        </nav>
        <div className="team-label">TEAM</div>
        <button className="team">
          <Icon name="layers" />
          Platform <span>⌄</span>
        </button>
        {["Avery Kim", "Jordan Reed", "Taylor Singh"].map((n, i) => (
          <div className="person" key={n}>
            <span className={"avatar a" + i}>
              {n
                .split(" ")
                .map((w) => w[0])
                .join("")}
            </span>
            {n}
          </div>
        ))}
        <button
          className="invite"
          onClick={() =>
            setMessage("Invite links are disabled in the seeded demo.")
          }
        >
          ＋ Invite teammate
        </button>
        <button className="settings">
          <Icon name="gear" />
          Settings
        </button>
      </aside>
      <section className="workspace">
        <header className="topbar">
          <div className="crumb">
            Incidents <span>›</span> <b>{current?.id ?? "Workspace"}</b>
          </div>
          <div className="top-actions">
            <span className={"connection " + (online ? "" : "offline")}>
              {online ? (saved ? "● Live" : "● Connecting") : "○ Offline"}
            </span>
            {structuredWrites.writes.length > 0 && (
              <span className="connection" role="status" aria-live="polite">
                {structuredWrites.writes.length} change
                {structuredWrites.writes.length === 1 ? "" : "s"} waiting to sync or review
              </span>
            )}
            <button aria-label="Notifications" className="bell">
              ♧
            </button>
            <button
              className="profile"
              onClick={() => {
                sessionStorage.removeItem("incident-token");
                sessionStorage.removeItem("incident-user");
                sessionStorage.removeItem("incident-current");
                setUser(null);
              }}
              title="Sign out"
            >
              <span className="avatar a0">AK</span>
              <span>{user.name.split(" ")[0]}⌄</span>
            </button>
          </div>
        </header>
        {section === "Incidents" ? (
          <div className="incident-layout">
            <section className="main-col">
              <div className="incident-head">
                <div className="title-line">
                  <span className="severity">
                    {current?.severity ?? "SEV-1"}
                  </span>
                  <span className="inc-id">{current?.id ?? "INC-4827"}</span>
                </div>
                <h1 ref={incidentHeadingRef} tabIndex={-1}>
                  {current?.title ?? "Checkout latency elevated"}
                </h1>
                <p>
                  Checkout API p95 latency is significantly higher than normal,
                  impacting purchase completion.
                </p>
                <div className="metadata">
                  <label>
                    Status{" "}
                    <select
                      aria-label="Incident status"
                      value={current?.status ?? "Investigating"}
                      onChange={async (e) => {
                        const status = e.target.value;
                        if (
                          current &&
                          structuredWrites.queueIncidentStatus(current, status)
                        )
                          saveIncident({ ...current, status });
                      }}
                    >
                      <option>Investigating</option>
                      <option>Mitigating</option>
                      <option>Monitoring</option>
                      <option>Resolved</option>
                    </select>
                  </label>
                  <span>
                    Service: <b>{current?.service ?? "Checkout"}</b>
                  </span>
                  <span>
                    Opened: <b>Today, 10:24 AM</b>
                  </span>
                  <span>
                    Owner: <b>{current?.owner ?? "Avery Kim"}</b>
                  </span>
                </div>
              </div>
              <div
                className="tabs"
                role="tablist"
                aria-label="Incident workspace"
              >
                {["Investigation", "Events", "Tasks", "Logs"].map((t) => (
                  <button
                    role="tab"
                    aria-selected={tab === t}
                    className={tab === t ? "selected" : ""}
                    onClick={() => setTab(t)}
                    key={t}
                  >
                    {t}
                  </button>
                ))}
              </div>
              {tab === "Investigation" && (
                <Editor
                  incident={current}
                  token={token}
                  user={user}
                  onStatus={setSaved}
                />
              )}
              {tab === "Events" && (
                <div className="timeline">
                  {[
                    [
                      "10:24 AM",
                      "Incident opened",
                      "INC-4827 created (SEV-1) for elevated checkout latency.",
                    ],
                    [
                      "10:31 AM",
                      "Investigation started",
                      "Assigned to Platform. Investigating checkout-api and database metrics.",
                    ],
                    [
                      "10:42 AM",
                      "Initial findings",
                      "Latency increase isolated to checkout-api. Error rate normal.",
                    ],
                  ].map(([time, title, desc], i) => (
                    <div className="event" key={title}>
                      <span className={"dot d" + i} />
                      <time>{time}</time>
                      <div>
                        <b>{title}</b>
                        <p>{desc}</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {tab === "Tasks" && (
                <Tasks
                  incident={current}
                  onChange={saveIncident}
                  onQueueDone={structuredWrites.queueTaskDone}
                  role={user.role}
                />
              )}
              {tab === "Logs" && (
                <Logs logs={logs} query={query} onQuery={setQuery} />
              )}
              <section className="task-section">
                <div className="section-title">
                  <h2>Tasks</h2>
                  <span>
                    {current?.tasks?.filter((t) => t.done).length ?? 0} of{" "}
                    {current?.tasks?.length ?? 4} complete
                  </span>
                </div>
                <Tasks
                  incident={current}
                  onChange={saveIncident}
                  onQueueDone={structuredWrites.queueTaskDone}
                  role={user.role}
                />
              </section>
            </section>
            <aside className="right-col">
              <div className="right-actions">
                <button
                  onClick={() =>
                    setMessage("Incident link copied to clipboard.")
                  }
                >
                  ↗ Share
                </button>
                <button aria-label="More options">•••</button>
              </div>
              <section className="side-panel responders">
                <div className="side-title">
                  <h2>Responders</h2>
                  <span className="online-label">● 3 online</span>
                </div>
                <div className="responder-row">
                  {["AK", "JR", "TS"].map((x, i) => (
                    <span className={"avatar a" + i} key={x}>
                      {x}
                    </span>
                  ))}
                  <span className="cursor-mark">↖ ↖</span>
                  <small>Avery, Jordan, Taylor are here</small>
                </div>
              </section>
              <section className="side-panel chart-panel">
                <div className="side-title">
                  <h2>Checkout latency</h2>
                  <select aria-label="Latency percentile">
                    <option>p95</option>
                    <option>p50</option>
                    <option>p99</option>
                  </select>
                </div>
                <LatencyChart />
              </section>
              <section className="side-panel runbook">
                <div className="side-title">
                  <h2>Runbook: Checkout latency</h2>
                  <button aria-label="Open runbook">↗</button>
                </div>
                <p>
                  Standard steps to investigate and mitigate elevated checkout
                  latency.
                </p>
                {[
                  "Verify scope and impact (latency, errors, affected regions)",
                  "Check checkout-api health and resource usage",
                  "Inspect database (load, slow queries, connections)",
                  "Review recent deployments and config changes",
                  "Apply mitigation (scale, rollback, or throttle)",
                  "Confirm recovery and monitor for 10 minutes",
                ].map((x, i) => (
                  <label className="runbook-step" key={x}>
                    <input type="checkbox" defaultChecked={i === 0} />
                    <span>{x}</span>
                  </label>
                ))}
              </section>
              <section className="side-panel incident-list">
                <div className="side-title">
                  <h2>Other incidents</h2>
                  <span>{incidents.length}</span>
                </div>
                {incidents
                  .filter((i) => i.id !== current?.id)
                  .map((i) => (
                    <button key={i.id} onClick={() => saveIncident(i)}>
                      <span className="severity small">{i.severity}</span>
                      <span>{i.title}</span>
                    </button>
                  ))}
              </section>
            </aside>
          </div>
        ) : (
          <div className="section-view">
            <h1>{section}</h1>
            <p>Team workspace for {section.toLowerCase()}.</p>
            {section === "Activity" && (
              <p>
                Task and incident changes are recorded with tenant-scoped
                attribution.
              </p>
            )}
            {section === "Runbooks" && (
              <p>Checkout latency · Queue backlog · Failed payment callbacks</p>
            )}
            {section === "Services" && (
              <p>Checkout API · Order workers · Payments gateway</p>
            )}
          </div>
        )}
        {message && (
          <div className="toast" role="status">
            {message}
            <button onClick={() => setMessage("")} aria-label="Dismiss">
              ×
            </button>
          </div>
        )}
      </section>
    </main>
  );
}
function Editor({
  incident,
  token,
  user,
  onStatus,
}: {
  incident?: Inc;
  token: string;
  user: User;
  onStatus: (v: boolean) => void;
}) {
  const [provider, setProvider] = useState<HocuspocusProvider | null>(null);
  const [ydoc, setYdoc] = useState<Y.Doc | null>(null);
  const [ack, setAck] = useState("Saved locally");
  useEffect(() => {
    if (!incident) return;
    const doc = new Y.Doc();
    const pers = new IndexeddbPersistence(
      `incident:${user.tenant_id}:${incident.id}`,
      doc,
    );
    const documentName = `${user.tenant_id}:${incident.id}`;
    let timer: ReturnType<typeof setTimeout>;
    const persist = () => {
      setAck("Saving…");
      clearTimeout(timer);
      timer = setTimeout(async () => {
        try {
          const update = encodeBase64(Y.encodeStateAsUpdate(doc));
          const res = await fetch(API + "/docs/save", {
            method: "POST",
            headers: { "content-type": "application/json" },
            credentials: "include",
            body: JSON.stringify({ name: documentName, update }),
          });
          setAck(
            res.ok ? "Saved to server" : "Saved locally · waiting to sync",
          );
        } catch {
          setAck("Saved locally · waiting to sync");
        }
      }, 450);
    };
    doc.on("update", persist);
    const p = new HocuspocusProvider({
      url: "ws://localhost:1234",
      name: `${user.tenant_id}:${incident.id}`,
      document: doc,
      token,
      parameters: {},
    });
    p.on("status", ({ status }: { status: string }) =>
      onStatus(status === "connected"),
    );
    setYdoc(doc);
    setProvider(p);
    return () => {
      p.destroy();
      pers.destroy();
      doc.off("update", persist);
      clearTimeout(timer);
      doc.destroy();
    };
  }, [incident?.id, user.tenant_id, token]);
  useEffect(() => {
    if (!provider) return;
    const updateConnection = () => {
      if (navigator.onLine) void provider.connect();
      else provider.disconnect();
    };
    window.addEventListener("online", updateConnection);
    window.addEventListener("offline", updateConnection);
    return () => {
      window.removeEventListener("online", updateConnection);
      window.removeEventListener("offline", updateConnection);
    };
  }, [provider]);
  const editor = useEditor(
    {
      extensions: [
        StarterKit.configure({ history: false }),
        ...(ydoc && provider
          ? [
              Collaboration.configure({ document: ydoc }),
              CollaborationCursor.configure({
                provider,
                user: {
                  name: user.name,
                  color: user.id === "u-avery" ? "#14b8a6" : "#8b7cf6",
                },
              }),
            ]
          : []),
      ],
      immediatelyRender: false,
      editable: true,
      editorProps: { attributes: { "aria-label": "Investigation notes" } },
    },
    [ydoc, provider],
  );
  return (
    <section
      className="editor-wrap"
      aria-label="Collaborative investigation document"
    >
      <div className="editor-toolbar">
        <span>¶</span>
        <button
          onClick={() => editor?.chain().focus().toggleBold().run()}
          aria-label="Bold"
        >
          B
        </button>
        <button
          onClick={() => editor?.chain().focus().toggleItalic().run()}
          aria-label="Italic"
        >
          <i>I</i>
        </button>
        <button
          onClick={() => editor?.chain().focus().toggleBulletList().run()}
          aria-label="Bulleted list"
        >
          ☷
        </button>
        <span
          className="save-status"
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {provider?.status === "connected" ? ack : "Saved locally"}{" "}
          <span
            aria-label={
              provider?.status === "connected"
                ? "Live sync"
                : "Local persistence"
            }
          >
            ✓
          </span>
        </span>
      </div>
      <EditorContent editor={editor} aria-label="Investigation notes" />
    </section>
  );
}
function Tasks({
  incident,
  onChange,
  onQueueDone,
  role,
}: {
  incident?: Inc;
  onChange: (i: Inc) => void;
  onQueueDone: (
    incident: Inc,
    task: NonNullable<Inc["tasks"]>[number],
    done: boolean,
  ) => boolean;
  role: string;
}) {
  return (
    <div className="tasks">
      {(incident?.tasks ?? []).map((t) => (
        <label className="task-row" key={t.id}>
          <input
            type="checkbox"
            checked={t.done}
            disabled={!["commander", "responder"].includes(role)}
            onChange={async (e) => {
              const done = e.target.checked;
              if (!incident || !onQueueDone(incident, t, done)) return;
              onChange({
                ...incident,
                tasks: incident.tasks!.map((x) =>
                  x.id === t.id ? { ...x, done } : x,
                ),
              });
            }}
          />
          <span>{t.label}</span>
          <small>
            {t.assignee
              ?.split(" ")
              .map((x) => x[0])
              .join("") ?? "—"}
          </small>
        </label>
      ))}
    </div>
  );
}
function Logs({
  logs,
  query,
  onQuery,
}: {
  logs: any[];
  query: string;
  onQuery: (q: string) => void;
}) {
  const parent = useMemo(
    () => ({ current: null as HTMLDivElement | null }),
    [],
  );
  const [cache, setCache] = useState<any[]>(logs);
  const requested = useRef(new Set<number>());
  const filtered = query
    ? cache.filter((l) =>
        `${l.level} ${l.service} ${l.message} ${l.trace}`
          .toLowerCase()
          .includes(query.toLowerCase()),
      )
    : cache;
  const count = query ? filtered.length : 100000;
  const v = useVirtualizer({
    count,
    getScrollElement: () => parent.current,
    estimateSize: () => 38,
    overscan: 12,
  });
  const rangeEnd = v.getVirtualItems().at(-1)?.index ?? 0;
  useEffect(() => {
    if (query || rangeEnd >= 100000) return;
    const offset = Math.floor(rangeEnd / 200) * 200;
    if (cache[offset]) return;
    if (requested.current.has(offset)) return;
    requested.current.add(offset);
    fetch(`${API}/logs?offset=${offset}&limit=200`, { credentials: "include" })
      .then((r) => r.json())
      .then((x) =>
        setCache((old) => {
          const next = old.slice();
          for (const row of x.items) next[row.id - 1] = row;
          return next;
        }),
      )
      .catch(() => requested.current.delete(offset));
  }, [rangeEnd, cache.length, query]);
  const loadedCount = cache.filter(Boolean).length;
  return (
    <section className="logs">
      <input
        placeholder="Filter loaded log records"
        aria-label="Filter logs"
        value={query}
        onChange={(e) => onQuery(e.target.value)}
      />
      <div
        className="log-count"
        role={query ? "status" : undefined}
        aria-live={query ? "polite" : undefined}
        aria-atomic={query ? "true" : undefined}
      >
        {query
          ? `Showing ${filtered.length} matches in loaded records`
          : `${loadedCount.toLocaleString()} of 100,000 loaded · virtual scrolling`}
      </div>
      <div role="table" aria-label="Incident logs" aria-rowcount={100001}>
        <div className="log-head" role="row">
          <span role="columnheader">Time</span>
          <span role="columnheader">Level</span>
          <span role="columnheader">Service</span>
          <span role="columnheader">Message</span>
        </div>
        <div
          ref={parent}
          className="log-scroll"
          style={{ height: 380, overflow: "auto" }}
          role="rowgroup"
        >
          <div
            style={{
              height: v.getTotalSize(),
              position: "relative",
              width: "100%",
            }}
          >
            {v.getVirtualItems().map((row) => {
              const l = filtered[row.index];
              return (
                <div
                  className="log-row"
                  key={l?.id ?? `pending-${row.index}`}
                  role="row"
                  aria-rowindex={row.index + 2}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: row.size,
                    transform: `translateY(${row.start}px)`,
                  }}
                >
                  {l ? (
                    <>
                      <time role="cell">
                        {new Date(l.time).toLocaleTimeString()}
                      </time>
                      <b role="cell" className={l.level.toLowerCase()}>
                        {l.level}
                      </b>
                      <span role="cell">{l.service}</span>
                      <span role="cell">{l.message}</span>
                    </>
                  ) : (
                    <span role="cell" aria-colspan={4}>
                      Loading record {row.index + 1}…
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
function LatencyChart() {
  return (
    <div className="chart">
      <svg
        viewBox="0 0 360 185"
        role="img"
        aria-label="Checkout latency rose from 420 milliseconds to 3200 milliseconds at 10:24 AM"
      >
        <path
          d="M38 20v130h308M38 116h308M38 82h308M38 48h308"
          fill="none"
          stroke="#e6ebf1"
        />
        <path
          d="M40 128 L62 125 82 129 103 123 124 127 145 122 166 125 187 121 205 124 221 122 235 115 246 108 254 54 265 46 279 35 291 43 305 31 319 40 333 32 346 35"
          fill="none"
          stroke="#0ba6aa"
          strokeWidth="3"
        />
        <path
          d="M252 20v130"
          fill="none"
          stroke="#f37868"
          strokeDasharray="4 4"
        />
        <g fill="#718096" fontSize="9">
          <text x="3" y="153">
            0 ms
          </text>
          <text x="0" y="119">
            1,000
          </text>
          <text x="0" y="85">
            2,000
          </text>
          <text x="0" y="51">
            3,000
          </text>
          <text x="38" y="170">
            9:30
          </text>
          <text x="125" y="170">
            10:00
          </text>
          <text x="224" y="170">
            10:30
          </text>
          <text x="310" y="170">
            10:45
          </text>
        </g>
      </svg>
      <div className="legend">
        <span /> Checkout latency (p95) <i /> Incident opened (10:24 AM)
      </div>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export type WriteScope = { tenantId: string; actorId: string };
export type StructuredWriteKind = "incident-status" | "task-done";
export type StructuredWriteState = "pending" | "stale" | "denied" | "invalid";
export type StructuredWrite = {
  idempotencyKey: string;
  kind: StructuredWriteKind;
  incidentId: string;
  targetId: string;
  value: string | boolean;
  baseValue: string | boolean;
  expectedRevision: number | null;
  attempted: boolean;
  state: StructuredWriteState;
  createdAt: number;
  lastError?: string;
};

type EnqueueInput = Omit<
  StructuredWrite,
  "idempotencyKey" | "attempted" | "state" | "createdAt" | "lastError"
>;

type IncidentRow = {
  id: string;
  status?: string;
  revision?: number;
  tasks?: { id: string; done?: boolean; revision?: number }[];
};

type UserScope = { id: string; tenant_id: string };

type HookOptions = {
  user: UserScope | null;
  token: string;
  apiBase: string;
  onCanonical: (
    incidentId: string,
    row: Record<string, unknown>,
    kind: StructuredWriteKind | "incident-row",
  ) => void;
  onMessage: (message: string) => void;
};

function authenticatedFetch(
  input: RequestInfo | URL,
  token: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  return fetch(input, { ...init, headers, credentials: "omit" });
}

export function structuredWritesStorageKey(scope: WriteScope): string {
  return `incidentdesk:structured-writes:${encodeURIComponent(scope.tenantId)}:${encodeURIComponent(scope.actorId)}`;
}

function resourceKey(write: Pick<StructuredWrite, "kind" | "targetId">): string {
  return `${write.kind === "incident-status" ? "incident" : "task"}:${write.targetId}`;
}

function isStructuredWrite(value: unknown): value is StructuredWrite {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<StructuredWrite>;
  return (
    typeof row.idempotencyKey === "string" &&
    (row.kind === "incident-status" || row.kind === "task-done") &&
    typeof row.incidentId === "string" &&
    typeof row.targetId === "string" &&
    (typeof row.value === "string" || typeof row.value === "boolean") &&
    (typeof row.baseValue === "string" || typeof row.baseValue === "boolean") &&
    (row.expectedRevision === null ||
      (typeof row.expectedRevision === "number" && Number.isInteger(row.expectedRevision))) &&
    typeof row.attempted === "boolean" &&
    (row.state === "pending" || row.state === "stale" || row.state === "denied" || row.state === "invalid") &&
    typeof row.createdAt === "number"
  );
}

export function readStructuredWrites(scope: WriteScope): StructuredWrite[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(structuredWritesStorageKey(scope));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isStructuredWrite) : [];
  } catch {
    return [];
  }
}

export function saveStructuredWrites(
  scope: WriteScope,
  writes: StructuredWrite[],
): void {
  if (typeof window === "undefined") throw new Error("Local storage is unavailable");
  window.localStorage.setItem(
    structuredWritesStorageKey(scope),
    JSON.stringify(writes),
  );
}

function uuid(): string {
  if (typeof crypto === "undefined" || !crypto.randomUUID)
    throw new Error("A secure browser UUID generator is required");
  return crypto.randomUUID();
}

/** Queue a user intent while retaining the original key and base revision for retries. */
export function enqueueStructuredWrite(
  scope: WriteScope,
  input: EnqueueInput,
): StructuredWrite[] {
  let writes = readStructuredWrites(scope);
  const key = resourceKey(input);
  const matching = writes
    .map((write, index) => ({ write, index }))
    .filter(({ write }) => resourceKey(write) === key);
  const terminal = matching.filter(({ write }) => write.state !== "pending");
  if (terminal.length) {
    // A new explicit choice is based on the state currently shown to the user.
    // It retires the old blocked chain and receives a fresh idempotency key.
    writes = writes.filter((write) => resourceKey(write) !== key);
  }

  const pending = writes
    .map((write, index) => ({ write, index }))
    .filter(({ write }) => resourceKey(write) === key && write.state === "pending");
  const tail = pending.at(-1)?.write;
  if (tail && !tail.attempted) {
    if (input.value === tail.baseValue) {
      writes = writes.filter((write) => write.idempotencyKey !== tail.idempotencyKey);
    } else {
      writes = writes.map((write) =>
        write.idempotencyKey === tail.idempotencyKey
          ? { ...write, value: input.value }
          : write,
      );
    }
    saveStructuredWrites(scope, writes);
    return writes;
  }

  const dependent = pending.length > 0;
  writes.push({
    ...input,
    idempotencyKey: uuid(),
    expectedRevision: dependent ? null : input.expectedRevision,
    attempted: false,
    state: "pending",
    createdAt: Date.now(),
  });
  saveStructuredWrites(scope, writes);
  return writes;
}

export function updateStructuredWrite(
  scope: WriteScope,
  idempotencyKey: string,
  updates: Partial<Pick<StructuredWrite, "expectedRevision" | "attempted" | "state" | "lastError" | "baseValue">>,
): StructuredWrite[] {
  const writes = readStructuredWrites(scope).map((write) =>
    write.idempotencyKey === idempotencyKey ? { ...write, ...updates } : write,
  );
  saveStructuredWrites(scope, writes);
  return writes;
}

export function failStructuredWrite(
  scope: WriteScope,
  idempotencyKey: string,
  state: Exclude<StructuredWriteState, "pending">,
  lastError: string,
): StructuredWrite[] {
  const writes = readStructuredWrites(scope);
  const index = writes.findIndex((write) => write.idempotencyKey === idempotencyKey);
  if (index < 0) return writes;
  const failed = writes[index];
  const key = resourceKey(failed);
  const next = writes.map((write, position) => {
    if (position === index)
      return { ...write, state, lastError };
    if (position > index && resourceKey(write) === key && write.state === "pending")
      return { ...write, state, lastError: `Blocked by an earlier update: ${lastError}` };
    return write;
  });
  saveStructuredWrites(scope, next);
  return next;
}

export function acknowledgeStructuredWrite(
  scope: WriteScope,
  idempotencyKey: string,
  revision: number,
  canonicalValue: string | boolean,
): StructuredWrite[] {
  const writes = readStructuredWrites(scope);
  const index = writes.findIndex((write) => write.idempotencyKey === idempotencyKey);
  if (index < 0) return writes;
  const acknowledged = writes[index];
  const next = writes.filter((write) => write.idempotencyKey !== idempotencyKey);
  const successorKey = writes
    .slice(index + 1)
    .find(
      (write) =>
        resourceKey(write) === resourceKey(acknowledged) &&
        write.state === "pending" &&
        write.expectedRevision === null,
    )?.idempotencyKey;
  const successor = next.find((write) => write.idempotencyKey === successorKey);
  if (successor) {
    successor.expectedRevision = revision;
    successor.baseValue = canonicalValue;
  }
  saveStructuredWrites(scope, next);
  return next;
}

function valueInIncident(row: IncidentRow, write: StructuredWrite): string | boolean | undefined {
  if (write.kind === "incident-status") return row.status;
  return row.tasks?.find((task) => task.id === write.targetId)?.done;
}

/** Restore queued values over a cached/fetched row until the server accepts them. */
export function overlayPendingWrites(
  row: IncidentRow,
  scope: WriteScope,
): IncidentRow {
  let next: IncidentRow = {
    ...row,
    tasks: row.tasks?.map((task) => ({ ...task })),
  };
  for (const write of readStructuredWrites(scope)) {
    if (write.incidentId !== row.id || write.state !== "pending") continue;
    if (write.kind === "incident-status") {
      next = { ...next, status: String(write.value) };
    } else if (next.tasks) {
      next = {
        ...next,
        tasks: next.tasks.map((task) =>
          task.id === write.targetId ? { ...task, done: Boolean(write.value) } : task,
        ),
      };
    }
  }
  return next;
}

function responseMessage(payload: unknown, fallback: string): string {
  if (payload && typeof payload === "object" && "error" in payload) {
    const value = (payload as { error?: unknown }).error;
    if (typeof value === "string" && value.trim()) return value;
  }
  return fallback;
}

function hasRevision(value: unknown): value is { revision: number } {
  return (
    !!value &&
    typeof value === "object" &&
    "revision" in value &&
    typeof (value as { revision?: unknown }).revision === "number" &&
    Number.isInteger((value as { revision: number }).revision) &&
    (value as { revision: number }).revision >= 1
  );
}

export function useStructuredWrites({
  user,
  token,
  apiBase,
  onCanonical,
  onMessage,
}: HookOptions) {
  const [writes, setWrites] = useState<StructuredWrite[]>([]);
  const flushing = useRef(false);
  const scope = useMemo<WriteScope | null>(
    () => (user ? { tenantId: user.tenant_id, actorId: user.id } : null),
    [user?.id, user?.tenant_id],
  );

  const flush = useCallback(async () => {
    if (!scope || !token || typeof navigator === "undefined" || !navigator.onLine || flushing.current)
      return;
    flushing.current = true;
    const scopeNow = scope;
    const blocked = new Set<string>();
    const notices: string[] = [];
    try {
      let queue = readStructuredWrites(scopeNow);
      setWrites(queue);
      for (const first of queue) {
        queue = readStructuredWrites(scopeNow);
        const write = queue.find((entry) => entry.idempotencyKey === first.idempotencyKey);
        if (!write || write.state !== "pending") continue;
        const resource = resourceKey(write);
        if (blocked.has(resource)) continue;
        const firstSameResource = queue.find(
          (entry) => resourceKey(entry) === resource && entry.state === "pending",
        );
        if (firstSameResource?.idempotencyKey !== write.idempotencyKey) {
          blocked.add(resource);
          continue;
        }

        let expectedRevision = write.expectedRevision;
        if (expectedRevision === null) {
          let freshResponse: Response;
          try {
            freshResponse = await authenticatedFetch(
              `${apiBase}/incidents/${encodeURIComponent(write.incidentId)}`,
              token,
            );
          } catch {
            blocked.add(resource);
            updateStructuredWrite(scopeNow, write.idempotencyKey, {
              lastError: "Waiting for the incident API to reconnect",
            });
            continue;
          }
          const freshRow = await freshResponse.json().catch(() => null);
          if (freshResponse.status === 401 || freshResponse.status === 403) {
            const next = failStructuredWrite(
              scopeNow,
              write.idempotencyKey,
              "denied",
              responseMessage(freshRow, "Permission denied while refreshing this incident"),
            );
            setWrites(next);
            blocked.add(resource);
            notices.push("Access denied. Your queued change remains saved on this device.");
            continue;
          }
          if (freshResponse.status === 404 || freshResponse.status === 409) {
            const next = failStructuredWrite(
              scopeNow,
              write.idempotencyKey,
              "stale",
              responseMessage(freshRow, "The incident changed before this update could sync"),
            );
            setWrites(next);
            blocked.add(resource);
            notices.push("This update is stale. Refresh and review the current incident before changing it again.");
            continue;
          }
          if (!freshResponse.ok) {
            blocked.add(resource);
            updateStructuredWrite(scopeNow, write.idempotencyKey, {
              lastError: `Incident refresh returned ${freshResponse.status}`,
            });
            continue;
          }
          const row = freshRow as IncidentRow;
          const target = write.kind === "incident-status"
            ? row
            : row.tasks?.find((task) => task.id === write.targetId);
          if (!target || !hasRevision(target)) {
            blocked.add(resource);
            updateStructuredWrite(scopeNow, write.idempotencyKey, {
              lastError: "Waiting for the server's current record revision",
            });
            continue;
          }
          if (valueInIncident(row, write) !== write.baseValue) {
            const next = failStructuredWrite(
              scopeNow,
              write.idempotencyKey,
              "stale",
              "The server value changed while this update was offline",
            );
            setWrites(next);
            onCanonical(write.incidentId, row as Record<string, unknown>, "incident-row");
            blocked.add(resource);
            notices.push("This update is stale. The current server value has been restored; review it before changing it again.");
            continue;
          }
          expectedRevision = target.revision;
          const updatedQueue = updateStructuredWrite(scopeNow, write.idempotencyKey, {
            expectedRevision,
            lastError: undefined,
          });
          setWrites(updatedQueue);
        }

        if (expectedRevision === null) {
          blocked.add(resource);
          continue;
        }
        const attemptedQueue = updateStructuredWrite(scopeNow, write.idempotencyKey, {
          attempted: true,
          lastError: undefined,
        });
        setWrites(attemptedQueue);
        let response: Response;
        try {
          response = await authenticatedFetch(
            `${apiBase}/${write.kind === "incident-status" ? "incidents" : "tasks"}/${encodeURIComponent(write.targetId)}`,
            token,
            {
              method: "PATCH",
              headers: {
                "content-type": "application/json",
                "Idempotency-Key": write.idempotencyKey,
              },
              body: JSON.stringify(
                write.kind === "incident-status"
                  ? { status: write.value, expectedRevision }
                  : { done: write.value, expectedRevision },
              ),
            },
          );
        } catch {
          updateStructuredWrite(scopeNow, write.idempotencyKey, {
            lastError: "Waiting for the incident API to reconnect",
          });
          blocked.add(resource);
          continue;
        }
        const payload = await response.json().catch(() => null);
        if (response.ok && payload && hasRevision(payload)) {
          const canonicalValue = write.kind === "incident-status"
            ? (payload as { status?: unknown }).status
            : (payload as { done?: unknown }).done;
          if (typeof canonicalValue !== (write.kind === "incident-status" ? "string" : "boolean")) {
            updateStructuredWrite(scopeNow, write.idempotencyKey, {
              lastError: "The server acknowledgment did not include the updated value",
            });
            blocked.add(resource);
            continue;
          }
          const next = acknowledgeStructuredWrite(
            scopeNow,
            write.idempotencyKey,
            payload.revision,
            canonicalValue as string | boolean,
          );
          setWrites(next);
          onCanonical(write.incidentId, payload as Record<string, unknown>, write.kind);
          continue;
        }

        if (response.status === 409) {
          const error = responseMessage(payload, "Record changed since it was loaded");
          const next = failStructuredWrite(scopeNow, write.idempotencyKey, "stale", error);
          setWrites(next);
          blocked.add(resource);
          notices.push("This update is stale. Refresh and review the current incident before changing it again.");
          try {
            const fresh = await authenticatedFetch(
              `${apiBase}/incidents/${encodeURIComponent(write.incidentId)}`,
              token,
            );
            if (fresh.ok) {
              const row = await fresh.json();
              onCanonical(write.incidentId, row as Record<string, unknown>, "incident-row");
            }
          } catch {}
          continue;
        }
        if (response.status === 401 || response.status === 403) {
          const error = responseMessage(payload, "You are not allowed to make this update");
          const next = failStructuredWrite(scopeNow, write.idempotencyKey, "denied", error);
          setWrites(next);
          blocked.add(resource);
          notices.push("Access denied. Your queued change remains saved on this device.");
          try {
            const fresh = await authenticatedFetch(
              `${apiBase}/incidents/${encodeURIComponent(write.incidentId)}`,
              token,
            );
            if (fresh.ok) {
              const row = await fresh.json();
              onCanonical(write.incidentId, row as Record<string, unknown>, "incident-row");
            }
          } catch {}
          continue;
        }
        if (response.status >= 500 || response.status === 0) {
          updateStructuredWrite(scopeNow, write.idempotencyKey, {
            lastError: responseMessage(payload, `Server error ${response.status}; will retry later`),
          });
          blocked.add(resource);
          continue;
        }
        const next = failStructuredWrite(
          scopeNow,
          write.idempotencyKey,
          "invalid",
          responseMessage(payload, `The server rejected this update (${response.status})`),
        );
        setWrites(next);
        blocked.add(resource);
        notices.push("The server rejected a queued change. Review it before submitting another update.");
      }
      const latest = readStructuredWrites(scopeNow);
      setWrites(latest);
      if (notices.length) onMessage([...new Set(notices)].join(" "));
      else if (latest.length === 0 && queue.length > 0) onMessage("All queued changes are saved.");
    } finally {
      flushing.current = false;
      if (scopeNow) setWrites(readStructuredWrites(scopeNow));
    }
  }, [apiBase, onCanonical, onMessage, scope, token]);

  useEffect(() => {
    if (!scope) {
      setWrites([]);
      return;
    }
    const scopeNow = scope;
    const sync = () => {
      setWrites(readStructuredWrites(scopeNow));
      void flush();
    };
    setWrites(readStructuredWrites(scopeNow));
    void flush();
    window.addEventListener("online", sync);
    return () => window.removeEventListener("online", sync);
  }, [flush, scope?.actorId, scope?.tenantId]);

  // Keep draining after an API restart or transient failure even when the
  // browser stays online and does not emit another `online` event.
  useEffect(() => {
    if (!scope || !token || typeof window === "undefined") return;
    const timer = window.setInterval(() => {
      if (!navigator.onLine || flushing.current) return;
      if (readStructuredWrites(scope).some((write) => write.state === "pending"))
        void flush();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [flush, scope, token]);

  const enqueue = useCallback(
    (input: EnqueueInput): boolean => {
      if (!scope) return false;
      try {
        const next = enqueueStructuredWrite(scope, input);
        setWrites(next);
        if (typeof navigator !== "undefined" && navigator.onLine)
          window.setTimeout(() => void flush(), 0);
        else
          onMessage("Saved locally. This change will sync when you reconnect.");
        return true;
      } catch {
        onMessage("This change could not be saved locally. Please try again.");
        return false;
      }
    },
    [flush, onMessage, scope],
  );

  const queueIncidentStatus = useCallback(
    (incident: IncidentRow, status: string): boolean =>
      enqueue({
        kind: "incident-status",
        incidentId: incident.id,
        targetId: incident.id,
        value: status,
        baseValue: incident.status ?? "Investigating",
        expectedRevision: hasRevision(incident) ? incident.revision : null,
      }),
    [enqueue],
  );

  const queueTaskDone = useCallback(
    (
      incident: IncidentRow,
      task: { id: string; done?: boolean; revision?: number },
      done: boolean,
    ): boolean =>
      enqueue({
        kind: "task-done",
        incidentId: incident.id,
        targetId: task.id,
        value: done,
        baseValue: Boolean(task.done),
        expectedRevision: hasRevision(task) ? task.revision : null,
      }),
    [enqueue],
  );

  return { writes, queueIncidentStatus, queueTaskDone };
}

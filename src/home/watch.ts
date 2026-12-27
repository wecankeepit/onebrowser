/**
 * Card NU5: one standing connection to Firestore (its Listen stream, by the client library that firebase-admin already brings), which
 * says when something changes and asks for nothing while nothing does. It carries the computer's own token, so the database's rules hold
 * it as they hold any other call. Nothing is kept across connections: each new one reads what is there now.
 */

export interface WatchedDoc {
  /** The document's path under the database's documents. */
  path: string;
  data: Record<string, unknown>;
  /** For a write that must not cross another. */
  updateTime: string;
}

/** The documents of `parent`'s `collection` whose `field` is `value`. */
export interface WatchQuery {
  parent: string;
  collection: string;
  field: string;
  value: string;
}

export interface WatchEvents {
  /** The whole result of one query, each time it has changed and is complete. */
  docs(name: string, docs: WatchedDoc[]): void;
  /** The connection is over; nothing more comes from it. `why` is a code, never an address or a token. */
  ended(why: string): void;
}

export interface Watch {
  add(name: string, query: WatchQuery): void;
  close(): void;
}

export type OpenWatch = (at: { projectId: string; token: string }, events: WatchEvents) => Promise<Watch>;

export interface WatchEndpoint {
  host: string;
  port: number;
  /** The emulator only. */
  insecure?: boolean;
}

export const FIRESTORE_GRPC: WatchEndpoint = { host: "firestore.googleapis.com", port: 443 };
/** A connection that has silently died (a laptop that slept, a lost network) is found out by these pings, which cost no reads. */
const KEEPALIVE_MS = 120_000;

interface ProtoTime {
  seconds?: string | number | { toString(): string } | null;
  nanos?: number | null;
}
/** Kept to the nanosecond: a write's precondition must name the time exactly. */
const timeOf = (t: ProtoTime | null | undefined): string => `${new Date(Number(String(t?.seconds ?? 0)) * 1000).toISOString().slice(0, 19)}.${String(t?.nanos ?? 0).padStart(9, "0")}Z`;

export function decodeProto(value: any): unknown {
  switch (value?.valueType) {
    case "booleanValue":
      return value.booleanValue;
    case "integerValue":
      return Number(String(value.integerValue));
    case "doubleValue":
      return value.doubleValue;
    case "stringValue":
      return value.stringValue;
    case "timestampValue":
      return timeOf(value.timestampValue);
    case "arrayValue":
      return (value.arrayValue?.values ?? []).map(decodeProto);
    case "mapValue":
      return decodeProtoFields(value.mapValue?.fields);
    default:
      return null;
  }
}
export const decodeProtoFields = (fields: Record<string, unknown> | null | undefined): Record<string, unknown> =>
  Object.fromEntries(Object.entries(fields ?? {}).map(([k, v]) => [k, decodeProto(v)]));

interface Target {
  name: string;
  docs: Map<string, WatchedDoc>;
  current: boolean;
  dirty: boolean;
}

export function firestoreWatch(endpoint: WatchEndpoint = FIRESTORE_GRPC): OpenWatch {
  return async ({ projectId, token }, events) => {
    // Loaded only once somebody has joined: a computer that never does carries none of it in memory.
    const [{ default: firestore }, { credentials }] = await Promise.all([import("@google-cloud/firestore"), import("@grpc/grpc-js")]);
    const database = `projects/${projectId}/databases/(default)`;
    const documents = `${database}/documents/`;
    const client = new firestore.v1.FirestoreClient({
      servicePath: endpoint.host,
      port: endpoint.port,
      // The token below is all this connection carries. Google's library looks for a Google credential of this machine all the same (seen in a sealed run), and by its code doesn't use one here.
      sslCreds: endpoint.insecure ? credentials.createInsecure() : credentials.createSsl(),
      "grpc.keepalive_time_ms": KEEPALIVE_MS,
      "grpc.keepalive_timeout_ms": 20_000,
    } as never);
    const stream = client.listen({
      otherArgs: { headers: { authorization: `Bearer ${token}`, "google-cloud-resource-prefix": database, "x-goog-request-params": `database=${encodeURIComponent(database)}` } },
    } as never) as unknown as { on(event: string, fn: (value: any) => void): void; write(request: unknown): void; end(): void; cancel?(): void };
    const targets = new Map<number, Target>();
    let next = 1;
    let over = false;
    const close = (): void => {
      if (over) return;
      over = true;
      try {
        stream.end();
        stream.cancel?.();
      } catch {
        // Already gone.
      }
      void client.close().catch(() => undefined);
    };
    const ended = (why: string): void => {
      if (over) return;
      close();
      events.ended(why);
    };
    const drop = (ids: number[] | undefined, path: string): void => {
      for (const id of ids ?? []) {
        const target = targets.get(id);
        if (target?.docs.delete(path)) target.dirty = true;
      }
    };
    const emit = (): void => {
      for (const target of targets.values()) {
        if (!target.current || !target.dirty) continue;
        target.dirty = false;
        events.docs(target.name, [...target.docs.values()]);
      }
    };
    stream.on("data", (message) => {
      if (over) return;
      const change = message.targetChange;
      if (message.responseType === "targetChange" && change) {
        const kind = change.targetChangeType ?? "NO_CHANGE";
        if (kind === "REMOVE") return ended(`refused ${change.cause?.code ?? ""}`.trim());
        for (const id of change.targetIds ?? []) {
          const target = targets.get(id);
          if (!target) continue;
          if (kind === "CURRENT") Object.assign(target, { current: true, dirty: true });
          // The server starts the result over: what was held is thrown away and sent again.
          if (kind === "RESET") Object.assign(target, { current: false, docs: new Map() });
        }
        // A change that names no target is a consistent view of all of them.
        if (kind === "NO_CHANGE" && !change.targetIds?.length) emit();
      } else if (message.responseType === "documentChange") {
        const { document, targetIds, removedTargetIds } = message.documentChange;
        const path = String(document.name).slice(documents.length);
        const doc = { path, data: decodeProtoFields(document.fields), updateTime: timeOf(document.updateTime) };
        for (const id of targetIds ?? []) {
          const target = targets.get(id);
          if (!target) continue;
          target.docs.set(path, doc);
          target.dirty = true;
        }
        drop(removedTargetIds, path);
      } else if (message.responseType === "documentDelete" || message.responseType === "documentRemove") {
        const gone = message.documentDelete ?? message.documentRemove;
        drop(gone.removedTargetIds, String(gone.document).slice(documents.length));
      } else if (message.responseType === "filter") {
        // The server's count and ours differ: something was missed, so the whole connection is read again.
        const target = targets.get(message.filter.targetId);
        if (target && target.docs.size !== (message.filter.count ?? 0)) ended("out of step");
      }
    });
    stream.on("error", (error) => ended(`error ${(error as { code?: unknown }).code ?? ""}`.trim()));
    stream.on("end", () => ended("closed"));
    return {
      add(name, query) {
        if (over) return;
        const id = next++;
        targets.set(id, { name, docs: new Map(), current: false, dirty: false });
        stream.write({
          database,
          addTarget: {
            targetId: id,
            query: {
              parent: `${database}/documents/${query.parent}`,
              structuredQuery: { from: [{ collectionId: query.collection }], where: { fieldFilter: { field: { fieldPath: query.field }, op: "EQUAL", value: { stringValue: query.value } } } },
            },
          },
        });
      },
      close,
    };
  };
}

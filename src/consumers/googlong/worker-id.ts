/**
 * What this daemon calls itself to a consuming project.
 *
 * It used to be `hostname()`, which on the owner's machine is
 * `<Surname>s-Mini.lan` — so every claim wrote their surname and a local
 * network name into someone else's cloud project, and then into a shared repo
 * when the other side quoted a request document back at us. Nobody chose that;
 * `hostname()` is simply the obvious thing to reach for when a worker needs a
 * name, and it is the wrong one.
 *
 * The `worker` field exists to tell two workers apart, not to say whose machine
 * this is. A random suffix does that and carries nothing.
 *
 * Generated once per process and not persisted: a restart producing a new id is
 * correct, because it is a new worker as far as any in-flight claim is
 * concerned, and two daemons running at once still differ.
 */
import { randomBytes } from "node:crypto";

let cached: string | null = null;

export function workerId(): string {
  cached ??= `onebrowser-${randomBytes(4).toString("hex")}`;
  return cached;
}

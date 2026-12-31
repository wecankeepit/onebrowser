/** From which of the owner's own devices a request came through Tailscale (docs/joining-ceremony.md, sections 1 and 5). Asked only once their login is known to be behind it. */
import type { Joining } from "../joining/joining.ts";
import type { Device, Devices } from "../tailscale/devices.ts";
import { arrivalOf } from "./whoami.ts";

export interface JoiningHere {
  it: Joining;
  devices: Pick<Devices, "at">;
  /** What was sent from here to a joined computer, by its key id: what the keys are called, never one. */
  sent?: (id: string) => string[];
}
type Asked = { ip: string; headers: Record<string, unknown> };

/** The one address Tailscale passed on, or the device's own; null where more than one is named, for then it was passed on before. */
function addressOf({ ip, headers }: Asked): string | null {
  if (arrivalOf(headers, ip) === "direct") return ip;
  const forwarded = headers["x-forwarded-for"];
  return typeof forwarded === "string" && forwarded.trim() !== "" && !forwarded.includes(",") ? forwarded.trim() : null;
}

async function deviceOf(devices: JoiningHere["devices"], request: Asked): Promise<Device | null> {
  const address = addressOf(request);
  return address === null ? null : devices.at(address);
}

/** Another device of the same person, through `tailscale serve`; null for anything else. */
export async function otherDevice({ devices }: JoiningHere, request: Asked): Promise<Device | null> {
  if (arrivalOf(request.headers, request.ip) !== "relayed") return null;
  const device = await deviceOf(devices, request);
  return device?.own && !device.self ? device : null;
}

/** Why a press from there counts for nothing; null: it counts. On a computer that was never in a list nothing is asked, and nothing changes. */
export async function barredBy({ it, devices }: JoiningHere, request: Asked): Promise<"joined" | "whose" | null> {
  if (!it.asksWhose) return null;
  const device = await deviceOf(devices, request);
  if (!device) return "whose";
  return it.barred(device.id) ? "joined" : null;
}

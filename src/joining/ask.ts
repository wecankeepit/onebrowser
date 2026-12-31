/**
 * One request to another of the person's computers, on 443 with its own certificate (docs/joining-ceremony.md). The one place that sends any.
 *
 * Whatever isn't a plain answer in time is null, and nothing is said of an address.
 */
const LIMIT_MS = 10_000;
const ANSWER_MAX = 512 * 1024;

export async function askComputer(host: string, path: string, body: Record<string, unknown> | null, get: typeof fetch = fetch): Promise<Record<string, unknown> | null> {
  try {
    const answer = await get(`https://${host}${path}`, {
      method: body === null ? "GET" : "POST",
      ...(body === null ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      // Another place it is sent on to is not that computer.
      redirect: "error",
      signal: AbortSignal.timeout(LIMIT_MS),
    });
    if (!answer.ok || !answer.body) {
      await answer.body?.cancel();
      return null;
    }
    const parts: Uint8Array[] = [];
    let size = 0;
    const reader = answer.body.getReader();
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      size += next.value.length;
      if (size > ANSWER_MAX) {
        await reader.cancel();
        return null;
      }
      parts.push(next.value);
    }
    const said: unknown = JSON.parse(Buffer.concat(parts).toString("utf8"));
    return typeof said === "object" && said !== null && !Array.isArray(said) ? (said as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

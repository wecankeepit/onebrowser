/** A stand-in daemon for the tests of `docs/mini-off-check/*` (card G6): GET routes by path, 404 for the rest. Never a POST, as the scripts make none. */
import { createServer, type Server } from "node:http";

export interface StandIn {
  base: string;
  server: Server;
}

export async function standIn(routes: Record<string, unknown>): Promise<StandIn> {
  const server = createServer((request, response) => {
    const body = routes[request.url?.split("?")[0] ?? ""];
    if (body === undefined || body === null) {
      response.statusCode = 404;
      response.end("{}");
      return;
    }
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { base: `http://127.0.0.1:${(server.address() as { port: number }).port}`, server };
}

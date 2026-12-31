/** The routes of the guide at /ui/chrome.html, which walks a person through adding onebrowser's extension to Chrome (src/extension-folder.ts; docs/chrome-guide.md). */
import type { FastifyReply, FastifyRequest } from "fastify";
import { FolderRefusal, type ExtensionFolder } from "../extension-folder.ts";
import { sentFromElsewhere } from "./own-page.ts";
import { fromThisComputer } from "./sign-in.ts";

type Handler = (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

export function registerExtensionRoutes(
  app: { get: (path: string, handler: Handler) => unknown; post: (path: string, handler: Handler) => unknown },
  deps: { folder: ExtensionFolder; code: () => string; operatorHere: (request: FastifyRequest) => Promise<boolean> },
): void {
  const { folder } = deps;
  const forbidden = (reply: FastifyReply) => reply.code(403).send({ error: "forbidden" });

  const owners = (handler: Handler): Handler => async (request, reply) => {
    void reply.header("cache-control", "no-store");
    return (await deps.operatorHere(request)) ? handler(request, reply) : forbidden(reply);
  };
  const press = (act: () => void | Promise<void>): Handler =>
    owners(async (request, reply) => {
      if (sentFromElsewhere(request)) return forbidden(reply);
      if (!fromThisComputer(request)) return reply.code(409).send({ error: "not_here", message: "Open this page on the computer itself: that is where Chrome gets the folder." });
      try {
        await act();
        return await reply.send(folder.view());
      } catch (error) {
        const message = error instanceof FolderRefusal ? error.message : `The files couldn't be written to ${folder.folder}.`;
        return reply.code(409).send({ error: "not_done", message });
      }
    });
  app.get("/api/extension", owners(async (_request, reply) => reply.send(folder.view())));
  app.post("/api/extension/place", press(() => folder.place()));
  app.post("/api/extension/show", press(() => folder.show()));
  app.post("/api/extension/chrome", press(() => folder.guideInChrome(deps.code())));
}

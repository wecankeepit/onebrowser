/**
 * Card NK1 (contract proposals/node-keys.md): the routes behind the "Keys on your machines" page.
 *
 *   GET    /api/node-keys                         -> { node, ready, why, names, peers, you: { mayPress, why } }: names, times and codes only
 *   POST   /api/node-keys/peers/:node/confirm     { code }                    the owner's own press
 *   DELETE /api/node-keys/peers/:node                                         the owner's own press
 *   POST   /api/node-keys/peers/:node/send        { code, names, replace }    the owner's own press -> { results: [{ name, result }] }
 *   POST   /api/node-keys/pair                    {}                          the owner's own press: a new key pair for this machine
 *   DELETE /api/node-keys/held/:name                                          the owner's own press: a received name removed from this machine
 *   GET    /api/node-keys/lost                    -> { self, unreadable, computers, you }: which keys each other computer had (card LC)
 *   POST   /api/node-keys/lost/:node/replaced     { name, replaced }          the owner's own press: a note that a key was replaced, or not
 *   DELETE /api/node-keys/removed/:account                                    the owner's own press: a payment key typed here, for an account removed elsewhere
 *
 *   POST   /api/node-keys/offers/:id               { take }                   the owner's own press: another key for a name this machine has, from a joined computer
 *
 *   GET    /api/node-keys/press                   -> { mayPress, why, no, window }: whether a press from this page would count; shows no window
 *
 * **The owner's own press** is decided in press.ts: the owner's Tailscale login (`ui_identity`) on the page of this machine, or this computer's own page with a
 * yes in a window on its screen. The API token alone is not enough, from the machine itself either: agents hold it.
 *
 * **One name is let through on the token** (ruling 3): `ONEBROWSER_BOX_TEST`, exactly that and alone, made up by the sending daemon.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { LostComputers } from "../node-keys/lost.ts";
import { TEST_NAME } from "../node-keys/names.ts";
import { NodeKeysError, type NodeKeys } from "../node-keys/service.ts";
import { JoinError } from "../joining/joining.ts";
import { KeyStoreError } from "../payments/key-store.ts";
import { BridgeError } from "../seats/bridge/auth.ts";
import { codesMatch } from "../node-keys/pair.ts";
import { JOIN_NO } from "./joining.ts";
import { PRESS_NO, refusal, untilGone, type Press, type Presses, type Question } from "./press.ts";

export const NODE_KEYS_BODY_LIMIT = 16 * 1024;
/** More names than this are counted in the window, not listed. */
const NAMES_SAID = 6;

export function registerNodeKeysRoutes(app: FastifyInstance, keys: NodeKeys, presses: Pick<Presses, "may" | "press">, lost?: LostComputers): void {
  app.register(async (scope) => {
    // JSON and nothing else, so no form of another site's can be read as a press; a bad body is one fixed sentence.
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("application/json", { parseAs: "string", bodyLimit: NODE_KEYS_BODY_LIMIT }, (_request, body, done) => {
      try {
        done(null, body === "" ? {} : JSON.parse(body as string));
      } catch {
        done(new NodeKeysError(400, "bad_request", "the request could not be read"), undefined);
      }
    });
    scope.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
      const answer = (status: number, code: string, message: string) => reply.code(status).header("cache-control", "no-store").send({ error: code, message });
      if (error instanceof NodeKeysError) return answer(error.status, error.code, error.message);
      if (error instanceof JoinError) return answer(...([JOIN_NO[error.why][0], error.why, JOIN_NO[error.why][1]] as const));
      // The key store's own sentences are fixed text.
      if (error instanceof KeyStoreError) return answer(503, "key_store", error.message);
      if (error instanceof BridgeError) return answer(502, "bridge_failed", `the paired service did not answer as asked (status ${error.status})`);
      const status = error.statusCode && error.statusCode >= 400 && error.statusCode < 500 ? error.statusCode : 500;
      request.log.warn({ route: "node-keys", status }, "node-keys request refused");
      return answer(status, status === 500 ? "failed" : "bad_request", status === 500 ? "the request could not be completed" : "the request could not be read");
    });

    /** What the page is told of it. `window`: a question on this computer's screen comes with the press. */
    const you = async (request: FastifyRequest) => {
      const may: Press = await presses.may(request);
      return may.ok ? { mayPress: true, why: null, no: null, window: may.by === "here" } : { mayPress: false, why: PRESS_NO[may.why], no: may.why, window: false };
    };
    // A boolean, and the 403 sent here: a FastifyReply is thenable, so a helper must not return one (see payments.ts).
    const refuse = async (request: FastifyRequest, reply: FastifyReply, question: (() => Promise<Question>) | null): Promise<boolean> => {
      const press = await presses.press(request, question, untilGone(reply.raw));
      if (press.ok) return false;
      void reply.code(403).header("cache-control", "no-store").send(refusal(press.why));
      return true;
    };
    const bodyOf = (request: FastifyRequest): Record<string, unknown> => (typeof request.body === "object" && request.body !== null ? (request.body as Record<string, unknown>) : {});
    // What the windows say, from what this daemon knows; a request only picks which of it.
    interface Row {
      name: string;
      account?: { label: string } | null;
      received?: unknown;
      from?: string | null;
      label?: string;
    }
    interface Peer {
      node: string;
      /** A joined computer's name, and who let it in; one the config names is called by its node. */
      name?: string;
      letIn?: { by: string | null; at: string; first: boolean };
      state?: string;
      code?: string | null;
      names: Row[];
    }
    const known = async () => (await keys.view()) as { node: string; names: Row[]; accounts: Row[]; removedElsewhere: { id: string; label: string }[]; peers: Peer[] };
    const peerOf = async (node: string, code: unknown) => {
      const peer = (await known()).peers.find((one) => one.node === node);
      if (!peer) throw new NodeKeysError(404, "unknown_node", "this machine's config names no such node");
      if (!peer.code) throw new NodeKeysError(409, "no_key", `there is no code to compare with ${node} now`);
      if (!codesMatch(peer.code, code)) throw new NodeKeysError(409, "code_changed", "the code is no longer the one the page showed; look at both machines again");
      return { ...peer, code: peer.code, called: peer.name ?? peer.node };
    };
    const askConfirm = async (node: string, code: unknown): Promise<Question> => {
      const peer = await peerOf(node, code);
      return { what: `confirming ${peer.called}`, text: `Trust ${peer.called} with keys from this computer? Only if the Keys page on ${peer.called} shows this same code: ${peer.code}`, yes: "Confirm" };
    };
    const askSend = async (node: string, code: unknown, names: readonly string[], replace: boolean): Promise<Question> => {
      const peer = await peerOf(node, code);
      if (peer.state === "another") throw new NodeKeysError(409, "another", `this isn't the ${peer.called} you sent keys to before; compare the 16 characters on both screens first`);
      const rows = [...new Set(names)].map((name) => peer.names.find((row) => row.name === name));
      if (rows.length === 0) throw new NodeKeysError(400, "bad_names", "tick at least one name");
      const said = rows.map((row) => {
        if (!row) throw new NodeKeysError(400, "bad_names", "one of the names is not on this page any more; look at it again");
        return row.account ? row.account.label : row.name;
      });
      const more = said.length > NAMES_SAID ? ` and ${said.length - NAMES_SAID} more` : "";
      const list = `${said.slice(0, NAMES_SAID).join(", ")}${more}`;
      const { letIn, called } = peer;
      const fresh = letIn?.by && letIn.first ? ` New: let in by ${letIn.by} on ${new Date(letIn.at).toLocaleDateString("en-US", { day: "numeric", month: "long" })}. Nothing has been sent to it from here yet.` : "";
      const over = !replace ? "" : letIn ? ` Where ${called} already has another, it asks there first.` : ` What ${called} already has is replaced.`;
      return { what: `sending keys to ${called}`, text: `Send ${said.length === 1 ? "1 key" : `${said.length} keys`} to ${called}? ${list}.${fresh}${over}`, yes: "Send" };
    };
    const askRemove = async (name: string): Promise<Question> => {
      const { node, names, accounts } = await known();
      const row = names.find((one) => one.name === name && one.received) ?? accounts.find((one) => one.name === name && one.from);
      if (!row) throw new NodeKeysError(404, "unknown_name", "this computer has received no such key");
      return { what: "removing a received key", text: `Remove ${row.label ?? row.name} from ${node}?`, yes: "Remove" };
    };
    const askDelete = async (id: string): Promise<Question> => {
      const { node, removedElsewhere } = await known();
      const row = removedElsewhere.find((one) => one.id === id);
      if (!row) throw new NodeKeysError(404, "unknown_name", "no other computer asked for that key to be deleted");
      return { what: "deleting a key typed here", text: `Delete the key of ${row.label} from ${node}? It was typed here and can't be brought back.`, yes: "Delete" };
    };
    const askPair = async (): Promise<Question> => ({ what: "a new key pair", text: `Make a new key pair for ${(await known()).node}? Every other computer must then be compared and confirmed again.`, yes: "Make it" });
    const nodeOf = (request: FastifyRequest): string => String((request.params as { node?: unknown }).node ?? "");

    scope.get("/api/node-keys", async (request, reply) => {
      return reply.header("cache-control", "no-store").send({ ...(await keys.view()), you: await you(request) });
    });

    scope.get("/api/node-keys/press", async (request, reply) => reply.header("cache-control", "no-store").send(await you(request)));

    scope.post("/api/node-keys/peers/:node/confirm", async (request, reply) => {
      const { code } = bodyOf(request);
      if (await refuse(request, reply, () => askConfirm(nodeOf(request), code))) return reply;
      await keys.confirm(nodeOf(request), code);
      return reply.header("cache-control", "no-store").send({ confirmed: true });
    });

    scope.delete("/api/node-keys/peers/:node", async (request, reply) => {
      // No window: it only takes something back.
      if (await refuse(request, reply, null)) return reply;
      return reply.header("cache-control", "no-store").send({ unconfirmed: await keys.unconfirm(nodeOf(request)) });
    });

    scope.post("/api/node-keys/peers/:node/send", async (request, reply) => {
      const { code, names, replace } = bodyOf(request);
      const list = Array.isArray(names) && names.every((name): name is string => typeof name === "string") ? names : [];
      // The one door the token opens: the made-up name, exactly and alone.
      if (list.length === 1 && list[0] === TEST_NAME) return reply.header("cache-control", "no-store").send({ results: await keys.sendTest(nodeOf(request)) });
      if (await refuse(request, reply, () => askSend(nodeOf(request), code, list, replace === true))) return reply;
      return reply.header("cache-control", "no-store").send({ results: await keys.send(nodeOf(request), { code, names: list, replace: replace === true }) });
    });

    scope.post("/api/node-keys/offers/:id", async (request, reply) => {
      const id = String((request.params as { id?: unknown }).id ?? "");
      const { take } = bodyOf(request);
      if (typeof take !== "boolean") throw new NodeKeysError(400, "bad_request", "the request could not be read");
      // Keeping one's own needs no window: nothing changes here.
      const question = async (): Promise<Question> => {
        const { from, label } = keys.offer(id);
        return { what: "taking another key in place of the one here", text: `${from} sends another key for ${label}. Take it in place of yours? The one here now can't be brought back.`, yes: "Take it" };
      };
      if (await refuse(request, reply, take ? question : null)) return reply;
      return reply.header("cache-control", "no-store").send(await keys.answerOffer(id, take));
    });

    if (lost) {
      scope.get("/api/node-keys/lost", async (request, reply) => {
        return reply.header("cache-control", "no-store").send({ ...(await lost.view()), you: await you(request) });
      });

      scope.post("/api/node-keys/lost/:node/replaced", async (request, reply) => {
        // No window: it is a note.
        if (await refuse(request, reply, null)) return reply;
        const { name, replaced } = bodyOf(request);
        if (typeof name !== "string" || typeof replaced !== "boolean") throw new NodeKeysError(400, "bad_request", "the request could not be read");
        if (lost.unreadable) throw new NodeKeysError(409, "unreadable", "lost-computers.json in the data folder could not be read, so nothing is noted");
        if (!lost.note(nodeOf(request), name, replaced)) throw new NodeKeysError(404, "unknown_key", "that computer has not said it had such a key");
        return reply.header("cache-control", "no-store").send({ replaced });
      });
    }

    scope.post("/api/node-keys/pair", async (request, reply) => {
      if (await refuse(request, reply, askPair)) return reply;
      await keys.newPair();
      return reply.header("cache-control", "no-store").send({ made: true });
    });

    scope.delete("/api/node-keys/removed/:account", async (request, reply) => {
      const account = String((request.params as { account?: unknown }).account ?? "");
      if (await refuse(request, reply, () => askDelete(account))) return reply;
      return reply.header("cache-control", "no-store").send({ removed: await keys.deleteAsked(account) });
    });

    scope.delete("/api/node-keys/held/:name", async (request, reply) => {
      const name = String((request.params as { name?: unknown }).name ?? "");
      if (name !== TEST_NAME && (await refuse(request, reply, () => askRemove(name)))) return reply;
      return reply.header("cache-control", "no-store").send({ removed: await keys.remove(name) });
    });
  });
}

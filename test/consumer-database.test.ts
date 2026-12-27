import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { pino } from "pino";
import { FirestoreRequests } from "../src/consumers/googlong/firestore.ts";

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const credential = { type: "service_account", project_id: "a-test-project", client_email: "queue@a-test-project.iam.gserviceaccount.com", private_key: privateKey };
const logger = pino({ level: "silent" });

describe("a consumer's named Firestore database (card v1)", () => {
  it("opens the named database where the block names one, and the default where it does not", () => {
    const named = new FirestoreRequests({ name: "vtour", projectId: "a-test-project", database: "onebrowser", credential, collection: "onebrowser/v1/requests", logger });
    const plain = new FirestoreRequests({ name: "googlong", projectId: "a-test-project", credential, collection: "onebrowser/v1/requests", logger });
    expect(named.database).toBe("onebrowser");
    expect(plain.database).toBe("(default)");
  });
});

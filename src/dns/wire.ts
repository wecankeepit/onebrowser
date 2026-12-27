/**
 * Just enough DNS wire format to answer A and AAAA.
 *
 * Written out rather than taken from a library, because the responder does one
 * thing — say "the mini" for a handful of names and refuse everything else —
 * and a DNS library is a large amount of parsing code accepting packets from
 * anything on the tailnet. What is here reads a question, builds an answer, and
 * refuses anything it does not recognise, which is the whole job.
 *
 * RFC 1035 §4 for the header and question, §3.4.1 for A, RFC 3596 for AAAA.
 */

/** The record types this answers. Everything else is a question we do not take. */
export const TYPE_A = 1;
export const TYPE_AAAA = 28;
export const CLASS_IN = 1;

/** RFC 1035 §4.1.1 RCODEs, the three this uses. */
export const RCODE_OK = 0;
export const RCODE_SERVFAIL = 2;
export const RCODE_REFUSED = 5;

export interface Question {
  id: number;
  /** The name, lowercased, without the trailing dot. */
  name: string;
  type: number;
  qclass: number;
  /** Whether the client asked for recursion, echoed back in the answer. */
  recursionDesired: boolean;
  /** Where the question ended, so an answer can quote the bytes verbatim. */
  questionEnd: number;
}

/**
 * Read the first question out of a query.
 *
 * Returns null for anything malformed, truncated, compressed in the question
 * (which no client does), or carrying no questions at all. A responder on a
 * network port should decline what it does not understand rather than guess.
 */
export function readQuestion(packet: Buffer): Question | null {
  if (packet.length < 12) return null;
  const id = packet.readUInt16BE(0);
  const flags = packet.readUInt16BE(2);
  const isResponse = (flags & 0x8000) !== 0;
  const opcode = (flags >> 11) & 0xf;
  const qdcount = packet.readUInt16BE(4);
  if (isResponse || opcode !== 0 || qdcount < 1) return null;

  const labels: string[] = [];
  let offset = 12;
  for (;;) {
    if (offset >= packet.length) return null;
    const length = packet[offset]!;
    if (length === 0) {
      offset += 1;
      break;
    }
    // A pointer in a question is not a thing real clients send, and following
    // one is how a parser gets talked into a loop.
    if ((length & 0xc0) !== 0) return null;
    offset += 1;
    if (offset + length > packet.length) return null;
    labels.push(packet.subarray(offset, offset + length).toString("latin1"));
    offset += length;
    if (labels.length > 127) return null;
  }
  if (offset + 4 > packet.length) return null;

  return {
    id,
    name: labels.join(".").toLowerCase(),
    type: packet.readUInt16BE(offset),
    qclass: packet.readUInt16BE(offset + 2),
    recursionDesired: (flags & 0x0100) !== 0,
    questionEnd: offset + 4,
  };
}

function header(question: Question, answers: number, rcode: number): Buffer {
  const buffer = Buffer.alloc(12);
  buffer.writeUInt16BE(question.id, 0);
  // QR=1 response, AA=1 authoritative for what we answer, RA=0 (we do not
  // recurse for anyone), RD echoed because RFC 1035 says to echo it.
  let flags = 0x8000 | 0x0400 | rcode;
  if (question.recursionDesired) flags |= 0x0100;
  buffer.writeUInt16BE(flags, 2);
  buffer.writeUInt16BE(1, 4);
  buffer.writeUInt16BE(answers, 6);
  return buffer;
}

/** The 4 or 16 bytes of an address, or null if it is not one of that family. */
export function addressBytes(address: string, type: number): Buffer | null {
  if (type === TYPE_A) {
    const parts = address.split(".");
    if (parts.length !== 4) return null;
    const bytes = parts.map((p) => Number(p));
    if (bytes.some((b) => !Number.isInteger(b) || b < 0 || b > 255)) return null;
    return Buffer.from(bytes);
  }
  if (type === TYPE_AAAA) {
    // Only the full and `::`-compressed forms a tailnet address actually takes.
    const halves = address.split("::");
    if (halves.length > 2) return null;
    const head = halves[0] === "" ? [] : halves[0]!.split(":").filter((g) => g.length > 0);
    const tail = halves.length === 2 && halves[1] !== "" ? halves[1]!.split(":") : [];
    const missing = 8 - head.length - tail.length;
    if (halves.length === 1 && head.length !== 8) return null;
    if (missing < 0) return null;
    const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail];
    if (groups.length !== 8) return null;
    const buffer = Buffer.alloc(16);
    for (let i = 0; i < 8; i += 1) {
      const value = Number.parseInt(groups[i]!, 16);
      if (!Number.isInteger(value) || value < 0 || value > 0xffff) return null;
      buffer.writeUInt16BE(value, i * 2);
    }
    return buffer;
  }
  return null;
}

/**
 * An answer carrying one address, or a refusal.
 *
 * The question section is copied byte for byte from the query, and the answer's
 * name is the compression pointer to it — which is both smaller and impossible
 * to get subtly wrong by re-encoding a name the client already sent.
 */
export function answer(
  packet: Buffer,
  question: Question,
  address: string,
  ttlSeconds: number,
): Buffer {
  const rdata = addressBytes(address, question.type);
  if (!rdata) return refuse(packet, question);

  const questionBytes = packet.subarray(12, question.questionEnd);
  const record = Buffer.alloc(12 + rdata.length);
  record.writeUInt16BE(0xc00c, 0); // pointer to the question's name at offset 12
  record.writeUInt16BE(question.type, 2);
  record.writeUInt16BE(CLASS_IN, 4);
  record.writeUInt32BE(ttlSeconds, 6);
  record.writeUInt16BE(rdata.length, 10);
  rdata.copy(record, 12);

  return Buffer.concat([header(question, 1, RCODE_OK), questionBytes, record]);
}

/** No answer, and a reason: this responder does not serve that name. */
export function refuse(packet: Buffer, question: Question, rcode = RCODE_REFUSED): Buffer {
  return Buffer.concat([header(question, 0, rcode), packet.subarray(12, question.questionEnd)]);
}

/** An answer with no records: the name exists here, this type does not. */
export function empty(packet: Buffer, question: Question): Buffer {
  return Buffer.concat([header(question, 0, RCODE_OK), packet.subarray(12, question.questionEnd)]);
}

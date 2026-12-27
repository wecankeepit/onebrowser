import type { CheckFetch } from "../src/payments/check.ts";

/**
 * A provider's check as the proof of card P2e wants it to behave: it refuses any key it does not know. The tests' own keys
 * all begin MADEUP; the daemon's made-up key for a proof never does, so it is the one refused (401). Every other call goes
 * to `inner`, which says what a good key gets.
 */
export function refusingStrangers(inner: CheckFetch): CheckFetch {
  return async (url, init) => {
    const known = Object.values(init.headers).some((value) => value.includes("MADEUP"));
    return known ? inner(url, init) : { status: 401, json: async () => ({}) };
  };
}

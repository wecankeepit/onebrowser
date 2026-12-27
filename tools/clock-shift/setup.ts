// Vitest setup (card w1-clocks): moves the wall clock to FAKE_NOW and lets it run on, in node and in every jsdom window, so a test that fixes its own clock but leaves a
// default `new Date()` somewhere shows itself. A Proxy over the real Date, so a Date that crosses structuredClone is still `instanceof Date`.
import { JSDOM } from "jsdom";

const target = process.env["FAKE_NOW"] ? Date.parse(process.env["FAKE_NOW"]) : NaN;
const shift = (Real: DateConstructor, offset: number): DateConstructor =>
  new Proxy(Real, {
    construct: (t, args, nt) => Reflect.construct(t, args.length === 0 ? [Real.now() + offset] : args, nt),
    get: (t, p, r) => (p === "now" ? () => Real.now() + offset : Reflect.get(t, p, r)),
  });

if (Number.isFinite(target)) {
  const offset = target - Date.now();
  (globalThis as { Date: unknown }).Date = shift(Date, offset);
  const own = Object.getOwnPropertyDescriptor(JSDOM.prototype, "window")!;
  const done = new WeakSet<object>();
  Object.defineProperty(JSDOM.prototype, "window", {
    configurable: true,
    get(this: unknown) {
      const w = own.get!.call(this) as unknown as { Date: DateConstructor };
      if (!done.has(w)) {
        done.add(w);
        w.Date = shift(w.Date, offset);
      }
      return w;
    },
  });
}

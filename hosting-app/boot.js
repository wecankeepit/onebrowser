/**
 * Card NU4, NU5: what both halves do on loading. Addresses of the stand-in: ?state=<name>&system=mac|windows|linux|phone&theme=dark|light&controls=0
 */
import { canSeal } from "../src/home/seal.js";
import { detectSystem } from "./screens.js";
import { FRONT, SOURCE } from "./site.js";
import { standIn, STATES } from "./stand-in.js";

export async function boot() {
  const params = new URLSearchParams(location.search);
  const theme = params.get("theme");
  if (theme === "dark" || theme === "light") document.documentElement.dataset.theme = theme;
  const cloud = standIn({
    state: STATES.includes(params.get("state")) ? params.get("state") : null,
    system: params.get("system") ?? detectSystem(navigator.userAgent, navigator.maxTouchPoints),
    storage: sessionStorage,
  });
  if (SOURCE) cloud.data.source = SOURCE;
  cloud.data.front = FRONT;
  if (!(await canSeal())) cloud.data.canSeal = false;
  return cloud;
}

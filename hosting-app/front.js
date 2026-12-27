/** The first address's entry (front.html). It loads nothing that signs in or reaches a cloud (test/hosting-app.test.ts). */
import { mount } from "./draw.js";
import { view } from "./front-views.js";
import { startRecording } from "./recording.js";
import { detectSystem } from "./screens.js";
import { APP, LOCAL_PORT, PACKAGES, SOURCE, VISITS } from "./site.js";

const params = new URLSearchParams(location.search);
const theme = params.get("theme");
if (theme === "dark" || theme === "light") document.documentElement.dataset.theme = theme;
const data = { system: params.get("system") ?? detectSystem(navigator.userAgent, navigator.maxTouchPoints), app: APP, packages: PACKAGES, source: SOURCE, port: LOCAL_PORT };
const ui = { page: location.hash === "#tailscale" ? "tailscale" : "home" };
// Off unless whoever publishes this page switched it on (site.js).
const recorder = VISITS ? startRecording({ data }) : null;
mount({ cloud: { data, ui, now: () => Date.now(), keep() {}, do: (action) => recorder?.do(action), subscribe() {}, tick() {}, events: [] }, view, side: "connect", other: "./" });

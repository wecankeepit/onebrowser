/**
 * Card NU4, NU5: draws a page's screens and takes the presses. `cloud` is what the page knows and can do: the stand-in or the real one
 * (the first address has neither sign-in nor cloud). A screen of the other half is that half's page.
 */
import { sideOf } from "./screens.js";

/** Tree to elements. Text goes in as text nodes only, never as HTML. */
function element(spec) {
  if (typeof spec === "string") return document.createTextNode(spec);
  const made = document.createElement(spec.tag);
  for (const [name, value] of Object.entries(spec.attrs)) made.setAttribute(name, value);
  made.append(...spec.children.map(element));
  if (spec.value !== undefined) made.value = spec.value;
  return made;
}

export function mount({ cloud, view, side, other, go = (address) => location.replace(address) }) {
  const { ui } = cloud;
  const root = document.getElementById("app");
  let drawn = "";
  let shown = "";
  let leaving = false;

  function draw() {
    if (leaving) return;
    const { screen, tree } = view(cloud.data, ui, cloud.now());
    if (sideOf(screen) !== side) {
      leaving = true;
      cloud.keep();
      const carried = new URLSearchParams(location.search);
      carried.delete("state");
      go(`${other}${carried.size ? `?${carried}` : ""}`);
      return;
    }
    // The same screen is left alone, so typing and focus are not lost when nothing on it changed.
    const same = JSON.stringify(tree, (key, value) => (key === "value" && value === ui.draft ? "" : value));
    if (same === drawn) return;
    drawn = same;
    root.replaceChildren(element(tree));
    if (screen !== shown && shown) root.querySelector("h1")?.focus();
    shown = screen;
    document.body.dataset.screen = screen;
  }

  root.addEventListener("click", (event) => {
    const pressed = event.target.closest("button[data-action]");
    if (!pressed) return;
    const { action, system, index } = pressed.dataset;
    if (action === "pick") {
      ui.system = system;
    } else if (action === "computers" || action === "home") {
      ui.page = action;
      ui.removing = null;
      ui.removingBrowser = null;
    } else if (action === "removeBrowser") {
      ui.removingBrowser = Number(index);
    } else if (action === "keepBrowser") {
      ui.removingBrowser = null;
    } else if (action === "remove") {
      ui.removing = Number(index);
    } else if (action === "keep") {
      ui.removing = null;
    } else if (action === "tailscale") {
      ui.page = "tailscale";
    } else if (action === "askDelete") {
      ui.page = "delete";
    } else if (action === "keepAll") {
      ui.page = "home";
    } else if (action === "copy") {
      navigator.clipboard?.writeText(new URL(".", location.href).href).then(() => {
        ui.copied = true;
        draw();
      }, () => {});
    } else if (action === "copyCommand") {
      navigator.clipboard?.writeText(root.querySelector(".command").textContent).then(() => {
        pressed.textContent = "Copied";
      }, () => {});
    } else {
      cloud.do(action);
    }
    cloud.keep();
    draw();
  });

  root.addEventListener("input", (event) => {
    if (event.target.name === "question") ui.draft = event.target.value;
  });

  root.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = ui.draft.trim();
    if (!text) return;
    ui.asked = true;
    cloud.do("ask", { text });
  });

  const bar = document.getElementById("stand-in");
  if (bar && cloud.events.length && new URLSearchParams(location.search).get("controls") !== "0") {
    bar.hidden = false;
    for (const name of cloud.events) {
      const press = document.createElement("button");
      press.type = "button";
      press.textContent = name;
      press.addEventListener("click", () => cloud.happen(name));
      bar.append(press);
    }
  }

  cloud.subscribe(draw);
  draw();
  setInterval(cloud.tick, 10_000);
}

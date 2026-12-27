/**
 * What a leased tab can be asked to do, as CDP calls, M33 piece 2.
 *
 * The primitives only: no policy and no logging here (leases.ts decides and
 * records). Everything goes through the tab's own CDP session, the same way
 * the live view drives a page, so nothing raises a window and nothing needs
 * the tab to be in front.
 *
 * Refs are the page's accessibility tree, numbered: `read_page` reads the tree
 * and gives every control a number, and a click or a type names that number.
 * A ref holds the node's backend id, so it stays good until the page changes
 * underneath it, and a stale one fails with a sentence rather than clicking
 * whatever is there now.
 */
import type { CDPSession, Page } from "playwright-core";

/** Roles a person acts on: these get a ref. */
export const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "checkbox",
  "radio",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "option",
  "switch",
  "slider",
  "spinbutton",
  "listbox",
  "treeitem",
]);

/** Roles that carry no meaning of their own: their children are printed in their place. */
const TRANSPARENT_ROLES = new Set(["none", "generic", "presentation", "InlineTextBox", "LineBreak", "RootWebArea", "group"]);

/** Enough of a long page to act on, small enough to send back whole. */
export const READ_PAGE_MAX_CHARS = 40_000;

export interface RefInfo {
  backendNodeId: number;
  role: string;
  name: string;
}

export interface PageRead {
  text: string;
  refs: Map<number, RefInfo>;
  truncated: boolean;
}

interface AxValue {
  value?: unknown;
}
interface AxNode {
  nodeId: string;
  ignored?: boolean;
  role?: AxValue;
  name?: AxValue;
  value?: AxValue;
  childIds?: string[];
  backendDOMNodeId?: number;
}

/** The accessibility tree as an indented text outline, controls numbered. Exported for tests. */
export function outline(nodes: readonly AxNode[], maxChars = READ_PAGE_MAX_CHARS): PageRead {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const refs = new Map<number, RefInfo>();
  const lines: string[] = [];
  let length = 0;
  let truncated = false;

  const push = (line: string): void => {
    if (truncated) return;
    if (length + line.length + 1 > maxChars) {
      truncated = true;
      return;
    }
    lines.push(line);
    length += line.length + 1;
  };

  const visit = (id: string, depth: number, parentName: string): void => {
    if (truncated || depth > 60) return;
    const node = byId.get(id);
    if (!node) return;
    const role = String(node.role?.value ?? "");
    const name = String(node.name?.value ?? "").replace(/\s+/g, " ").trim();
    const children = node.childIds ?? [];
    const indent = "  ".repeat(depth);

    if (node.ignored || TRANSPARENT_ROLES.has(role)) {
      for (const child of children) visit(child, depth, parentName);
      return;
    }
    if (role === "StaticText") {
      if (name && name !== parentName) push(`${indent}${name}`);
      return;
    }
    if (INTERACTIVE_ROLES.has(role) && node.backendDOMNodeId !== undefined) {
      const ref = refs.size + 1;
      refs.set(ref, { backendNodeId: node.backendDOMNodeId, role, name });
      const value = node.value?.value;
      const shown = typeof value === "string" && value.length > 0 ? ` = "${value.slice(0, 120)}"` : "";
      push(`${indent}[${ref}] ${role}${name ? ` "${name}"` : ""}${shown}`);
      // A control's own text is its name; its children only repeat it.
      for (const child of children) visit(child, depth + 1, name);
      return;
    }
    if (name) {
      push(`${indent}${role} "${name}"`);
      for (const child of children) visit(child, depth + 1, name);
      return;
    }
    for (const child of children) visit(child, depth, parentName);
  };

  const root = nodes[0];
  if (root) visit(root.nodeId, 0, "");
  return { text: lines.join("\n"), refs, truncated };
}

const KEYS: Record<string, { key: string; code: string; keyCode: number; text?: string }> = {
  Enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  Tab: { key: "Tab", code: "Tab", keyCode: 9 },
  Escape: { key: "Escape", code: "Escape", keyCode: 27 },
  Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  Delete: { key: "Delete", code: "Delete", keyCode: 46 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  PageUp: { key: "PageUp", code: "PageUp", keyCode: 33 },
  PageDown: { key: "PageDown", code: "PageDown", keyCode: 34 },
  Home: { key: "Home", code: "Home", keyCode: 36 },
  End: { key: "End", code: "End", keyCode: 35 },
  Space: { key: " ", code: "Space", keyCode: 32, text: " " },
};

export const KEY_NAMES = Object.keys(KEYS);

export class TaskTab {
  readonly page: Page;
  readonly cdp: CDPSession;
  readonly targetId: string;

  constructor(page: Page, cdp: CDPSession, targetId: string) {
    this.page = page;
    this.cdp = cdp;
    this.targetId = targetId;
  }

  url(): string {
    return this.page.url();
  }

  async title(): Promise<string | null> {
    return this.page.title().catch(() => null);
  }

  /** A JPEG of what the tab shows, at most `maxWidth` CSS pixels wide. */
  async screenshot(maxWidth = 1280, quality = 60): Promise<Buffer> {
    const metrics = (await this.cdp.send("Page.getLayoutMetrics")) as {
      cssVisualViewport: { pageX: number; pageY: number; clientWidth: number; clientHeight: number };
    };
    const view = metrics.cssVisualViewport;
    const scale = Math.min(1, maxWidth / Math.max(1, view.clientWidth));
    const shot = (await this.cdp.send("Page.captureScreenshot", {
      format: "jpeg",
      quality,
      clip: { x: view.pageX, y: view.pageY, width: view.clientWidth, height: view.clientHeight, scale },
    })) as { data: string };
    return Buffer.from(shot.data, "base64");
  }

  async read(): Promise<PageRead> {
    await this.cdp.send("Accessibility.enable").catch(() => undefined);
    const tree = (await this.cdp.send("Accessibility.getFullAXTree")) as { nodes: AxNode[] };
    return outline(tree.nodes);
  }

  /** A node's link target, resolved against the page, if it is or sits inside a link. */
  async hrefOf(backendNodeId: number): Promise<string | null> {
    try {
      const described = (await this.cdp.send("DOM.describeNode", { backendNodeId, depth: 0 })) as {
        node: { attributes?: string[] };
      };
      const attributes = described.node.attributes ?? [];
      const at = attributes.indexOf("href");
      if (at < 0 || at + 1 >= attributes.length) return null;
      return new URL(attributes[at + 1]!, this.url()).toString();
    } catch {
      return null;
    }
  }

  /** What is under a point: the nearest control and its name, for a click by coordinates. */
  async controlAt(x: number, y: number): Promise<{ backendNodeId: number; role: string; name: string } | null> {
    try {
      const hit = (await this.cdp.send("DOM.getNodeForLocation", { x: Math.round(x), y: Math.round(y) })) as {
        backendNodeId: number;
      };
      const tree = (await this.cdp.send("Accessibility.getPartialAXTree", {
        backendNodeId: hit.backendNodeId,
        fetchRelatives: true,
      })) as { nodes: AxNode[] };
      // Self first, then ancestors: the first one a person would call a control.
      const chain = [...tree.nodes].reverse();
      const control =
        chain.find((n) => INTERACTIVE_ROLES.has(String(n.role?.value ?? "")) && n.backendDOMNodeId !== undefined) ??
        chain.find((n) => String(n.name?.value ?? "").trim() && n.backendDOMNodeId !== undefined);
      if (!control || control.backendDOMNodeId === undefined) return { backendNodeId: hit.backendNodeId, role: "", name: "" };
      return {
        backendNodeId: control.backendDOMNodeId,
        role: String(control.role?.value ?? ""),
        name: String(control.name?.value ?? "").trim(),
      };
    } catch {
      return null;
    }
  }

  async centreOf(backendNodeId: number): Promise<{ x: number; y: number }> {
    await this.cdp.send("DOM.scrollIntoViewIfNeeded", { backendNodeId }).catch(() => undefined);
    const box = (await this.cdp.send("DOM.getBoxModel", { backendNodeId })) as { model: { content: number[] } };
    const q = box.model.content;
    return { x: (q[0]! + q[2]! + q[4]! + q[6]!) / 4, y: (q[1]! + q[3]! + q[5]! + q[7]!) / 4 };
  }

  async clickAt(x: number, y: number): Promise<void> {
    const at = { x, y, button: "left" as const, clickCount: 1 };
    await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await this.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at });
    await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at });
  }

  async focus(backendNodeId: number): Promise<void> {
    await this.cdp.send("DOM.focus", { backendNodeId });
  }

  async insertText(text: string): Promise<void> {
    await this.cdp.send("Input.insertText", { text });
  }

  async key(name: string): Promise<void> {
    const key = KEYS[name];
    if (!key) throw new Error(`no key called ${name}; one of ${KEY_NAMES.join(", ")}`);
    const base = { key: key.key, code: key.code, windowsVirtualKeyCode: key.keyCode, nativeVirtualKeyCode: key.keyCode };
    await this.cdp.send("Input.dispatchKeyEvent", { type: "keyDown", ...base, ...(key.text ? { text: key.text } : {}) });
    await this.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  }

  async scroll(deltaY: number): Promise<void> {
    const metrics = (await this.cdp.send("Page.getLayoutMetrics")) as {
      cssVisualViewport: { clientWidth: number; clientHeight: number };
    };
    const x = metrics.cssVisualViewport.clientWidth / 2;
    const y = metrics.cssVisualViewport.clientHeight / 2;
    await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY });
  }

  async navigate(url: string, timeoutMs = 20_000): Promise<void> {
    await this.page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
  }

  async back(): Promise<void> {
    await this.page.goBack({ waitUntil: "domcontentloaded", timeout: 10_000 }).catch(() => undefined);
  }

  async setFiles(backendNodeId: number, files: string[]): Promise<void> {
    await this.cdp.send("DOM.setFileInputFiles", { backendNodeId, files });
  }

  /** Waits until the page's text contains `text`, or the time runs out. */
  async waitForText(text: string, timeoutMs: number): Promise<boolean> {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const result = (await this.cdp
        .send("Runtime.evaluate", { expression: "document.body ? document.body.innerText : ''", returnByValue: true })
        .catch(() => ({ result: { value: "" } }))) as { result: { value?: unknown } };
      if (String(result.result.value ?? "").includes(text)) return true;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return false;
  }

  async close(): Promise<void> {
    await this.cdp.detach().catch(() => undefined);
    await this.page.close().catch(() => undefined);
  }
}

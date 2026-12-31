// onebrowser: a finished reply's elements as markdown, for page.js. Reads only; the answer is {text, counts}.
//
// The page's own "Copy response" gives nothing to a script's click, so the text is made from what the page shows: headings, lists, tables, code with its
// language, quotes, links, emphasis, and math where the page carries its source. What it doesn't know it reads as plain text and counts, by kind and
// number only, so a turn's record says what the page held without a word of it.
globalThis.onebrowserMarkdown = (root, skip) => {
  const counts = {};
  const add = (name, n = 1) => (counts[name] = (counts[name] || 0) + n);
  const BLOCKS = "address,article,aside,blockquote,details,div,dl,dt,dd,figure,figcaption,footer,h1,h2,h3,h4,h5,h6,header,hr,li,main,ol,p,pre,section,summary,table,ul";
  const INLINE = "a,abbr,b,bdi,br,cite,code,del,em,i,img,ins,kbd,mark,q,s,samp,small,span,strong,sub,sup,time,u,var,wbr";
  // Controls, icons (an icon font's glyph is a word) and what the page itself hides from a reader; and the site's own interface in the reply.
  const LEFT_OUT = ["button", "[role=button]", "svg", "mat-icon", "style", "script", "noscript", "template", "select", "textarea", "[hidden]", "[aria-hidden=true]", ...skip.filter(Boolean)].join(",");

  /** The TeX of a formula's outermost element, as the page carries it: KaTeX's annotation, or an attribute. */
  const texOf = (el) => {
    if (el.hasAttribute("data-math")) return el.getAttribute("data-math");
    if (!el.matches(".katex-display, .katex, math, mjx-container")) return null;
    return el.querySelector('annotation[encoding="application/x-tex"]')?.textContent ?? null;
  };
  const isDisplay = (el) => el.matches(".katex-display, .math-block, div[data-math], math[display=block]") || el.querySelector(".katex-display, math[display=block]") !== null;
  const leftOut = (el) => el.matches(LEFT_OUT) || getComputedStyle(el).display === "none";
  const isBlock = (el) => el.matches(BLOCKS) || (texOf(el) !== null ? isDisplay(el) : el.querySelector(`${BLOCKS},.katex-display`) !== null);
  const note = (el) => {
    if (!el.matches(`${BLOCKS},${INLINE},input`)) add("unknown");
  };

  /** Code as it stands: line breaks kept, a <br> as one. */
  const raw = (node) => {
    if (node.nodeType === 3) return node.data;
    if (node.nodeType !== 1) return "";
    return node.tagName === "BR" ? "\n" : [...node.childNodes].map(raw).join("");
  };
  /** A run in marks, its outer spaces kept outside them. */
  const marked = (text, mark) => {
    const [, before, inner, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
    return inner ? `${before}${mark}${inner}${mark}${after}` : text;
  };
  const ticks = (text, least) => "`".repeat(Math.max(least, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));

  const inline = (node) => {
    if (node.nodeType === 3) return /^pre/.test(getComputedStyle(node.parentElement).whiteSpace) ? node.data.replace(/[^\S\n]+/g, " ") : node.data.replace(/\s+/g, " ");
    if (node.nodeType !== 1) return "";
    const tex = texOf(node);
    if (tex !== null) return add("math"), `$${tex.trim()}$`;
    if (leftOut(node)) return "";
    note(node);
    const inside = () => [...node.childNodes].map(inline).join("");
    switch (node.tagName.toLowerCase()) {
      case "br":
        return "  \n";
      case "img":
        return add("img"), "";
      case "strong":
      case "b":
        return node.parentElement.closest("strong,b") && root.contains(node.parentElement.closest("strong,b")) ? inside() : marked(inside(), "**");
      case "em":
      case "i":
        return marked(inside(), "*");
      case "del":
      case "s":
        return marked(inside(), "~~");
      case "code": {
        const text = raw(node).replace(/\s*\n\s*/g, " ");
        const mark = ticks(text, 1);
        const room = /^`|`$/.test(text) ? " " : "";
        return text ? `${mark}${room}${text}${room}${mark}` : "";
      }
      case "a": {
        const text = inside();
        if (!text.trim() || !/^(https?|mailto):/.test(node.href)) return text;
        add("links");
        const href = node.href.replace(/\(/g, "%28").replace(/\)/g, "%29");
        return text.trim() === node.getAttribute("href") ? text : text.replace(/^(\s*)([\s\S]*?)(\s*)$/, (_, a, t, b) => `${a}[${t.replace(/[[\]]/g, "\\$&")}](${href})${b}`);
      }
      case "math":
      case "mjx-container":
        return add("mathBare"), node.textContent.trim();
      default:
        return inside();
    }
  };
  const tidy = (text) => text.replace(/ *\n */g, (gap) => (gap.startsWith("  \n") ? "  \n" : "\n")).replace(/(?<=\S) {2,}(?=\S)/g, " ").trim();

  const fence = (pre, label) => {
    add("code");
    const code = raw(pre).replace(/\n+$/, "");
    const named = /(?:^|\s)lang(?:uage)?-([\w+#.-]+)/.exec(`${pre.className} ${pre.querySelector("code")?.className ?? ""}`)?.[1] ?? pre.getAttribute("data-language") ?? label ?? "";
    if (named) add("codeNamed");
    const mark = ticks(code, 3);
    return `${mark}${named.toLowerCase().replace(/\s+/g, "-")}\n${code}\n${mark}`;
  };
  /** A code block's own frame: one <pre>, a control, and at most a language's name beside it. Null where it is anything else. */
  const frameOf = (el) => {
    const pres = el.querySelectorAll("pre");
    if (pres.length !== 1 || !(el.localName === "code-block" || el.querySelector("button")) || el.querySelector("p,li,h1,h2,h3,h4,h5,h6,table")) return null;
    const beside = (node) => (node === pres[0] ? "" : node.nodeType === 3 ? node.data : node.nodeType !== 1 || leftOut(node) ? "" : [...node.childNodes].map(beside).join(" "));
    const label = beside(el).replace(/\s+/g, " ").trim();
    return /^(?:[\w+#.-]{1,20}(?: [\w+#.-]{1,12})?)?$/.test(label) ? { pre: pres[0], label } : null;
  };

  const table = (el) => {
    add("tables");
    const cell = (c) => [tidy([...c.childNodes].map(inline).join("")).replace(/\|/g, "\\|").replace(/ *\n/g, "<br>"), ...Array(Math.max(0, c.colSpan - 1)).fill("")];
    const rows = [...el.rows].map((r) => [...r.cells].flatMap(cell));
    const wide = Math.max(0, ...rows.map((r) => r.length));
    if (!wide) return [];
    const line = (r) => `| ${[...r, ...Array(wide - r.length).fill("")].join(" | ")} |`;
    const caption = el.caption ? tidy(inline(el.caption)) : "";
    return [...(caption ? [caption] : []), [line(rows[0]), line(Array(wide).fill("---")), ...rows.slice(1).map(line)].join("\n")];
  };

  const list = (el) => {
    add("lists");
    let n = el.localName === "ol" ? el.start : 0;
    const items = [];
    for (const li of el.children) {
      if (leftOut(li)) continue;
      // A list put straight into a list, as some editors write it, belongs to the item before it.
      const nested = li.matches("ul,ol");
      const mark = nested ? "  " : el.localName === "ol" ? `${li.value > 0 ? (n = li.value) : n}. ` : "- ";
      if (!nested) add("items"), n++;
      const box = li.querySelector(":scope > input[type=checkbox], :scope > p > input[type=checkbox]");
      const parts = nested ? [list(li)] : blocks(li);
      const body = parts.reduce((all, part) => (all === "" ? part : `${all}${/^(?:- |\d+\. )/.test(part) ? "\n" : "\n\n"}${part}`), "");
      items.push(`${mark}${box ? (box.checked ? "[x] " : "[ ] ") : ""}${body.replace(/\n(?=[^\n])/g, `\n${" ".repeat(mark.length)}`)}`);
    }
    return items.join("\n");
  };

  /** An element's content as blocks, a run of inline nodes between two blocks as one. */
  const blocks = (el) => {
    const out = [];
    let run = "";
    const flush = () => {
      const text = tidy(run);
      if (text) out.push(text);
      run = "";
    };
    for (const node of el.childNodes) {
      if (node.nodeType !== 1 || !isBlock(node)) run += inline(node);
      else if (texOf(node) !== null || !leftOut(node)) flush(), out.push(...block(node).filter(Boolean));
    }
    flush();
    return out;
  };
  const block = (el) => {
    const tex = texOf(el);
    if (tex !== null) return add("math"), isDisplay(el) ? [`$$\n${tex.trim()}\n$$`] : [`$${tex.trim()}$`];
    note(el);
    const tag = el.localName;
    if (/^h[1-6]$/.test(tag)) {
      const text = tidy([...el.childNodes].map(inline).join("")).replace(/\s*\n\s*/g, " ");
      return text ? (add("headings"), [`${"#".repeat(Number(tag[1]))} ${text}`]) : [];
    }
    if (tag === "pre") return [fence(el)];
    if (tag === "ul" || tag === "ol") return [list(el)];
    if (tag === "table") return table(el);
    if (tag === "hr") return ["---"];
    if (tag === "blockquote") return add("quotes"), [blocks(el).join("\n\n").replace(/^/gm, "> ").replace(/^> $/gm, ">")];
    const frame = frameOf(el);
    return frame ? [fence(frame.pre, frame.label)] : blocks(el);
  };

  return { text: blocks(root).join("\n\n"), counts };
};

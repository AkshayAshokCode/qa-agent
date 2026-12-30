// Reads a mobile screen tree (Android uiautomator XML or iOS describe-ui JSON) into
// one element model. Shared by mobile-layout-audit.mjs and mobile-ui.mjs.

const CLICKABLE_IOS = /^(Button|Link|Switch|Toggle|TextField|SecureTextField|SearchField|TextView|TextArea|Slider|Stepper|SegmentedControl|Tab|Cell|CheckBox|PopUpButton|MenuItem|Picker|DatePicker)$/i;

// ---- Parse into one element model: { label, text, type, clickable, scrollable, rect, parent, children }

export function decode(s) {
  return s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

export function parseAndroid(xml, density) {
  const scale = density / 160;
  const root = { children: [], rect: null };
  const stack = [root];
  for (const m of xml.matchAll(/<node\b((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|<\/node>/g)) {
    if (!m[0].startsWith("<node")) { stack.pop(); continue; }
    const a = {};
    // uiautomator switches to single quotes when the value contains a double quote.
    for (const [, k, dq, sq] of m[1].matchAll(/([\w-]+)=(?:"([^"]*)"|'([^']*)')/g)) a[k] = decode(dq ?? sq);
    const b = (a.bounds ?? "").match(/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/);
    // Keep the stack in step even for a node without bounds.
    if (!b) { if (!m[2]) stack.push(stack[stack.length - 1]); continue; }
    const [x1, y1, x2, y2] = b.slice(1).map(Number);
    const parent = stack[stack.length - 1];
    const el = {
      label: a["content-desc"] || "",
      text: a.text || "",
      type: (a.class ?? "").split(".").pop(),
      id: a["resource-id"] || "",
      clickable: a.clickable === "true" || a["long-clickable"] === "true" || a.checkable === "true",
      scrollable: a.scrollable === "true",
      enabled: a.enabled !== "false",
      rect: { x: x1 / scale, y: y1 / scale, w: (x2 - x1) / scale, h: (y2 - y1) / scale },
      parent: parent === root ? null : parent,
      children: [],
    };
    parent.children.push(el);
    if (!m[2]) stack.push(el);
  }
  return root.children;
}

export function parseIos(json) {
  const walk = (node, parent) => {
    const f = node.frame ?? {};
    const fromString = typeof node.AXFrame === "string" ? node.AXFrame.match(/-?[\d.]+/g)?.map(Number) : null;
    const [x, y, w, h] = f.width != null ? [f.x, f.y, f.width, f.height] : fromString ?? [0, 0, 0, 0];
    const type = String(node.type ?? node.role ?? "").replace(/^AX/, "");
    const el = {
      label: node.AXLabel ?? node.title ?? "",
      text: node.AXValue != null && typeof node.AXValue !== "object" ? String(node.AXValue) : "",
      type,
      id: node.AXUniqueId ?? "",
      clickable: CLICKABLE_IOS.test(type),
      enabled: node.enabled !== false,
      scrollable: /^(ScrollView|Table|CollectionView|ScrollArea)$/i.test(type),
      rect: { x, y, w, h },
      parent,
      children: [],
    };
    el.children = (node.children ?? []).map((c) => walk(c, el));
    return el;
  };
  return (Array.isArray(json) ? json : [json]).map((n) => walk(n, null));
}

export const flatten = (roots) => {
  const all = [];
  const walk = (el) => { all.push(el); el.children.forEach(walk); };
  roots.forEach(walk);
  return all;
};

// Android's visible text is `text`; iOS's name for an element is its label.
export const ownText = (platform, el) => (platform === "android" ? el.text || el.label : el.label || el.text).trim();

// Lines of text read on the screenshot that the tree doesn't know: no named element
// holds them or has the same text. Web pages are the usual reason: iOS leaves them
// out of the tree. `ocr` is screen-text.swift's output. The status bar doesn't count.
export function linesNotInTree(platform, roots, ocr) {
  const letters = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const w = Math.max(...roots.map((r) => r.rect.x + r.rect.w)), h = Math.max(...roots.map((r) => r.rect.y + r.rect.h));
  const px = ocr.width / w; // screenshot pixels per unit of the tree
  // Not the app element itself: it has a name and covers the whole screen.
  const named = flatten(roots).filter((el) => ownText(platform, el) && el.rect.w * el.rect.h < 0.5 * w * h);
  const known = named.map((el) => letters(ownText(platform, el))).join(" ");
  const lines = ocr.lines.filter((l) => letters(l.text).length >= 4 && l.y / px > 0.06 * h);
  const missing = lines.filter((l) => {
    const x = (l.x + l.w / 2) / px, y = (l.y + l.h / 2) / px;
    return !known.includes(letters(l.text)) &&
      !named.some(({ rect: r }) => x >= r.x - 2 && x <= r.x + r.w + 2 && y >= r.y - 2 && y <= r.y + r.h + 2);
  });
  return { missing: missing.length, total: lines.length };
}

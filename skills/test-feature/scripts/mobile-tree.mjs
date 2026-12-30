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

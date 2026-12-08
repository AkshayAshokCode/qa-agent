// Runs inside the page (injected as a string, so plain JS only — no imports,
// no TypeScript helpers). Measures the rendered layout and returns issues that
// are backed by numbers, so the agent can report them as facts rather than
// impressions from a screenshot.
(function layoutAudit(opts) {
  const MIN_TAP = opts.minTapTarget;
  const GAP_TOLERANCE = 4; // px of spacing variation between siblings before it's flagged
  const ALIGN_NEAR_MISS = [1, 6]; // edges off by this many px look like they were meant to line up
  const MAX_ISSUES = 60;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const issues = [];

  const isVisible = (el) => {
    const s = getComputedStyle(el);
    if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  // A short, readable path the agent can quote in a bug report.
  const describe = (el) => {
    const parts = [];
    let node = el;
    for (let i = 0; node && node.nodeType === 1 && i < 4; i++, node = node.parentElement) {
      let part = node.tagName.toLowerCase();
      if (node.id) { parts.unshift(part + "#" + node.id); break; }
      const testId = node.getAttribute("data-testid");
      if (testId) part += `[data-testid="${testId}"]`;
      parts.unshift(part);
    }
    const label = (el.getAttribute("aria-label") || el.innerText || el.getAttribute("placeholder") || "")
      .trim().replace(/\s+/g, " ").slice(0, 40);
    return parts.join(" > ") + (label ? ` "${label}"` : "");
  };

  const box = (r) => ({ x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) });
  const add = (issue) => { if (issues.length < MAX_ISSUES) issues.push(issue); };

  const all = Array.from(document.body.querySelectorAll("*")).filter(
    (el) => !el.closest("[data-qa-overlay]") && isVisible(el)
  );
  const interactive = all.filter((el) =>
    el.matches("a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=link], [role=tab], [role=checkbox], [role=switch], [tabindex]:not([tabindex='-1'])")
  );
  const textLeaves = all.filter((el) =>
    Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim().length > 0)
  );

  // 1. Page wider than the screen (causes sideways scrolling on phones).
  const docWidth = document.documentElement.scrollWidth;
  if (docWidth > vw + 1) {
    add({ type: "horizontal-scroll", severity: "high", element: "document", details: `Page is ${docWidth}px wide on a ${vw}px viewport.` });
  }

  // 2. Elements partly off-screen horizontally.
  for (const el of [...interactive, ...textLeaves]) {
    const r = el.getBoundingClientRect();
    if (r.left < -1 || r.right > vw + 1) {
      if (getComputedStyle(el).position === "fixed" || el.closest("[aria-hidden=true]")) continue;
      add({ type: "off-screen", severity: "high", element: describe(el), rect: box(r), details: `Spans x=${Math.round(r.left)}..${Math.round(r.right)} on a ${vw}px viewport.` });
    }
  }

  // 3. Text cut off or spilling out of its box.
  const clips = (v) => v === "hidden" || v === "clip";
  // Screen-reader-only text is a 1px box on purpose; it isn't truncation.
  const visuallyHidden = (el) => el.clientWidth <= 2 || el.clientHeight <= 2;
  for (const el of textLeaves) {
    const s = getComputedStyle(el);
    const overX = el.scrollWidth - el.clientWidth;
    const overY = el.scrollHeight - el.clientHeight;
    if (el.clientWidth === 0 || visuallyHidden(el)) continue;
    // Chrome reports "none" when no line clamp is set.
    const clamp = s.webkitLineClamp && s.webkitLineClamp !== "none" ? s.webkitLineClamp : null;
    if (overX > 1 && (clips(s.overflowX) || s.textOverflow === "ellipsis")) {
      add({ type: "text-truncated", severity: "medium", element: describe(el), rect: box(el.getBoundingClientRect()), details: `Text needs ${el.scrollWidth}px, box is ${el.clientWidth}px (${s.textOverflow === "ellipsis" ? "ellipsis" : "clipped"}).` });
    } else if (overX > 1 && s.overflowX === "visible" && s.whiteSpace === "nowrap") {
      add({ type: "text-overflow", severity: "medium", element: describe(el), rect: box(el.getBoundingClientRect()), details: `Text spills ${overX}px out of its box.` });
    } else if (overY > 2 && clamp) {
      add({ type: "text-clamped", severity: "low", element: describe(el), rect: box(el.getBoundingClientRect()), details: `Text is cut to ${clamp} line(s); it needs ${el.scrollHeight}px height and shows ${el.clientHeight}px. Fine only if the design truncates here and the full text is reachable.` });
    } else if (overY > 2 && clips(s.overflowY)) {
      add({ type: "text-clipped-vertically", severity: "medium", element: describe(el), rect: box(el.getBoundingClientRect()), details: `Text needs ${el.scrollHeight}px height, box is ${el.clientHeight}px, so ${overY}px of it (lines that should wrap) is hidden.` });
    }
  }

  // 3b. Text whose own box is fine but a container (a card or row with a fixed
  // size and overflow hidden) cuts part of it off. Scrollable containers are
  // skipped: their content can be reached by scrolling.
  for (const el of textLeaves) {
    if (visuallyHidden(el)) continue;
    const r = el.getBoundingClientRect();
    let node = el.parentElement;
    for (let depth = 0; node && node !== document.body && depth < 8; depth++, node = node.parentElement) {
      const s = getComputedStyle(node);
      if (!clips(s.overflowX) && !clips(s.overflowY)) continue;
      const c = node.getBoundingClientRect();
      const inside = { left: c.left + node.clientLeft, top: c.top + node.clientTop };
      const cutY = clips(s.overflowY) ? Math.max(0, r.bottom - (inside.top + node.clientHeight)) + Math.max(0, inside.top - r.top) : 0;
      const cutX = clips(s.overflowX) ? Math.max(0, r.right - (inside.left + node.clientWidth)) + Math.max(0, inside.left - r.left) : 0;
      // Partly cut only: something entirely outside (an off-screen carousel slide) isn't truncated text.
      const fullyOutside = r.bottom <= inside.top || r.top >= inside.top + node.clientHeight || r.right <= inside.left || r.left >= inside.left + node.clientWidth;
      if ((cutY > 2 || cutX > 2) && !fullyOutside) {
        add({ type: "text-clipped-by-container", severity: "medium", element: describe(el), rect: box(r), details: `${describe(node).slice(0, 60)} (overflow hidden) cuts off ${Math.round(Math.max(cutX, cutY))}px of this text.` });
      }
      break;
    }
  }

  // 4. Overlapping elements, confirmed by hit-testing (one actually covers the other).
  const candidates = [...new Set([...interactive, ...textLeaves])].slice(0, 300);
  for (let i = 0; i < candidates.length; i++) {
    for (let j = i + 1; j < candidates.length; j++) {
      const a = candidates[i], b = candidates[j];
      if (a.contains(b) || b.contains(a)) continue;
      const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      const ix = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
      const iy = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      if (ix < 4 || iy < 4) continue;
      const cx = Math.max(ra.left, rb.left) + ix / 2, cy = Math.max(ra.top, rb.top) + iy / 2;
      if (cx < 0 || cy < 0 || cx > vw || cy > vh) continue;
      const top = document.elementFromPoint(cx, cy);
      if (!top) continue;
      const aOnTop = a.contains(top), bOnTop = b.contains(top);
      if (aOnTop === bOnTop) continue; // neither or both: decorative stacking, not a collision
      const hidden = aOnTop ? b : a;
      add({ type: "overlap", severity: "high", element: describe(aOnTop ? a : b), rect: box(aOnTop ? ra : rb), details: `Covers ${describe(hidden)} by ${Math.round(ix)}x${Math.round(iy)}px.` });
    }
  }

  // 5. Tap targets too small to hit reliably.
  for (const el of interactive) {
    if (el.closest("p, li") && el.tagName === "A") continue; // inline text links are exempt
    const r = el.getBoundingClientRect();
    if (r.width < MIN_TAP || r.height < MIN_TAP) {
      add({ type: "small-tap-target", severity: "low", element: describe(el), rect: box(r), details: `${Math.round(r.width)}x${Math.round(r.height)}px, minimum is ${MIN_TAP}x${MIN_TAP}px.` });
    }
  }

  // 6 & 7. Uneven spacing and near-miss alignment among siblings in a row or column.
  const parents = new Set(all.map((el) => el.parentElement).filter(Boolean));
  for (const parent of parents) {
    const kids = Array.from(parent.children).filter(isVisible).filter((k) => {
      const p = getComputedStyle(k).position;
      return p !== "absolute" && p !== "fixed";
    });
    if (kids.length < 3) continue;
    const rects = kids.map((k) => k.getBoundingClientRect());
    const isColumn = rects.every((r, i) => i === 0 || r.top >= rects[i - 1].bottom - 1);
    const isRow = !isColumn && rects.every((r, i) => i === 0 || r.left >= rects[i - 1].right - 1);
    if (!isColumn && !isRow) continue;

    const gaps = rects.slice(1).map((r, i) => Math.round(isColumn ? r.top - rects[i].bottom : r.left - rects[i].right));
    const spread = Math.max(...gaps) - Math.min(...gaps);
    if (spread > GAP_TOLERANCE && Math.min(...gaps) >= 0) {
      add({ type: "uneven-spacing", severity: "medium", element: describe(parent), rect: box(parent.getBoundingClientRect()), details: `${isColumn ? "Vertical" : "Horizontal"} gaps between ${kids.length} items: ${gaps.join(", ")}px.` });
    }

    // Siblings may be start-, center- or end-aligned; judge them by whichever
    // axis they line up on best, and flag only near-misses on that axis.
    const axes = isColumn
      ? { "Left edges": (r) => r.left, "Centers": (r) => r.left + r.width / 2, "Right edges": (r) => r.right }
      : { "Top edges": (r) => r.top, "Vertical centers": (r) => r.top + r.height / 2, "Bottom edges": (r) => r.bottom };
    const scored = Object.entries(axes).map(([axis, f]) => {
      const edges = rects.map((r) => Math.round(f(r)));
      return { axis, edges, spread: Math.max(...edges) - Math.min(...edges) };
    }).sort((a, b) => a.spread - b.spread);
    const best = scored[0];
    if (best.spread >= ALIGN_NEAR_MISS[0] && best.spread <= ALIGN_NEAR_MISS[1]) {
      add({ type: "misaligned", severity: "medium", element: describe(parent), rect: box(parent.getBoundingClientRect()), details: `${best.axis} of ${kids.length} siblings: ${best.edges.join(", ")}px — off by up to ${best.spread}px.` });
    }
  }

  return { viewport: { width: vw, height: vh }, scannedElements: all.length, issues };
})

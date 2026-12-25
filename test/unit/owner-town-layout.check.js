// Runs inside the page. Returns what is wrong with the interface as it stands: anything off the screen, cut off, covered
// or overlapping. `parts` are the pieces a person reads or presses; `boxes` are the cards that must not lie on each other.
(sel) => {
  const W = innerWidth, H = innerHeight, bad = [];
  const shown = (e) => { for (let n = e; n && n !== document.body; n = n.parentElement) { const s = getComputedStyle(n); if (n.hidden || s.display === 'none' || s.visibility === 'hidden' || +s.opacity === 0) return false; } const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1; };
  const name = (e) => `${e.tagName.toLowerCase()}.${String(e.className).split(' ')[0]} "${(e.getAttribute('aria-label') || e.textContent || e.placeholder || '').trim().slice(0, 30)}"`;
  const scroller = (e) => e.parentElement?.closest(sel.scrollers);
  const rect = (e) => { const r = e.getBoundingClientRect(), s = scroller(e); let { left, top, right, bottom } = r; if (s) { const c = s.getBoundingClientRect(); top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom); } return { left, top, right, bottom }; };
  const over = (a, b, t = 1) => a.left < b.right - t && b.left < a.right - t && a.top < b.bottom - t && b.top < a.bottom - t;
  const parts = [...document.querySelectorAll(sel.parts)].filter(shown).map((e) => ({ e, r: rect(e) })).filter((p) => p.r.bottom - p.r.top > 2);
  for (const { e, r } of parts) {
    if (r.left < -0.5 || r.top < -0.5 || r.right > W + 0.5 || r.bottom > H + 0.5) bad.push(`off screen: ${name(e)} ${[r.left, r.top, r.right, r.bottom].map(Math.round)} of ${W}x${H}`);
    if (e.matches(sel.whole) && (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 2)) bad.push(`text cut off: ${name(e)}`);
    // nothing may lie on it: what is under its middle is itself
    if (getComputedStyle(e).pointerEvents !== 'none') { const top = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2); if (top && !e.contains(top) && !top.contains(e)) bad.push(`covered: ${name(e)} by ${name(top)}`); }
  }
  for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) { const a = parts[i], b = parts[j]; if (!a.e.contains(b.e) && !b.e.contains(a.e) && over(a.r, b.r)) bad.push(`overlap: ${name(a.e)} and ${name(b.e)} [${[a.r, b.r].map((q) => [q.left, q.top, q.right, q.bottom].map(Math.round)).join(" ")}]`); }
  const boxes = [...document.querySelectorAll(sel.boxes)].filter(shown).map((e) => ({ e, r: e.getBoundingClientRect() }));
  for (const { e, r } of boxes) if (r.left < -0.5 || r.top < -0.5 || r.right > W + 0.5 || r.bottom > H + 0.5) bad.push(`card off screen: ${name(e)} ${[r.left, r.top, r.right, r.bottom].map(Math.round)} of ${W}x${H}`);
  const free = [...document.querySelectorAll(sel.floating)].filter(shown);
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) { const a = boxes[i], b = boxes[j]; if (a.e.contains(b.e) || b.e.contains(a.e) || (sel.nested && a.e.matches(sel.nested) && b.e.matches(sel.nested))) continue; if (over(a.r, b.r)) bad.push(`cards overlap: ${name(a.e)} and ${name(b.e)}`); }
    for (const f of free) if (!boxes[i].e.contains(f) && over(boxes[i].r, f.getBoundingClientRect())) bad.push(`over a card: ${name(f)} on ${name(boxes[i].e)}`);
  }
  if (document.documentElement.scrollWidth > W) bad.push('the page scrolls sideways');
  for (const s of document.querySelectorAll(sel.scrollers)) if (shown(s) && s.scrollWidth > s.clientWidth + 1) bad.push(`scrolls sideways: ${name(s)}`);
  return [...new Set(bad)];
}

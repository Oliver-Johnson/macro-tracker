// Shared by smoke.spec.js and devices.spec.js.

// What is wrong with the layout right now: sideways scrolling, text off the screen or cut off by a box,
// and text drawn over other text. Looks only at the top sheet, or at the active view and the nav.
const LAYOUT_PROBLEMS = String.raw`
  () => {
    const out = [];
    const vw = document.documentElement.clientWidth;
    const root = document.querySelector('.modal-backdrop.open .modal, .modal-backdrop.open') || document.querySelector('.view.active') || document.body;
    const cands = [...document.querySelectorAll('#view-history.open, .modal-backdrop.open, #macro-breakdown-modal, #onboarding-backdrop, #tour-welcome-backdrop.open')].filter(e => getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0);
    cands.sort((x, y) => (parseInt(getComputedStyle(x).zIndex) || 0) - (parseInt(getComputedStyle(y).zIndex) || 0));
    const top = cands.length ? cands[cands.length - 1] : null;
    const scope = top ? [top] : [...document.querySelectorAll('.view.active')];
    const vis = e => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0'; };
    // sideways scroll
    for (const v of (top ? [top, ...top.querySelectorAll('*')] : [...document.querySelectorAll('.view.active')]).filter(e => /view|modal|backdrop|sheet|screen|card/i.test(e.id + ' ' + e.className))) {
      if (v.scrollWidth > v.clientWidth + 1) out.push('sideways scroll in #' + (v.id || v.className) + ' ' + v.scrollWidth + '>' + v.clientWidth);
    }
    if (document.documentElement.scrollWidth > vw + 1) out.push('page scrolls sideways');
    const texts = [];
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) {
      if (!n.nodeValue.trim()) continue;
      const el = n.parentElement;
      if (!el || el.closest('script,style,svg,.sr-only,.sr-only-focusable,[hidden]')) continue;
      if (!vis(el)) continue;
    const closed = el.closest('details:not([open])'); if (closed && !el.closest('summary')) continue;
    if (el.closest('.chart-table-scroll')) continue; // a table that scrolls inside its own box
      // must be inside active scope
      if (!scope.some(s => s.contains(el)) && !(!top && el.closest('nav'))) continue;
      let hid = false; for (let p = el; p && p !== document.body; p = p.parentElement) { const cs = getComputedStyle(p); if (cs.display === 'none' || cs.visibility === 'hidden') { hid = true; break; } }
      if (hid) continue;
      const r = document.createRange(); r.selectNodeContents(n);
      let ell = null; for (let p = el; p && p !== document.body; p = p.parentElement) if (getComputedStyle(p).textOverflow === 'ellipsis') { ell = p; break; }
      const er = ell && ell.getBoundingClientRect();
      const rects = [...r.getClientRects()].filter(q => q.width > 0.5 && q.height > 0.5).map(q => ell ? { left: Math.min(q.left, er.right), right: Math.min(q.right, er.right), top: q.top, bottom: q.bottom, width: q.width, height: q.height } : q);
      if (!rects.length) continue;
      const box = ell ? { left: Math.min(r.getBoundingClientRect().left, er.right), right: Math.min(r.getBoundingClientRect().right, er.right), top: r.getBoundingClientRect().top, bottom: r.getBoundingClientRect().bottom } : r.getBoundingClientRect();
      // What can be seen of it: a box that clips or scrolls hides the rest (a long list scrolled under
      // a sheet's footer is not drawn over it)
      let clip = { left: -1e9, top: -1e9, right: 1e9, bottom: 1e9 };
      for (let p = el; p && p !== document.body; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (cs.position === 'fixed') break;
        if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
        const pr = p.getBoundingClientRect();
        clip = { left: Math.max(clip.left, pr.left), top: Math.max(clip.top, pr.top), right: Math.min(clip.right, pr.right), bottom: Math.min(clip.bottom, pr.bottom) };
      }
      const seen = rects.map(q => ({ left: Math.max(q.left, clip.left), top: Math.max(q.top, clip.top), right: Math.min(q.right, clip.right), bottom: Math.min(q.bottom, clip.bottom) }))
        .filter(q => q.right - q.left > 0.5 && q.bottom - q.top > 0.5);
      texts.push({ n, el, box, rects, seen });
    }
    const name = e => (e.id ? '#' + e.id : e.tagName.toLowerCase() + (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\s+/)[0] : ''));
    for (const t of texts) {
      // outside the screen sideways
      if (t.box.right > vw + 1 || t.box.left < -1) out.push('off-screen "' + t.n.nodeValue.trim().slice(0, 25) + '" ' + name(t.el));
      // clipped by an ancestor that clips
      for (let p = t.el; p && p !== document.body; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
          const pr = p.getBoundingClientRect();
          const scrollsY = (cs.overflowY === 'auto' || cs.overflowY === 'scroll');
          const scrollsX = (cs.overflowX === 'auto' || cs.overflowX === 'scroll');
          if (!scrollsX && (t.box.right > pr.right + 1.5 || t.box.left < pr.left - 1.5)) { out.push('clipped sideways "' + t.n.nodeValue.trim().slice(0, 25) + '" by ' + name(p)); break; }
          if (!scrollsY && (t.box.bottom > pr.bottom + 1.5 || t.box.top < pr.top - 1.5)) { out.push('clipped vertically "' + t.n.nodeValue.trim().slice(0, 25) + '" by ' + name(p)); break; }
        }
  
      }
    }
    // overlaps between text of different elements (not nested)
    for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) {
      const a = texts[i], b = texts[j];
      if (a.el === b.el || !!a.el.closest('nav') !== !!b.el.closest('nav')) continue;
      for (const ra of a.seen) for (const rb of b.seen) {
        const ox = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left), oy = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        if (ox > 2 && oy > 2.5) { out.push('overlap "' + a.n.nodeValue.trim().slice(0, 18) + '" / "' + b.n.nodeValue.trim().slice(0, 18) + '"'); }
      }
    }
    return [...new Set(out)];
  }
`;

module.exports = { LAYOUT_PROBLEMS };

type Tile = { label: string; value: string };

export type ResultCard = {
  title: string;
  eyebrow: string;
  headline: string;
  rank: Tile;
  summary: Tile[];
  stats: Tile[];
  notes: { label: string; lines: string[] }[];
};

// Read only the visible, already-localized result fields. Never snapshot names,
// ranking entries, identity tokens, network status or the whole result DOM.
export function readResultCard(root: HTMLElement, title: string): ResultCard {
  const text = (node: Element | null) => node?.textContent?.trim() ?? "";
  const tiles = (name: string) =>
    Array.from(root.querySelectorAll(`.${name} > span`), el => {
      const copy = el.cloneNode(true) as Element;
      const valueNode = copy.querySelector("b");
      const value = text(valueNode);
      valueNode?.remove();
      return { label: text(copy), value };
    });
  const notes = Array.from(
    root.querySelectorAll(".result-chains, .result-breakdown"),
    el => ({ label: text(el.querySelector("span")), lines: Array.from(el.querySelectorAll("p"), text) })
  );
  return {
    title,
    eyebrow: text(root.querySelector(":scope > .eyebrow")),
    headline: text(root.querySelector(":scope > h2")),
    rank: {
      label: text(root.querySelector(".rank-dial span")),
      value: text(root.querySelector(".rank-dial strong")),
    },
    summary: tiles("result-summary-grid"),
    stats: tiles("result-stat-grid"),
    notes,
  };
}

export function renderResultCard(doc: Document, card: ResultCard, locale: string): HTMLCanvasElement {
  const canvas = doc.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  const W = 960, left = 76, right = W - left;
  const sans = '"Space Grotesk","Zen Kaku Gothic New",system-ui,sans-serif';
  const mono = '"IBM Plex Mono","Zen Kaku Gothic New",system-ui,sans-serif';
  const white = "#eff8f0", soft = "#a9c1bc", teal = "#79f0e8", warm = "#ff795f";
  const ops: ((c: CanvasRenderingContext2D) => void)[] = [];
  const segment = typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(locale, { granularity: "grapheme" }) : null;
  const word = typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(locale, { granularity: "word" }) : null;
  function split(s: string, limit: number, font: string): string[] {
    ctx!.font = font;
    const glyphs = (value: string) => segment ? Array.from(segment.segment(value), x => x.segment) : Array.from(value);
    const units = word ? Array.from(word.segment(s), x => x.segment).flatMap(x => ctx!.measureText(x).width > limit ? glyphs(x) : [x]) : glyphs(s);
    const lines: string[] = [];
    let line = "";
    for (const unit of units) {
      if (line && ctx!.measureText(line + unit).width > limit) {
        if (line.trim()) lines.push(line.trim());
        line = unit.trimStart();
      } else line += unit;
    }
    if (line.trim()) lines.push(line.trim());
    return lines;
  }
  function draw(s: string, x: number, y: number, size: number, limit: number, color: string,
    align: CanvasTextAlign = "center", weight = 680, family = sans) {
    const font = `${weight} ${size}px ${family}`;
    const lines = split(s, limit, font), lh = Math.ceil(size * 1.26);
    ops.push(c => {
      c.font = font; c.fillStyle = color; c.textAlign = align; c.textBaseline = "top";
      lines.forEach((line, i) => c.fillText(line, x, y + i * lh));
    });
    return y + lines.length * lh;
  }
  let y = draw(card.title, W / 2, 57, 32, 800, teal, "center", 800);
  y = draw(card.eyebrow, W / 2, y + 5, 27, 800, soft, "center", 650, mono);
  y = draw(card.headline, W / 2, y + 15, 55, 800, white, "center", 800) + 19;
  const ringY = y + 78;
  ops.push(c => {
    c.beginPath(); c.arc(W / 2, ringY, 78, 0, Math.PI * 2);
    c.fillStyle = "#152126"; c.fill();
    c.lineWidth = 2; c.strokeStyle = "#ff5e3b";
    c.shadowColor = "#ff5e3b50"; c.shadowBlur = 22; c.stroke(); c.shadowBlur = 0;
  });
  draw(card.rank.label, W / 2, y + 22, 22, 128, soft, "center", 700, mono);
  draw(card.rank.value, W / 2, y + 50, 67, 134, warm, "center", 800);
  y += 183;
  function row(items: Tile[]) {
    const gap = 12, w = (right - left - gap) / 2;
    for (let i = 0; i < items.length; i += 2) {
      const slice = items.slice(i, i + 2);
      let bottom = y + 92;
      const top = y;
      const first = ops.length;
      slice.forEach(({ label, value }, j) => {
        const x = left + j * (w + gap);
        const a = draw(label, x + w / 2, top + 12, 21, w - 20, soft, "center", 620, mono);
        bottom = Math.max(bottom, draw(value, x + w / 2, a + 4, 32, w - 20, white, "center", 790) + 12);
      });
      const bottomRow = bottom;
      ops.splice(first, 0, c => slice.forEach((_, j) => {
        const x = left + j * (w + gap);
        c.fillStyle = "#10272d"; c.fillRect(x, top, w, bottomRow - top);
        c.strokeStyle = "#507379"; c.lineWidth = 1; c.strokeRect(x + .5, top + .5, w - 1, bottomRow - top - 1);
      }));
      y = bottom + gap;
    }
  }
  row(card.summary);
  y += 7; row(card.stats);
  for (const note of card.notes) {
    const top = y + 7, first = ops.length;
    y = draw(note.label, left + 18, top + 12, 24, right - left - 36, "#e4a33a", "left", 750, mono);
    for (const line of note.lines) y = draw(line, left + 18, y + 4, 23, right - left - 36, soft, "left", 620, mono);
    y += 14;
    const end = y;
    ops.splice(first, 0, c => {
      c.fillStyle = "#102127"; c.fillRect(left, top, right-left, end - top);
      c.fillStyle = "#386873"; c.fillRect(left, top, right-left, 1);
    });
    y += 6;
  }
  canvas.width = W; canvas.height = y + 57;
  const bg = ctx.createLinearGradient(0, 0, W, canvas.height);
  bg.addColorStop(0, "#152f34"); bg.addColorStop(1, "#030d13");
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, canvas.height);
  ctx.beginPath();
  ctx.moveTo(31, 30); ctx.lineTo(W - 62, 30); ctx.lineTo(W - 30, 62);
  ctx.lineTo(W - 30, canvas.height - 31); ctx.lineTo(62, canvas.height - 31);
  ctx.lineTo(31, canvas.height - 62); ctx.closePath();
  ctx.fillStyle = "#08171e"; ctx.fill();
  ctx.strokeStyle = "#378184"; ctx.lineWidth = 2; ctx.stroke();
  ops.forEach(op => op(ctx));
  return canvas;
}

export function makeResultPng(doc: Document, card: ResultCard, locale: string): Promise<Blob | null> {
  return new Promise(resolve => {
    try { renderResultCard(doc, card, locale).toBlob(resolve, "image/png"); }
    catch { resolve(null); }
  });
}

export function canShareResultFile(payload: ShareData): boolean {
  try {
    return typeof navigator.share === "function" &&
      navigator.canShare?.({ files: payload.files }) === true &&
      navigator.canShare(payload) === true;
  } catch { return false; }
}

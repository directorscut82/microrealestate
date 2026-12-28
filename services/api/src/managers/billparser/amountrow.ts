/**
 * AMOUNT-2: the figure on a label's OWN ROW of a photographed page, by the recogniser's boxes.
 *
 * The parsers read a picture's text as one sequence of lines and took for «ΠΛΗΡΩΤΕΟ» the figure
 * that FOLLOWED it. The sequence is the recogniser's reading order (by each box's top-left
 * corner, with a 10 px «same line» rule), and on a tilted, curled or side-on photo, or where two
 * boxes are printed half a row apart, the line after a label is often ANOTHER row's figure.
 * The recogniser knows where every piece of text sits; these pure functions ask it.
 *
 * Measured on 9.966 invented readings (photos, their saved readings moved by turn, side view
 * and curl, and every box moved by up to 3 px): no amount is made wrong at any tolerance from
 * 0,2 to 1,2 of the text height; a doubt ends in «not read», never in another figure.
 */

export type Point = { x: number; y: number };
/** One line's box as the recogniser drew it (four corners, top-left first), and its page. */
export type LineBox = { points: Point[]; page?: number };
/** One entry per line of the text (`text.split('\n')`): the line's box, or null. */
export type TextLayout = (LineBox | null | undefined)[];
export type AmountKind = 'total' | 'subtotal';

export const amountRowSettings = {
  /**
   * How far from the label's row a figure may sit, in text heights: the middle of 0,7–0,9, where
   * no amount or share is left wrong and the fewest right ones are lost (nothing is made wrong
   * anywhere from 0,2 to 1,2).
   */
  tolerance: 0.8,
  /** A total is read only when every other figure lies at least this much farther from the row. */
  gap: 0.5,
  /**
   * R15 for ΔΕΗ, THE OWNER'S CHOICE of 27/12/2026: «Strict: a ΔΕΗ amount needs a second place».
   * On a page read with boxes the ΔΕΗ total is accepted only when a second source agrees to the
   * cent: the row's print and the «ΠΟΣΟ ΠΛΗΡΩΜΗΣ» column's, or the amount code printed under the
   * RF. `true` (strict, his answer): one print alone, confirmed by nothing, is not read and the
   * bill is read only in part; `false` (lenient): that print decides. Strict leaves 114 of 642
   * right ΔΕΗ readings of the invented photos (which print the total in two places only) read in
   * part and stops every wrong ΔΕΗ total of the text-varying sets; lenient lets a misread in the
   * only print found through (.lab/MEASURED.md). Real ΔΕΗ photos are not measured.
   */
  dehAmountNeedsSecondSource: true
};

/**
 * R11: a candidate is a figure the bill prints AS MONEY FOR THAT LABEL, its whole box, and
 * nothing else: never a date («06.05»), a figure with a unit, a minus or «CR».
 * ΔΕΗ prints its total as «*x€» (the star, a decimal comma, the euro sign: the generator's
 * template and the three real-layout fixtures, deh-scan-a/b/c, alike).
 */
export const DEH_TOTAL = /^\*\s?\d{1,3}(?:\.\d{3})*,\d{2}\s?€$/;
/** ΕΥΔΑΠ prints its amounts with a decimal comma, the euro sign only on the stub. */
export const EYDAP_AMOUNT = /^\d{1,3}(?:\.\d{3})*,\d{2}\s?€?$/;

type Quad = { p: Point[]; page: number };

function quadOf(b: unknown): Quad | null {
  const pts = (b as any)?.points;
  if (!Array.isArray(pts) || pts.length < 4) return null;
  const p = pts.slice(0, 4).map((q: any) => ({ x: Number(q?.x), y: Number(q?.y) }));
  if (!p.every((q: Point) => Number.isFinite(q.x) && Number.isFinite(q.y))) return null;
  const page = Number((b as any).page ?? 0);
  return { p, page: Number.isFinite(page) ? page : 0 };
}

/** The layout when it can be used: one entry per line and at least one usable box; else null. */
export function usableLayout(lines: string[], layout: unknown): TextLayout | null {
  if (!Array.isArray(layout) || layout.length !== lines.length || !lines.length) return null;
  return layout.some((b) => quadOf(b)) ? (layout as TextLayout) : null;
}

const dist = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
/** The text's own height: the box's left and right edges. */
const textHeight = (q: Quad) => (dist(q.p[0], q.p[3]) + dist(q.p[1], q.p[2])) / 2;
const centre = (q: Quad) => ({ x: q.p.reduce((s, v) => s + v.x, 0) / 4, y: q.p.reduce((s, v) => s + v.y, 0) / 4 });
const xRange = (q: Quad) => [Math.min(...q.p.map((v) => v.x)), Math.max(...q.p.map((v) => v.x))];

/** The page's tilt: the median top-edge slope of its long boxes (wider than three heights). */
function pageTilt(quads: (Quad | null)[], page: number): number {
  const s = quads
    .filter((q): q is Quad => !!q && q.page === page && dist(q.p[0], q.p[1]) > 3 * textHeight(q))
    .map((q) => Math.atan2(q.p[1].y - q.p[0].y, q.p[1].x - q.p[0].x))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
}
/** A label's own slope (its top and bottom edges) when it is long enough to say; else the page's. */
function ownSlope(q: Quad, tilt: number): number {
  if (!(dist(q.p[0], q.p[1]) > 2.5 * textHeight(q))) return tilt;
  const a = Math.atan2(q.p[1].y - q.p[0].y, q.p[1].x - q.p[0].x);
  const b = Math.atan2(q.p[2].y - q.p[3].y, q.p[2].x - q.p[3].x);
  return (a + b) / 2;
}
/** How far the value's centre lies from the label's row, extended at `angle`, in text heights. */
function rowOffset(label: Quad, value: Quad, angle: number): number {
  const l = centre(label), v = centre(value);
  const yAt = l.y + Math.tan(angle) * (v.x - l.x);
  return Math.abs(v.y - yAt) / Math.max(1, Math.min(textHeight(label), textHeight(value)));
}

/**
 * R-iv: the labels of ΕΥΔΑΠ's money block (`right`) that PLACE it: printed on the row of a label of the
 * left box (`left`: «ΤΡΕΧΩΝ ΛΟΓΑΡΙΑΣΜΟΣ», the six lines, «ΜΕΡΙΚΟ ΣΥΝΟΛΟ») that ends before them, as the real
 * bill prints the two boxes side by side with their rows level. A label of the block alone on its row
 * (another layout, a page not yet seen) places nothing, and the subtotal is then read as before.
 */
export function besideLeftBox(layout: TextLayout | null, right: number[], left: number[]): number[] {
  // (F-b: no failure of the boxes is swallowed here: the second reader then confirms nothing)
  if (!layout) return [];
  const quads = layout.map(quadOf);
  return right.filter((i) => {
    const B = quads[i];
    if (!B) return false;
    const t = pageTilt(quads, B.page), c = Math.cos(t), s = Math.sin(t);
    const along = (q: Quad) => q.p.map((v) => v.x * c + v.y * s);
    return left.some((j) => {
      const A = quads[j];
      return !!A && A.page === B.page && Math.max(...along(A)) < Math.min(...along(B)) &&
        Math.max(rowOffset(A, B, t), rowOffset(A, B, ownSlope(A, t))) <= amountRowSettings.tolerance;
    });
  });
}

/**
 * R-iv: whether box `V` belongs to ΕΥΔΑΠ's MONEY BLOCK, the right box «ΠΡΟΗΓΟΥΜΕΝΕΣ ΟΦΕΙΛΕΣ» with «ΠΛΗΡΩΤΕΟ(ΕΥΡΩ)»
 * under it: V starts, along its page's tilt, at or after the left edge of one of the block's labels that
 * place it (`blockLabels`, besideLeftBox; half a text height of slack), or it lies in the value column of
 * a figure the payable was read from on its row (`columnLines`). On the real bill «ΜΕΡΙΚΟ ΣΥΝΟΛΟ»
 * shares its row with «ΠΛΗΡΩΤΕΟ(ΕΥΡΩ)» and the subtotal's figure ends left of the block (measured: 0,49 of
 * the width, the block's labels from 0,52), so with its own figure lost its row reaches the payable's
 * figure: another print of the payable, which confirms nothing. Eight rows of the block share a row with
 * the left box, so a patch of blur rarely takes every label that places it.
 */
// the slack of R-iv: half the box's SHORT side (a page photographed sideways gives upright boxes around
// vertical text, whose «height» is the length of the text)
const shortSide = (q: Quad) => Math.min(textHeight(q), dist(q.p[0], q.p[1]));
function inMoneyBlock(quads: (Quad | null)[], V: Quad, blockLabels: number[], columnLines: number[]): boolean {
  const t = pageTilt(quads, V.page), c = Math.cos(t), s = Math.sin(t);
  const along = (q: Quad) => q.p.map((v) => v.x * c + v.y * s);
  const [v0, v1] = [Math.min(...along(V)), Math.max(...along(V))];
  return (
    blockLabels.some((i) => {
      const B = quads[i];
      return !!B && B.page === V.page && v0 >= Math.min(...along(B)) - 0.5 * shortSide(B);
    }) ||
    // the block's VALUE COLUMN, where «ΠΛΗΡΩΤΕΟ» was read on its row: placed even when every label of the
    // block is lost (the payable's print that bounds the balance's cells is then the only anchor left)
    columnLines.some((i) => {
      const C = quads[i];
      if (!C || C.page !== V.page) return false;
      const h = shortSide(C), [c0, c1] = [Math.min(...along(C)), Math.max(...along(C))];
      return Math.min(v1, c1 + 0.5 * h) - Math.max(v0, c0 - 0.5 * h) > 0;
    })
  );
}

/**
 * The line holding the figure on line `labelLine`'s own row, or -1 (not read).
 * Candidates: boxes of the same page whose whole text is `money`, starting after the label's
 * right edge (half a text height of slack): a figure inside the label's own span, written over
 * or into it, is not its value. A candidate's offset is the LARGER of its offsets along the page's tilt and
 * along the label's own slope. A total takes the candidate closest to the row when it is
 * within the tolerance and every other candidate lies `gap` farther; the subtotal, whose row
 * on the ΕΥΔΑΠ bill also carries the right money box's figure, takes the nearest in x among
 * those within the tolerance, never a box of the money block (R-iv: `blockLabels`, `columnLines`, see
 * inMoneyBlock).
 */
export function rowValueLine(
  lines: string[],
  layout: TextLayout | null,
  labelLine: number,
  kind: AmountKind,
  money: RegExp,
  blockLabels: number[] = [],
  columnLines: number[] = []
): number {
  // (F-b: a box that makes this throw is not «no figure»: the throw reaches the second reader's
  // caller, which then confirms nothing, index.ts `checked`)
  if (!layout || labelLine < 0 || labelLine >= lines.length) return -1;
  const quads = layout.map(quadOf);
  const L = quads[labelLine];
  if (!L) return -1;
  const tilt = pageTilt(quads, L.page);
  const along = ownSlope(L, tilt);
  const l1 = xRange(L)[1];
  const start = l1 - 0.5 * textHeight(L);
  const tol = amountRowSettings.tolerance;
  const cands: { k: number; off: number; dx: number }[] = [];
  for (let k = 0; k < lines.length; k++) {
    const V = quads[k];
    if (k === labelLine || !V || V.page !== L.page || !money.test(String(lines[k] ?? '').trim())) continue;
    const v0 = xRange(V)[0];
    if (!(v0 > start)) continue;
    // R-iv: the subtotal's figure is a box of the left box, never of the money block beside it
    if (kind === 'subtotal' && inMoneyBlock(quads, V, blockLabels, columnLines)) continue;
    const off = Math.max(rowOffset(L, V, tilt), rowOffset(L, V, along));
    if (Number.isFinite(off)) cands.push({ k, off, dx: v0 - l1 });
  }
  if (kind === 'subtotal') {
    const near = cands.filter((c) => c.off <= tol).sort((a, b) => a.dx - b.dx);
    return near.length ? near[0].k : -1;
  }
  const s = cands.sort((a, b) => a.off - b.off);
  if (!s.length || s[0].off > tol) return -1;
  if (s.length > 1 && s[1].off < s[0].off + amountRowSettings.gap) return -1;
  return s[0].k;
}

/**
 * A figure printed BELOW its label (rule 8: ΔΕΗ's «ΠΟΣΟ ΠΛΗΡΩΜΗΣ»; R15: also ΕΥΔΑΠ's header
 * «ΠΟΣΟ ΠΛΗΡΩΜΗΣ (ΕΥΡΩ)»): for each `label` box (not one matching `exclude`), the `money` box
 * under it, in the label's own frame (its slope, else the page's tilt): their ranges along it overlap and (R17) its box
 * starts under the label's box, a quarter of a height of slack, so a figure on the label's own
 * row is never taken; its centre within 5 heights (a value three rows under its header is
 * found, and so held against the other prints by R12); the nearest. One line per label that has
 * one. Never «the first *x€ anywhere».
 */
export function columnValueLines(
  lines: string[],
  layout: TextLayout | null,
  label: RegExp,
  exclude: RegExp,
  money: RegExp
): number[] {
  // (F-b: no failure of the boxes is swallowed here: the second reader then confirms nothing)
  const out: number[] = [];
  if (!layout) return out;
  const quads = layout.map(quadOf);
  for (let i = 0; i < lines.length; i++) {
    const L = quads[i];
    if (!L || !label.test(lines[i] ?? '') || exclude.test(lines[i] ?? '')) continue;
    // in the page's own frame: along its tilt (x) and across it (y)
    // the label's own slope when it is long enough to say (a curled or side-on page bends), else the page's
    const t0 = ownSlope(L, pageTilt(quads, L.page)), c = Math.cos(t0), s = Math.sin(t0);
    const across = (q: Quad) => q.p.map((v) => -v.x * s + v.y * c);
    const along = (q: Quad) => q.p.map((v) => v.x * c + v.y * s);
    const la = along(L), lx = across(L);
    const [l0, l1] = [Math.min(...la), Math.max(...la)];
    const lBottom = Math.max(...lx), lMid = (Math.min(...lx) + lBottom) / 2, h = textHeight(L);
    let best = -1, bestDy = Infinity;
    for (let k = 0; k < lines.length; k++) {
      const V = quads[k];
      const t = String(lines[k] ?? '').trim();
      if (k === i || !V || V.page !== L.page || !money.test(t)) continue;
      const va = along(V), vx = across(V);
      const [v0, v1] = [Math.min(...va), Math.max(...va)];
      const vTop = Math.min(...vx), dy = (vTop + Math.max(...vx)) / 2 - lMid;
      // R17: BELOW the label: its box starts under the label's (a quarter of a height of slack)
      const below = vTop >= lBottom - 0.25 * h;
      if (Math.min(l1, v1) - Math.max(l0, v0) > 0 && below && dy < 5 * h && dy < bestDy) {
        best = k;
        bestDy = dy;
      }
    }
    if (best >= 0) out.push(best);
  }
  return out;
}

/** R12: the figures the prints of one amount gave must agree to the cent; else none is read. */
export function agreed(found: number[]): number | null {
  return found.length && found.every((v) => Math.abs(v - found[0]) < 0.005) ? found[0] : null;
}

/** F3: each text line's page (a «--- PAGE BREAK ---» line closes its page; a photo is page 0). */
export function linePages(lines: string[]): number[] {
  let page = 0;
  return lines.map((l) => (l.trim() === '--- PAGE BREAK ---' ? page++ : page));
}

/** The area of a polygon (shoelace), and the part of convex `subject` inside convex `clip` (Sutherland–Hodgman). */
const area = (p: Point[]) => Math.abs(p.reduce((s, v, i) => s + v.x * p[(i + 1) % p.length].y - p[(i + 1) % p.length].x * v.y, 0)) / 2;
function clipped(subject: Point[], clip: Point[]): Point[] {
  // the clip's winding decides which side of each edge is inside
  const sign = Math.sign(clip.reduce((s, v, i) => s + v.x * clip[(i + 1) % clip.length].y - clip[(i + 1) % clip.length].x * v.y, 0)) || 1;
  let out = subject;
  for (let e = 0; e < clip.length && out.length; e++) {
    const a = clip[e], b = clip[(e + 1) % clip.length];
    const side = (q: Point) => sign * ((b.x - a.x) * (q.y - a.y) - (b.y - a.y) * (q.x - a.x));
    const cut = (p: Point, q: Point) => {
      const t = side(p) / (side(p) - side(q));
      return { x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y) };
    };
    const input = out;
    out = [];
    for (let i = 0; i < input.length; i++) {
      const p = input[i], q = input[(i + 1) % input.length];
      if (side(q) >= 0) {
        if (side(p) < 0) out.push(cut(p, q));
        out.push(q);
      } else if (side(p) >= 0) out.push(cut(p, q));
    }
  }
  return out;
}
/**
 * AMOUNT-G: two boxes that OVERLAP on the page are one printed region (the recogniser can emit a
 * joined «label + amount» box and the amount again as a box of its own, inside it): the same line,
 * or two quads of one page sharing at least half of the smaller one's area. Two rows' boxes that
 * touch by a pixel or two (rows closer than a text height) are not one.
 */
export function sameBox(layout: TextLayout | null, a: number, b: number): boolean {
  if (a === b) return true;
  const A = layout ? quadOf(layout[a]) : null, B = layout ? quadOf(layout[b]) : null;
  if (!A || !B || A.page !== B.page) return false;
  const smaller = Math.min(area(A.p), area(B.p));
  if (!(smaller > 0)) return false;
  const both = clipped(A.p, B.p);
  return both.length >= 3 && area(both) >= 0.5 * smaller;
}

/**
 * F2: the figures of distinct boxes: a source is a box of the page (a line with no box is none);
 * one box reached twice (two labels, a row and a column) is one, and so are two boxes that overlap
 * on the page (sameBox) printing the same figure; two that print different figures both stay, for
 * R12 to refuse.
 */
export function distinctBoxes<T extends { k: number; n: number }>(sources: T[], layout: TextLayout | null): T[] {
  const kept: T[] = [];
  for (const s of sources) {
    if (!quadOf(layout?.[s.k])) continue;
    if (!kept.some((t) => sameBox(layout, s.k, t.k) && Math.abs(s.n - t.n) < 0.005)) kept.push(s);
  }
  return kept;
}

/** The distance between two lines' boxes (their top-left corners), Infinity when either has none. */
export function boxDistance(layout: TextLayout | null, a: number, b: number): number {
  const A = layout ? quadOf(layout[a]) : null, B = layout ? quadOf(layout[b]) : null;
  return A && B && A.page === B.page ? dist(A.p[0], B.p[0]) : Infinity;
}

/**
 * F1: the boxes in the VALUE CELL of line `labelLine`: along the page's tilt inside the x-range
 * of `columnLine`'s box (a figure of the same block, which locates its value column), widened by
 * one text height each side; on its row by the row rule (within the tolerance, along the page's
 * tilt and the label's own slope); and nearer to this label's row than to the row of any other
 * of the block's labels `owners` (rows can sit closer than a text height: a figure belongs to the
 * nearest). A box of another column on that row is not in the cell. null: no usable boxes.
 */
export function cellLines(
  lines: string[],
  layout: TextLayout | null,
  labelLine: number,
  columnLine: number,
  owners: number[]
): number[] | null {
  // (F-b: no failure of the boxes is swallowed here: the second reader then confirms nothing)
  if (!layout) return null;
  const quads = layout.map(quadOf);
  const L = quads[labelLine], C = quads[columnLine];
  if (!L || !C || C.page !== L.page) return null;
  const tilt = pageTilt(quads, L.page);
  const c = Math.cos(tilt), s = Math.sin(tilt);
  const span = (q: Quad) => {
    const a = q.p.map((v) => v.x * c + v.y * s);
    return [Math.min(...a), Math.max(...a)];
  };
  const offOf = (W: Quad, V: Quad) => Math.max(rowOffset(W, V, tilt), rowOffset(W, V, ownSlope(W, tilt)));
  const [c0, c1] = span(C), h = textHeight(L);
  const rivals = owners.filter((o) => o !== labelLine).map((o) => quads[o]).filter((q): q is Quad => !!q && q.page === L.page);
  const out: number[] = [];
  for (let k = 0; k < lines.length; k++) {
    const V = quads[k];
    if (k === labelLine || owners.includes(k) || !V || V.page !== L.page || !String(lines[k] ?? '').trim()) continue;
    const [v0, v1] = span(V);
    if (Math.min(v1, c1 + h) - Math.max(v0, c0 - h) <= 0) continue;
    const off = offOf(L, V);
    if (!(Number.isFinite(off) && off <= amountRowSettings.tolerance)) continue;
    if (rivals.some((W) => offOf(W, V) < off)) continue;
    out.push(k);
  }
  return out;
}

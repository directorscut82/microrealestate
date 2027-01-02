/**
 * (ALBUM-2) ONE PDF of a bill's pictures, the pictures AS THEY ARE: each JPEG is embedded as its own
 * bytes under `/DCTDecode`, never decoded and never compressed again, so the memory it costs is about
 * the bytes of the pictures (decoding through sharp was measured at about 25 MB a page in a 384 MiB
 * container). One page per picture, in the order given, each page as wide as A4 and as tall as its
 * picture's proportions ask. Only the JPEG's header is read (its size and its colour components).
 *
 * A picture this cannot embed as it is (not a JPEG, a JPEG coding a PDF reader does not draw, a
 * colour model other than grey or RGB) throws `PicturesPdfError`: the caller keeps what it kept before.
 */

export class PicturesPdfError extends Error {}

/** A JPEG's size and colour components, from its frame header (SOF0, SOF1, SOF2): no decoding. */
export function jpegHeader(jpeg: Buffer): { width: number; height: number; components: number } {
  if (!Buffer.isBuffer(jpeg) || jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) {
    throw new PicturesPdfError('not a JPEG');
  }
  let at = 2;
  while (at + 4 <= jpeg.length) {
    if (jpeg[at] !== 0xff) throw new PicturesPdfError('a broken JPEG');
    const marker = jpeg[at + 1];
    // fill bytes, and the markers that carry no length
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break; // the end, or the scan before any frame header
    const length = jpeg.readUInt16BE(at + 2);
    if (length < 2 || at + 2 + length > jpeg.length) throw new PicturesPdfError('a broken JPEG');
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      // baseline, extended and progressive Huffman coding: what a PDF's DCTDecode draws
      if (marker > 0xc2) throw new PicturesPdfError('a JPEG coding a PDF does not draw');
      if (length < 8) throw new PicturesPdfError('a broken JPEG');
      const precision = jpeg[at + 4];
      const height = jpeg.readUInt16BE(at + 5);
      const width = jpeg.readUInt16BE(at + 7);
      const components = jpeg[at + 9];
      if (precision !== 8 || !width || !height) throw new PicturesPdfError('a JPEG of no size');
      if (components !== 1 && components !== 3) throw new PicturesPdfError('a JPEG of another colour model');
      return { width, height, components };
    }
    at += 2 + length;
  }
  throw new PicturesPdfError('a JPEG without a frame header');
}

const A4_WIDTH = 595.28;
const fixed = (n: number) => (Math.round(n * 100) / 100).toString();

/** The pictures (JPEG bytes), in this order, as the pages of ONE PDF. */
export function picturesPdf(jpegs: Buffer[]): Buffer {
  if (!jpegs.length) throw new PicturesPdfError('no picture');
  const heads = jpegs.map(jpegHeader);
  const parts: Buffer[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (b: Buffer | string) => {
    const buf = typeof b === 'string' ? Buffer.from(b, 'latin1') : b;
    parts.push(buf);
    length += buf.length;
  };
  const object = (n: number, ...body: (Buffer | string)[]) => {
    offsets[n] = length;
    push(`${n} 0 obj\n`);
    for (const b of body) push(b);
    push('\nendobj\n');
  };
  // 1: the catalogue, 2: the pages, then for each picture its page, its content and its image
  const pageObject = (k: number) => 3 + 3 * k;
  push('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, `<< /Type /Pages /Count ${jpegs.length} /Kids [${jpegs.map((_, k) => `${pageObject(k)} 0 R`).join(' ')}] >>`);
  jpegs.forEach((jpeg, k) => {
    const { width, height, components } = heads[k];
    const w = A4_WIDTH;
    const h = (A4_WIDTH * height) / width;
    const page = pageObject(k);
    const draw = `q ${fixed(w)} 0 0 ${fixed(h)} 0 0 cm /Im0 Do Q`;
    object(
      page,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fixed(w)} ${fixed(h)}] /Resources << /XObject << /Im0 ${page + 2} 0 R >> >> /Contents ${page + 1} 0 R >>`
    );
    object(page + 1, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
    object(
      page + 2,
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /${components === 1 ? 'DeviceGray' : 'DeviceRGB'} /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
      jpeg,
      '\nendstream'
    );
  });
  const count = 3 + 3 * jpegs.length;
  const xref = length;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let n = 1; n < count; n++) push(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(parts, length);
}

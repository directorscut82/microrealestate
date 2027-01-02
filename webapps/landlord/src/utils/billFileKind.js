/**
 * What a bill's stored file IS, from its key: the only thing the file browser has.
 *
 *   'photos' — ONE PDF the bot made of the PHOTOS of one bill (ALBUM-2): the pages are pictures
 *              and every figure was read off them by OCR. Its PLACE, and only its place, says so:
 *              the key ends `tg-<N>/photos-<N>.pdf`, the bot's folder and name of one message, the
 *              SAME digits twice (services/api/src/jobs/telegramInboxScanner.ts archives it so, and
 *              keeps a document sent under that very name under another: `_notTheAlbumsName`).
 *              A file the landlord uploads lives under its bill's id (`<billId>/<its name>`), so
 *              even one named `photos-<digits>.pdf` is his own PDF. Both sides pin the shape with
 *              the same examples (api albumFile.test.js, landlord billFileKind.test.jsx).
 *   'pdf'    — any other PDF: the issuer's own document.
 *   'image'  — anything else (a photo, a scan).
 */
export function billFileKind(key) {
  const text = String(key || '');
  const place = /(?:^|\/)tg-(\d+)\/photos-(\d+)\.pdf$/.exec(text);
  if (place && place[1] === place[2]) return 'photos';
  const name = text.split('/').pop();
  if (/\.pdf$/i.test(name)) return 'pdf';
  return 'image';
}

// The layout the api's writer (services/api/src/managers/picturespdf.ts `picturesPdf`) gives each
// picture: an image object whose dictionary ends so, then the JPEG's own bytes, then `endstream`.
const IMAGE_STREAM = /\/Filter \/DCTDecode \/Length (\d+) >>\nstream\n/g;
const PAGE_COUNT = /\/Type \/Pages \/Count (\d+) /;

/** The bytes as text of one character each (the markers are ASCII; a JPEG's bytes keep their place). */
function asLatin1(bytes) {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode.apply(null, bytes.subarray(at, at + 0x8000));
  }
  return text;
}

/**
 * The pictures of a 'photos' file, in the order of its pages: each JPEG as the api's writer
 * embedded it (its own bytes, never decoded). Only that writer's layout is read, exactly: a file
 * of any other shape (another writer, a page that is no JPEG, a count that does not add up) gives
 * [] and is shown as a PDF. No PDF library: a phone's browser draws a picture where it draws no
 * PDF in a frame.
 */
export function picturesOfPhotosPdf(data) {
  try {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const text = asLatin1(bytes);
    if (!text.startsWith('%PDF-')) return [];
    const count = Number(PAGE_COUNT.exec(text)?.[1]);
    const pictures = [];
    const stream = new RegExp(IMAGE_STREAM.source, 'g');
    let m;
    while ((m = stream.exec(text))) {
      const start = m.index + m[0].length;
      const length = Number(m[1]);
      if (bytes[start] !== 0xff || bytes[start + 1] !== 0xd8) return [];
      if (text.slice(start + length, start + length + 10) !== '\nendstream')
        return [];
      pictures.push(bytes.slice(start, start + length));
      // the next image object is after this picture (a JPEG's bytes may hold any text)
      stream.lastIndex = start + length + 10;
    }
    return pictures.length && pictures.length === count ? pictures : [];
  } catch {
    return [];
  }
}

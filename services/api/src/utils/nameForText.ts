// multer hands a file's name over as Latin-1 bytes, so a Greek name arrives as
// mojibake. Only for the texts the screens print: the name that is stored or read
// elsewhere is left as it came.
export function nameForText(name: unknown): string {
  const s = String(name ?? '');
  if (/[\u0100-\uffff]/.test(s)) return s;
  const decoded = Buffer.from(s, 'latin1').toString('utf8');
  return decoded.includes('\uFFFD') ? s : decoded;
}

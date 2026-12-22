/**
 * Generate INVENTED bank receipts (PDF with a text layer, and a PNG of the same page) for the
 * window «Αποδείξεις Πληρωμής», so a spec can upload a receipt without a real customer's
 * document.
 *
 *   node tools/make-receipt-fixtures.mjs <outDir> '<json>'
 *
 * where <json> is [{ name, layout, params }]. Four layouts: three shaped like the receipts of
 * three Greek banks (their own printed LABELS, which are on every customer's receipt) and a
 * fourth, English one that resembles none of them. Every value comes from `params` and is
 * invented by the caller: payee, amount («19,99»), date («3/2/2026»), time («11:42»), rf, iban,
 * docNumber (an ΕΥΔΑΠ ΑΡ. ΠΑΡΑΣΤΑΤΙΚΟΥ), due (a due date the bank prints beside the payment),
 * ref (the bank's own transaction number). A missing field is left out of the receipt.
 */
/* eslint-env node */
import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';

const OUT = process.argv[2] || '.fixtures-receipts';
const DOCS = JSON.parse(process.argv[3] || '[]');
fs.mkdirSync(OUT, { recursive: true });

const CSS = `
  @page { size: A4; margin: 0; }
  body { margin: 0; background: #fff; font-family: Arial, Helvetica, sans-serif; color: #000;
         width: 1000px; }
  .pad { padding: 40px 50px; }
  .brand { font-size: 28px; font-weight: 700; }
  .title { font-size: 20px; font-weight: 700; margin: 24px 0 12px; text-align: center; }
  .row { display: flex; font-size: 16px; padding: 4px 0; }
  .row .k { width: 380px; text-align: right; padding-right: 8px; }
  .row .kl { width: 380px; font-weight: 600; }
  .row .v { flex: 1; }
  .foot { margin-top: 40px; font-size: 14px; }
`;

const esc = (s) =>
  String(s ?? '').replace(
    /[&<>]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]
  );
const page = (body) =>
  `<!doctype html><html><head><meta charset="utf-8"><style>${CSS}</style></head><body><div class="pad">${body}</div></body></html>`;
/** A «label : value» row, left out when the value is absent. */
const kv = (k, v, cls = 'k') =>
  v === undefined || v === null || v === ''
    ? ''
    : `<div class="row"><span class="${cls}">${esc(k)}</span><span class="v">${esc(v)}</span></div>`;
const when = (p) => [p.date, p.time].filter(Boolean).join(' ');

const LAYOUTS = {
  // Labels to the right of a column, «label : value», date and time on one line, the date
  // again in the footer.
  alpha: (p) =>
    page(`
    <div class="brand">ALPHA BANK</div><div>myAlpha Web</div>
    <div class="title">Επιτυχής εκτέλεση πληρωμής ${esc(p.payee)}</div>
    <div class="title">EUR ${esc(p.amount)}</div>
    ${kv('Πληρωμή :', p.payee)}
    ${kv('Ποσό :', `EUR ${p.amount}`)}
    ${kv('Ημερομηνία / Ώρα καταχωρήσεως :', when(p))}
    ${kv('Από Λογαριασμό :', p.iban)}
    ${kv('Κωδικός Πληρωμής σε Τράπεζα :', p.rf)}
    ${kv('Τρόπος Εκτελέσεως :', 'Άμεσα')}
    ${kv('Αρ. συναλλαγής :', p.ref)}
    <div class="foot">${esc(when(p))}</div>`),
  // Label «:» value, the date with no leading zeros, no time.
  piraeus: (p) =>
    page(`
    <div class="brand">Piraeus</div><div class="title">${esc(p.payee)}</div>
    ${kv('Κωδικός Συναλλαγής:', p.ref)}
    ${kv('Κατάσταση:', 'Ολοκληρωμένη')}
    ${kv('Ημερομηνία Καταχώρησης:', p.date)}
    ${kv('Κανάλι:', 'Mobile Banking')}
    ${kv('Τραπεζικός Λογαριασμός:', p.iban)}
    ${kv('Κωδικός Ηλεκτρονικής Πληρωμής (RF):', p.rf)}
    ${kv('Ποσό:', `${p.amount} EUR`)}
    ${kv('Εκτέλεση:', p.date ? `Στις ${p.date}` : '')}`),
  // Bold labels on the left, «: value» on the right; a due date printed beside the payment's.
  credia: (p) =>
    page(`
    <div class="brand">CrediaBank</div><div class="title">ΑΠΟΔΕΙΞΗ ΣΥΝΑΛΛΑΓΗΣ</div>
    ${kv('Περιγραφή Συναλλαγής', ': Πληρωμή Οργανισμών/ Εταιρειών και Οφειλών', 'kl')}
    ${kv('Οργανισμός-Εταιρεία', `: ${p.payee}`, 'kl')}
    ${kv('Κωδικός Αναφοράς Συναλλαγής', p.ref && `: ${p.ref}`, 'kl')}
    ${kv('Λογαριασμός Χρέωσης', p.iban && `: ${p.iban}`, 'kl')}
    ${kv('Ημερομηνία & Ώρα Συναλλαγής', when(p) && `: ${when(p)}`, 'kl')}
    ${kv('Κωδικός Πληρωμής', p.rf && `: ${p.rf}`, 'kl')}
    ${kv('Ποσό Συναλλαγής', `: ${p.amount} EUR`, 'kl')}
    ${kv('Αριθμός Παραστατικού', p.docNumber && `: ${p.docNumber}`, 'kl')}
    ${kv('Ημερομηνία Λήξης', p.due && `: ${p.due}`, 'kl')}
    ${kv('Επιλεγμένη Ημερομηνία Συναλλαγής', p.date && `: ${p.date}`, 'kl')}
    ${kv('Ποσό Εξόδων', ': 0,00 EUR', 'kl')}
    ${kv('Συνολικό Ποσό Χρέωσης', `: ${p.amount} EUR`, 'kl')}`),
  // A fourth bank that resembles none of the three: English labels, the amount first, the
  // due date BEFORE the payment's date, the time on its own row.
  other: (p) =>
    page(`
    <div class="brand">NORTHWIND BANK</div><div class="title">PAYMENT CONFIRMATION</div>
    ${kv('Amount paid', `EUR ${p.amount}`, 'kl')}
    ${kv('Bill due date', p.due, 'kl')}
    ${kv('Beneficiary', p.payee, 'kl')}
    ${kv('Payment reference', p.rf, 'kl')}
    ${kv('Debited account', p.iban, 'kl')}
    ${kv('Executed on', p.date, 'kl')}
    ${kv('Time', p.time, 'kl')}
    ${kv('Confirmation no.', p.ref, 'kl')}`)
};

const browser = await chromium.launch();
const tab = await browser.newPage({
  viewport: { width: 1000, height: 1400 },
  deviceScaleFactor: 2
});
for (const d of DOCS) {
  const render = LAYOUTS[d.layout];
  if (!render) throw new Error(`unknown layout ${d.layout}`);
  await tab.setContent(render(d.params || {}), { waitUntil: 'load' });
  await tab.pdf({
    path: path.join(OUT, `${d.name}.pdf`),
    format: 'A4',
    printBackground: true
  });
  await tab.screenshot({
    path: path.join(OUT, `${d.name}.png`),
    fullPage: true
  });
  console.log('wrote', `${d.name}.pdf`, '+', `${d.name}.png`);
}
await browser.close();

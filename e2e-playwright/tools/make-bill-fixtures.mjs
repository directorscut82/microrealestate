/**
 * Generate SYNTHETIC ΔΕΗ and ΕΥΔΑΠ bill images (and PDFs) that the real OCR pipeline can
 * read, so the full ingest flow — OCR → card → confirm → δαπάνη → tenant charges — can be
 * exercised end to end without a real customer document.
 *
 * WHY GENERATED. The only real bills available are the landlord's own, which carry their
 * name, address, meter and MARK; this repo is public and those must never be committed
 * (PII_INCIDENT_2026_07_31). Every identifier below is from the reserved synthetic bands:
 * the `999…` ΑΦΜ/παροχή band and the ΟΔΟΣ ΑΛΦΑ/ΒΗΤΑ/ΓΑΜΑ street placeholders. Nothing
 * here corresponds to a real supply, person or address.
 *
 * WHY FOUR. The four scenarios that actually matter in daily use:
 *   deh-1    a first ΔΕΗ bill      → creates a δαπάνη
 *   deh-2    the SAME παροχή again → must find that δαπάνη, post to its own month
 *   eydap-1  a first ΕΥΔΑΠ bill    → creates a δαπάνη (and carries a prior balance)
 *   eydap-2  the SAME account again
 *
 * The layout mimics the real documents' column structure closely enough for the OCR to
 * emit label-runs and value-runs the way a real scan does — that shape is what the parsers
 * are written against, and a naive single-column render would not exercise it.
 */
/* eslint-env node */
import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';

const OUT = process.argv[2] || '.fixtures-bills';
fs.mkdirSync(OUT, { recursive: true });

// CUSTOM MODE: `node tools/make-bill-fixtures.mjs <outDir> --custom '<json>'`, where <json> is
// [{ name, kind: 'deh' | 'eydap' | 'nova', params }]. Renders ONLY those documents, through the same
// templates as the fixed set below. For specs whose bill must be dated relative to the day
// the spec runs (issued last month / this month): a fixed-date fixture ages out of the
// seeded tenant's lease, and then the spec is testing a different thing than it says.
const CUSTOM =
  process.argv[3] === '--custom' ? JSON.parse(process.argv[4] || '[]') : null;

const CSS = `
  @page { size: A4; margin: 0; }
  body { margin: 0; background: #fff; font-family: Arial, Helvetica, sans-serif;
         color: #000; width: 1240px; }
  .pad { padding: 28px 34px; }
  .brand { font-size: 30px; font-weight: 700; letter-spacing: 1px; }
  .sub { font-size: 12px; color: #222; }
  table { border-collapse: collapse; width: 100%; margin-top: 10px; }
  td, th { border: 1px solid #000; padding: 4px 6px; font-size: 13px; text-align: center; }
  th { font-size: 10.5px; font-weight: 600; }
  .lbl { font-size: 11px; }
  .big { font-size: 19px; font-weight: 700; }
  .row { display: flex; gap: 26px; margin-top: 12px; }
  .col { flex: 1; }
  .box { border: 1px solid #000; padding: 8px 10px; margin-top: 10px; }
  .kv { display: flex; justify-content: space-between; font-size: 13px; padding: 2px 0; }
  .addr { font-size: 14px; line-height: 1.5; margin-top: 8px; }
  .mono { font-family: "Courier New", monospace; font-size: 14px; letter-spacing: 1px; }
  /* The παροχή and the payment string must OCR back EXACTLY — a truncated digit is a
     bill attributed to the wrong supply. Courier + letter-spacing lost the «-016» suffix
     off the end of the παροχή (PaddleOCR cut the line box), so identifiers render in plain
     Arial at a size the OCR resolves comfortably, with room to the right. */
  .ident { font-family: Arial, Helvetica, sans-serif; font-size: 20px; font-weight: 600;
           letter-spacing: 0; padding-right: 120px; white-space: nowrap; }
`;

/** ΔΕΗ — the layout the deh parser is written against. */
// `issueLabel`: a real ΔΕΗ bill prints «Ημ/νία Έκδοσης», abbreviated, and that is what
// the parser's issue-date pattern is written against (billparser/deh.ts; the three
// scan fixtures under services/api/src/__tests__/fixtures/deh-scan-*.txt). The FIXED set below has
// always said «Ημερομηνία έκδοσης», which that pattern does not match: those bills are
// read with NO issue date and their charge month falls back to the end of their period.
// The fixed set is left exactly as it was (three specs were written against it); a
// CUSTOM document gets the real label, so it can exercise the issue-month rule.
function deh({
  supply,
  rf,
  total,
  periodFrom,
  periodTo,
  issue,
  due,
  kwh,
  nextRead,
  // AMOUNT-G-2: false prints the total ONCE (only beside «Συνολικό ποσό πληρωμής»): the second
  // reader then has one source and does not confirm it, the amount is typed on the card
  totalInTable = true,
  // AMOUNT-G-2: the amount code printed under the RF («000000110,00 7»: the IRIS QR is drawn of RF + it)
  amountCode = '',
  issueLabel = 'Ημερομηνία έκδοσης'
}) {
  return `<!doctype html><html lang="el"><head><meta charset="utf-8"><style>${CSS}</style></head>
<body><div class="pad">
  <div class="brand">ΔΕΗ Α.Ε.</div>
  <div class="sub">ΕΞΥΠΗΡΕΤΗΣΗ ΠΕΛΑΤΩΝ ΔΕΗ &nbsp; 800-900-1000 (ΔΩΡΕΑΝ)</div>
  <div class="sub">Α.Φ.Μ. 090000045, Δ.Ο.Υ. ΦΑΕ ΑΘΗΝΩΝ &nbsp; dei.gr</div>

  <div class="addr">
    ΔΟΚΙΜΗ ΚΑΠΠΑ<br/>ΟΔΟΣ ΑΛΦΑ 9<br/>199 47 ΔΟΚΙΜΑΙ
  </div>

  <div class="box">
    <div class="lbl">Κωδικός ηλεκτρονικής πληρωμής</div>
    <div class="mono">${rf}</div>${amountCode ? `
    <div class="mono">${amountCode}</div>` : ''}
  </div>

  <table>
    <tr>
      <th>ΠΟΣΟ ΠΛΗΡΩΜΗΣ</th>
      <th>ΕΞΟΦΛΗΣΗ ΕΩΣ</th>
      <th>Τιμολόγιο</th>
    </tr>
    <tr>
      <!-- The ASTERISK is load-bearing, not decoration: the real ΔΕΗ bill prints its
           payable as «*110,00€» and the parser's second amount pattern requires that
           leading asterisk before the digits.
           Rendered without it, the amount was not found at all. -->
      <td class="big">${totalInTable ? `*${total}€` : ''}</td>
      <td>${due}</td>
      <td>ΓΝ Οικιακό Τιμολόγιο</td>
    </tr>
  </table>

  <div class="box">
    <div class="lbl">Διεύθυνση ακινήτου:</div>
    <div>ΟΔΟΣ ΑΛΦΑ 9, 199 47 ΔΟΚΙΜΑΙ</div>
    <div class="lbl" style="margin-top:6px">Επόμενη καταμέτρηση:</div>
    <div>${nextRead}</div>
  </div>

  <div class="box">
    <div class="lbl">Αριθμός παροχής</div>
    <div class="ident">${supply}</div>
  </div>

  <div class="box">
    <div class="lbl">Η κατανάλωσή σας</div>
    <div class="kv"><span>Κατανάλωση Ηλεκτρικής Ενέργειας</span><span>${kwh} kWh</span></div>
    <div class="kv"><span>Περίοδος κατανάλωσης</span><span>${periodFrom} - ${periodTo}</span></div>
    <div class="kv"><span>${issueLabel}</span><span>${issue}</span></div>
  </div>

  <div class="box">
    <div class="kv"><span>Χρεώσεις προμήθειας ΔΕΗ</span><span>54,29€</span></div>
    <div class="kv"><span>Ρυθμιζόμενες χρεώσεις</span><span>23,58€</span></div>
    <div class="kv"><span><b>Συνολικό ποσό πληρωμής</b></span><span><b>*${total}€</b></span></div>
  </div>
</div></body></html>`;
}

/**
 * ΕΥΔΑΠ — two header label rows above two value rows, which is what makes the OCR emit
 * label-runs then value-runs. `payable` above `subtotal` is the prior-balance case.
 */
function eydap({
  account, registry, meter, route, tariff, prevRead, currRead, usage, days,
  issue, due, periodFrom, periodTo, docNumber, subtotal, payable, paymentString
}) {
  const tiers = [
    ['12,40', '0,35', '4,34'],
    ['37,60', '0,64', '24,06'],
    ['2,00', '1,83', '3,66']
  ];
  return `<!doctype html><html lang="el"><head><meta charset="utf-8"><style>${CSS}</style></head>
<body><div class="pad">
  <div class="brand" style="text-align:right">ΕΥΔΑΠ</div>
  <div class="sub">ΛΟΓΑΡΙΑΣΜΟΣ ΥΔΡΕΥΣΗΣ ΚΑΙ ΑΠΟΧΕΤΕΥΣΗΣ</div>

  <table>
    <tr>
      <th>Τ.Τ.</th><th>ΑΡΙΘΜΟΣ ΛΟΓΑΡΙΑΣΜΟΥ</th><th>ΔΙΑΔΡΟΜΗ</th><th>ΤΙΜΟΛ.</th>
      <th>ΑΡΙΘΜΟΣ ΜΕΤΡΗΤΗ</th><th>ΑΡΙΘΜΟΣ ΜΗΤΡΩΟΥ</th>
    </tr>
    <tr>
      <td>Α</td><td>${account}</td><td>${route}</td><td>${tariff}</td>
      <td>${meter}</td><td>${registry}</td>
    </tr>
  </table>

  <table>
    <tr>
      <th>ΠΡΟΗΓ. ΕΝΔΕΙΞΗ</th><th>ΤΕΛ. ΕΝΔΕΙΞΗ</th><th>ΚΑΤΑΝΑΛΩΣΗ</th>
      <th>ΗΜΕΡΕΣ ΚΑΤΑΝ.</th><th>ΥΔΡΟΛ.</th><th>ΗΜ/ΝΙΑ ΕΚΔΟΣΗΣ</th>
    </tr>
    <tr>
      <td>${prevRead}</td><td>${currRead}</td><td>${usage}</td>
      <td>${days}</td><td>1</td><td>${issue}</td>
    </tr>
  </table>

  <table>
    <tr>
      <th>ΛΗΞΗ ΠΡΟΘΕΣΜΙΑΣ ΠΛΗΡΩΜΗΣ</th><th>ΠΟΣΟ ΠΛΗΡΩΜΗΣ (ΕΥΡΩ)</th>
      <th>ΠΕΡΙΟΔΟΣ ΚΑΤΑΝΑΛΩΣΗΣ</th><th>ΑΡΙΘΜΟΣ ΠΑΡΑΣΤΑΤΙΚΟΥ</th>
    </tr>
    <tr>
      <td>${due}</td><td>${payable}</td>
      <td>${periodFrom}-${periodTo}</td><td>${docNumber}</td>
    </tr>
  </table>

  <div class="addr">ΔΟΚΙΜΗ ΛΑΜΔΑ<br/>ΟΔΟΣ ΒΗΤΑ 9<br/>11111 ΔΟΚΙΜΑΙ</div>

  <div class="box">
    <div class="lbl">ΑΝΑΛΥΣΗ ΤΙΜΗΜΑΤΟΣ</div>
    ${tiers.map(([v, p, a]) => `<div class="kv"><span>${v}M3 x ${p} €</span><span>${a}</span></div>`).join('')}
  </div>

  <div class="row">
    <div class="col box">
      <div class="lbl">ΤΡΕΧΩΝ ΛΟΓΑΡΙΑΣΜΟΣ (ΕΥΡΩ)</div>
      <div class="kv"><span>ΣΥΝΟΛΟ ΤΙΜΗΜΑΤΟΣ</span><span>32,06</span></div>
      <div class="kv"><span>ΠΑΓΙΟ ΤΕΛΟΣ</span><span>7,90</span></div>
      <div class="kv"><span>ΠΕΡΙΒΑΛΛ. ΤΕΛΟΣ</span><span>0,02</span></div>
      <div class="kv"><span>ΑΠΟΧΕΤΕΥΣΗ 75%</span><span>24,05</span></div>
      <div class="kv"><span>ΦΠΑ ΕΠΙ ΤΙΜΗΜΑΤΟΣ 13%</span><span>4,17</span></div>
      <div class="kv"><span>ΦΠΑ ΕΠΙ ΛΟΙΠΩΝ 24%</span><span>7,67</span></div>
      <div class="kv"><span><b>ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :</b></span><span><b>${subtotal}</b></span></div>
    </div>
    <div class="col box">
      <div class="lbl">ΠΡΟΗΓΟΥΜΕΝΕΣ ΟΦΕΙΛΕΣ (ΕΥΡΩ)</div>
      <div class="kv"><span>ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ</span><span>${
        (Number(payable.replace(',', '.')) - Number(subtotal.replace(',', '.'))).toFixed(2).replace('.', ',')
      }</span></div>
      <div class="kv"><span>ΑΠΟ ΠΡΟΣΑΥΞΗΣΕΙΣ/ΤΟΚΟΥΣ</span><span></span></div>
      <div class="kv"><span><b>ΠΛΗΡΩΤΕΟ(ΕΥΡΩ) :</b></span><span><b>${payable}</b></span></div>
    </div>
  </div>

  <div class="box">
    <div class="lbl">ΑΠΟΚΟΜΜΑ ΤΑΜΕΙΟΥ</div>
    <div class="ident" style="font-size:16px;padding-right:40px">${paymentString}</div>
    <div class="kv"><span>ΠΕΡΙΟΔΟΣ ΚΑΤΑΝΑΛΩΣΗΣ</span><span>${periodFrom}-${periodTo}</span></div>
    <div class="kv"><span>ΤΙΜΟΛΟΓΙΟ</span><span>${tariff}</span></div>
    <div class="kv"><span>ΑΡΙΘΜΟΣ ΜΗΤΡΩΟΥ</span><span>${registry}</span></div>
    <div class="kv"><span>ΚΑΤΑΝΑΛΩΣΗ</span><span>${usage} M3</span></div>
    <div class="kv"><span>ΗΜ/ΝΙΑ ΕΚΔΟΣΗΣ</span><span>${issue}</span></div>
    <div class="kv"><span>ΑΡ. ΠΑΡΑΣΤΑΤΙΚΟΥ</span><span>${docNumber}</span></div>
    <div class="kv"><span>ΗΜ/ΝΙΑ ΛΗΞΕΩΣ</span><span>${due}</span></div>
    <div class="kv"><span><b>ΠΛΗΡΩΤΕΟ</b></span><span><b>${payable}€</b></span></div>
  </div>
</div></body></html>`;
}

/**
 * NOVA (telephone) — laid out like the real bill: a header of «label:» / value pairs set
 * far apart (so the OCR emits each label and then its value on the next line), the line's
 * number, «Ο μηνιαίος λογαριασμός μου» with the period in dot dates, the charge lines on the
 * left and the two payment figures on the right, the due date under its two-line label and
 * the RF in spaced groups. `previous` adds the «Προηγούμενο υπόλοιπο» box, which the real
 * bill prints only when an earlier bill was left unpaid. The template does the bill's own
 * arithmetic, so every invented bill adds up: fixed (+ extras) = net; net + fees + VAT =
 * this month; this month + previous balance = to pay.
 */
function nova({
  contract,
  account,
  customerCode,
  line,
  rf,
  invoiced,
  issue,
  periodFrom,
  periodTo,
  due,
  fixed,
  extras,
  fees,
  vat,
  previous,
  previousDue
}) {
  const n = (s) => Number(String(s).replace(',', '.'));
  const eur = (v) => v.toFixed(2).replace('.', ',');
  const net = n(fixed) + (extras ? n(extras) : 0);
  const month = net + n(fees) + n(vat);
  const total = month + (previous ? n(previous) : 0);
  const row = (label, value, bold = false) =>
    `<div class="kv" style="width:560px"><span${bold ? ' style="font-weight:700"' : ''}>${label}</span><span${bold ? ' style="font-weight:700"' : ''}>${value} €</span></div>`;
  const head = (label, value) =>
    `<div style="display:flex;font-size:15px;padding:3px 0"><span style="width:260px">${label}</span><span>${value}</span></div>`;
  return `<!doctype html><html lang="el"><head><meta charset="utf-8"><style>${CSS}</style></head>
<body><div class="pad" style="padding-left:70px">
  <div class="brand" style="font-size:40px">NOVA</div>
  <div class="sub" style="font-weight:700">NOVA TELECOMMUNICATIONS<br/>&amp; MEDIA ΜΟΝΟΠΡΟΣΩΠΗ Α.Ε.</div>
  <div class="sub">Τηλ.: 13800 | Website: nova.gr</div>

  <div style="display:flex;justify-content:space-between;margin-top:40px">
    <div>
      ${head('Ημερομηνία Τιμολόγησης:', invoiced)}
      ${head('Ημερομηνία Έκδοσης:', issue)}
      ${head('Αριθμός Λογαριασμού:', account)}
      ${head('Κωδικός Πελάτη:', customerCode)}
      ${head('Αριθμός Σύμβασης:', contract)}
    </div>
    <div class="addr" style="margin-right:120px">ΔΟΚΙΜΗ ΑΛΦΑ<br/>ΟΔΟΣ ΑΛΦΑ 1<br/>11111 ΔΟΚΙΜΑΙ</div>
  </div>

  <div style="display:flex;justify-content:space-between;margin-top:50px">
    <div>
      <div style="font-size:30px;font-weight:700">${line}</div>
      <div style="font-size:28px;margin-top:6px">Ο μηνιαίος λογαριασμός μου</div>
      <div style="font-size:15px">Από <b>${periodFrom}</b> έως <b>${periodTo}</b></div>
    </div>
    ${
      previous
        ? `<div style="text-align:right;margin-right:120px">
      <div style="font-size:13px">Έληγε στις<br/>${previousDue}<br/>Τον πλήρωσα;</div>
      <div style="font-size:18px;margin-top:6px">Προηγούμενο<br/>υπόλοιπο</div>
      <div style="font-size:26px;font-weight:700">${eur(n(previous))} €</div>
    </div>`
        : ''
    }
  </div>

  <div style="display:flex;justify-content:space-between;margin-top:40px">
    <div>
      ${row('Χρέωση Παγίου', eur(n(fixed)))}
      ${extras ? row('Χρεώσεις εκτός των παγίων', eur(n(extras))) : ''}
      ${row('Σύνολο παρόντος λογαριασμού (χωρίς τέλη και ΦΠΑ)', eur(net), true)}
      ${row('Τέλη συνδρομητών', eur(n(fees)))}
      ${row('ΦΠΑ', eur(n(vat)))}
      ${row('Σύνολο παρόντος λογαριασμού (με τέλη και ΦΠΑ)', eur(month), true)}
    </div>
    <div style="text-align:right;margin-right:120px;margin-top:60px">
      <div style="font-size:18px">Ποσό πληρωμής<br/>γι' αυτόν τον μήνα</div>
      <div style="font-size:34px;font-weight:700">${eur(month)} €</div>
    </div>
  </div>

  <div style="display:flex;justify-content:space-between;margin-top:110px">
    <div style="margin-top:60px">
      <div style="font-size:16px">Να θυμηθώ να τον<br/>εξοφλήσω έως</div>
      <div style="font-size:28px;font-weight:700">${due}</div>
    </div>
    <div style="text-align:right;margin-right:120px">
      <div style="font-size:18px">Συνολικό ποσό<br/>πληρωμής</div>
      <div style="font-size:34px;font-weight:700">${eur(total)} €</div>
      <div style="font-size:12px">περιλαμβάνονται τέλη και ΦΠΑ</div>
      <div style="font-size:15px;margin-top:14px">Κωδικός Πληρωμής και Ανάθεσης Πάγιας Εντολής</div>
      <div class="ident" style="font-size:17px;padding-right:0">${rf}</div>
    </div>
  </div>
</div></body></html>`;
}
// ── the four documents ───────────────────────────────────────────────────────────
// The ΔΕΗ παροχή is shared between deh-1 and deh-2 on purpose: that is scenario 2.
const DEH_SUPPLY = '9 99977001-016';
const EYDAP_ACCOUNT = '99900022233 003';
// nova-1 and nova-2 are two months of ONE connection: the same contract number (the key),
// a different account number each month (as the real bills print it).
const NOVA_CONTRACT = '99900027';
const NOVA_LINE = {
  contract: NOVA_CONTRACT,
  customerCode: '1.99900052',
  line: '2100000000',
  // Varied digits: the OCR drops digits from long runs of one digit.
  rf: 'RF34 9990 3141 5926 5358 9793 2'
};

const FIXED_DOCS = [
  {
    name: 'deh-1',
    html: deh({
      supply: DEH_SUPPLY,
      rf: 'RF33999000000000000000101',
      total: '84,50',
      periodFrom: '09/05/2026',
      periodTo: '09/06/2026',
      issue: '12/06/2026',
      due: '15/07/2026',
      kwh: '356',
      nextRead: '21/07/2026'
    })
  },
  {
    name: 'deh-2',
    html: deh({
      supply: DEH_SUPPLY, // SAME παροχή — must resolve to the δαπάνη deh-1 created
      rf: 'RF33999000000000000000102',
      total: '91,20',
      periodFrom: '09/06/2026',
      periodTo: '09/07/2026',
      issue: '12/07/2026',
      due: '16/08/2026',
      kwh: '402',
      nextRead: '24/08/2026'
    })
  },
  {
    name: 'eydap-1',
    html: eydap({
      account: EYDAP_ACCOUNT,
      registry: '9990002-33',
      meter: 'A99E77001',
      route: '17',
      tariff: 'B1',
      prevRead: '5127',
      currRead: '5179',
      usage: '52',
      days: '89',
      issue: '07/08/2026',
      due: '04/09/2026',
      periodFrom: '30/04/2026',
      periodTo: '27/07/2026',
      docNumber: '2026 0009 9900 0101 05',
      subtotal: '75,87',
      // PRIOR BALANCE: payable exceeds the subtotal by 200,00 — the arrears case, so the
      // tenant charge must be 75,87 and not 275,87.
      payable: '275,87',
      paymentString: '2026000999000101' + '000027587' + '20260904' + '09990002'
    })
  },
  {
    /**
     * A bill whose PRINTED ΜΕΡΙΚΟ ΣΥΝΟΛΟ disagrees with its own itemised lines.
     *
     * The other four fixtures are internally consistent, so none of them can make the
     * parser emit 'breakdown-does-not-sum-to-subtotal' or the override code — which meant
     * the amber rows those codes drive could not be LOOKED AT on the real screen at all. A
     * surface no fixture can reach is a surface nobody has reviewed.
     *
     * The six lines are untouched and sum to 75,87; the printed subtotal is 20,00 higher,
     * which is what an unknown seventh levy looks like. The parser must charge the LOWER
     * figure and say on the card that it did.
     */
    name: 'eydap-mismatch',
    html: eydap({
      account: '99900022244 004',
      registry: '9990002-44',
      meter: 'A99E77002',
      route: '17',
      tariff: 'B1',
      prevRead: '7000',
      currRead: '7052',
      usage: '52',
      days: '89',
      issue: '07/08/2026',
      due: '04/09/2026',
      periodFrom: '30/04/2026',
      periodTo: '27/07/2026',
      docNumber: '2026 0009 9900 0303 05',
      subtotal: '95,87',
      payable: '95,87',
      paymentString: '2026000999000303' + '000009587' + '20260904' + '09990002'
    })
  },
  {
    name: 'eydap-2',
    html: eydap({
      account: EYDAP_ACCOUNT, // SAME account — scenario 4
      registry: '9990002-33',
      meter: 'A99E77001',
      route: '17',
      tariff: 'B1',
      prevRead: '5179',
      currRead: '5253',
      usage: '74',
      days: '91',
      issue: '05/11/2026',
      due: '02/12/2026',
      periodFrom: '28/07/2026',
      periodTo: '26/10/2026',
      docNumber: '2026 0009 9900 0202 05',
      subtotal: '75,87',
      payable: '75,87', // no arrears this time
      paymentString: '2026000999000202' + '000007587' + '20261202' + '09990002'
    })
  },
  {
    // A first NOVA bill: no previous balance, so to pay = this month = 40,00.
    name: 'nova-1',
    html: nova({
      ...NOVA_LINE,
      account: '9990002001',
      invoiced: '10/05/2026',
      issue: '11/05/2026',
      periodFrom: '01.04.2026',
      periodTo: '30.04.2026',
      due: '10.06.2026',
      fixed: '30,00',
      fees: '2,00',
      vat: '8,00'
    })
  },
  {
    // The next month, with 10,00 € of the first one left unpaid: to pay 50,00, of which
    // only this month's 40,00 is divided between the tenants and the owner.
    name: 'nova-2',
    html: nova({
      ...NOVA_LINE,
      account: '9990002002',
      invoiced: '10/06/2026',
      issue: '11/06/2026',
      periodFrom: '01.05.2026',
      periodTo: '31.05.2026',
      due: '10.07.2026',
      fixed: '30,00',
      extras: '5,00',
      fees: '2,00',
      vat: '3,00',
      previous: '10,00',
      previousDue: '10.06.2026'
    })
  }
];

const DOCS = CUSTOM
  ? CUSTOM.map((d) => ({
      name: d.name,
      html:
        d.kind === 'eydap'
          ? eydap(d.params)
          : d.kind === 'nova'
            ? nova({ ...NOVA_LINE, ...d.params })
            : deh({ issueLabel: 'Ημ/νία Έκδοσης', ...d.params })
    }))
  : FIXED_DOCS;

const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 1240, height: 1754 },
  // 2x so the OCR sees crisp glyphs — a 1x render of 11px Greek text is at the edge of
  // what PaddleOCR resolves, and a fixture the OCR cannot read tests nothing.
  deviceScaleFactor: 2
});
for (const d of DOCS) {
  await page.setContent(d.html, { waitUntil: 'load' });
  await page.screenshot({
    path: path.join(OUT, `${d.name}.png`),
    fullPage: true
  });
  await page.pdf({ path: path.join(OUT, `${d.name}.pdf`), format: 'A4', printBackground: true });
  console.log('wrote', d.name + '.png', '+', d.name + '.pdf');
}
await browser.close();
// ids.json describes the FIXED set only; a custom run must not overwrite it.
if (!CUSTOM) {
  fs.writeFileSync(
    path.join(OUT, 'ids.json'),
    JSON.stringify(
      { dehSupply: DEH_SUPPLY, eydapAccount: EYDAP_ACCOUNT, novaContract: NOVA_CONTRACT },
      null,
      2
    )
  );
  console.log('\nshared ids:', DEH_SUPPLY, '|', EYDAP_ACCOUNT);
}

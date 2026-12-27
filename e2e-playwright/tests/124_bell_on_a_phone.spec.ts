/**
 * THE BELL'S PANEL FITS A PHONE (order BELL390), in the Greek app.
 *
 * The panel was 420 px wide whatever the screen: on a phone (390, 360 px) its right side was
 * outside the screen — the amounts without their «€», «πριν από λίγα δευτερόλεπ…», the button
 * «Αναίρεση» cut in half — and on a short screen its bottom was below the screen's edge, with
 * the last card's buttons out of reach. Now it is the screen less 8 px a side where the screen
 * has no room for 420 px, it never goes below the screen (its list scrolls), and no card puts
 * anything outside it.
 *
 * In the bell: notices (a short one, a long one, one with «Άνοιγμα», the bot's kept lines,
 * one long word, the bot's state, ten rents digests as the scanner writes them); a lease and
 * an Ε9 being read / ready / refused; a bill being read, refused (three, one with a long file
 * name), partly read, matched with a warning, matched to an expense whose name
 * is one 40-character word, in a month that already holds a bill, unmatched (its two selects);
 * and a bill recorded, its undo asked and done through the screen. (Not seeded: a barcode,
 * a copy of a recorded bill.) Each state is measured in the browser —
 *   · the panel's box is inside the screen;
 *   · no element or line of text inside the panel reaches outside its box, left or right,
 *     nor a line of text into its card's side margin (what a card clips on purpose, a file
 *     name shortened with «…», is not counted);
 *   · no button's label is on two lines, and no button is narrower than its label;
 *   · the payment code («RF» and 24 digits) is all shown, on one or two lines;
 *   · in a notice's text every «€» is on the line of its figure (ten rents digests as the
 *     notice scanner writes them);
 *   · the last card's last button comes into view when the list is scrolled to its end.
 * At 1280 × 800 the panel is 420 px wide, as it always was. A page error or a console error
 * fails every test (spec 67's exceptions apart).
 *
 * The rows are seeded with DIRECT MONGO INSERTS on the TEST organisation (the repository's
 * rule: an inbox item is written only by the Telegram scanner), every one marked TB-124 so the
 * cleanup before and after the run removes these and nothing else; the building, its
 * apartments and tenants are removed by exact name. Invented identifiers only.
 */
import { Locator, Page, expect, request, test } from '@playwright/test';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  BillBuilding,
  createBillBuilding,
  createDatedTenant,
  LedgerTenant,
  monthRef,
  removeLedgerFixtures,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';
import { mongoExec } from './lib/mongoExec';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const MARK = 'TB-124';
const F = {
  building: 'TB-124-ΟΔΟΣ ΑΛΦΑ 1',
  atakPrefix: '999124',
  expense: 'TB-124-Ρεύμα κοινόχρηστων',
  // the other expense of the building, with the longest name the card's select shows
  longExpense:
    'TB-124-Ρεύμα κοινόχρηστων χώρων, κλιμακοστασίου, ανελκυστήρα και φωτισμού του πάρκινγκ της πολυκατοικίας (ΔΕΗ)',
  supply: '999124001',
  // a third expense, its name typed as ONE word of 40 characters (no space, no hyphen: a
  // hyphen is a place to break)
  unbroken: 'ΗΛΕΚΤΡΟΦΩΤΙΣΜΟΣ_ΚΟΙΝΟΧΡΗΣΤΩΝ_ΚΛΙΜΑΚΟΣΤΑΣ',
  tenants: ['TB-124-ΔΟΚΙΜΗ ΑΛΦΑ', 'TB-124-ΔΟΚΙΜΗ ΒΗΤΑ', 'TB-124-ΔΟΚΙΜΗ ΓΑΜΑ'],
  properties: ['TB-124-Δ1', 'TB-124-Δ2', 'TB-124-Δ3']
};
const FIXTURES = {
  tenants: F.tenants,
  buildings: [F.building],
  properties: F.properties
};
const LAST = monthRef(-1);
const BEFORE_LAST = monthRef(-2);
const iso = (ddmmyyyy: string) => ddmmyyyy.split('/').reverse().join('-');
// an amount as the notice scanner writes it (noticeScanner `_eur`): «1.234,56 €», plain space
const eur = (n: number) => {
  const [int, dec] = n.toFixed(2).split('.');
  return `${int.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${dec} €`;
};
// the scanner's rents digest with eight tenants; the second name grows by `i` letters, so that
// across the set some «€» falls at the end of a line at 390 and at 360
const scannerRents = (i: number) =>
  `⏱ Απλήρωτα ενοίκια Δεκεμβρίου 2026 (8 ενοικιαστές): ${[
    'ΑΛΦΑ',
    'ΒΗΤΑ',
    'ΓΑΜΑ',
    'ΔΕΛΤΑ',
    'ΕΨΙΛΟΝ',
    'ΖΗΤΑ',
    'ΗΤΑ',
    'ΘΗΤΑ'
  ]
    .map(
      (n, j) =>
        `ΔΟΚΙΜΗ ${n}${j === 1 ? 'Α'.repeat(i) : ''} (${eur(950 - j * 35)})`
    )
    .join(', ')}`;

// Not serial: each size is measured even when another fails (a new worker seeds the cards again).
test.describe.configure({ timeout: 6 * 60_000 });

let seed: LeaseSeed;
let building: BillBuilding;
let longExpenseId = '';
let unbrokenExpenseId = '';

const auth = () => ({
  Authorization: `Bearer ${seed.token}`,
  'Content-Type': 'application/json',
  organizationid: seed.realmId
});

function removeRows(): void {
  mongoExec(
    `db.inboxitems.deleteMany({ realmId: '${seed.realmId}', $or: [ { sourceFileName: /^${MARK}-/ }, { 'notice.message': /${MARK}/ }, { telegramMessageId: { $gte: 1240000, $lt: 1241000 } } ] })`
  );
}

let n = 0;
function seedRow(row: string): void {
  n += 1;
  mongoExec(`
    var d = { realmId: '${seed.realmId}', source: 'telegram', status: 'pending', kind: 'bill',
      telegramMessageId: NumberInt(${1240000 + n}),
      createdDate: new Date(Date.now() - ${n} * 1000), updatedDate: new Date() };
    var o = ${row};
    for (var k in o) { d[k] = o[k]; }
    db.inboxitems.insert(d);
  `);
}
const notice = (code: string, message: string, link = '') =>
  `{ source: 'system', kind: 'notice', notice: { code: '${code}', message: ${JSON.stringify(message)}, link: '${link}' } }`;
const billDates = (m: typeof LAST) =>
  `periodStart: new Date('${iso(m.day(1))}T00:00:00Z'), periodEnd: new Date('${iso(m.day(20))}T00:00:00Z'), issueDate: new Date('${iso(m.day(2))}T00:00:00Z'), dueDate: new Date('${iso(m.day(25))}T00:00:00Z'), proposedTerm: NumberInt(${m.term})`;
const match = (expenseId: string, expenseName: string) =>
  `{ buildingId: '${building.buildingId}', buildingName: '${F.building}', expenseId: '${expenseId}', expenseName: '${expenseName}' }`;

test.beforeAll(async () => {
  test.setTimeout(6 * 60_000);
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: the server (UTC) and the browser (local time) disagree on which month is current.'
  );
  test.skip(
    mongoExec('print(1)') === null,
    'No way to reach the database (no Portainer token, no E2E_MONGO_SHELL): the cards cannot be put in the bell.'
  );
  const api = await request.newContext();
  seed = await ensureSeedLease(api);
  removeRows();
  await removeLedgerFixtures(api, seed, FIXTURES);
  const tenants: LedgerTenant[] = [];
  for (const [i, name] of F.tenants.entries()) {
    tenants.push(
      await createDatedTenant(api, seed, {
        tenantName: name,
        propertyName: F.properties[i],
        afmFirst8: `9990006${i + 4}`,
        rent: 300,
        begin: monthRef(-3),
        end: monthRef(9),
        markPastPaid: false
      })
    );
  }
  building = await createBillBuilding(api, seed, {
    name: F.building,
    atakPrefix: F.atakPrefix,
    propertyIds: tenants.map((t) => t.propertyId),
    expenseName: F.expense,
    billingId: F.supply,
    startTerm: monthRef(-3).term
  });
  const second = await api.post(
    `${GATEWAY}/api/v2/buildings/${building.buildingId}/expenses`,
    {
      headers: auth(),
      data: {
        name: F.longExpense,
        type: 'electricity_common',
        amount: 0,
        isVariable: true,
        allocationMethod: 'general_thousandths',
        isRecurring: true,
        startTerm: monthRef(-3).term,
        billingId: '999124002'
      }
    }
  );
  expect([200, 201], `the second expense: ${await second.text()}`).toContain(
    second.status()
  );
  longExpenseId = (
    (await second.json()).expenses as Array<{ _id: string; name: string }>
  ).find((e) => e.name === F.longExpense)!._id;
  const third = await api.post(
    `${GATEWAY}/api/v2/buildings/${building.buildingId}/expenses`,
    {
      headers: auth(),
      data: {
        name: F.unbroken,
        type: 'electricity_common',
        amount: 0,
        isVariable: true,
        allocationMethod: 'general_thousandths',
        isRecurring: true,
        startTerm: monthRef(-3).term,
        billingId: '999124004'
      }
    }
  );
  expect([200, 201], `the third expense: ${await third.text()}`).toContain(
    third.status()
  );
  unbrokenExpenseId = (
    (await third.json()).expenses as Array<{ _id: string; name: string }>
  ).find((e) => e.name === F.unbroken)!._id;
  // a bill already in the month before last: the card of another bill of that month asks
  // «Προσθήκη» / «Αντικατάσταση»
  const pre = await api.post(`${GATEWAY}/api/v2/bills/confirm`, {
    headers: auth(),
    data: {
      bills: [
        {
          buildingId: building.buildingId,
          expenseId: building.expenseId,
          provider: 'deh',
          billingId: F.supply,
          totalAmount: 90,
          periodStart: `${iso(BEFORE_LAST.day(1))}T00:00:00.000Z`,
          periodEnd: `${iso(BEFORE_LAST.day(20))}T00:00:00.000Z`,
          term: BEFORE_LAST.term,
          rfCode: 'RF009991240000000000000001',
          paymentCode: 'P124PRE',
          chargeThisMonth: false,
          expenseName: F.expense
        }
      ]
    }
  });
  expect(
    pre.status(),
    `the bill already in the month: ${await pre.text()}`
  ).toBe(200);
  await api.dispose();

  // one card of every kind (newest first in the bell, so the bill to record is on top)
  seedRow(
    `{ sourceFileName: '${MARK}-matched.pdf', parsed: { provider: 'deh', billingId: '${F.supply}', billingIdNormalized: '${F.supply}', totalAmount: 60, ${billDates(LAST)}, rfCode: 'RF009991240000000000000002', paymentCode: 'P124REC', textSource: 'pdf-text' }, suggestedMatch: ${match(building.expenseId, F.expense)}, warnings: [] }`
  );
  seedRow(notice('bill-due', `📜 Ο λογαριασμός ${MARK} λήγει αύριο.`));
  for (const i of [3, 4, 5, 6, 7, 8, 11, 13, 14, 15]) {
    seedRow(notice('unpaid-rents', scannerRents(i)));
  }
  // the bot's state (ALIVE), as services/api/src/managers/telegramstatus.ts writes it
  seedRow(
    notice(
      'telegram-bot-down',
      'Το bot Telegram δεν λαμβάνει μηνύματα από 27/12/2026 08:15. Όσα στέλνετε περιμένουν στο Telegram έως 24 ώρες. Ελέγξτε τις Ρυθμίσεις, ενότητα «Τρίτοι».',
      '/settings/thirdparties'
    )
  );
  seedRow(
    notice(
      'unpaid-rents',
      `⏱ Απλήρωτα ενοίκια (12 ενοικιαστές) ${MARK}: ${['ΑΛΦΑ', 'ΒΗΤΑ', 'ΓΑΜΑ', 'ΔΕΛΤΑ', 'ΕΨΙΛΟΝ', 'ΖΗΤΑ', 'ΗΤΑ', 'ΘΗΤΑ', 'ΙΩΤΑ', 'ΚΑΠΠΑ'].map((x) => `ΔΟΚΙΜΗ ${x} (1.000,00 €)`).join(', ')} … και άλλοι 2`,
      '/rents/2026.12'
    )
  );
  seedRow(
    notice(
      'bot-payment-unknown',
      `Δεν είναι βέβαιο ότι καταχωρήθηκε η πληρωμή ${MARK}.\nΔΟΚΙΜΗ ΑΛΦΑ\nΠοσό: 300,00 €`,
      '/rents/2026.12'
    )
  );
  // a sentence that is one long word (a file name as a sentence)
  seedRow(notice('inbox-ttl', `🗑 ${MARK}-${'ΑΒΓΔΕΖΗΘ'.repeat(12)}.pdf`));
  seedRow(
    `{ kind: 'leaseImport', status: 'processing', sourceFileName: '${MARK}-lease-reading.pdf' }`
  );
  seedRow(
    `{ kind: 'leaseImport', sourceFileName: '${MARK}-lease.pdf', importDoc: { docKind: 'lease', summary: { title: 'ΔΟΚΙΜΗ ΑΛΦΑ · ΑΦΜ 999000031', subtitle: 'ΟΔΟΣ ΑΛΦΑ 1 · 300 € / μήνα · 01/09/2026–31/08/2029', classification: 'review' } } }`
  );
  seedRow(
    `{ kind: 'leaseImport', sourceFileName: '${MARK}-lease-bad.pdf', parseError: 'Το PDF μοιάζει με μισθωτήριο, αλλά δεν διαβάστηκαν στοιχεία ενοικιαστή ή ακινήτου.' }`
  );
  seedRow(
    `{ kind: 'e9Import', status: 'processing', sourceFileName: '${MARK}-e9-reading.pdf' }`
  );
  seedRow(
    `{ kind: 'e9Import', sourceFileName: '${MARK}-e9.pdf', importDoc: { docKind: 'e9', summary: { title: '3 κτίρια · 14 μονάδες', subtitle: 'ΟΔΟΣ ΒΗΤΑ 2 + 2 ακόμη' } } }`
  );
  seedRow(
    `{ kind: 'e9Import', sourceFileName: '${MARK}-e9-bad.pdf', parseError: 'Δεν βρέθηκαν κτίρια στο Ε9.' }`
  );
  seedRow(
    `{ status: 'processing', sourceFileName: '${MARK}-bill-reading.jpg', parsed: {} }`
  );
  seedRow(
    `{ sourceFileName: '${MARK}-epa.pdf', readReason: 'notSupported', parseError: 'Ο πάροχος ΕΠΑ δεν υποστηρίζεται ακόμα', parsed: { provider: 'epa' } }`
  );
  seedRow(
    `{ sourceFileName: '${MARK}-deya.pdf', readReason: 'otherProvider', parseError: 'Δεν αναγνωρίστηκε ο πάροχος', parsed: {} }`
  );
  seedRow(
    `{ sourceFileName: '${MARK}-${'ΛΟΓΑΡΙΑΣΜΟΣ_ΔΕΗ_ΟΔΟΣ_ΑΛΦΑ_'.repeat(3)}1.pdf', parseError: 'Η ανάλυση απέτυχε απρόσμενα.', parsed: {} }`
  );
  seedRow(
    `{ sourceFileName: '${MARK}-partial.jpg', readReason: 'partial', parseError: 'Δεν βρέθηκε αριθμός παροχής', parsed: { provider: 'deh', totalAmount: 50, missingFields: ['billingId', 'period'], textSource: 'image-ocr' } }`
  );
  seedRow(
    `{ sourceFileName: '${MARK}-warned.pdf', parsed: { provider: 'deh', billingId: '${F.supply}', billingIdNormalized: '${F.supply}', totalAmount: 1200, ${billDates(monthRef(1))}, rfCode: 'RF009991240000000000000003', paymentCode: 'P124WARN', textSource: 'pdf-text' }, suggestedMatch: ${match(building.expenseId, F.expense)}, warnings: [{ level: 'warning', code: 'tb-124', message: 'Το ποσό περιλαμβάνει προηγούμενο υπόλοιπο 200,00 €, που δεν χρεώνεται στους ενοικιαστές.' }] }`
  );
  seedRow(
    `{ sourceFileName: '${MARK}-occupied.pdf', parsed: { provider: 'deh', billingId: '${F.supply}', billingIdNormalized: '${F.supply}', totalAmount: 70, ${billDates(BEFORE_LAST)}, rfCode: 'RF009991240000000000000004', paymentCode: 'P124OCC', textSource: 'pdf-text' }, suggestedMatch: ${match(building.expenseId, F.expense)}, warnings: [] }`
  );
  seedRow(
    `{ sourceFileName: '${MARK}-unbroken.pdf', parsed: { provider: 'deh', billingId: '999124004', billingIdNormalized: '999124004', totalAmount: 40, ${billDates(LAST)}, rfCode: 'RF009991240000000000000005', paymentCode: 'P124UNB', textSource: 'pdf-text' }, suggestedMatch: ${match(unbrokenExpenseId, F.unbroken)}, warnings: [] }`
  );
  seedRow(
    `{ sourceFileName: '${MARK}-shared.pdf', parsed: { provider: 'deh', billingId: '999124009', billingIdNormalized: '999124009', totalAmount: 80, ${billDates(LAST)}, textSource: 'pdf-text' }, suggestedMatch: { buildingId: '${building.buildingId}', buildingName: '${F.building}', expenseId: '', ambiguous: 'sharedMeter' } }`
  );
});

test.afterAll(async () => {
  if (!seed) return;
  removeRows();
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, FIXTURES);
  await api.dispose();
});

/**
 * Page errors and console errors, by spec 67's rule (its lines 34-65): React's hydration
 * errors of a first load, the 401 the token refresh retries, and a favicon are not counted.
 */
function countErrors(page: Page): string[] {
  const errors: string[] = [];
  const hydration = (text: string) =>
    /Minified React error #(418|423|425)/.test(text);
  const expected401 = (text: string) =>
    text.includes('Failed to load resource') && text.includes('401');
  const favicon = (text: string) =>
    text.includes('Failed to load resource') && text.includes('favicon');
  page.on('pageerror', (e) => {
    if (hydration(e.message)) return;
    errors.push(`pageerror: ${e.message}`);
  });
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (expected401(text) || favicon(text) || hydration(text)) return;
    errors.push(`console.error: ${text}`);
  });
  return errors;
}

async function openBell(page: Page): Promise<Locator> {
  await page.goto(`el/${encodeURIComponent(seed.realmName)}/dashboard`);
  const bell = page.getByRole('button', { name: 'Ειδοποιήσεις' });
  await bell.waitFor({ state: 'visible', timeout: 60_000 });
  await bell.click();
  const panel = page.locator('[data-radix-popper-content-wrapper] > *').first();
  await panel.waitFor({ state: 'visible', timeout: 15_000 });
  await expect(
    panel
      .locator('[data-cy=inboxBillCard]')
      .filter({ hasText: 'RF009991240000000000000002' })
  ).toHaveCount(1, { timeout: 60_000 });
  await panelPlaced(panel);
  return panel;
}

/**
 * Radix draws the panel off the screen until it has measured it, then moves it into place and
 * plays its opening animation (a scale): measure once it is placed and the animation is over.
 */
async function panelPlaced(panel: Locator): Promise<void> {
  await expect
    .poll(
      () =>
        panel.evaluate((el) => {
          const wrapper = el.parentElement as HTMLElement;
          return (
            !wrapper.style.transform.includes('-200%') &&
            wrapper.style.getPropertyValue('--radix-popper-available-width') !==
              '' &&
            el.getAnimations().every((a) => a.playState !== 'running')
          );
        }),
      { timeout: 15_000 }
    )
    .toBe(true);
}

interface Layout {
  panel: {
    left: number;
    right: number;
    top: number;
    bottom: number;
    width: number;
  };
  screen: { width: number; height: number };
  outside: string[];
  margins: string[];
  buttons: string[];
}

/** What the panel shows, measured in the page. */
function measure(panel: Locator): Promise<Layout> {
  return panel.evaluate((p) => {
    const P = p.getBoundingClientRect();
    const list = p.querySelector('.overflow-y-auto');
    // the part of a box a card shows: clipped by the boxes inside it that clip (a truncated
    // file name, the moving bar of «being read»), NOT by the list (that is how it was cut)
    const shown = (from: Element | null, left: number, right: number) => {
      for (let a = from; a && a !== list && a !== p; a = a.parentElement) {
        if (getComputedStyle(a).overflowX !== 'visible') {
          const r = a.getBoundingClientRect();
          left = Math.max(left, r.left);
          right = Math.min(right, r.right);
        }
      }
      return [left, right];
    };
    const name = (el: Element) =>
      `«${((el as HTMLElement).innerText || el.textContent || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40)}»`;
    const outside: string[] = [];
    const margins: string[] = [];
    const out = (from: Element | null, r: DOMRect, what: string) => {
      const [l, rt] = shown(from, r.left, r.right);
      if (rt - l > 0.5 && (l < P.left - 0.5 || rt > P.right + 0.5)) {
        outside.push(
          `${what} [${Math.round(l)}–${Math.round(rt)} of ${Math.round(P.left)}–${Math.round(P.right)}]`
        );
      }
    };
    for (const el of p.querySelectorAll('*')) {
      const r = el.getBoundingClientRect();
      if (r.width && r.height) out(el.parentElement, r, name(el));
    }
    const walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode(); t; t = walk.nextNode()) {
      if (!t.textContent?.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(t);
      for (const r of range.getClientRects())
        out(t.parentElement, r, `text «${t.textContent.trim().slice(0, 40)}»`);
      // nor into its card's side margin (a figure that does not fit its column reaches the
      // panel's edge before it leaves the panel)
      const card = t.parentElement?.closest(
        'div.p-4.border-b, [data-cy=inboxUndone]'
      );
      if (!card) continue;
      const c = card.getBoundingClientRect();
      const cs = getComputedStyle(card);
      const [cl, cr] = [
        c.left + parseFloat(cs.paddingLeft),
        c.right - parseFloat(cs.paddingRight)
      ];
      for (const r of range.getClientRects()) {
        const [l, rt] = shown(t.parentElement, r.left, r.right);
        if (rt - l > 0.5 && (l < cl - 0.5 || rt > cr + 0.5)) {
          margins.push(
            `text «${t.textContent.trim().slice(0, 40)}» [${Math.round(l)}–${Math.round(rt)} of ${Math.round(cl)}–${Math.round(cr)}]`
          );
        }
      }
    }
    const buttons: string[] = [];
    for (const b of p.querySelectorAll('button, a')) {
      const role = b.getAttribute('role');
      const label = (b as HTMLElement).innerText?.trim();
      if (
        !label ||
        ['switch', 'combobox', 'radio'].includes(role || '') ||
        !b.getBoundingClientRect().width
      )
        continue;
      const range = document.createRange();
      range.selectNodeContents(b);
      const lines = new Set(
        [...range.getClientRects()]
          .filter((r) => r.width > 0)
          .map((r) => Math.round(r.top))
      ).size;
      if (lines > 1) buttons.push(`«${label}» on ${lines} lines`);
      if (b.scrollWidth > b.clientWidth + 1)
        buttons.push(
          `«${label}» narrower than its label (${b.clientWidth} < ${b.scrollWidth})`
        );
    }
    return {
      panel: {
        left: P.left,
        right: P.right,
        top: P.top,
        bottom: P.bottom,
        width: P.width
      },
      screen: { width: innerWidth, height: innerHeight },
      outside,
      margins,
      buttons
    };
  });
}

/** Every «figure €» of the notices' text whose «€» is not on the line of the figure. */
function amountsApart(panel: Locator): Promise<string[]> {
  return panel.evaluate((p) => {
    const apart: string[] = [];
    for (const el of p.querySelectorAll('div.text-sm.leading-relaxed')) {
      const text = el.textContent || '';
      const nodes: [Text, number][] = [];
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let at = 0;
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        nodes.push([n as Text, at]);
        at += (n as Text).data.length;
      }
      // the box of the character at `k` of the text
      const box = (k: number) => {
        const [n, start] = nodes.filter(([, a]) => a <= k).pop()!;
        const r = document.createRange();
        r.setStart(n, k - start);
        r.setEnd(n, k - start + 1);
        return r.getBoundingClientRect();
      };
      for (const m of text.matchAll(/\d[ \u00a0]€/gu)) {
        const digit = box(m.index!);
        const sign = box(m.index! + 2);
        if (Math.abs(digit.top - sign.top) >= 2) {
          apart.push(
            `«${text.slice(Math.max(0, m.index! - 8), m.index! + 3)}»`
          );
        }
      }
    }
    return apart;
  });
}

async function expectFits(panel: Locator, what: string): Promise<void> {
  const m = await measure(panel);
  expect
    .soft(m.panel.left, `${what}: the panel's left edge is on the screen`)
    .toBeGreaterThanOrEqual(0);
  expect
    .soft(m.panel.right, `${what}: the panel's right edge is on the screen`)
    .toBeLessThanOrEqual(m.screen.width);
  expect
    .soft(m.panel.bottom, `${what}: the panel's bottom edge is on the screen`)
    .toBeLessThanOrEqual(m.screen.height);
  expect
    .soft(
      m.outside.slice(0, 3),
      `${what}: nothing inside the panel reaches outside it (${m.outside.length})`
    )
    .toEqual([]);
  expect
    .soft(
      m.margins.slice(0, 3),
      `${what}: no text runs into its card's side margin (${m.margins.length})`
    )
    .toEqual([]);
  expect
    .soft(
      m.buttons.slice(0, 3),
      `${what}: every button holds its label on one line`
    )
    .toEqual([]);
}

/** The last card's last button, once the list is scrolled to its end: on the screen, in the list. */
async function expectLastButtonReachable(
  panel: Locator,
  what: string
): Promise<void> {
  const seen = await panel.evaluate((p) => {
    const list = p.querySelector('.overflow-y-auto') as HTMLElement;
    list.scrollTop = list.scrollHeight;
    const L = list.getBoundingClientRect();
    const all = [...list.querySelectorAll('button, a')].filter(
      (b) => b.getBoundingClientRect().height > 0
    );
    const last = all[all.length - 1] as HTMLElement;
    const r = last.getBoundingClientRect();
    return {
      label: last.innerText.trim(),
      top: r.top,
      bottom: r.bottom,
      listTop: L.top,
      listBottom: L.bottom,
      screen: innerHeight
    };
  });
  expect
    .soft(
      seen.bottom,
      `${what}: «${seen.label}», the last button, inside the list once scrolled`
    )
    .toBeLessThanOrEqual(seen.listBottom + 0.5);
  expect
    .soft(
      seen.bottom,
      `${what}: «${seen.label}», the last button, on the screen`
    )
    .toBeLessThanOrEqual(seen.screen + 0.5);
  expect
    .soft(seen.top, `${what}: «${seen.label}» not above the list`)
    .toBeGreaterThanOrEqual(seen.listTop - 0.5);
}

for (const [width, height] of [
  [390, 844],
  [360, 640]
]) {
  test(`${width} × ${height}: every kind of card inside the screen and the panel, through record and undo`, async ({
    page
  }) => {
    await page.setViewportSize({ width, height });
    const errors = countErrors(page);
    await signIn(page);
    const panel = await openBell(page);
    await expectFits(panel, 'every card');
    await expectLastButtonReachable(panel, 'every card');
    expect
      .soft(
        await amountsApart(panel),
        'every «€» of a notice on the line of its figure'
      )
      .toEqual([]);
    // the payment code («RF» and 24 digits) is whole: all of it shown, on one or two lines
    const rf = await panel
      .locator('[data-cy=inboxBillCard]')
      .filter({ hasText: 'RF009991240000000000000002' })
      .locator('dt', { hasText: 'Κωδικός RF' })
      .evaluate((dt) => {
        const dd = dt.nextElementSibling as HTMLElement;
        const range = document.createRange();
        range.selectNodeContents(dd);
        const rects = [...range.getClientRects()].filter((r) => r.width > 0);
        const box = dd.getBoundingClientRect();
        return {
          text: dd.textContent?.trim(),
          lines: new Set(rects.map((r) => Math.round(r.top))).size,
          cut:
            dd.scrollWidth > dd.clientWidth + 1 ||
            rects.some((r) => r.right > box.right + 0.5)
        };
      });
    expect
      .soft(rf.text, 'the payment code, all of it')
      .toBe('RF009991240000000000000002');
    expect.soft(rf.cut, 'the payment code: nothing of it cut').toBe(false);
    expect
      .soft(rf.lines, 'the payment code: on one or two lines')
      .toBeLessThanOrEqual(2);

    // the unmatched card with the longest expense chosen
    const shared = panel
      .locator('[data-cy=inboxBillCard]')
      .filter({ hasText: '999124009' });
    await shared.scrollIntoViewIfNeeded();
    await shared.locator('button[role=combobox]').nth(1).click();
    const listbox = page.locator('[role=listbox]').last();
    await listbox
      .locator('[role=option]')
      .filter({ hasText: F.longExpense })
      .click();
    await expect(shared.locator('button[role=combobox]').nth(1)).toContainText(
      F.longExpense
    );
    await expectFits(panel, 'the long expense chosen');

    // the occupied month: the choice
    const occupied = panel
      .locator('[data-cy=inboxBillCard]')
      .filter({ hasText: 'RF009991240000000000000004' });
    await occupied.locator('[data-cy=occupiedAdd]').check();
    await expectFits(panel, 'the month that holds a bill, «Προσθήκη» chosen');

    // record the bill on top, the tenants charged; ask for the undo; undo
    const card = panel
      .locator('[data-cy=inboxBillCard]')
      .filter({ hasText: 'RF009991240000000000000002' });
    await card.scrollIntoViewIfNeeded();
    await card.locator('button[role=switch]').click();
    await card.getByRole('button', { name: 'Καταχώρηση' }).click();
    const recorded = panel.locator('[data-cy=inboxConfirmedCard]');
    await expect(recorded).toHaveCount(1, { timeout: 60_000 });
    await expect(
      recorded.locator('[data-cy=inboxConfirmedUndo]')
    ).toBeVisible();
    await expectFits(panel, 'the recorded bill');
    await recorded.locator('[data-cy=inboxConfirmedUndo]').click();
    await expect(recorded.locator('[data-cy=inboxUndoAsk]')).toBeVisible();
    await expectFits(panel, 'the undo question');
    await recorded.locator('[data-cy=inboxUndoConfirm]').click();
    await expect(panel.locator('[data-cy=inboxUndone]')).toHaveCount(1, {
      timeout: 60_000
    });
    await expectFits(panel, 'the note of the undo');
    expect(errors).toEqual([]);
  });
}

test('a phone held sideways, 844 × 390: the panel ends above the screen’s bottom and its list scrolls to the last button', async ({
  page
}) => {
  await page.setViewportSize({ width: 844, height: 390 });
  const errors = countErrors(page);
  await signIn(page);
  const panel = await openBell(page);
  await expectFits(panel, 'sideways');
  await expectLastButtonReachable(panel, 'sideways');
  expect(errors).toEqual([]);
});

test('1280 × 800: the panel is 420 px wide, as it always was', async ({
  page
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const errors = countErrors(page);
  await signIn(page);
  const panel = await openBell(page);
  const m = await measure(panel);
  expect(m.panel.width).toBe(420);
  expect(m.outside.slice(0, 3)).toEqual([]);
  expect(errors).toEqual([]);
});

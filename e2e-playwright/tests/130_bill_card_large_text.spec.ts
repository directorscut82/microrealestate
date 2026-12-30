/**
 * A READ BILL'S CARD IS WHOLE AT LARGE TEXT (order CARD-ZOOM, the owner's choice of 30/12/2026).
 * A phone or a laptop with its text size set large (the root font size) squeezed what was read of a
 * bill beside its payment code: «Ποσό», its box and «€» cut or gone, labels and dates cut, the card
 * scrolling sideways. Now the code goes above the fields whenever they would not fit beside it, and a
 * list too narrow for a label and its value side by side puts each label above its value.
 *
 *   the upload window, 768 px, text 150 %, a read ΕΥΔΑΠ bill with its barcode  → nothing of the block cut
 *   the upload window, 390 px, text 150 %, a read ΔΕΗ bill with its QR         → nothing cut; «Ποσό», box, «€»
 *   the bell, 390 px, text 200 %, a read ΔΕΗ bill and a ΕΥΔΑΠ bill to type     → nothing cut; «€» whole
 *
 * Measured from the page: every text, box and picture of the block held against every box that clips
 * it sideways and against its card. The window's reading is the parse's answer for an invented bill
 * (the card's layout depends on the kind of the code, not on its picture: a one-pixel PNG), the bell's
 * items are stored as the bot stores them. Fixtures TB-130-…, synthetic, removed before and after;
 * the cleanup fails the run when anything of them is left.
 */
import { Locator, Page, expect, request, test } from '@playwright/test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import { monthRef, removeLedgerFixtures, signIn } from './lib/ledger';
import { mongoExec } from './lib/mongoExec';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const mongo = (js: string) => String(mongoExec(js) ?? '');
const CURRENT = monthRef(0);
const PREVIOUS = monthRef(-1);

const NAME = {
  building: 'TB-130-ΟΔΟΣ ΒΗΤΑ 30',
  power: 'TB-130-Ρεύμα',
  water: 'TB-130-Νερό'
};
const DEH_SUPPLY = '9 99913099-016';
const EYDAP_SUPPLY = '9991399-01';
const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-130-'));
const FILE = path.join(WORK, 'tb-130.png');
fs.writeFileSync(FILE, Buffer.from(PIXEL, 'base64'));

// one after the other (one building), each reported on its own: a failed test does not skip the next
test.describe.configure({ mode: 'default', timeout: 4 * 60_000 });

let seed: LeaseSeed;
let buildingId = '';
const expense = { power: '', water: '' };

const auth = () => ({
  Authorization: `Bearer ${seed.token}`,
  'Content-Type': 'application/json',
  organizationid: seed.realmId
});
const iso = (m: { year: number; month: number }, d: number) =>
  `${m.year}-${String(m.month).padStart(2, '0')}-${String(d).padStart(2, '0')}T00:00:00.000Z`;

/** The reading of an invented bill as the parse answers it, matched to this spec's building. */
function reading(kind: 'deh' | 'eydap') {
  const deh = kind === 'deh';
  return {
    filename: 'tb-130.png',
    success: true,
    parsed: {
      provider: kind,
      billingId: deh ? DEH_SUPPLY : EYDAP_SUPPLY,
      billingIdNormalized: (deh ? DEH_SUPPLY : EYDAP_SUPPLY).replace(/\D/g, ''),
      totalAmount: 1234.56,
      periodStart: iso(PREVIOUS, 4),
      periodEnd: iso(CURRENT, 3),
      issueDate: iso(CURRENT, 4),
      dueDate: iso(CURRENT, 25),
      ...(deh ? { rfCode: 'RF18999130991301' } : {}),
      paymentCode: deh
        ? '000001234567'
        : '20260009991399010001234562027012009991399',
      irisCodeBase64: PIXEL,
      paymentCodeKind: deh ? 'qr' : 'barcode',
      proposedTerm: CURRENT.term,
      textSource: deh ? 'pdf-text' : 'image-ocr'
    },
    match: {
      buildingId,
      buildingName: NAME.building,
      expenseId: deh ? expense.power : expense.water,
      expenseName: deh ? NAME.power : NAME.water
    }
  };
}

const removeItems = () =>
  mongo(
    `db.inboxitems.deleteMany({ realmId: '${seed.realmId}', sourceFileName: /^tb-130-/ })`
  );

async function removeAll() {
  removeItems();
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, { buildings: [NAME.building] });
  await api.dispose();
}

test.beforeAll(async () => {
  const api = await request.newContext();
  seed = await ensureSeedLease(api);
  await api.dispose();
  await removeAll();
  const ctx = await request.newContext();
  const b = await ctx.post(`${GATEWAY}/api/v2/buildings`, {
    headers: auth(),
    data: {
      name: NAME.building,
      atakPrefix: '999131',
      address: { street1: 'ΟΔΟΣ ΒΗΤΑ 30', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
    }
  });
  expect([200, 201], await b.text()).toContain(b.status());
  buildingId = (await b.json())._id;
  for (const [key, name, type, billingId] of [
    ['power', NAME.power, 'electricity_common', DEH_SUPPLY],
    ['water', NAME.water, 'water_common', EYDAP_SUPPLY]
  ] as const) {
    const e = await ctx.post(
      `${GATEWAY}/api/v2/buildings/${buildingId}/expenses`,
      {
        headers: auth(),
        data: {
          name,
          type,
          amount: 0,
          isVariable: true,
          allocationMethod: 'general_thousandths',
          isRecurring: true,
          startTerm: PREVIOUS.term,
          billingId
        }
      }
    );
    expect([200, 201], await e.text()).toContain(e.status());
    expense[key] = (
      (await e.json()).expenses as Array<{ _id: string; name: string }>
    ).find((x) => x.name === name)!._id;
  }
  await ctx.dispose();
});

test.afterAll(async () => {
  if (seed) {
    await removeAll();
    // loudly: a fixture left behind is a failed run
    const left = mongo(
      `print(db.inboxitems.countDocuments({ realmId: '${seed.realmId}', sourceFileName: /^tb-130-/ }) + db.buildings.countDocuments({ realmId: '${seed.realmId}', name: '${NAME.building}' }))`
    );
    expect(
      Number(left.trim().split('\n').pop()),
      'TB-130 fixtures left in the database'
    ).toBe(0);
  }
  fs.rmSync(WORK, { recursive: true, force: true });
});

/** The text size of a device set large: the root font size, then the layout settled (no animation running). */
async function textSize(page: Page, percent: number) {
  await page.evaluate((v) => {
    document.documentElement.style.fontSize = `${v}%`;
  }, percent);
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => a.playState !== 'running')
  );
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done))
      )
  );
}

/**
 * What of the card's block of what was read (the code and the list) is cut sideways by a box that
 * clips it, or lies outside its card: [] when it is whole. Each text is held by its own extent.
 */
function cutOf(card: Locator): Promise<string[]> {
  return card.evaluate((c) => {
    const dl =
      c.querySelector('dl.bill-read-list') ||
      [...c.querySelectorAll('dl')].pop()!;
    const block = dl.parentElement!.parentElement!;
    const cr = c.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const clip = (el: Element) => {
      let l = 0,
        r = vw;
      for (
        let a: Element | null = el;
        a && a !== document.body;
        a = a.parentElement
      ) {
        if (getComputedStyle(a).overflowX !== 'visible') {
          const ar = a.getBoundingClientRect();
          l = Math.max(l, ar.left + a.clientLeft);
          r = Math.min(r, ar.left + a.clientLeft + a.clientWidth);
        }
      }
      return [Math.max(l, cr.left), Math.min(r, cr.right)];
    };
    const cut: string[] = [];
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent!.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const rects = [...range.getClientRects()].filter((x) => x.width > 0);
      if (!rects.length) continue;
      const [l, r] = clip(n.parentElement!);
      if (
        Math.max(...rects.map((x) => x.right)) > r + 0.5 ||
        Math.min(...rects.map((x) => x.left)) < l - 0.5
      )
        cut.push(n.textContent!.trim());
    }
    for (const el of block.querySelectorAll('input, img')) {
      const b = el.getBoundingClientRect();
      const [l, r] = clip(el.parentElement!);
      if (b.right > r + 0.5 || b.left < l - 0.5)
        cut.push(`[${el.getAttribute('aria-label') || 'code'}]`);
      if (el instanceof HTMLInputElement && el.value) {
        const cs = getComputedStyle(el);
        const ctx = document.createElement('canvas').getContext('2d')!;
        ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
        const inner =
          el.clientWidth -
          parseFloat(cs.paddingLeft) -
          parseFloat(cs.paddingRight);
        if (ctx.measureText(el.value).width > inner + 0.5)
          cut.push(`«${el.value}» inside its box`);
      }
    }
    return cut;
  });
}

/** «Ποσό», its box and «€», each inside the card and not clipped. */
function amountWhole(
  card: Locator,
  box = true
): Promise<Record<string, boolean>> {
  return card.evaluate((c, withBox) => {
    const cr = c.getBoundingClientRect();
    const dt = [...c.querySelectorAll('dl.bill-read-list > dt, dl > dt')].find(
      (d) => d.textContent!.trim() === 'Ποσό'
    )!;
    const dd = dt.nextElementSibling!;
    const inside = (r: DOMRect) =>
      r.left >= cr.left - 0.5 && r.right <= cr.right + 0.5 && r.width > 0;
    const out: Record<string, boolean> = {
      label: inside(dt.getBoundingClientRect())
    };
    if (withBox) {
      out.box = inside(dd.querySelector('input')!.getBoundingClientRect());
      const euro = [...dd.querySelectorAll('span')].find(
        (s) => s.textContent === '€'
      )!;
      out.euro = inside(euro.getBoundingClientRect());
    } else {
      const range = document.createRange();
      range.selectNodeContents(dd);
      out.euro =
        /€/.test(dd.textContent || '') && inside(range.getBoundingClientRect());
    }
    return out;
  }, box);
}

/** «Εισαγωγή λογαριασμών» on this spec's building, the parse answered with `answer`: its card. */
async function windowCard(
  page: Page,
  answer: unknown,
  count = 1,
  locale = 'el'
): Promise<Locator> {
  await page.route('**/api/v2/bills/parse', (route) =>
    route.fulfill({ json: Array.isArray(answer) ? answer : [answer] })
  );
  await page.goto(
    `${locale}/${encodeURIComponent(seed.realmName)}/buildings/${buildingId}`
  );
  await page.locator('[data-cy=expensesTab]').click();
  await page.locator('[data-cy=importBill]').click();
  const dialog = page.locator('[role=dialog]');
  await dialog.locator('input[type=file]').setInputFiles([FILE]);
  await page.locator('[data-cy=parseBills]').click();
  const card = dialog.locator('[data-cy=billImportCard]');
  await expect(card).toHaveCount(count, { timeout: 30_000 });
  return card;
}

test('the window at 768 px, text 150 %: a read ΕΥΔΑΠ bill with its barcode, nothing of the block cut', async ({
  page
}) => {
  await page.setViewportSize({ width: 768, height: 900 });
  await signIn(page);
  const card = await windowCard(page, reading('eydap'));
  await expect(card.locator('img[alt]')).toHaveCount(1);
  await textSize(page, 150);
  await page.screenshot({ path: test.info().outputPath('window-768-150.png') });
  expect(await cutOf(card), 'cut or outside the card').toEqual([]);
  expect(await amountWhole(card)).toEqual({
    label: true,
    box: true,
    euro: true
  });
});

test('the window at 390 px, text 150 %: a read ΔΕΗ bill with its QR, «Ποσό», its box and «€» whole', async ({
  page
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  const card = await windowCard(page, reading('deh'));
  await expect(card.locator('input[aria-label="Ποσό"]')).toHaveValue('1234,56');
  await textSize(page, 150);
  await page.screenshot({ path: test.info().outputPath('window-390-150.png') });
  expect(await cutOf(card), 'cut or outside the card').toEqual([]);
  expect(await amountWhole(card)).toEqual({
    label: true,
    box: true,
    euro: true
  });
});

// R7, the window's width standing for the list's: a string of any length (an expense's name, another
// card's file name) must not make a card wider than its window. They guard the change against hiding
// what is visible (the reviewer's two cases); on the main branch they fail too, for there the long
// string holds the card wider than the window and its «€» (and, beside the unreadable file, its box)
// lie past the screen's edge (measured 30/12/2026).
const LONG =
  'ΑΛΦΑΒΗΤΑΓΑΜΜΑΔΕΛΤΑΕΨΙΛΟΝΖΗΤΑΗΤΑΘΗΤΑΙΩΤΑΚΑΠΠΑΛΑΜΔΑΜΙΝΙΞΙΟΜΙΚΡΟΝΠΙΡΟΣΙΓΜΑΤΑΥΥΨΙΛΟΝΦΙΧΙΨΙΩΜΕΓΑΑΛΦΑΒΗΤΑΓΑΜΜΑΔΕΛΤΑ';

/** The amount's box, its «€» and the end of the period: inside the screen and inside their card. */
function fieldsInView(card: Locator): Promise<Record<string, boolean>> {
  return card.evaluate((c) => {
    const cr = c.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const ok = (r: DOMRect) =>
      r.width > 0 &&
      r.left >= Math.max(0, cr.left) - 0.5 &&
      r.right <= Math.min(vw, cr.right) + 0.5;
    const dts = [...c.querySelectorAll('dl > dt')];
    const dd = (label: string) =>
      dts.find((d) => d.textContent!.trim() === label)!.nextElementSibling!;
    const amount = dd('Ποσό');
    const euro = [...amount.querySelectorAll('span')].find(
      (x) => x.textContent === '€'
    )!;
    const period = dd('Περίοδος');
    const range = document.createRange();
    range.selectNodeContents(period);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0);
    const end = rects.reduce((a, b) =>
      b.bottom > a.bottom || (b.bottom === a.bottom && b.right > a.right)
        ? b
        : a
    );
    return {
      box: ok(amount.querySelector('input')!.getBoundingClientRect()),
      euro: ok(euro.getBoundingClientRect()),
      periodEnd: ok(end)
    };
  });
}

test('the window at 640 px, text 200 %, an expense of a long unbroken name: the box, «€» and the period in view', async ({
  page
}) => {
  await page.setViewportSize({ width: 640, height: 900 });
  await signIn(page);
  const answer = reading('eydap');
  const card = await windowCard(page, {
    ...answer,
    match: { ...answer.match, expenseName: LONG }
  });
  await expect(card).toContainText(LONG);
  await textSize(page, 200);
  await page.screenshot({
    path: test.info().outputPath('window-640-200-long-expense.png')
  });
  expect(await fieldsInView(card)).toEqual({
    box: true,
    euro: true,
    periodEnd: true
  });
});

test('the window at 390 px, text 200 %, an unreadable file of a long name beside a ΔΕΗ bill: its box, «€» and period in view', async ({
  page
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  const failed = {
    filename: `tb_130_${LONG.slice(0, 58)}.pdf`,
    success: false,
    error: 'Δεν βρέθηκε πάροχος',
    partial: {}
  };
  const card = await windowCard(page, [failed, reading('deh')]);
  await expect(page.locator('[role=dialog]')).toContainText(failed.filename);
  await textSize(page, 200);
  await page.screenshot({
    path: test.info().outputPath('window-390-200-failed-beside.png')
  });
  expect(await fieldsInView(card)).toEqual({
    box: true,
    euro: true,
    periodEnd: true
  });
});

// R11: the reviewer's second look: at 320 px / 200 % a ΕΥΔΑΠ card to type fits its window, so its
// list is narrow; each typed box gives way and its «€» stays beside it, inside the card and the screen
// (on the main branch the card was wider than the window and the «€» were on the screen).
test('the window at 320 px, text 200 %, a ΕΥΔΑΠ bill to type: both «€» beside their boxes, inside the card and the screen', async ({
  page
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await signIn(page);
  const r = reading('eydap');
  const parsed: Record<string, unknown> = { ...r.parsed };
  delete parsed.totalAmount;
  const card = await windowCard(page, {
    filename: 'tb-130-typed.png',
    success: false,
    error: 'Ο λογαριασμός ΕΥΔΑΠ διαβάστηκε μερικώς (λείπει: totalAmount)',
    amountToType: true,
    partial: { missingFields: ['totalAmount'] },
    parsed: { ...parsed, textSource: 'image-ocr', warnings: [] },
    match: r.match
  });
  await card.locator('[data-cy=typedAmount]').fill('1.234,56');
  await card.locator('[data-cy=typedPriorBalance]').fill('234,56');
  await textSize(page, 200);
  await page.screenshot({
    path: test.info().outputPath('window-320-200-typed-eydap.png')
  });
  const euros = await card.evaluate((c) => {
    const cr = c.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    return [...c.querySelectorAll('[data-typed-group] > span')]
      .filter((x) => x.textContent === '€')
      .map((x) => {
        const r = x.getBoundingClientRect();
        return (
          r.width > 0 &&
          r.left >= Math.max(0, cr.left) - 0.5 &&
          r.right <= Math.min(vw, cr.right) + 0.5
        );
      });
  });
  expect(euros).toEqual([true, true]);
  expect(await cutOf(card), 'cut or outside the card').toEqual([]);
});

// R16, the room for what is typed: an amount box less its two paddings is never less than before
// (5.25rem). At 320 px and 384 px with text at 200 % each entry below is at least as whole in the box
// as in a box of the size it had before (7rem, padding 0.875rem) beside it, judged by the screen (the
// ink of the box's own picture: a text measure called a clipped digit whole); the «€» stays inside
// the card. True to the eye (R17): the box of before is drawn at the box's own left (so at the same
// fraction of a pixel) and scrolled as the box is, and 1px of ink is the edge's anti-aliasing (a digit
// cut by the box loses more). R21: the DIGITS only: both boxes are drawn without their border
// (transparent), and each is judged by what the screen shows of it, both clipped to the window alike
// (a box whose border sits on the screen's edge, as on the main branch at 320 px, is not a lost digit).
const ENTRIES = [
  '999.999,99',
  '0123456,78',
  '1.000.000,00',
  '99999999,99',
  '999999,99 €'
];
async function inkOf(page: Page, png: Buffer) {
  return page.evaluate(async (data) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext('2d')!;
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let left = Infinity,
      right = -1;
    for (let x = 0; x < c.width; x++)
      for (
        let y = Math.floor(c.height * 0.25);
        y < Math.ceil(c.height * 0.75);
        y++
      ) {
        const i = (y * c.width + x) * 4;
        if (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2] < 150) {
          left = Math.min(left, x);
          right = Math.max(right, x);
        }
      }
    return right - left;
  }, png.toString('base64'));
}
/** What the screen shows of a box: its picture clipped to the window (a box partly off the screen shows its part on it). */
async function onScreen(page: Page, box: Locator) {
  await box.scrollIntoViewIfNeeded();
  const r = await box.evaluate((el) => {
    const b = el.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    return {
      x: Math.max(0, b.left),
      y: b.top,
      width: Math.min(vw, b.right) - Math.max(0, b.left),
      height: b.height
    };
  });
  return page.screenshot({ clip: r, animations: 'disabled', caret: 'hide' });
}
/** The entry's ink in the box, and in a box of the size it had before (7rem, padding 0.875rem). */
async function inkAgainstBefore(page: Page, box: Locator) {
  const border = await box.evaluate((el) => {
    const was = el.style.borderColor;
    el.style.borderColor = 'transparent';
    return was;
  });
  const now = await inkOf(page, await onScreen(page, box));
  await box.evaluate((el, was) => {
    el.style.borderColor = was;
  }, border);
  await box.evaluate((el) => {
    const at = el.getBoundingClientRect();
    const ref = el.cloneNode(true) as HTMLInputElement;
    ref.value = (el as HTMLInputElement).value;
    ref.id = 'tb-130-ref';
    ref.removeAttribute('data-cy');
    ref.style.cssText =
      `position:fixed;left:${at.left}px;top:${at.top - Math.floor(at.top)}px;` +
      'width:7rem;max-width:none;min-width:0;z-index:2147483647;padding-left:0.875rem;padding-right:0.875rem;' +
      'border-color:transparent';
    document.body.appendChild(ref);
    // as the box shows it: an entry longer than its room is scrolled to its end after typing
    ref.scrollLeft =
      el.scrollLeft > 0 && el.scrollLeft >= el.scrollWidth - el.clientWidth - 1
        ? ref.scrollWidth
        : el.scrollLeft;
  });
  const ref = page.locator('#tb-130-ref');
  const before = await inkOf(page, await onScreen(page, ref));
  await ref.evaluate((el) => el.remove());
  return { now, before };
}

test('the room for what is typed: at 320 and 384 px / 200 % five entries at least as whole as in the box of before, the «€» on the card', async ({
  page
}) => {
  await signIn(page);
  for (const w of [320, 384]) {
    await page.setViewportSize({ width: w, height: 844 });
    const r = reading('eydap');
    const parsed: Record<string, unknown> = { ...r.parsed };
    delete parsed.totalAmount;
    const card = await windowCard(page, {
      filename: 'tb-130-typed.png',
      success: false,
      error: 'Ο λογαριασμός ΕΥΔΑΠ διαβάστηκε μερικώς (λείπει: totalAmount)',
      amountToType: true,
      partial: { missingFields: ['totalAmount'] },
      parsed: { ...parsed, textSource: 'image-ocr', warnings: [] },
      match: r.match
    });
    await textSize(page, 200);
    const box = card.locator('[data-cy=typedAmount]');
    await card.locator('[data-cy=typedPriorBalance]').fill('0,00');
    for (const value of ENTRIES) {
      await box.fill(value);
      await page.keyboard.press('Tab');
      await page.evaluate(() =>
        (document.activeElement as HTMLElement | null)?.blur()
      );
      const ink = await inkAgainstBefore(page, box);
      expect(
        ink.now,
        `${w} px, «${value}»: the ink of its digits (${ink.now} px) against the box of before (${ink.before} px)`
      ).toBeGreaterThanOrEqual(ink.before - 1);
    }
    const euro = await card.evaluate((c) => {
      const cr = c.getBoundingClientRect();
      const x = [...c.querySelectorAll('[data-typed-group] > span')]
        .find((e) => e.textContent === '€')!
        .getBoundingClientRect();
      return (
        x.left >= Math.max(0, cr.left) - 0.5 &&
        x.right <=
          Math.min(document.documentElement.clientWidth, cr.right) + 0.5
      );
    });
    expect([w, 'the «€» inside the card', euro]).toEqual([
      w,
      'the «€» inside the card',
      true
    ]);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '';
    });
  }
});

/** The bell's two cards of this spec: a read ΔΕΗ bill and a ΕΥΔΑΠ bill to type (invented). */
function seedBell() {
  const deh = reading('deh').parsed as Record<string, unknown>;
  const eydap = reading('eydap').parsed as Record<string, unknown>;
  const item = (
    p: Record<string, unknown>,
    file: string,
    typed: boolean,
    match: Record<string, string>
  ) => {
    const { irisCodeBase64, paymentCodeKind, totalAmount, ...rest } = p;
    const parsed = typed
      ? { ...rest, missingFields: ['totalAmount'] }
      : { ...rest, totalAmount };
    const dates = ['periodStart', 'periodEnd', 'issueDate', 'dueDate']
      .map((k) => `parsed.${k} = ISODate(parsed.${k});`)
      .join(' ');
    return `var parsed = ${JSON.stringify(parsed)}; ${dates}
      db.inboxitems.insertOne({ realmId: '${seed.realmId}', kind: 'bill', source: 'telegram', status: 'pending',
        parsed: parsed, irisCodeBase64: '${irisCodeBase64}', paymentCodeKind: '${paymentCodeKind}',
        suggestedMatch: ${JSON.stringify(match)},
        ${typed ? "readReason: 'partial', parseError: 'Δεν βρέθηκε ποσό πληρωμής'," : ''}
        createdDate: new Date(), sourceFileName: '${file}' })`;
  };
  removeItems();
  mongo(item(deh, 'tb-130-deh.pdf', false, reading('deh').match));
  mongo(
    item(
      { ...eydap, textSource: 'image-ocr' },
      'tb-130-eydap.png',
      true,
      reading('eydap').match
    )
  );
}

test('the bell at 390 px, text 200 %: a read ΔΕΗ bill and a ΕΥΔΑΠ bill to type, nothing of their blocks cut', async ({
  page
}) => {
  seedBell();
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await page.goto(
    `el/${encodeURIComponent(seed.realmName)}/buildings/${buildingId}`
  );
  await page
    .getByRole('button', { name: /ειδοποιήσεις/i })
    .first()
    .click();
  const read = page.locator('[data-cy=inboxBillCard]', { hasText: DEH_SUPPLY });
  const typed = page.locator('[data-cy=inboxBillCard]', {
    hasText: EYDAP_SUPPLY
  });
  await expect(read).toHaveCount(1);
  await expect(typed).toHaveCount(1);
  await typed.locator('[data-cy=typedAmount]').fill('1.234,56');
  await typed.locator('[data-cy=typedPriorBalance]').fill('234,56');
  await textSize(page, 200);
  await read.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('bell-390-200.png') });
  expect(await cutOf(read), 'the read ΔΕΗ card: cut or outside').toEqual([]);
  expect(await amountWhole(read, false)).toEqual({ label: true, euro: true });
  expect(await cutOf(typed), 'the ΕΥΔΑΠ card to type: cut or outside').toEqual(
    []
  );
  expect(await amountWhole(typed)).toEqual({
    label: true,
    box: true,
    euro: true
  });
});

// R21 B: no rule of the CARD-ZOOM block depends on its place in the sheet. In this browser, on the
// cards of this spec, every declaration of the block that applies to an element is the one its
// computed style shows: the element is given the declaration inline (above everything) and its
// computed value must not change. (A rule under @container applies where its container's width in
// rem holds; within the block the later of two rules for one element and property is the one that
// applies.) Also returned: every pair of a utility the element carries that sets the
// same property, with both selectors (the table of the notes).
function blockWins(page: Page) {
  return page.evaluate(() => {
    const sheetRules = [...document.styleSheets].flatMap((ss) => {
      try {
        return [...ss.cssRules];
      } catch {
        return [];
      }
    });
    const block = sheetRules.find(
      (r) =>
        r instanceof CSSSupportsRule && /container-type/.test(r.conditionText)
    ) as CSSSupportsRule | undefined;
    if (!block)
      return {
        losing: ['no CARD-ZOOM block in the sheet'],
        pairs: [] as string[]
      };
    const style: CSSStyleRule[] = [];
    const under = new Map<CSSStyleRule, [string, number]>();
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const holds = (rule: CSSStyleRule, el: Element) => {
      const c = under.get(rule);
      if (!c) return true;
      for (let a = el.parentElement; a; a = a.parentElement)
        if (getComputedStyle(a).containerName.split(' ').includes(c[0])) {
          const cs = getComputedStyle(a);
          const w =
            a.getBoundingClientRect().width -
            parseFloat(cs.paddingLeft) -
            parseFloat(cs.paddingRight) -
            parseFloat(cs.borderLeftWidth) -
            parseFloat(cs.borderRightWidth);
          return w / rem < c[1];
        }
      return false;
    };
    const walk = (list: CSSRuleList, into: CSSStyleRule[]) => {
      for (const r of list) {
        if (r instanceof CSSStyleRule) into.push(r);
        else if (r instanceof CSSMediaRule) {
          if (matchMedia(r.conditionText).matches) walk(r.cssRules, into);
        } else if (r instanceof CSSSupportsRule) {
          if (CSS.supports(r.conditionText)) walk(r.cssRules, into);
        } else if (r instanceof CSSContainerRule) {
          // (width < Nrem) of a named container: held per element, below
          const q = /\(width < ([\d.]+)rem\)/.exec(r.containerQuery);
          const inner: CSSStyleRule[] = [];
          walk(r.cssRules, inner);
          for (const x of inner)
            under.set(x, [r.containerName, q ? Number(q[1]) : NaN]);
          into.push(...inner);
        }
      }
    };
    walk(block.cssRules, style);
    const others: CSSStyleRule[] = [];
    for (const r of sheetRules)
      if (r !== block) walk([r] as unknown as CSSRuleList, others);
    const last = new Map<string, [Element, string, string, string]>();
    const ids = new Map<Element, number>();
    for (const rule of style)
      for (const el of document.querySelectorAll(rule.selectorText)) {
        if (!holds(rule, el)) continue;
        if (!ids.has(el)) ids.set(el, ids.size);
        for (let i = 0; i < rule.style.length; i++) {
          const prop = rule.style[i];
          if (prop.startsWith('--')) continue;
          last.set(`${ids.get(el)} ${prop}`, [
            el,
            prop,
            rule.style.getPropertyValue(prop),
            rule.selectorText
          ]);
        }
      }
    const losing: string[] = [];
    const pairs = new Set<string>();
    for (const [el, prop, value, selector] of last.values()) {
      const h = el as HTMLElement;
      const shown = getComputedStyle(h).getPropertyValue(prop);
      const was = [
        h.style.getPropertyValue(prop),
        h.style.getPropertyPriority(prop)
      ];
      h.style.setProperty(prop, value, 'important');
      const meant = getComputedStyle(h).getPropertyValue(prop);
      h.style.removeProperty(prop);
      if (was[0]) h.style.setProperty(prop, was[0], was[1]);
      const own = (e: Element) =>
        [...e.classList].filter((c) => c.startsWith('bill-')).join('.');
      const name = own(h)
        ? `${h.tagName.toLowerCase()}.${own(h)}`
        : `${h.parentElement!.tagName.toLowerCase()}.${own(h.parentElement!)} > ${h.tagName.toLowerCase()}`;
      if (shown !== meant)
        losing.push(
          `${name} ${prop}: shows ${shown}, the block's ${selector} says ${meant}`
        );
      for (const o of others)
        if (
          o.style.getPropertyValue(prop) &&
          o.selectorText.startsWith('.') &&
          h.matches(o.selectorText)
        )
          pairs.add(
            `${name} | ${prop} | ${o.selectorText} | ${selector} | ${shown === meant ? 'the block' : 'the utility'}`
          );
    }
    return { losing, pairs: [...pairs] };
  });
}

const CARDS = '[data-cy=billImportCard], div.border.rounded-md.p-4';
const LONG_BUILDING =
  'TB-130-ΔΟΚΙΜΗ ΚΤΙΡΙΟΥ ΜΕ ΠΟΛΥ ΜΑΚΡΥ ΟΝΟΜΑ ΓΙΑ ΤΗ ΔΟΚΙΜΗ ΤΟΥ ΚΛΕΙΣΤΟΥ ΚΟΥΤΙΟΥ ΑΛΦΑ ΒΗΤΑ ΓΑΜΑ';
/** The window with an unmatched ΔΕΗ card and an unreadable one, this spec's building listed under a long invented name. */
async function unmatchedCards(page: Page, locale = 'el') {
  await page.route(
    (u) => new URL(u).pathname.endsWith('/api/v2/buildings'),
    async (route) => {
      const res = await route.fetch();
      const list = (await res.json()) as Array<{ _id: string; name: string }>;
      await route.fulfill({
        json: list.map((b) =>
          b._id === buildingId ? { ...b, name: LONG_BUILDING } : b
        )
      });
    }
  );
  const r = reading('deh');
  await windowCard(
    page,
    [
      {
        ...r,
        filename: 'tb-130-unmatched.pdf',
        match: null,
        sharedMeterMatch: null,
        unitMatch: null
      },
      {
        success: false,
        filename: 'tb-130-failed.pdf',
        error: 'Δοκιμή',
        partial: {}
      }
    ],
    1,
    locale
  );
  // (the unreadable file's card is no billImportCard: its own red box)
  const cards = page.locator(`[role=dialog] :is(${CARDS})`);
  await expect(cards).toHaveCount(2);
  for (const i of [0, 1]) {
    await cards.nth(i).getByRole('combobox').first().click();
    await page
      .getByRole('option', { name: LONG_BUILDING, exact: true })
      .click();
  }
  return cards;
}

// R21 A (R5): a building of a long name chosen by hand: its closed box shows the whole name, as «Έξοδο»
test('the closed building boxes at 390 / 100, 390 / 200 and 320 / 200: a long name shown whole, the card inside its window', async ({
  page
}) => {
  await signIn(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const cards = await unmatchedCards(page);
  for (const [w, size] of [
    [390, 100],
    [390, 200],
    [320, 200]
  ]) {
    await page.setViewportSize({ width: w, height: 844 });
    await textSize(page, size);
    for (const i of [0, 1]) {
      const card = cards.nth(i);
      const trigger = card.getByRole('combobox').first();
      await trigger.scrollIntoViewIfNeeded();
      const seen = await trigger.evaluate((b, sel) => {
        const span = b.querySelector('span')!;
        const range = document.createRange();
        range.selectNodeContents(span);
        const text = range.getBoundingClientRect();
        const sr = span.getBoundingClientRect();
        const c = b.closest(sel)!.getBoundingClientRect();
        const vw = document.documentElement.clientWidth;
        return {
          name: span.textContent,
          whole:
            text.height <= sr.height + 1 &&
            span.scrollHeight <= span.clientHeight + 1,
          inCard: text.left >= c.left - 0.5 && text.right <= c.right + 0.5,
          cardInWindow: c.left >= -0.5 && c.right <= vw + 0.5,
          // the name never sets the card's width: the same with a name of one letter
          widthOfName: (() => {
            const spans = [
              ...document.querySelectorAll(
                '[role=dialog] button.bill-select-wrap > span, [role=dialog] button[role=combobox] > span'
              )
            ];
            const texts = spans.map((x) => x.textContent);
            spans.forEach((x) => (x.textContent = 'Χ'));
            const w1 = b.closest(sel)!.getBoundingClientRect().width;
            spans.forEach((x, k) => (x.textContent = texts[k]));
            return Math.abs(w1 - c.width) < 0.5
              ? 'none'
              : `${c.width} against ${w1}`;
          })()
        };
      }, CARDS);
      await page.screenshot({
        path: test
          .info()
          .outputPath(
            `closed-box-${i ? 'failed' : 'unmatched'}-${w}-${size}.png`
          )
      });
      expect([w, size, i, seen]).toEqual([
        w,
        size,
        i,
        {
          name: LONG_BUILDING,
          whole: true,
          inCard: true,
          cardInWindow: true,
          widthOfName: 'none'
        }
      ]);
    }
  }
});

// R21 B, in the browser: on this spec's cards (the window's read, typed, unmatched and unreadable
// cards; the bell's read and typed ones) at three cells, nothing of the block loses
test('every declaration of the CARD-ZOOM block that applies is the one the element shows', async ({
  page
}) => {
  await signIn(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await unmatchedCards(page);
  const pairs = new Set<string>();
  const losing: string[] = [];
  for (const [w, size] of [
    [390, 200],
    [768, 150],
    [1280, 100]
  ]) {
    await page.setViewportSize({ width: w, height: 900 });
    await textSize(page, size);
    const r = await blockWins(page);
    r.pairs.forEach((x) => pairs.add(x));
    losing.push(...r.losing.map((x) => `${w}/${size} ${x}`));
  }
  const r = reading('eydap');
  const parsed: Record<string, unknown> = { ...r.parsed };
  delete parsed.totalAmount;
  await windowCard(
    page,
    [
      reading('deh'),
      { ...reading('eydap'), filename: 'tb-130-eydap.png' },
      {
        filename: 'tb-130-typed.png',
        success: false,
        error: 'Ο λογαριασμός ΕΥΔΑΠ διαβάστηκε μερικώς (λείπει: totalAmount)',
        amountToType: true,
        partial: { missingFields: ['totalAmount'] },
        parsed: { ...parsed, textSource: 'image-ocr', warnings: [] },
        match: r.match
      }
    ],
    3
  );
  for (const [w, size] of [
    [320, 200],
    [768, 150],
    [1280, 100]
  ]) {
    await page.setViewportSize({ width: w, height: 900 });
    await textSize(page, size);
    const b = await blockWins(page);
    b.pairs.forEach((x) => pairs.add(x));
    losing.push(...b.losing.map((x) => `${w}/${size} ${x}`));
  }
  // the bell's read and typed cards
  seedBell();
  await page.goto(
    `el/${encodeURIComponent(seed.realmName)}/buildings/${buildingId}`
  );
  await page
    .getByRole('button', { name: /ειδοποιήσεις/i })
    .first()
    .click();
  await expect(
    page.locator('[data-cy=inboxBillCard]', { hasText: EYDAP_SUPPLY })
  ).toHaveCount(1);
  for (const [w, size] of [
    [390, 200],
    [1280, 100]
  ]) {
    await page.setViewportSize({ width: w, height: 900 });
    await textSize(page, size);
    const b = await blockWins(page);
    b.pairs.forEach((x) => pairs.add(x));
    losing.push(...b.losing.map((x) => `bell ${w}/${size} ${x}`));
  }
  removeItems();
  console.log(`R21 pairs:\n${[...pairs].sort().join('\n')}`);
  expect(losing).toEqual([]);
});

// R24: «Δημιουργία νέας δαπάνης» wraps only in a window narrower than the narrowest at the default text
// size (19.875rem, the window on a 320px screen at 100 %): at 320 px / 100 % in French it is the one
// line it was; at 390 px / 200 % it wraps and its card fits its window
async function createButton(page: Page, locale: string) {
  await unmatchedCards(page, locale);
  // (by its label: on the main branch it has no class of this change)
  const button = page.locator('[role=dialog] button', {
    hasText: 'Créer une nouvelle dépense'
  });
  await expect(button).toHaveCount(1);
  return button;
}
const buttonShape = (button: Locator) =>
  button.evaluate((b) => {
    // the label's lines: the tops of its text's own boxes (not the icon's)
    const lines = new Set<number>();
    const walker = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const r of range.getClientRects())
        if (r.width > 1) lines.add(Math.round(r.top));
    }
    const card = b
      .closest('div.border.rounded-md.p-4')!
      .getBoundingClientRect();
    return {
      lines: lines.size,
      height: Math.round(b.getBoundingClientRect().height * 10) / 10,
      cardInWindow:
        card.left >= -0.5 &&
        card.right <= document.documentElement.clientWidth + 0.5
    };
  });
test('the unreadable card at 320 px / 100 % in French: «Créer une nouvelle dépense» on one line, 32 px high, as before', async ({
  page
}) => {
  await signIn(page);
  await page.setViewportSize({ width: 320, height: 844 });
  const button = await createButton(page, 'fr-FR');
  await button.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: test.info().outputPath('create-fr-320-100.png')
  });
  expect(await buttonShape(button)).toEqual({
    lines: 1,
    height: 32,
    cardInWindow: true
  });
});
test('the unreadable card at 390 px / 200 % in French: «Créer une nouvelle dépense» wraps and its card fits its window', async ({
  page
}) => {
  await signIn(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const button = await createButton(page, 'fr-FR');
  await textSize(page, 200);
  await button.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: test.info().outputPath('create-fr-390-200.png')
  });
  const shape = await buttonShape(button);
  expect({ wraps: shape.lines > 1, cardInWindow: shape.cardInWindow }).toEqual({
    wraps: true,
    cardInWindow: true
  });
});

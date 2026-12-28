/**
 * ON A PHONE THE MONTH'S LEGEND, THE SETTINGS' BUTTONS AND A TENANT'S SIX BUTTONS FIT THE
 * SCREEN (order PHONE-23).
 *
 * Three places did not fit a phone:
 *   · «Επισκόπηση»: the legend under the month's half-pie kept «Οφειλές: …» and «Εισπράξεις: …»
 *     on one row that could not wrap; with five-figure amounts the second item ran past the
 *     card and the page grew wider than the screen (459 px on a 390 px phone). Now the row
 *     wraps: the second item goes under the first, inside the card;
 *   · settings/access («Νέος συνεργάτης», «Νέα εφαρμογή») and settings/contracts («Νέο
 *     συμβόλαιο»): 16 px labels ran out of their buttons and into each other; now the strip's
 *     11 px labels, inside their buttons;
 *   · a tenant's page: its six buttons' labels piled onto each other; now they wrap onto
 *     rows on a screen at least 34rem tall (on a shorter one: one row that scrolls sideways), in
 *     a bar that sticks to the bottom and never covers the page's end.
 * Measured in the browser, in Greek, at 360 × 640 and 390 × 844:
 *   · the dashboard, its month's figures replaced IN THE BROWSER by invented five-figure
 *     amounts (10.745,00 € owed, 10.745,00 € received): the document exactly as wide as the
 *     screen; both legend items' boxes inside the card's box;
 *   · a tenant's page (a TEST organisation tenant with a running lease and a property: the
 *     page shows all six buttons): each button inside the screen, no two buttons' boxes
 *     overlapping, each label's text (its lines as laid out) inside its button; scrolled to
 *     the end, the bar's top at or below the bottom of the page's last content;
 *   · settings/access and settings/contracts: each label's text inside its button.
 * And on a short screen, 390 × 420 (as when a keyboard resizes the page): the document as wide
 * as the screen (the one row of buttons scrolls inside itself); with the form unlocked
 * («Επεξεργασία» → «Συνέχεια», nothing saved), the control Tab moves to from «Σημειώσεις»
 * («Προσθήκη επαφής») lies, with its focus ring (2 px, 2 px off the box), wholly above the
 * bar; with the browser's text size at 150 % (Chromium's own default font size, which media
 * queries follow), the tab «Μίσθωση» is what lies at its centre on arrival and a click
 * selects it.
 * A page error or a console error fails the test (spec 67's exceptions apart).
 *
 * WRITES NOTHING: it signs in and looks; the dashboard's figures are rewritten in the browser's
 * copy of the answer only. It relies on the TEST organisation being past its first connection
 * and holding a tenant with a running lease, as the shared E2E fixtures leave it.
 */
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './lib/ledger';

const ORG = process.env.TEST_ORG_NAME || 'CYPRESS-TEST-DO-NOT-USE';
const enc = encodeURIComponent;

// spec 67's rule: React's hydration errors of a first load, the refresh-then-retry 401 and a
// favicon are not counted; any other page error or console error is
function countErrors(page: Page): string[] {
  const errors: string[] = [];
  const hydration = (t: string) =>
    /Minified React error #(418|423|425)/.test(t);
  page.on('pageerror', (e) => {
    if (!hydration(e.message)) errors.push(`pageerror: ${e.message}`);
  });
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (
      t.includes('Failed to load resource') &&
      (t.includes('401') || t.includes('favicon'))
    )
      return;
    if (hydration(t)) return;
    errors.push(`console.error: ${t}`);
  });
  return errors;
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
interface Button {
  text: string;
  button: Box;
  ink: Box;
}

// the buttons of the bar a page gives Page (a ShortcutButton's label is its only span)
function measureButtons(
  page: Page
): Promise<{ screen: number; buttons: Button[] }> {
  return page.evaluate(() => {
    const box = (r: DOMRect) => ({
      left: r.left,
      right: r.right,
      top: r.top,
      bottom: r.bottom
    });
    const first = document.querySelector(
      'button:has(> span.line-clamp-2)'
    ) as HTMLElement;
    const row = first.parentElement as HTMLElement;
    return {
      screen: document.documentElement.clientWidth,
      buttons: [...row.querySelectorAll(':scope > button')].map((b) => {
        const span = b.querySelector('span') as HTMLElement;
        const range = document.createRange();
        range.selectNodeContents(span);
        const rects = [...range.getClientRects()].filter((r) => r.width > 0);
        return {
          text: span.textContent || '',
          button: box(b.getBoundingClientRect()),
          ink: {
            left: Math.min(...rects.map((r) => r.left)),
            right: Math.max(...rects.map((r) => r.right)),
            top: Math.min(...rects.map((r) => r.top)),
            bottom: Math.max(...rects.map((r) => r.bottom))
          }
        };
      })
    };
  });
}

function expectLabelsInside(buttons: Button[]): void {
  for (const b of buttons) {
    expect(
      b.ink.left,
      `«${b.text}»: its text's left edge inside its button (${JSON.stringify(b)})`
    ).toBeGreaterThanOrEqual(b.button.left - 0.5);
    expect(
      b.ink.right,
      `«${b.text}»: its text's right edge inside its button (${JSON.stringify(b)})`
    ).toBeLessThanOrEqual(b.button.right + 0.5);
    expect(
      b.ink.top,
      `«${b.text}»: its text's top inside its button`
    ).toBeGreaterThanOrEqual(b.button.top - 0.5);
    expect(
      b.ink.bottom,
      `«${b.text}»: its text's bottom inside its button`
    ).toBeLessThanOrEqual(b.button.bottom + 0.5);
  }
}

async function open(page: Page, urlPath: string, ready: string): Promise<void> {
  await page.goto(`el/${enc(ORG)}/${urlPath}`);
  await page
    .locator(ready)
    .first()
    .waitFor({ state: 'visible', timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
}

// The month's figures of the dashboard's answer, replaced in the browser by invented ones.
async function inventFigures(
  page: Page,
  owed: number,
  paid: number
): Promise<void> {
  const figures = {
    baseRent: owed,
    charges: 0,
    buildingCharges: 0,
    buildingChargesByType: {},
    paid,
    notPaid: owed - paid,
    tenants: [{ paidByBucket: { rent: paid } }]
  };
  await page.route('**/api/v2/dashboard**', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    const now = new Date();
    const month = `${String(now.getMonth() + 1).padStart(2, '0')}${now.getFullYear()}`;
    json.revenues = (json.revenues || []).map((r: { month: string }) => ({
      ...r,
      ...figures
    }));
    if (!json.revenues.some((r: { month: string }) => r.month === month))
      json.revenues.push({ month, ...figures });
    await route.fulfill({ response, json });
  });
}

// A TEST organisation tenant whose page shows all six buttons, read from the tenants list's
// own answer (a running lease and a property): the fixture E2E-LeasedTenant first.
async function tenantWithSixButtons(page: Page): Promise<string> {
  type Listed = {
    _id: string;
    name: string;
    beginDate?: string;
    endDate?: string;
    terminationDate?: string;
    terminated?: boolean;
    stepperMode?: boolean;
    properties?: unknown[];
  };
  // the list's answer, read as it arrives; its body was once gone when read (28/12: «No
  // resource with given identifier»): then the page is opened once more
  let tenants: Listed[] | null = null;
  for (let attempt = 0; attempt < 3 && !tenants; attempt++) {
    const answer = page.waitForResponse(
      (r) =>
        r.request().method() === 'GET' &&
        /\/api\/v2\/tenants(\?|$)/.test(
          new URL(r.url()).pathname + new URL(r.url()).search
        )
    );
    await page.goto(`el/${enc(ORG)}/tenants`);
    tenants = (await (await answer).json().catch(() => null)) as
      | Listed[]
      | null;
  }
  expect(tenants, 'the tenants list read').toBeTruthy();
  const six = tenants!.filter(
    (t) =>
      t.beginDate &&
      t.endDate &&
      !t.terminationDate &&
      !t.terminated &&
      !t.stepperMode &&
      (t.properties?.length || 0) > 0
  );
  const chosen = six.find((t) => t.name === 'E2E-LeasedTenant') || six[0];
  expect(
    chosen,
    'a TEST organisation tenant with a running lease and a property'
  ).toBeTruthy();
  return chosen._id;
}

for (const [width, height] of [
  [360, 640],
  [390, 844]
]) {
  test(`at ${width} × ${height} the dashboard is as wide as the screen with five-figure amounts, both legend items inside the card`, async ({
    page
  }) => {
    const errors = countErrors(page);
    await page.setViewportSize({ width, height });
    await inventFigures(page, 10745, 10745);
    await signIn(page);
    await open(page, 'dashboard', '[data-cy=shortcutSettleRent]');
    await page.getByText('Οφειλές:', { exact: false }).first().waitFor();
    const m = await page.evaluate(() => {
      const label = [...document.querySelectorAll('span')].find((s) =>
        (s.textContent || '').trim().startsWith('Οφειλές:')
      ) as HTMLElement;
      let row = label as HTMLElement | null;
      while (
        row &&
        !(
          row.children.length === 2 && /Εισπράξεις:/.test(row.textContent || '')
        )
      )
        row = row.parentElement;
      const card = (row as HTMLElement).closest(
        '.rounded-lg.border'
      ) as HTMLElement;
      const c = card.getBoundingClientRect();
      return {
        doc: document.documentElement.scrollWidth,
        screen: document.documentElement.clientWidth,
        card: { left: c.left, right: c.right },
        items: [...(row as HTMLElement).children].map((it) => {
          const r = it.getBoundingClientRect();
          return {
            text: (it.textContent || '').replace(/\s+/g, ' ').trim(),
            left: r.left,
            right: r.right
          };
        })
      };
    });
    expect(m.items.map((i) => i.text)).toEqual([
      'Οφειλές: 10.745,00 €',
      'Εισπράξεις: 10.745,00 €'
    ]);
    expect(m.doc, 'the document as wide as the screen').toBe(m.screen);
    for (const it of m.items) {
      expect(
        it.left,
        `«${it.text}» starts inside the card`
      ).toBeGreaterThanOrEqual(m.card.left);
      expect(
        it.right,
        `«${it.text}» ends inside the card (card ${m.card.left}…${m.card.right})`
      ).toBeLessThanOrEqual(m.card.right);
    }
    expect(errors).toEqual([]);
  });

  test(`at ${width} × ${height} a tenant's six buttons are on the screen, none over another, each label inside its button, the page's end uncovered`, async ({
    page
  }) => {
    const errors = countErrors(page);
    await page.setViewportSize({ width, height });
    await signIn(page);
    const id = await tenantWithSixButtons(page);
    await open(page, `tenants/${id}`, '[data-cy=removeResourceButton]');
    const { screen, buttons } = await measureButtons(page);
    expect(buttons, 'six buttons').toHaveLength(6);
    for (const b of buttons) {
      expect(
        b.button.left,
        `«${b.text}»: its button's left edge on the screen`
      ).toBeGreaterThanOrEqual(-0.5);
      expect(
        b.button.right,
        `«${b.text}»: its button's right edge on the screen (${screen})`
      ).toBeLessThanOrEqual(screen + 0.5);
    }
    for (let i = 0; i < buttons.length; i++) {
      for (let j = i + 1; j < buttons.length; j++) {
        const a = buttons[i].button;
        const b = buttons[j].button;
        const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        expect(
          Math.min(overlapX, overlapY),
          `«${buttons[i].text}» and «${buttons[j].text}» do not overlap`
        ).toBeLessThanOrEqual(0.5);
      }
    }
    expectLabelsInside(buttons);
    // scrolled to the end: nothing of the page is under the bar
    await page.evaluate(() =>
      window.scrollTo(0, document.documentElement.scrollHeight)
    );
    await expect
      .poll(() =>
        page.evaluate(() => Math.round(window.scrollY + window.innerHeight))
      )
      .toBe(await page.evaluate(() => document.documentElement.scrollHeight));
    const end = await page.evaluate(() => {
      const bar = (
        document.querySelector('button:has(> span.line-clamp-2)') as HTMLElement
      ).parentElement!.parentElement as HTMLElement;
      const wrapper = bar.parentElement as HTMLElement;
      let last = 0;
      for (const e of wrapper.querySelectorAll('*')) {
        if (bar.contains(e)) continue;
        const r = e.getBoundingClientRect();
        if (
          r.width > 0 &&
          r.height > 0 &&
          getComputedStyle(e).visibility !== 'hidden'
        )
          last = Math.max(last, r.bottom);
      }
      return { barTop: bar.getBoundingClientRect().top, lastBottom: last };
    });
    expect(
      end.lastBottom,
      'the page’s last content ends above the bar'
    ).toBeLessThanOrEqual(end.barTop + 0.5);
    expect(errors).toEqual([]);
  });

  test(`at ${width} × ${height} the labels of settings/access and settings/contracts stay inside their buttons`, async ({
    page
  }) => {
    const errors = countErrors(page);
    await page.setViewportSize({ width, height });
    await signIn(page);
    for (const [urlPath, words] of [
      ['settings/access', ['Νέος συνεργάτης', 'Νέα εφαρμογή']],
      ['settings/contracts', ['Νέο συμβόλαιο']]
    ] as const) {
      await open(page, urlPath, 'button:has(> span.line-clamp-2)');
      const { buttons } = await measureButtons(page);
      expect(
        buttons.map((b) => b.text),
        urlPath
      ).toEqual(words);
      expectLabelsInside(buttons);
    }
    expect(errors).toEqual([]);
  });
}

// the bar of a tenant's page (the parent of its row of buttons)
const barTop = (page: Page) =>
  page.evaluate(
    () =>
      (
        document.querySelector('button:has(> span.line-clamp-2)')!
          .parentElement!.parentElement as HTMLElement
      ).getBoundingClientRect().top
  );

test('at 390 × 420 a control focused by Tab near the end of the tenant form lies wholly above the bar', async ({
  page
}) => {
  const errors = countErrors(page);
  await page.setViewportSize({ width: 390, height: 420 });
  await signIn(page);
  const id = await tenantWithSixButtons(page);
  await open(page, `tenants/${id}`, '[data-cy=removeResourceButton]');
  // the one row of buttons scrolls inside itself: the page stays as wide as the screen
  const widths = await page.evaluate(() => [
    document.documentElement.scrollWidth,
    document.documentElement.clientWidth
  ]);
  expect(widths[0], 'the document as wide as the screen').toBe(widths[1]);
  // unlock the form as the landlord does; nothing is saved
  await page.getByRole('button', { name: 'Επεξεργασία' }).click();
  await page.getByRole('button', { name: 'Συνέχεια' }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  const notes = page.locator('[name="contacts.0.notes"]');
  await expect(notes).toBeEditable();
  await notes.focus();
  await page.keyboard.press('Tab');
  await expect
    .poll(() =>
      page.evaluate(() => document.activeElement?.textContent?.trim())
    )
    .toBe('Προσθήκη επαφής');
  const focused = await page.evaluate(() => {
    const r = (document.activeElement as HTMLElement).getBoundingClientRect();
    return { top: r.top, bottom: r.bottom };
  });
  const top = await barTop(page);
  // its ring: 2 px, 2 px outside the box
  expect(
    focused.top - 4,
    'the focused control below the top of the screen'
  ).toBeGreaterThanOrEqual(0);
  expect(
    focused.bottom + 4,
    `the focused control and its ring above the bar (bar's top ${top})`
  ).toBeLessThanOrEqual(top + 0.5);
  expect(errors).toEqual([]);
});

// the box of the element that has the keyboard's focus, the screen, and the two bars around the page
const focusedBox = (page: Page) =>
  page.evaluate(() => {
    const a = document.activeElement as HTMLElement;
    const r = a.getBoundingClientRect();
    const row = document.querySelector('button:has(> span.line-clamp-2)')!
      .parentElement as HTMLElement;
    return {
      name: (
        a.getAttribute('name') ||
        a.textContent?.trim() ||
        a.tagName
      ).slice(0, 30),
      inRow: row.contains(a),
      left: r.left,
      right: r.right,
      top: r.top,
      bottom: r.bottom,
      vw: document.documentElement.clientWidth,
      vh: window.innerHeight,
      header: document
        .querySelector('div.sticky.top-0')!
        .getBoundingClientRect().bottom,
      bar: (row.parentElement as HTMLElement).getBoundingClientRect().top
    };
  });

test('at 390 × 420 Tab across the six buttons of the one row brings each, the last one too, wholly inside the screen', async ({
  page
}) => {
  const errors = countErrors(page);
  await page.setViewportSize({ width: 390, height: 420 });
  await signIn(page);
  const id = await tenantWithSixButtons(page);
  await open(page, `tenants/${id}`, '[data-cy=removeResourceButton]');
  const buttons = page.locator('[data-cy=removeResourceButton]').locator('..');
  // the keyboard is in use (no pointer since the page opened): the first button, then Tab
  await page.keyboard.press('Shift');
  await buttons.locator(':scope > button').first().focus();
  const seen: string[] = [];
  for (let i = 0; i < 6; i++) {
    if (i > 0) await page.keyboard.press('Tab');
    const f = await focusedBox(page);
    expect(f.inRow, `Tab ${i}: the focus on a button of the row`).toBe(true);
    seen.push(f.name);
    // the ring is drawn inside the button (PHONE_BUTTON): the box is the ring's outer edge
    expect(
      [f.left >= -0.5, f.right <= f.vw + 0.5],
      `«${f.name}» wholly inside the screen (its box ${Math.round(f.left)}..${Math.round(f.right)}, the screen 0..${f.vw})`
    ).toEqual([true, true]);
  }
  expect(seen[5]).toMatch(/^Πρόγραμμα/);
  expect(errors).toEqual([]);
});

// the second case: the text enlarged by a stylesheet on the page's root (as a user stylesheet or
// an accessibility extension does), which the media queries do not follow but the grid does
for (const [width, height, root] of [
  [390, 420, 0],
  [320, 568, 150]
] as const) {
  test(`at ${width} × ${height}${root ? ` with the root's text at ${root} %` : ''} Tab down the tenant form and Shift+Tab back up to its first field leave every focused control below the top bar and above the bottom bar`, async ({
    page
  }) => {
    const errors = countErrors(page);
    await page.setViewportSize({ width, height });
    await signIn(page);
    const id = await tenantWithSixButtons(page);
    await open(page, `tenants/${id}`, '[data-cy=removeResourceButton]');
    if (root)
      await page.addStyleTag({ content: `html { font-size: ${root}% }` });
    // unlock the form as the landlord does; nothing is saved
    await page.getByRole('button', { name: 'Επεξεργασία' }).click();
    await page.getByRole('button', { name: 'Συνέχεια' }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    const first = page.locator('[name=firstName]');
    await expect(first).toBeEditable();
    await first.focus();
    const bad: string[] = [];
    // a form control's ring: 2 px, 2 px outside its box
    const check = (f: Awaited<ReturnType<typeof focusedBox>>, how: string) => {
      if (f.top - 4 < f.header - 0.5 || f.bottom + 4 > f.bar + 0.5)
        bad.push(
          `${how} «${f.name}» ${Math.round(f.top)}..${Math.round(f.bottom)} (top bar ..${Math.round(f.header)}, bar ${Math.round(f.bar)}..)`
        );
    };
    let n = 0;
    for (; n < 30; n++) {
      const f = await focusedBox(page);
      check(f, 'Tab');
      if (f.name === 'Αποθήκευση') break;
      await page.keyboard.press('Tab');
    }
    expect(n, 'Tab reached «Αποθήκευση»').toBeLessThan(30);
    for (let i = 0; i < 30; i++) {
      await page.keyboard.press('Shift+Tab');
      const f = await focusedBox(page);
      check(f, 'Shift+Tab');
      if (f.name === 'firstName') break;
    }
    expect(
      (await focusedBox(page)).name,
      'Shift+Tab reached the first field'
    ).toBe('firstName');
    expect(bad, 'a focused control under a bar').toEqual([]);
    expect(errors).toEqual([]);
  });
}

test('at 390 × 420 with the text at 150 % the tab «Μίσθωση» can be pressed on arrival', async ({
  page
}) => {
  const errors = countErrors(page);
  await page.setViewportSize({ width: 390, height: 420 });
  // the browser's own text size, as a reader's setting (media queries follow it)
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Page.setFontSizes', {
    fontSizes: { standard: 24, fixed: 20 }
  });
  await signIn(page);
  const id = await tenantWithSixButtons(page);
  await open(page, `tenants/${id}`, '[data-cy=removeResourceButton]');
  const tab = page.getByRole('tab', { name: 'Μίσθωση' });
  await tab.waitFor();
  const hit = await tab.evaluate((t) => {
    // beyond the screen's side it is first brought in along the tab row (a swipe);
    // «nearest» leaves the page where it is when the tab is in sight vertically
    t.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const r = t.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const at = document.elementFromPoint(x, y);
    return {
      y,
      scrolled: window.scrollY,
      inside: !!at && t.contains(at),
      bar:
        (at?.closest('button:has(> span.line-clamp-2)') && 'the bar') ||
        at?.tagName ||
        'nothing'
    };
  });
  expect(hit.scrolled, 'on arrival: the page not scrolled').toBe(0);
  expect(
    hit.inside,
    `what lies at the tab's centre (y ${hit.y}): ${hit.bar}`
  ).toBe(true);
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  expect(errors).toEqual([]);
});

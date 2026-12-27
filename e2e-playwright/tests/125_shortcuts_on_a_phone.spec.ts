/**
 * THE FIVE SHORTCUTS ON A PHONE CARRY THE COMPUTER'S WORDS, WHOLE (order BAR390).
 *
 * At the bottom of «Επισκόπηση» a phone showed five short words in five equal cells:
 * «Πληρωμή», «Τερματισμός», «Προσθήκη», «Προσθήκη», «Δημιουργία», at 16 px (the 11 px label
 * size was dropped by the cut-down cn()), and a single long word cannot wrap: at 390 and below
 * they ran into each other, and two buttons read the same word. Now a phone carries the
 * computer's labels («Πληρωμή ενοικίου», «Τερματισμός μίσθωσης», «Προσθήκη ακινήτου», «Νέος
 * ενοικιαστής», «Δημιουργία συμβολαίου») at 11 px, on the lines they need, no word broken;
 * when the columns need more room than the screen, the strip scrolls sideways inside itself.
 * Measured in the browser:
 *   · Greek at 390 × 844, 360 × 640 and 320 × 568: each label's text (its lines as laid out)
 *     inside its button's box; no two labels' texts overlapping; each label the Greek string,
 *     whole (no «…», nothing hidden by its box: scrollWidth ≤ clientWidth, scrollHeight ≤
 *     clientHeight), no word broken across lines, on at most two lines; five different texts;
 *     every button on the screen;
 *   · Greek at 360 × 640 with the text size at 125 % (the root's font size, as a phone's
 *     text-size setting enlarges what is sized in rem; not the page zoom): the strip's box on
 *     the screen, the fifth button fully on the screen once the strip is scrolled to its end,
 *     every label whole, unbroken and inside its button;
 *   · German and Brazilian Portuguese at 360 × 640 (the locale in the address, /de-DE/ and
 *     /pt-BR/, as the app's language switch does): each label the language's string from its
 *     locale file, whole and inside its button, on as many lines as it needs, the strip on the
 *     screen;
 *   · Greek at 390 × 844, the keyboard's focus on the first and on the last button: the ring's
 *     four sides painted (a one-pixel band through each side differs with and without the
 *     focus) and inside what the strip shows (the strip is a scroll container: it cuts what is
 *     painted outside it);
 *   · 1280 × 800: the same five Greek labels, whole, inside their buttons, laid out as they
 *     always were on a computer (two of them on two lines).
 * A page error or a console error fails the test (spec 67's exceptions apart).
 *
 * WRITES NOTHING: it signs in and looks. It relies on the TEST organisation being past its
 * first connection (at least one contract, one property and one tenant: the dashboard shows
 * the strip only then), as the shared E2E fixtures leave it.
 */
import fs from 'fs';
import path from 'path';
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './lib/ledger';

const ORG = process.env.TEST_ORG_NAME || 'CYPRESS-TEST-DO-NOT-USE';
const KEYS = [
  'Pay a rent',
  'Terminate a lease',
  'Add a property',
  'Add a tenant',
  'Create a contract'
];
const IDS = [
  'shortcutSettleRent',
  'shortcutTerminateLease',
  'shortcutAddProperty',
  'shortcutAddTenant',
  'shortcutCreateContract'
];
const wordsOf = (locale: string): string[] => {
  const file = path.join(
    __dirname,
    '../../webapps/landlord/locales',
    locale,
    'common.json'
  );
  const strings = JSON.parse(fs.readFileSync(file, 'utf8'));
  return KEYS.map((k) => strings[k]);
};
const WORDS = wordsOf('el');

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
interface Label {
  id: string;
  text: string;
  lines: number;
  clipped: boolean;
  broken: string[];
  button: Box;
  ink: Box;
}
interface Strip {
  screen: number;
  left: number;
  right: number;
  labels: Label[];
}

async function openStrip(page: Page, locale = 'el'): Promise<void> {
  await signIn(page);
  await page.goto(`${locale}/${encodeURIComponent(ORG)}/dashboard`);
  await expect
    .poll(() => new URL(page.url()).pathname, {
      message: `the dashboard in ${locale}`
    })
    .toContain(`/${locale}/`);
  await page
    .locator('[data-cy=shortcutCreateContract]')
    .waitFor({ state: 'visible', timeout: 60_000 })
    .catch(() => {
      throw new Error(
        'no shortcut strip: the TEST organisation is at its first connection (it needs a contract, a property and a tenant)'
      );
    });
  await page.evaluate(() => document.fonts.ready);
}

// two frames: the layout after the root's font size changed
const settle = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((r) =>
        requestAnimationFrame(() => requestAnimationFrame(() => r(null)))
      )
  );

function measure(page: Page): Promise<Strip> {
  return page.evaluate((ids) => {
    const box = (r: DOMRect) => ({
      left: r.left,
      right: r.right,
      top: r.top,
      bottom: r.bottom
    });
    const first = document.querySelector(`[data-cy=${ids[0]}]`) as HTMLElement;
    const strip = first.parentElement as HTMLElement;
    return {
      screen: document.documentElement.clientWidth,
      left: strip.getBoundingClientRect().left,
      right: strip.getBoundingClientRect().right,
      labels: ids.map((id) => {
        const b = document.querySelector(`[data-cy=${id}]`) as HTMLElement;
        const span = b.querySelector('span') as HTMLElement;
        const range = document.createRange();
        range.selectNodeContents(span);
        const rects = [...range.getClientRects()].filter((r) => r.width > 0);
        return {
          id,
          text: span.textContent || '',
          lines: new Set(rects.map((r) => Math.round(r.top))).size,
          clipped:
            span.scrollWidth > span.clientWidth ||
            span.scrollHeight > span.clientHeight + 1,
          // a word laid out on two lines is a word broken in the middle
          broken: (() => {
            const node = span.firstChild as Text;
            const out: string[] = [];
            const re = /\S+/g;
            let m: RegExpExecArray | null;
            while ((m = re.exec(node.data))) {
              const r = document.createRange();
              r.setStart(node, m.index);
              r.setEnd(node, m.index + m[0].length);
              const tops = new Set(
                [...r.getClientRects()]
                  .filter((x) => x.width > 0)
                  .map((x) => Math.round(x.top))
              );
              if (tops.size > 1) out.push(m[0]);
            }
            return out;
          })(),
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
  }, IDS);
}

function expectWholeAndInside(
  strip: Strip,
  words: string[],
  maxLines = Infinity
): void {
  const { labels } = strip;
  expect(
    labels.map((l) => l.text),
    'the computer’s five labels, whole'
  ).toEqual(words);
  expect(new Set(labels.map((l) => l.text)).size, 'five different texts').toBe(
    5
  );
  for (const l of labels) {
    expect(l.text, `${l.id}: no «…»`).not.toContain('…');
    expect(l.clipped, `${l.id}: nothing hidden by the label's box`).toBe(false);
    expect(l.broken, `${l.id}: no word broken`).toEqual([]);
    expect(l.lines, `${l.id}: at most ${maxLines} lines`).toBeLessThanOrEqual(
      maxLines
    );
    const inside =
      l.ink.left >= l.button.left - 0.5 &&
      l.ink.right <= l.button.right + 0.5 &&
      l.ink.top >= l.button.top - 0.5 &&
      l.ink.bottom <= l.button.bottom + 0.5;
    expect(
      inside,
      `${l.id}: «${l.text}» inside its button (${JSON.stringify(l)})`
    ).toBe(true);
  }
}

function expectNoneOverAnother(labels: Label[]): void {
  for (let i = 0; i < labels.length; i++) {
    for (let j = i + 1; j < labels.length; j++) {
      const a = labels[i].ink;
      const b = labels[j].ink;
      const apart =
        a.right <= b.left + 0.5 ||
        b.right <= a.left + 0.5 ||
        a.bottom <= b.top ||
        b.bottom <= a.top;
      expect(
        apart,
        `«${labels[i].text}» and «${labels[j].text}» do not overlap`
      ).toBe(true);
    }
  }
}

function expectStripOnTheScreen(strip: Strip): void {
  expect(
    strip.left >= -0.5 && strip.right <= strip.screen + 0.5,
    `the strip’s box on the screen (${strip.left}…${strip.right}, screen ${strip.screen})`
  ).toBe(true);
}

function expectOnTheScreen(strip: Strip, ids = IDS): void {
  expectStripOnTheScreen(strip);
  for (const l of strip.labels.filter((x) => ids.includes(x.id))) {
    expect(
      l.button.left >= -0.5 && l.button.right <= strip.screen + 0.5,
      `${l.id}: its button on the screen (${JSON.stringify(l.button)}, screen ${strip.screen})`
    ).toBe(true);
  }
}

for (const [width, height] of [
  [390, 844],
  [360, 640],
  [320, 568]
]) {
  test(`at ${width} × ${height} the five labels are the computer's, whole, each inside its button, none over another`, async ({
    page
  }) => {
    const errors = countErrors(page);
    await page.setViewportSize({ width, height });
    await openStrip(page);
    const strip = await measure(page);
    expectWholeAndInside(strip, WORDS, 2);
    expectNoneOverAnother(strip.labels);
    expectOnTheScreen(strip);
    expect(errors).toEqual([]);
  });
}

test('at 360 × 640 with the text size at 125 % the strip stays on the screen, scrolls to its fifth button, every label whole', async ({
  page
}) => {
  const errors = countErrors(page);
  await page.setViewportSize({ width: 360, height: 640 });
  await openStrip(page);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '125%';
  });
  await settle(page);
  const strip = await measure(page);
  expectStripOnTheScreen(strip);
  expectWholeAndInside(strip, WORDS);
  expectNoneOverAnother(strip.labels);
  // a swipe along the strip to its end: the fifth button comes fully on the screen
  await page.evaluate((id) => {
    const s = document.querySelector(`[data-cy=${id}]`)!.parentElement!;
    s.scrollLeft = s.scrollWidth;
  }, IDS[0]);
  await settle(page);
  expectOnTheScreen(await measure(page), [IDS[4]]);
  expect(errors).toEqual([]);
});

// The keyboard's focus on one button of the strip: where its ring is, and whether each of its
// four sides is painted (a band of one pixel through the side, with and without the focus,
// must differ) and lies inside what the strip shows (a scroll container cuts what is outside).
async function ringSides(page: Page, id: string) {
  const button = page.locator(`[data-cy=${id}]`);
  await button.focus();
  const geo = await button.evaluate((b) => {
    const r = b.getBoundingClientRect();
    const strip = b.parentElement as HTMLElement;
    const s = strip.getBoundingClientRect();
    const cs = getComputedStyle(b);
    const inset = cs.boxShadow.includes('inset');
    const border = parseFloat(cs.borderTopWidth);
    // the middle of the ring: 2 px wide, inside the border when inset, else 2 px off the box
    const at = inset ? border + 1 : -3;
    return {
      focusVisible: b.matches(':focus-visible'),
      inset,
      at,
      box: { left: r.left, right: r.right, top: r.top, bottom: r.bottom },
      shown: {
        left: s.left + strip.clientLeft,
        right: s.left + strip.clientLeft + strip.clientWidth,
        top: s.top + strip.clientTop,
        bottom: s.top + strip.clientTop + strip.clientHeight
      }
    };
  });
  const { box: b, at } = geo;
  const bands = {
    top: {
      x: b.left + 8,
      y: b.top + at,
      width: b.right - b.left - 16,
      height: 1
    },
    bottom: {
      x: b.left + 8,
      y: b.bottom - at - 1,
      width: b.right - b.left - 16,
      height: 1
    },
    left: {
      x: b.left + at,
      y: b.top + 8,
      width: 1,
      height: b.bottom - b.top - 16
    },
    right: {
      x: b.right - at - 1,
      y: b.top + 8,
      width: 1,
      height: b.bottom - b.top - 16
    }
  };
  const focused: Record<string, Buffer> = {};
  for (const [side, clip] of Object.entries(bands))
    focused[side] = await page.screenshot({ clip });
  await button.evaluate((el) => (el as HTMLElement).blur());
  const sides: Record<string, { painted: boolean; shown: boolean }> = {};
  for (const [side, clip] of Object.entries(bands)) {
    const plain = await page.screenshot({ clip });
    sides[side] = {
      painted: !plain.equals(focused[side]),
      shown:
        clip.x >= geo.shown.left - 0.5 &&
        clip.x + clip.width <= geo.shown.right + 0.5 &&
        clip.y >= geo.shown.top - 0.5 &&
        clip.y + clip.height <= geo.shown.bottom + 0.5
    };
  }
  return { ...geo, sides };
}

test('at 390 × 844 the keyboard’s focus on the first and on the last button shows the whole ring, four sides', async ({
  page
}) => {
  const errors = countErrors(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await openStrip(page);
  for (const id of [IDS[0], IDS[4]]) {
    const ring = await ringSides(page, id);
    expect(ring.focusVisible, `${id}: the keyboard's focus is shown`).toBe(
      true
    );
    for (const [side, v] of Object.entries(ring.sides)) {
      expect(
        v,
        `${id}: the ring's ${side} side painted and inside what the strip shows (${JSON.stringify(ring)})`
      ).toEqual({ painted: true, shown: true });
    }
  }
  expect(errors).toEqual([]);
});

for (const locale of ['de-DE', 'pt-BR']) {
  test(`in ${locale} at 360 × 640 every label is whole, inside its button, the strip on the screen`, async ({
    page
  }) => {
    const errors = countErrors(page);
    await page.setViewportSize({ width: 360, height: 640 });
    await openStrip(page, locale);
    const strip = await measure(page);
    expectOnTheScreen(strip);
    expectWholeAndInside(strip, wordsOf(locale));
    expectNoneOverAnother(strip.labels);
    expect(errors).toEqual([]);
  });
}

test('at 1280 × 800 the same five labels, whole, inside their buttons', async ({
  page
}) => {
  const errors = countErrors(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await openStrip(page);
  expectWholeAndInside(await measure(page), WORDS);
  expect(errors).toEqual([]);
});

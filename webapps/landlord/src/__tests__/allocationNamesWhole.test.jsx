/**
 * @jest-environment jsdom
 */
// PHONE-ALLOC: the payment window's «Προσαρμοσμένη κατανομή» shows each line's name whole — below
// 640 px on a row of its own above «οφειλόμενα» and the field, from 640 px up wrapping in its
// column — and nothing else of it changes. References: the main branch's AllocationBlock.js
// frozen at 16a1e36c (fixtures/AllocationBlock.16a1e36c.js) for the fields, the text, the order
// and what a typed amount sends; for «never cut», the classes read through the rules Tailwind
// writes for them (`cutAt` below: which white-space / overflow / columns apply at a width), not
// through the change's own strings. The layout itself is measured in the browser by spec 138.
// Synthetic data only.
import { fireEvent, render } from '@testing-library/react';
import AllocationBlock from '../components/payment/AllocationBlock';
import AllocationBlockMain from './fixtures/AllocationBlock.16a1e36c';
import React from 'react';

jest.mock('../hooks/useFormatNumber', () => ({
  __esModule: true,
  default: () => (value) => `${Number(value).toFixed(2).replace('.', ',')} €`
}));

const el = require('../../locales/el/common.json');
const t = (key, values = {}) =>
  (el[key] ?? key).replace(/\{\{(\w+)\}\}/g, (m, name) => values[name] ?? m);
const B = 'ΟΔΟΣ ΑΛΦΑ 12 ΚΑΙ ΓΑΜΑ 3';
const LINES = [
  {
    category: 'rent',
    lineKey: 'preTax:0',
    description: 'ΔΟΚΙΜΗ Δ1',
    amount: 300
  },
  {
    category: 'buildingCharge',
    lineKey: 'building:0',
    description: 'Ρεύμα κοινόχρηστων χώρων και κλιμακοστασίου',
    type: 'electricity_common',
    buildingName: B,
    amount: 24
  },
  {
    category: 'buildingCharge',
    lineKey: 'building:1',
    description: 'Νερό κοινόχρηστων χώρων και κήπου',
    type: 'water_common',
    buildingName: B,
    amount: 31
  },
  {
    category: 'buildingCharge',
    lineKey: 'building:2',
    description: 'Καθαριότητα κλιμακοστασίου εβδομαδιαία',
    type: 'cleaning',
    buildingName: B,
    amount: 15
  },
  {
    category: 'buildingCharge',
    lineKey: 'building:p1:e2:1101',
    description: 'Νερό κοινόχρηστων χώρων και κήπου',
    type: 'water_common',
    buildingName: B,
    amount: 18,
    forTerm: 2026110100
  },
  {
    category: 'repair',
    lineKey: 'building:4',
    description: 'Επισκευή θυροτηλεφώνου εισόδου',
    type: 'repair',
    buildingName: B,
    amount: 40
  }
];
const draw = (
  Component,
  onCustomAmountChange = () => {},
  custom = { 'building:1': '31' }
) =>
  render(
    <Component
      index={0}
      fieldKey="p0"
      amount={400}
      owedLines={LINES}
      state={{ mode: 'custom', custom }}
      onModeChange={() => {}}
      onSpecificCategoryChange={() => {}}
      onCustomAmountChange={onCustomAmountChange}
      t={t}
      lang="el"
    />
  );
const rows = (container) =>
  Array.from(container.querySelectorAll('[data-cy^="allocCustom-0-"]')).map(
    (i) => i.parentElement
  );

// What Tailwind's classes do at a width, for the few that cut or wrap a name: `truncate` (one line,
// hidden overflow), `whitespace-normal`, `overflow-visible`, `col-span-2`, `grid-cols-N`, each
// plain, behind `sm:` (640 px and wider) or `max-sm:` (narrower), and for descendants
// `[&_.<class>]:…` (an element below that carries <class>). Later variants win over plain ones.
function stylesAt(node, width, ancestors) {
  const style = { nowrap: false, hidden: false, colSpan: 1, cols: null };
  const applies = (variant) =>
    !variant || (variant === 'sm' ? width >= 640 : width < 640);
  const apply = (u) => {
    if (u === 'truncate') Object.assign(style, { nowrap: true, hidden: true });
    if (u === 'whitespace-nowrap') style.nowrap = true;
    if (u === 'whitespace-normal') style.nowrap = false;
    if (u === 'overflow-hidden') style.hidden = true;
    if (u === 'overflow-visible') style.hidden = false;
    if (u === 'col-span-2') style.colSpan = 2;
    if (u === 'col-span-1') style.colSpan = 1;
    const g = u.match(/^grid-cols-(\d)$/);
    if (g) style.cols = Number(g[1]);
  };
  const own = (n) =>
    String(n.getAttribute?.('class') || '')
      .split(/\s+/)
      .filter(Boolean);
  const parse = (c) => {
    const m = c.match(/^(?:(sm|max-sm):)?(?:\[&_\.([\w-]+)\]:)?(.+)$/);
    return { variant: m[1] || '', below: m[2] || null, utility: m[3] };
  };
  // plain utilities first, then the ones behind a variant (as Tailwind orders its CSS)
  const mine = own(node)
    .map(parse)
    .filter((p) => !p.below);
  const fromAbove = ancestors.flatMap((a) =>
    own(a)
      .map(parse)
      .filter((p) => p.below && own(node).includes(p.below))
  );
  for (const p of [
    ...mine.filter((p) => !p.variant),
    ...mine.filter((p) => p.variant),
    ...fromAbove
  ])
    if (applies(p.variant)) apply(p.utility);
  return style;
}
// is any part of a name's box cut at a width (one line AND hidden overflow)?
function cutAt(box, width) {
  const walk = (n, ancestors) => {
    const s = stylesAt(n, width, ancestors);
    if (s.nowrap && s.hidden) return true;
    return Array.from(n.children).some((c) => walk(c, [...ancestors, n]));
  };
  return walk(box, []);
}

describe('the names whole', () => {
  it('below 640 px each name has a row of its own (the row two columns, the name across both) and nothing of it is cut', () => {
    const { container } = draw(AllocationBlock);
    for (const row of rows(container)) {
      const box = row.querySelector('[title]');
      for (const width of [360, 390, 430]) {
        expect(stylesAt(row, width, []).cols).toBe(2);
        expect(stylesAt(box, width, []).colSpan).toBe(2);
        expect(cutAt(box, width)).toBe(false);
      }
    }
  });
  it('from 640 px up the row keeps its three columns and the name wraps in its column: nothing cut', () => {
    const { container } = draw(AllocationBlock);
    for (const row of rows(container)) {
      const box = row.querySelector('[title]');
      for (const width of [768, 1280]) {
        expect(stylesAt(row, width, []).cols).toBe(3);
        expect(stylesAt(box, width, []).colSpan).toBe(1);
        expect(cutAt(box, width)).toBe(false);
      }
    }
  });
  it('the main branch cut them (the reference reads it so: every name at 390, the plain ones at 1280)', () => {
    const { container } = draw(AllocationBlockMain);
    const boxes = rows(container).map((r) => r.querySelector('[title]'));
    expect(boxes.every((b) => cutAt(b, 390))).toBe(true);
    expect(boxes.filter((b) => cutAt(b, 1280))).toHaveLength(6);
  });
});

describe('nothing else changes', () => {
  const fields = (container) =>
    Array.from(container.querySelectorAll('input')).map((i) => [
      i.getAttribute('data-cy'),
      i.getAttribute('type'),
      i.getAttribute('step'),
      i.getAttribute('min'),
      i.getAttribute('placeholder'),
      i.value,
      i.getAttribute('name')
    ]);
  const words = (container) =>
    container.textContent.replace(/[\s\u00a0]+/g, '');
  it('the fields (data-cy, placeholder, value), their order and every word of the block as on the main branch; a line’s box is a text box', () => {
    const mine = draw(AllocationBlock).container;
    const main = draw(AllocationBlockMain).container;
    // NUMBERBOX-2: a line's box is a text box now (the reference's is a number box, step 0.01,
    // min 0); every other attribute and the order as on the main branch
    const asText = (f) =>
      /^allocCustom/.test(f[0] || '')
        ? [f[0], 'text', null, null, ...f.slice(4)]
        : f;
    expect(fields(mine)).toEqual(fields(main).map(asText));
    expect(
      fields(mine).filter(([cy]) => /^allocCustom/.test(cy || ''))
    ).toHaveLength(6);
    expect(words(mine)).toBe(words(main));
    // each name's full label in its title, as before
    expect(rows(mine).map((r) => r.querySelector('[title]').title)).toEqual(
      rows(main).map((r) => r.querySelector('[title]').title)
    );
  });
  it('a typed amount reaches the window with its line key as on the main branch and its text as typed', () => {
    const calls = { mine: [], main: [] };
    const mine = draw(AllocationBlock, (...a) => calls.mine.push(a)).container;
    const main = draw(AllocationBlockMain, (...a) =>
      calls.main.push(a)
    ).container;
    const typed = ['300', '24', '30,5', '15', '18', '12.40'];
    for (const [c] of [[mine], [main]])
      Array.from(c.querySelectorAll('[data-cy^="allocCustom-0-"]')).forEach(
        (input, i) => fireEvent.change(input, { target: { value: typed[i] } })
      );
    // NUMBERBOX-2: the text typed reaches the window as typed («30,5» too: the reference's number
    // box gave it as nothing); the line keys as on the main branch
    expect(calls.mine).toEqual(LINES.map((l, i) => [l.lineKey, typed[i]]));
    expect(calls.mine.map(([key]) => key)).toEqual(
      calls.main.map(([key]) => key)
    );
    expect(calls.mine.map(([key]) => key)).toEqual(LINES.map((l) => l.lineKey));
  });
});

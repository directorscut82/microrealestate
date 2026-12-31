// L1B-OWNEXP (order 6-pre) — the payment window's side of «a refund comes off its own expense's
// line first» (the server's: services/api/src/__tests__/refundOffItsOwnExpense.test.js; the two
// in step through fixtures/creditLine.cases.json). A negative building line is taken first off
// the month's positive expense lines of the SAME unit and the SAME expense, in stored order among
// them; what is left of it, as before. References: literals; the rule written out here
// (`byTheRule`, whole cents); the main branch's paymentAllocation.js frozen at b0480bc7
// (fixtures/paymentAllocation.b0480bc7.js). Synthetic data only.
import * as MAIN from './fixtures/paymentAllocation.b0480bc7';
import {
  buildingLineKey,
  computeOwedLines,
  listsWholeBill,
  owedLinesOf
} from '../utils/paymentAllocation';

const NOV = 2026110100;
const KIND = {
  power: 'electricity_common',
  water: 'water_common',
  lift: 'elevator'
};
const line = (amount, expenseId = 'power', more = {}) => ({
  description: `ΔΟΚΙΜΗ ${expenseId}`,
  amount,
  buildingName: 'ΟΔΟΣ ΑΛΦΑ 1',
  type: KIND[expenseId] || 'electricity_common',
  propertyId: 'p1',
  expenseId,
  fromRow: true,
  ...more
});
const refund = (amount, expenseId = 'power', more = {}) =>
  line(amount, expenseId, { forTerm: NOV, followsShare: true, ...more });
// a month as the window receives it (frontdata), rent 300
const rowOf = (lines, more = {}) => ({
  balance: 0,
  totalToPay:
    Math.round(
      (300 + lines.reduce((s, l) => s + (Number(l?.amount) || 0), 0)) * 100
    ) / 100,
  vatAmount: 0,
  extracharge: 0,
  preTaxAmounts: [{ description: 'ΔΟΚΙΜΗ Δ1', amount: 300 }],
  charges: [],
  buildingCharges: lines,
  discounts: [],
  debts: [],
  payments: [],
  ...more
});
const listed = (row) => computeOwedLines(row).map((l) => [l.lineKey, l.amount]);

describe('the literals in the window: its lines and what is owed', () => {
  const CASES = [
    [
      '(a) Ρεύμα 20, Νερό 25, −16 for Ρεύμα, −10 for Νερό → Ρεύμα 4, Νερό 15',
      [line(20), line(25, 'water'), refund(-16), refund(-10, 'water')],
      [
        ['preTax:0', 300],
        ['building:0', 4],
        ['building:1', 15]
      ]
    ],
    [
      '(b) Ρεύμα 10, Νερό 25, −16 for Ρεύμα → Ρεύμα not listed, Νερό 19',
      [line(10), line(25, 'water'), refund(-16)],
      [
        ['preTax:0', 300],
        ['building:1', 19]
      ]
    ],
    [
      '(c) Νερό 25, −16 for Ρεύμα (no Ρεύμα line) → Νερό 9, as before',
      [line(25, 'water'), refund(-16)],
      [
        ['preTax:0', 300],
        ['building:0', 9]
      ]
    ],
    [
      '(d) the credits stored before the expense lines: the same answer',
      [refund(-16), refund(-10, 'water'), line(20), line(25, 'water')],
      [
        ['preTax:0', 300],
        ['building:2', 4],
        ['building:3', 15]
      ]
    ],
    [
      '(e) two units, the same expense: the credit for unit A’s Ρεύμα off unit A’s line',
      [line(20, 'power', { propertyId: 'p2' }), line(20), refund(-16)],
      [
        ['preTax:0', 300],
        ['building:0', 20],
        ['building:1', 4]
      ]
    ]
  ];
  it.each(CASES)('%s', (name, lines, want) => {
    const row = rowOf(lines);
    expect(listed(row)).toEqual(want);
    expect(owedLinesOf(row, []).map((l) => [l.lineKey, l.amount])).toEqual(
      want
    );
    expect(listsWholeBill(row)).toBe(true);
  });
});

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}
const pick = (r, list) => list[Math.floor(r() * list.length)];
function generated(seed, { credits }) {
  const r = rng(seed);
  const n = 1 + Math.floor(r() * 6);
  const lines = [];
  for (let i = 0; i < n; i++) {
    const kind = r();
    const pid = pick(r, ['p1', 'p2']);
    const eid = pick(r, ['power', 'water', 'lift']);
    const amount = Math.round(r() * 6000) / 100 + 0.01;
    if (kind < 0.12)
      lines.push({
        description: 'ΔΟΚΙΜΗ ΕΠΙΣΚΕΥΗ',
        amount: credits && r() < 0.3 ? -amount : amount,
        type: 'repair'
      });
    else if (credits && kind < 0.5)
      lines.push(
        r() < 0.15
          ? { description: 'χωρίς ids', amount: -amount, type: KIND[eid] }
          : refund(-amount, eid, { propertyId: pid })
      );
    else if (kind < 0.6)
      lines.push(line(amount, eid, { propertyId: pid, forTerm: NOV }));
    else if (kind < 0.67)
      lines.push({ description: 'χωρίς ids', amount, type: KIND[eid] });
    else lines.push(line(amount, eid, { propertyId: pid }));
  }
  if (credits && !lines.some((l) => l.type !== 'repair' && l.amount < 0))
    lines.push(
      refund(
        -(Math.round(r() * 3000) / 100 + 0.01),
        pick(r, ['power', 'water']),
        {
          propertyId: pick(r, ['p1', 'p2'])
        }
      )
    );
  const row = rowOf(lines);
  if (r() < 0.3) {
    row.balance = Math.round((r() * 400 - 200) * 100) / 100;
    row.totalToPay = Math.round((row.totalToPay + row.balance) * 100) / 100;
  }
  if (r() < 0.2) {
    row.debts = [{ description: 'ΔΟΚΙΜΗ', amount: 10 }];
    row.extracharge = 10;
    row.totalToPay = Math.round((row.totalToPay + 10) * 100) / 100;
  }
  return row;
}
// THE RULE, written out in whole cents (see the header)
function byTheRule(buildingCharges) {
  const c = (v) => Math.round((Number(v) || 0) * 100);
  const isExpense = (l) => l && l.type !== 'repair';
  const room = buildingCharges.map((l) =>
    isExpense(l) && c(l.amount) > 0 ? c(l.amount) : 0
  );
  const key = (l) =>
    l?.propertyId && l?.expenseId ? `${l.propertyId}/${l.expenseId}` : null;
  let pool = 0;
  for (const l of buildingCharges) {
    if (!isExpense(l) || c(l.amount) >= 0) continue;
    let need = -c(l.amount);
    if (key(l) !== null)
      buildingCharges.forEach((m, j) => {
        if (need > 0 && key(m) === key(l) && room[j] > 0) {
          const t = Math.min(need, room[j]);
          room[j] -= t;
          need -= t;
        }
      });
    pool += need;
  }
  for (let j = 0; j < room.length && pool > 0; j++) {
    const t = Math.min(pool, room[j]);
    room[j] -= t;
    pool -= t;
  }
  return room;
}
const total = (lines) =>
  Math.round(lines.reduce((s, l) => s + l.amount, 0) * 100) / 100;

describe('5.000 generated months holding credit lines', () => {
  it('no total moves (the lines, what is owed, «whole»), and each credit came off its own expense first', () => {
    let changed = 0;
    for (let seed = 1; seed <= 5000; seed++) {
      const row = generated(seed, { credits: true });
      const mine = computeOwedLines(row);
      const main = MAIN.computeOwedLines(row);
      if (total(mine) !== total(main))
        throw new Error(`seed ${seed}: the total moved`);
      if (total(owedLinesOf(row, [])) !== total(MAIN.owedLinesOf(row, [])))
        throw new Error(`seed ${seed}: what is owed moved`);
      if (listsWholeBill(row) !== MAIN.listsWholeBill(row))
        throw new Error(`seed ${seed}: «whole» moved`);
      // the expense lines as the rule says (a line brought to 0 is not listed)
      const room = byTheRule(row.buildingCharges);
      const want = row.buildingCharges
        .map((l, i) => [l, i])
        .filter(([l]) => l.type !== 'repair' && Math.round(l.amount * 100) > 0)
        .map(([l, i]) => [buildingLineKey(l, i), room[i] / 100])
        .filter(([, a]) => a > 0.005);
      const got = mine
        .filter((l) => l.category === 'buildingCharge')
        .map((l) => [l.lineKey, l.amount]);
      if (JSON.stringify(got) !== JSON.stringify(want))
        throw new Error(
          `seed ${seed}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`
        );
      if (
        JSON.stringify(got) !==
        JSON.stringify(
          main
            .filter((l) => l.category === 'buildingCharge')
            .map((l) => [l.lineKey, l.amount])
        )
      )
        changed++;
    }
    expect(changed).toBeGreaterThan(300);
  });
});

describe('THE NO-OP: 5.000 generated months without a negative building line', () => {
  it('the window’s lines, what is owed and «whole», byte for byte the main branch’s', () => {
    for (let seed = 1; seed <= 5000; seed++) {
      const row = generated(seed, { credits: false });
      for (const [what, a, b] of [
        ['lines', computeOwedLines(row), MAIN.computeOwedLines(row)],
        ['owed', owedLinesOf(row, []), MAIN.owedLinesOf(row, [])],
        ['whole', listsWholeBill(row), MAIN.listsWholeBill(row)]
      ])
        if (JSON.stringify(a) !== JSON.stringify(b))
          throw new Error(`seed ${seed}: ${what}`);
    }
  });
});

/* eslint-env node, jest */
/**
 * L1B-OWNEXP (order 6-pre) — A REFUND COMES OFF ITS OWN EXPENSE'S LINE FIRST.
 *
 * A negative building line (a credit line: a building's bill fell after the month it was for had
 * closed) is taken FIRST off the month's positive expense lines of the SAME unit and the SAME
 * expense (`propertyId` and `expenseId`; a line without them matches none), in stored order among
 * them; what is left of it, off the month's expense lines in stored order, as before. In the four
 * readers that share the netting: the server's owed lines (rentmanager.ts `_computeOwedLines`, and
 * through them the auto-spread of a payment), the window's (paymentAllocation.js, the landlord's
 * refundOffItsOwnExpense.test.js and the shared creditLine.cases.json), the twin (incomeparts.ts
 * `_twinOf`) and through it the month card. Before: in stored order — Ρεύμα 20, Νερό 25, −16 for
 * Ρεύμα, −10 for Νερό read «Νερό 19» and the server attributed a payment to those lines.
 * References: literals; the rule written out in this file (`byTheRule`, in whole cents); the main
 * branch's files frozen at b0480bc7 (fixtures/owedLines.b0480bc7.ts, fixtures/incomeparts.b0480bc7.ts).
 * Synthetic data only.
 */
import * as MAIN_OWED from './fixtures/owedLines.b0480bc7.js';
import * as MAIN_IP from './fixtures/incomeparts.b0480bc7.js';
import { at, db, M, res, setup } from './fixtures/refundIncomeHarness.js';
import { buildingLineKey } from '../managers/chargecarry.js';

beforeAll(async () => {
  await setup();
});

const NOV = 2026110100;
const DEC = 2026120100;
const REALM = {
  _id: 'aaaaaaaaaaaaaaaaaaaa0002',
  locale: 'el',
  currency: 'EUR'
};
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
const rentOf = (lines, more = {}) => {
  const own = 300 + lines.reduce((s, l) => s + (Number(l?.amount) || 0), 0);
  return {
    term: DEC,
    preTaxAmounts: [{ description: 'ΔΟΚΙΜΗ Δ1', amount: 300 }],
    charges: [],
    buildingCharges: lines,
    vats: [],
    debts: [],
    discounts: [],
    payments: [],
    total: {
      preTaxAmount: 300,
      grandTotal: own,
      balance: 0,
      payment: 0,
      vat: 0
    },
    ...more
  };
};
const owed = (rent) =>
  M.R._computeOwedLines(rent).map((l) => [l.lineKey, l.amount]);
const twinLines = (rent) =>
  M.IP._twinOf([rent]).rows[0].buildingCharges.map((l) => l?.amount ?? null);

// THE FIVE LITERALS of the order (stored rents)
const LIT = {
  a: [line(20), line(25, 'water'), refund(-16), refund(-10, 'water')],
  b: [line(10), line(25, 'water'), refund(-16)],
  c: [line(25, 'water'), refund(-16)],
  dBefore: [refund(-16), refund(-10, 'water'), line(20), line(25, 'water')],
  dAfter: [line(20), line(25, 'water'), refund(-16), refund(-10, 'water')],
  e: [line(20, 'power', { propertyId: 'p2' }), line(20), refund(-16)]
};

describe('the literals, in every reader', () => {
  it('(a) Ρεύμα 20, Νερό 25, −16 for Ρεύμα, −10 for Νερό → Ρεύμα 4, Νερό 15', () => {
    expect(owed(rentOf(LIT.a))).toEqual([
      ['preTax:0', 300],
      ['building:0', 4],
      ['building:1', 15]
    ]);
    expect(twinLines(rentOf(LIT.a))).toEqual([4, 15, 0, 0]);
  });
  it('(a) a payment of the whole month is attributed 300 / 4 / 15 (the auto-spread)', () => {
    const rent = rentOf(LIT.a);
    expect(
      M.R._computeAutoSpreadLines(319, M.R._computeOwedLines(rent)).map((l) => [
        l.lineKey,
        l.amount
      ])
    ).toEqual([
      ['preTax:0', 300],
      ['building:0', 4],
      ['building:1', 15]
    ]);
  });
  it('(b) Ρεύμα 10, Νερό 25, −16 for Ρεύμα → Ρεύμα not listed, Νερό 19', () => {
    expect(owed(rentOf(LIT.b))).toEqual([
      ['preTax:0', 300],
      ['building:1', 19]
    ]);
    expect(twinLines(rentOf(LIT.b))).toEqual([0, 19, 0]);
  });
  it('(c) Νερό 25, −16 for Ρεύμα (no Ρεύμα line in the month) → Νερό 9, as before', () => {
    expect(owed(rentOf(LIT.c))).toEqual([
      ['preTax:0', 300],
      ['building:0', 9]
    ]);
    expect(owed(rentOf(LIT.c))).toEqual(
      MAIN_OWED._computeOwedLines(rentOf(LIT.c)).map((l) => [
        l.lineKey,
        l.amount
      ])
    );
    expect(twinLines(rentOf(LIT.c))).toEqual([9, 0]);
  });
  it('(d) the credits stored before the expense lines and after them: the same answer', () => {
    expect(owed(rentOf(LIT.dBefore))).toEqual([
      ['preTax:0', 300],
      ['building:2', 4],
      ['building:3', 15]
    ]);
    expect(twinLines(rentOf(LIT.dBefore))).toEqual([0, 0, 4, 15]);
    expect(twinLines(rentOf(LIT.dAfter))).toEqual([4, 15, 0, 0]);
  });
  it('(e) two units of one tenant, the same expense: the credit for unit A’s Ρεύμα off unit A’s line', () => {
    expect(owed(rentOf(LIT.e))).toEqual([
      ['preTax:0', 300],
      ['building:0', 20],
      ['building:1', 4]
    ]);
    expect(twinLines(rentOf(LIT.e))).toEqual([20, 4, 0]);
  });
  it('(a) the month card: Ρεύμα 4, Νερό 15 by kind (before: Ρεύμα 0, Νερό 19)', async () => {
    at('2026-12-15T10:00:00Z');
    db.tenants = [
      {
        _id: '507f1f77bcf86cd799439012',
        realmId: REALM._id,
        name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        beginDate: new Date('2026-11-01T00:00:00Z'),
        endDate: new Date('2027-10-31T23:59:59Z'),
        properties: [
          {
            propertyId: 'p1',
            property: { _id: 'p1', name: 'ΔΟΚΙΜΗ Δ1', type: 'apartment' },
            rent: 300,
            expenses: []
          }
        ],
        rents: [
          {
            ...rentOf([line(20)]),
            term: NOV,
            payments: [{ amount: 320, date: '15/11/2026', type: 'cash' }],
            total: {
              preTaxAmount: 300,
              grandTotal: 320,
              balance: 0,
              payment: 320,
              vat: 0
            }
          },
          rentOf(LIT.a)
        ]
      }
    ];
    db.buildings = [];
    const r = res();
    await M.dashboard.all({ realm: REALM, headers: {}, query: {} }, r);
    const dec = r.json.mock.calls[0][0].revenues.find(
      (m) => m.month === '122026'
    );
    expect(dec.buildingChargesByType).toEqual({
      electricity_common: 4,
      water_common: 15
    });
  });
});

// ── generated rents ───────────────────────────────────────────────────────────────────────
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
        { propertyId: pick(r, ['p1', 'p2']) }
      )
    );
  const rent = rentOf(lines);
  if (r() < 0.3) rent.total.balance = Math.round((r() * 400 - 200) * 100) / 100;
  if (r() < 0.2) rent.debts = [{ description: 'ΔΟΚΙΜΗ', amount: 10 }];
  if (r() < 0.2) {
    const paid = Math.round(r() * rent.total.grandTotal * 100) / 100;
    rent.payments = [{ amount: paid, date: '15/12/2026', type: 'cash' }];
    rent.total.payment = paid;
  }
  return rent;
}

// THE RULE, written out in whole cents: the positive expense lines (never a repair) after the
// credits; each credit first off its own unit's and expense's lines, the rest in stored order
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
  return { room, excess: pool };
}
const sum = (list) =>
  Math.round(list.reduce((s, [, a]) => s + a, 0) * 100) / 100;

describe('5.000 generated rents holding credit lines: no total moves, each credit off its own expense first', () => {
  it('the server’s owed lines and the twin', () => {
    let reachedOwn = 0;
    for (let seed = 1; seed <= 5000; seed++) {
      const rent = generated(seed, { credits: true });
      const mine = owed(rent);
      const main = MAIN_OWED._computeOwedLines(rent).map((l) => [
        l.lineKey,
        l.amount
      ]);
      if (sum(mine) !== sum(main))
        throw new Error(`seed ${seed}: the owed total moved`);
      // the building lines as the rule says (a line brought to 0 is not listed)
      const { room, excess } = byTheRule(rent.buildingCharges);
      const want = rent.buildingCharges
        .map((l, i) => [l, i])
        .filter(
          ([l]) => l.type !== 'repair' && Math.round(Number(l.amount) * 100) > 0
        )
        .map(([l, i]) => [buildingLineKey(l, i), room[i] / 100])
        .filter(([, a]) => a > 0.005);
      const got = M.R._computeOwedLines(rent)
        .filter((l) => l.category === 'buildingCharge')
        .map((l) => [l.lineKey, l.amount]);
      if (JSON.stringify(got) !== JSON.stringify(want))
        throw new Error(
          `seed ${seed}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`
        );
      const mainBuilding = MAIN_OWED._computeOwedLines(rent)
        .filter((l) => l.category === 'buildingCharge')
        .map((l) => [l.lineKey, l.amount]);
      if (JSON.stringify(got) !== JSON.stringify(mainBuilding)) reachedOwn++;
      // the twin: the same netting, its totals and its excess (the month's `handedBack`) as before
      const twin = M.IP._twinOf([rent]);
      const twinMain = MAIN_IP._twinOf([rent]);
      const amounts = (t) =>
        t.rows[0].buildingCharges.map((l) =>
          Math.round((Number(l?.amount) || 0) * 100)
        );
      const total = (list) => list.reduce((s, a) => s + a, 0);
      if (twin.excess[0] !== twinMain.excess[0] || twin.excess[0] !== excess)
        throw new Error(`seed ${seed}: the excess moved`);
      if (total(amounts(twin)) !== total(amounts(twinMain)))
        throw new Error(`seed ${seed}: the twin's total moved`);
      if (
        JSON.stringify(twin.rows[0].total) !==
        JSON.stringify(twinMain.rows[0].total)
      )
        throw new Error(`seed ${seed}: the twin's bill moved`);
      rent.buildingCharges.forEach((l, i) => {
        if (l.type === 'repair') return;
        if (amounts(twin)[i] !== room[i])
          throw new Error(
            `seed ${seed}: twin line ${i}: ${amounts(twin)[i]} ≠ ${room[i]}`
          );
      });
    }
    // (the generator does reach months where the own-expense step changes the split)
    expect(reachedOwn).toBeGreaterThan(300);
  }, 120000);
});

describe('THE NO-OP: 5.000 generated rents without a negative building line', () => {
  it('every answer byte for byte the main branch’s: the owed lines, the auto-spread, the twin, the income parts', () => {
    for (let seed = 1; seed <= 5000; seed++) {
      const rent = generated(seed, { credits: false });
      const same = (a, b, what) => {
        if (JSON.stringify(a) !== JSON.stringify(b))
          throw new Error(`seed ${seed}: ${what}`);
      };
      same(
        M.R._computeOwedLines(rent),
        MAIN_OWED._computeOwedLines(rent),
        'owed lines'
      );
      same(
        M.R._computeAutoSpreadLines(
          rent.total.grandTotal,
          M.R._computeOwedLines(rent)
        ),
        MAIN_OWED._computeAutoSpreadLines(
          rent.total.grandTotal,
          MAIN_OWED._computeOwedLines(rent)
        ),
        'auto-spread'
      );
      same(M.IP._twinOf([rent]), MAIN_IP._twinOf([rent]), 'twin');
      same(
        M.IP.incomeParts([rent]),
        MAIN_IP.incomeParts([rent]),
        'income parts'
      );
    }
  }, 120000);
});

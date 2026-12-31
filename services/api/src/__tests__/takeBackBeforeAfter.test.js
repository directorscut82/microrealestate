/* eslint-env node, jest */
/**
 * L1B-ENDED, repair 1 — WHERE A TAKE-BACK WENT is what it CHANGED.
 *
 * A bill taken back lowers its month's figure; the engine (order 6) bills the difference on the
 * tenant's first open rent — and when that refund settles what was owed there, the rent closes
 * with it (the review: December paid with a bill of 20 €, January 300 € with 290 € recorded, the
 * December bill taken back: January holds −20 € and is closed). The take-back's answer
 * (billmanager.ts `rentLinesHeldOf`, given the rents as they were BEFORE it):
 *   · what a closed rent kept counts the share's difference lines on rents that were closed
 *     BEFORE the take-back — never the line it wrote itself;
 *   · `followedTo` is the rent whose difference line of the key the take-back wrote or changed
 *     (open, or closed by it); none when it changed none;
 *   · `followedNowhere: 'leaseEnded'` when no rent was open before it; never with `followedTo`.
 * The real engine writes every line (Contract.create / update / payTerm); the references are
 * literals, and for 2.000 random take-backs a scan written here over the rents before and after.
 * Synthetic data only.
 */
import { jest } from '@jest/globals';
import * as Contract from '../managers/contract.js';
import { rentLinesHeldOf } from '../managers/billmanager.js';

const term = (yyyymm) => Number(`${yyyymm}0100`);
const SEP = term(202609);
const OCT = term(202610);
const NOV = term(202611);
const DEC = term(202612);
const JAN = term(202701);
const FEB = term(202702);
const mid = (t) =>
  `${String(t).slice(0, 4)}-${String(t).slice(4, 6)}-15T12:00:00Z`;
const at = (t) =>
  jest
    .useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })
    .setSystemTime(new Date(mid(t)));
afterEach(() => jest.useRealTimers());

const POWER = {
  _id: 'power',
  name: 'Ρεύμα',
  type: 'electricity_common',
  amount: 0,
  allocationMethod: 'general_thousandths',
  isRecurring: true,
  startTerm: 2026010100,
  customAllocations: []
};
const copy = (v) => JSON.parse(JSON.stringify(v));
const cents = (v) => Math.round((Number(v) || 0) * 100);

// One flat (Δ1, the whole building), its rows of Ρεύμα by month
function world({ end = '2027-08-31' } = {}) {
  const rows = {};
  let id = 0;
  const unit = () => ({
    _id: 'u-p1',
    propertyId: 'p1',
    atakNumber: '0',
    isManaged: true,
    surface: 80,
    generalThousandths: 1000,
    heatingThousandths: 0,
    elevatorThousandths: 0,
    owners: [],
    monthlyCharges: Object.entries(rows)
      .filter(([, r]) => r.amount > 0)
      .map(([m, r]) => ({
        _id: r._id,
        term: Number(m),
        amount: r.amount,
        inputAmount: r.amount,
        description: 'Ρεύμα',
        expenseId: 'power',
        repairId: null,
        carry: true
      }))
  });
  const building = () => ({
    _id: 'b1',
    name: 'ΟΔΟΣ ΒΗΤΑ 9',
    atakPrefix: '0',
    units: [unit()],
    expenses: [POWER],
    address: {},
    blockStreets: [],
    hasElevator: false,
    hasCentralHeating: false,
    contractors: [],
    repairs: []
  });
  const properties = [
    {
      propertyId: 'p1',
      rent: 300,
      expenses: [],
      entryDate: new Date('2026-09-01T00:00:00Z'),
      exitDate: new Date(`${end}T23:59:59Z`),
      property: { name: 'Δ1', price: 300 }
    }
  ];
  let c = null;
  const w = {
    // the figure of a month (a statement save or a bill), then the recompute
    figure(m, amount) {
      if (!rows[m]) rows[m] = { _id: `r${String(++id).padStart(4, '0')}`, amount: 0 };
      rows[m].amount = amount;
      c = Contract.update(c, { properties, buildings: [building()] });
    },
    start(figures = {}) {
      Object.entries(figures).forEach(([m, a]) => {
        rows[m] = { _id: `r${String(++id).padStart(4, '0')}`, amount: a };
      });
      c = Contract.create({
        begin: Date.parse('2026-09-01T00:00:00Z'),
        end: Date.parse(`${end}T23:59:59Z`),
        frequency: 'months',
        properties,
        buildings: [building()],
        autoPayThroughTerm: SEP
      });
    },
    pay(t, amount) {
      const r = c.rents.find((x) => x.term === t);
      if (!r) return; // after the lease's end
      const owed = Math.round((r.total.grandTotal - (r.total.payment || 0)) * 100) / 100;
      const a =
        amount === 'all' ? owed : typeof amount === 'object' ? owed - amount.short : amount;
      if (!(a > 0)) return;
      c = Contract.payTerm(c, String(t), {
        payments: [
          ...(r.payments || []),
          { amount: a, type: 'cash', date: `15/${String(t).slice(4, 6)}/${String(t).slice(0, 4)}`, reference: '' }
        ]
      });
    },
    tenant: () => ({ _id: 't1', name: 'ΔΟΚΙΜΗ ΑΛΦΑ', rents: copy(c.rents) }),
    row: (m) => rows[m]?.amount || 0
  };
  return w;
}
// the take-back of `amount` of month m's figure: the answer, as takeChargeBack makes it
function takeBack(w, m, amount) {
  const before = w.tenant();
  const shareBefore = w.row(m);
  w.figure(m, Math.round((shareBefore - amount) * 100) / 100);
  const after = w.tenant();
  const current = Contract.currentTermOf('months');
  const isClosed = (r) => Contract.isClosedRent(r, current);
  const held = rentLinesHeldOf([after], new Set(['p1']), 'power', m, isClosed, [before]);
  const now = w.row(m);
  const kept = held
    .map(({ held: h, ...rest }) => ({
      ...rest,
      amount: Math.round(Math.min(h - now, shareBefore - now) * 100) / 100
    }))
    .filter((k) => k.amount >= 0.005);
  return { before, after, held, kept, isClosed };
}

describe('the named cases', () => {
  it('the review’s case A: December paid with a bill of 20 €, January 290 € recorded, the bill taken back: December keeps 20, followed to January −20 (closed by it)', () => {
    at(DEC);
    const w = world();
    w.start({ [DEC]: 20 });
    w.pay(OCT, 'all');
    w.pay(NOV, 'all');
    w.pay(DEC, 'all');
    at(JAN);
    w.figure(JAN, 0);
    w.pay(JAN, 290);
    const { after, kept, isClosed } = takeBack(w, DEC, 20);
    const jan = after.rents.find((r) => r.term === JAN);
    expect(isClosed(jan)).toBe(true); // the refund settled January
    expect(kept).toEqual([
      {
        tenantId: 't1',
        tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        propertyId: 'p1',
        term: DEC,
        amount: 20,
        closed: true,
        followed: [{ term: JAN, amount: -20 }],
        followedTo: { term: JAN, amount: -20 }
      }
    ]);
  });
  it('b2 unchanged: January paid holding +10, the 10 € bill taken back in February: January keeps 10, followed to February −10', () => {
    at(DEC);
    const w = world();
    w.start({ [DEC]: 20 });
    w.pay(OCT, 'all');
    w.pay(NOV, 'all');
    w.pay(DEC, 'all');
    at(JAN);
    w.figure(DEC, 30); // a second bill of 10 € after December closed: +10 on January
    w.pay(JAN, 'all');
    at(FEB);
    w.figure(FEB, 0);
    const { kept } = takeBack(w, DEC, 10);
    expect(kept).toEqual([
      {
        tenantId: 't1',
        tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        propertyId: 'p1',
        term: JAN,
        amount: 10,
        closed: true,
        followed: [
          { term: JAN, amount: 10 },
          { term: FEB, amount: -10 }
        ],
        followedTo: { term: FEB, amount: -10 }
      }
    ]);
  });
  it('the ended lease unchanged: the lease ends 31/12, December paid, the bill taken back in January: kept 20, followed by no rent', () => {
    at(DEC);
    const w = world({ end: '2026-12-31' });
    w.start({ [DEC]: 20 });
    w.pay(OCT, 'all');
    w.pay(NOV, 'all');
    w.pay(DEC, 'all');
    at(JAN);
    const { kept } = takeBack(w, DEC, 20);
    expect(kept).toEqual([
      {
        tenantId: 't1',
        tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        propertyId: 'p1',
        term: DEC,
        amount: 20,
        closed: true,
        followedNowhere: 'leaseEnded'
      }
    ]);
  });
});

// the scan: per rent, what the key's difference lines hold, before and after
const diffOn = (tenant, m) => {
  const out = new Map();
  for (const r of tenant.rents)
    for (const l of r.buildingCharges || [])
      if (l && l.followsShare === true && l.propertyId === 'p1' && l.expenseId === 'power' && (l.forTerm ?? r.term) === m)
        out.set(r.term, (out.get(r.term) || 0) + cents(l.amount));
  return out;
};
const baseOn = (tenant, m, keep) =>
  tenant.rents
    .filter(keep)
    .flatMap((r) =>
      (r.buildingCharges || []).filter(
        (l) =>
          l && l.followsShare !== true && l.propertyId === 'p1' && l.expenseId === 'power' &&
          (l.forTerm ?? r.term) === m && Number(l.amount) > 0
      )
    )
    .reduce((n, l) => n + cents(l.amount), 0);

describe('2.000 random take-backs, the engine writing, payments of any size', () => {
  it('`followedTo` names exactly the rent whose difference line the take-back wrote or changed; kept counts the difference lines of the rents closed BEFORE', () => {
    const count = { cases: 0, entries: 0, to: 0, toClosedByIt: 0, nowhere: 0, none: 0 };
    const bad = [];
    for (let n = 0; n < 2000; n++) {
      let seed = 7907 * (n + 1);
      const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
      const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
      at(OCT);
      const w = world({ end: pick(['2027-08-31', '2027-08-31', '2026-12-31', '2027-01-31']) });
      w.start({ [OCT]: pick([0, 20, 30]), [NOV]: pick([0, 20, 45]) });
      const months = [OCT, NOV, DEC, JAN, FEB];
      let today = 0;
      // a history: figures typed and changed, payments of any size, months passing
      for (let step = 0; step < 8; step++) {
        const r = rnd();
        if (r < 0.3) w.figure(pick(months.slice(0, today + 1)), pick([0, 10, 20, 35, 50]));
        else if (r < 0.66) w.pay(months[today], pick(['all', 'all', 95, 295, 315, 345]));
        else if (today < 3) {
          today++;
          at(months[today]);
          w.figure(months[today], pick([0, 20]));
        }
      }
      // the take-back: a month that holds a figure, lowered by a bill's part or all of it
      const held = months.slice(0, today + 1).filter((m) => w.row(m) > 0);
      if (!held.length) continue;
      const m = pick(held);
      const part = pick([w.row(m), w.row(m), 10, 5]);
      const amount = Math.min(part, w.row(m));
      // half the time this month is paid short of a few euros: a refund may settle it
      if (rnd() < 0.5) w.pay(months[today], { short: pick([2, 5, 10, 20]) });
      const { before, after, kept, held: entries, isClosed } = takeBack(w, m, amount);
      count.cases++;
      const where = `#${n} month ${m} −${amount}`;
      const wasClosed = (t) => {
        const r = before.rents.find((x) => x.term === t);
        return !!r && isClosed(r);
      };
      const dBefore = diffOn(before, m);
      const dAfter = diffOn(after, m);
      // the rent whose line the take-back wrote or changed (the last, if several)
      let to;
      [...new Set([...dBefore.keys(), ...dAfter.keys()])]
        .sort((a, b) => a - b)
        .forEach((t) => {
          const now = dAfter.get(t) || 0;
          if (now !== 0 && now !== (dBefore.get(t) || 0)) to = { term: t, amount: now / 100 };
        });
      const noOpenBefore = !before.rents.some((r) => !isClosed(r));
      for (const e of entries) {
        if (!e.closed) continue;
        count.entries++;
        // what the closed rents keep: the share's own lines on the rents closed now, and its
        // difference lines on the rents closed BEFORE
        const want =
          baseOn(after, m, (r) => isClosed(r)) +
          [...dAfter.entries()].filter(([t]) => wasClosed(t)).reduce((s, [, c]) => s + c, 0);
        if (cents(e.held) !== want && bad.length < 6) bad.push(`${where}: held ${e.held} ≠ ${want / 100}`);
        if (JSON.stringify(e.followedTo ?? null) !== JSON.stringify(to ?? null) && bad.length < 6)
          bad.push(`${where}: followedTo ${JSON.stringify(e.followedTo)} ≠ ${JSON.stringify(to)}`);
        if (e.followedTo && e.followedNowhere && bad.length < 6) bad.push(`${where}: both`);
        if (e.followedNowhere && !(noOpenBefore && !to) && bad.length < 6)
          bad.push(`${where}: followedNowhere with a rent open before`);
        if (e.followedTo) {
          count.to++;
          const r = after.rents.find((x) => x.term === e.followedTo.term);
          if (!wasClosed(e.followedTo.term) && isClosed(r)) count.toClosedByIt++;
        } else if (e.followedNowhere) count.nowhere++;
        else count.none++;
      }
      void kept;
    }
    process.stdout.write(`take-backs before/after: ${JSON.stringify(count)}\n`);
    expect(bad).toEqual([]);
    expect(count.cases).toBeGreaterThan(1500);
    expect(count.to).toBeGreaterThan(100);
    expect(count.toClosedByIt).toBeGreaterThan(20);
    expect(count.nowhere).toBeGreaterThan(20);
    expect(count.none).toBeGreaterThan(20);
  }, 300000);
});

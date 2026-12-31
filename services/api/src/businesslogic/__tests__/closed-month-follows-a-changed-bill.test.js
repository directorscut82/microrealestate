/* eslint-env node, jest */
/**
 * A CLOSED MONTH FOLLOWS A BILL THAT CHANGED (order L1B-ENGINE, DEFERRED_DECISIONS D-10/D-14).
 *
 * When a unit's figure of an expense and month changes after the tenant's month holding its
 * line has closed (paid in full, or over), the difference goes on his first OPEN rent: one line
 * of «the rows of the key today − what the closed rents hold in marked lines», above or below 0,
 * marked `followsShare: true` (and `fromRow: true`), the month it is for in `forTerm`.
 *   · a line stored WITHOUT a mark keeps today's rule (never followed);
 *   · a key whose month the tenant's window for the unit does not hold is not followed: a
 *     correction of dates moves no money by itself;
 *   · D3: the lines of ONE month-for and ONE expense type that sum to 0 are not billed.
 *
 * The references are the cases' literals, and for the random histories scans written HERE over
 * the rows and the rents: never the engine's functions. Real engine (Contract.create / update /
 * payTerm); invented building and tenants, round figures.
 */
import { jest } from '@jest/globals';
import * as Contract from '../../managers/contract.js';

const term = (yyyymm) => Number(`${yyyymm}0100`);
const OCT = term(202610);
const NOV = term(202611);
const DEC = term(202612);
const JAN = term(202701);
const FEB = term(202702);
const at = (iso) =>
  jest
    .useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })
    .setSystemTime(new Date(iso));
afterEach(() => jest.useRealTimers());
const MID_DEC = '2026-12-15T12:00:00Z';
const MID_JAN = '2027-01-15T12:00:00Z';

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
const POWER2 = { ...POWER, _id: 'power2' };
const WATER = { ...POWER, _id: 'water', name: 'Νερό', type: 'water_common' };
const TH = { D1: 400, D2: 350, D3: 250 };

// statements: { [expenseId]: { [month]: figure } } → the rows of every unit; `rows` overrides a
// unit's share of one expense and month ({ D1: { power: { [DEC]: 30 } } })
function building(
  statements = {},
  { expenses = [POWER], rows: fixed = {} } = {}
) {
  const rowsOf = (pid) => {
    const out = [];
    for (const [eid, months] of Object.entries(statements)) {
      for (const [m, figure] of Object.entries(months)) {
        if (!figure) continue;
        const exp = expenses.find((e) => e._id === eid) || POWER;
        const forced = fixed[pid]?.[eid]?.[m];
        const amount =
          forced !== undefined ? forced : Math.round(figure * TH[pid]) / 1000;
        if (!amount) continue;
        out.push({
          _id: `r-${pid}-${eid}-${m}`,
          term: Number(m),
          amount,
          inputAmount: figure,
          description: exp.name,
          expenseId: eid,
          repairId: null,
          carry: true
        });
      }
    }
    return out;
  };
  const unit = (pid) => ({
    _id: `u-${pid}`,
    propertyId: pid,
    atakNumber: '0',
    isManaged: true,
    surface: 80,
    generalThousandths: TH[pid],
    heatingThousandths: 0,
    elevatorThousandths: 0,
    owners: [],
    monthlyCharges: rowsOf(pid)
  });
  return {
    _id: 'b1',
    name: 'ΟΔΟΣ ΒΗΤΑ 9',
    atakPrefix: '0',
    units: [unit('D1'), unit('D2'), unit('D3')],
    expenses,
    address: {},
    blockStreets: [],
    hasElevator: false,
    hasCentralHeating: false,
    contractors: [],
    repairs: []
  };
}
const unitOf = (pid, begin = '2026-09-01', end = '2027-08-31') => ({
  propertyId: pid,
  rent: 300,
  expenses: [],
  entryDate: new Date(`${begin}T00:00:00Z`),
  exitDate: new Date(`${end}T23:59:59Z`),
  property: { name: `Δ${pid.slice(1)}`, price: 300 }
});
function lease(pid, { units = [unitOf(pid)], end = '2027-08-31' } = {}) {
  return Contract.create({
    begin: Date.parse('2026-09-01T00:00:00Z'),
    end: Date.parse(`${end}T23:59:59Z`),
    frequency: 'months',
    properties: units,
    buildings: [building()],
    autoPayThroughTerm: DEC
  });
}
const recompute = (c, statements, opts, properties = c.properties) =>
  Contract.update(c, { properties, buildings: [building(statements, opts)] });
const rentOf = (c, t) => c.rents.find((r) => r.term === t);
const payInFull = (c, t) => {
  const r = rentOf(c, t);
  return Contract.payTerm(c, String(t), {
    payments: [
      ...(r.payments || []),
      {
        amount:
          Math.round((r.total.grandTotal - (r.total.payment || 0)) * 100) / 100,
        type: 'cash',
        date: `15/${String(t).slice(4, 6)}/${String(t).slice(0, 4)}`,
        reference: ''
      }
    ]
  });
};
// a rent's lines as [amount, month it is for, followsShare] (or with the unit / expense)
const linesOf = (c, t, extra) =>
  (rentOf(c, t)?.buildingCharges || []).map((l) => [
    ...(extra ? [l[extra]] : []),
    l.amount,
    l.forTerm ?? null,
    l.followsShare ?? null
  ]);
const now = () => Contract.currentTermOf('months');
// what the tenant owes up to the current month (each month's own bill) and has paid
const owes = (c) =>
  Math.round(
    c.rents
      .filter((r) => r.term <= now())
      .reduce((n, r) => n + (r.total.grandTotal - r.total.balance), 0) * 100
  ) / 100;

describe('the cases (literals)', () => {
  it.each([
    ['1a: rises 100 → 150', 150, [[20, DEC, true]]],
    ['1b: falls 100 → 50', 50, [[-20, DEC, true]]],
    ['1c: deleted', 0, [[-40, DEC, true]]]
  ])(
    '1. December paid holding 40, then %s: January bills the difference',
    (_t, figure, jan) => {
      at(MID_DEC);
      let c = lease('D1');
      c = recompute(c, { power: { [DEC]: 100 } });
      c = payInFull(c, DEC);
      c = recompute(c, { power: { [DEC]: figure } });
      expect(linesOf(c, DEC)).toEqual([[40, null, null]]);
      expect(linesOf(c, JAN)).toEqual(jan);
    }
  );

  it.each([
    ['2a', 150, 24],
    ['2b', 50, -16],
    ['2c', 0, -36]
  ])(
    '2. November carried onto December, December paid, the November bill changes (%s)',
    (_t, figure, d) => {
      at(MID_DEC);
      let c = lease('D1');
      c = recompute(c, { power: { [NOV]: 90 } });
      expect(linesOf(c, DEC)).toEqual([[36, NOV, null]]);
      c = payInFull(c, DEC);
      c = recompute(c, { power: { [NOV]: figure } });
      expect(linesOf(c, JAN)).toEqual([[d, NOV, true]]);
    }
  );

  it.each([
    ['3a', 150, 17.5, 1552.5],
    ['3b', 50, -17.5, 1517.5],
    ['3c', 0, -35, 1500]
  ])(
    '3. December closed by time and unpaid, it is January (%s)',
    (_t, figure, d, owed) => {
      at(MID_DEC);
      let c = lease('D2');
      c = recompute(c, { power: { [DEC]: 100 } });
      at(MID_JAN);
      c = recompute(c, { power: { [DEC]: figure } });
      expect(linesOf(c, JAN)).toEqual([[d, DEC, true]]);
      expect(owes(c)).toBe(owed);
    }
  );

  it('4. the difference of a difference: 100 → 150 (Jan +20), January paid, 150 → 50 (Feb −40), saved again: unchanged', () => {
    at(MID_DEC);
    let c = lease('D1');
    c = recompute(c, { power: { [DEC]: 100 } });
    c = payInFull(c, DEC);
    c = recompute(c, { power: { [DEC]: 150 } });
    expect(linesOf(c, JAN)).toEqual([[20, DEC, true]]); // 4a
    at(MID_JAN);
    c = recompute(c, { power: { [DEC]: 150 } });
    c = payInFull(c, JAN);
    expect(linesOf(c, JAN)).toEqual([[20, DEC, true]]); // 4b: closed, holds +20
    c = recompute(c, { power: { [DEC]: 50 } });
    expect(linesOf(c, FEB)).toEqual([[-40, DEC, true]]); // 4c
    const again = recompute(c, { power: { [DEC]: 50 } });
    expect(again.rents).toEqual(c.rents); // 4d
  });

  it('5. no open month left (lease ends 31/12, December paid, deleted in January): nothing billed', () => {
    at(MID_DEC);
    let c = lease('D1', {
      end: '2026-12-31',
      units: [unitOf('D1', '2026-09-01', '2026-12-31')]
    });
    c = recompute(c, { power: { [DEC]: 100 } });
    c = payInFull(c, DEC);
    at(MID_JAN);
    const before = JSON.stringify(c.rents);
    c = recompute(c, { power: {} });
    expect(JSON.stringify(c.rents)).toBe(before);
  });

  it('6. two bills of the month, 60 + 50 = 110 on paid December, then the 50 is deleted: January −20', () => {
    at(MID_DEC);
    let c = lease('D1');
    c = recompute(c, { power: { [DEC]: 110 } });
    c = payInFull(c, DEC);
    c = recompute(c, { power: { [DEC]: 60 } });
    expect(linesOf(c, JAN)).toEqual([[-20, DEC, true]]);
  });

  it('7. D3: a share moved between the tenant’s two flats (Δ1 40 → Δ2 40): no line', () => {
    at(MID_DEC);
    let c = lease('D1', { units: [unitOf('D1'), unitOf('D2')] });
    c = recompute(
      c,
      { power: { [DEC]: 100 } },
      { rows: { D1: { power: { [DEC]: 40 } }, D2: { power: { [DEC]: 0 } } } }
    );
    c = payInFull(c, DEC);
    c = recompute(
      c,
      { power: { [DEC]: 100 } },
      { rows: { D1: { power: { [DEC]: 0 } }, D2: { power: { [DEC]: 40 } } } }
    );
    expect(linesOf(c, JAN)).toEqual([]);
  });

  it('8. D3: the expense deleted and created again, December typed again 100: no line', () => {
    at(MID_DEC);
    let c = lease('D1');
    c = recompute(c, { power: { [DEC]: 100 } });
    c = payInFull(c, DEC);
    c = recompute(c, { power2: { [DEC]: 100 } }, { expenses: [POWER2] });
    expect(linesOf(c, JAN)).toEqual([]);
  });

  it('9. Α left Δ1 on 31/12 and rents Δ2 too; December paid; the December bill rises: both units follow', () => {
    at(MID_DEC);
    let c = lease('D1', {
      units: [unitOf('D1', '2026-09-01', '2026-12-31'), unitOf('D2')]
    });
    c = recompute(c, { power: { [DEC]: 100 } });
    c = payInFull(c, DEC);
    at(MID_JAN);
    c = recompute(c, { power: { [DEC]: 150 } });
    expect(linesOf(c, JAN, 'propertyId')).toEqual([
      ['D1', 20, DEC, true],
      ['D2', 17.5, DEC, true]
    ]);
  });

  it('10. a line stored without the mark: the bill rises, nothing is followed', () => {
    at(MID_DEC);
    let c = lease('D1');
    c = recompute(c, { power: { [DEC]: 100 } });
    c = payInFull(c, DEC);
    rentOf(c, DEC).buildingCharges.forEach((l) => delete l.fromRow);
    c = recompute(c, { power: { [DEC]: 150 } });
    expect(linesOf(c, JAN)).toEqual([]);
  });

  it('12. D3: a pair that cancels to 0,01 is shown (Δ1 40 → Δ2 40,01)', () => {
    at(MID_DEC);
    let c = lease('D1', { units: [unitOf('D1'), unitOf('D2')] });
    c = recompute(
      c,
      { power: { [DEC]: 100 } },
      { rows: { D1: { power: { [DEC]: 40 } }, D2: { power: { [DEC]: 0 } } } }
    );
    c = payInFull(c, DEC);
    c = recompute(
      c,
      { power: { [DEC]: 100 } },
      { rows: { D1: { power: { [DEC]: 0 } }, D2: { power: { [DEC]: 40.01 } } } }
    );
    expect(linesOf(c, JAN, 'propertyId')).toEqual([
      ['D2', 40.01, DEC, null],
      ['D1', -40, DEC, true]
    ]);
  });

  it('13. D3 is by expense type: Ρεύμα +20 and Νερό −20 of one month are both shown', () => {
    at(MID_DEC);
    let c = lease('D1');
    c = recompute(
      c,
      { power: { [DEC]: 100 }, water: { [DEC]: 100 } },
      { expenses: [POWER, WATER] }
    );
    c = payInFull(c, DEC);
    c = recompute(
      c,
      { power: { [DEC]: 150 }, water: { [DEC]: 50 } },
      { expenses: [POWER, WATER] }
    );
    expect(linesOf(c, JAN, 'expenseId')).toEqual([
      ['power', 20, DEC, true],
      ['water', -20, DEC, true]
    ]);
  });

  it('14. case 8, then the recreated figure 100 → 110: +44 and −40 both shown', () => {
    at(MID_DEC);
    let c = lease('D1');
    c = recompute(c, { power: { [DEC]: 100 } });
    c = payInFull(c, DEC);
    c = recompute(c, { power2: { [DEC]: 100 } }, { expenses: [POWER2] });
    c = recompute(c, { power2: { [DEC]: 110 } }, { expenses: [POWER2] });
    expect(linesOf(c, JAN, 'expenseId')).toEqual([
      ['power2', 44, DEC, null],
      ['power', -40, DEC, true]
    ]);
  });

  it('D. a unit’s dates corrected after its month closed, the month saved again with the same figure: NO line for anyone', () => {
    at(MID_DEC);
    // Α on Δ1, Β on Δ2; December paid by both
    let a = lease('D1');
    let b = lease('D2');
    a = recompute(a, { power: { [DEC]: 100 } });
    b = recompute(b, { power: { [DEC]: 100 } });
    a = payInFull(a, DEC);
    b = payInFull(b, DEC);
    // the landlord corrects Α's entry on Δ1 to January and saves December again with 100: A
    // PAID MONTH KEEPS ITS SPLIT (repair 1, the lead 31/12/2026) — the save leaves December's
    // rows as stored (buildingmanager.ts `_rowsKeptAsStored`, through the real save in
    // __tests__/paidMonthKeepsItsSplit.test.js). Until that repair this case had the save's
    // re-split rows (Δ1 30, Δ2 40) and «+5» for Β although no bill changed.
    const corrected = [unitOf('D1', '2027-01-01')];
    a = recompute(a, { power: { [DEC]: 100 } }, {}, corrected);
    b = recompute(b, { power: { [DEC]: 100 } });
    expect(linesOf(a, DEC)).toEqual([[40, null, null]]);
    expect(linesOf(a, JAN)).toEqual([]);
    expect(linesOf(b, JAN)).toEqual([]);
  });
});

describe('400 random histories', () => {
  const CLOCK = [
    '2026-11-15T12:00:00Z',
    '2026-12-15T12:00:00Z',
    '2027-01-15T12:00:00Z',
    '2027-02-15T12:00:00Z'
  ];
  const exp = (id) => ({ ...POWER, _id: id });
  const DAY = (m) =>
    new Date(`${String(m).slice(0, 4)}-${String(m).slice(4, 6)}-01T00:00:00Z`);

  it('after every step: what every rent holds for a key = its rows today (window held, open month), a closed month never changes, the mark on exactly the difference lines', () => {
    const count = {
      steps: 0,
      money: 0,
      moneyBad: 0,
      frozenBad: 0,
      marks: 0,
      markBad: 0,
      difference: 0
    };
    const bad = [];
    for (let n = 0; n < 400; n++) {
      let seed = 7919 * (n + 1);
      const rnd = () =>
        (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
      const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
      let gen = 0;
      let today = 0;
      let liveId = `power-${n}-0`;
      const rows = { A: [], B: [] };
      let rid = 0;
      const setShare = (u, m, amount, carry = true) => {
        const i = rows[u].findIndex(
          (r) => r.term === m && r.expenseId === liveId
        );
        if (!amount) {
          if (i >= 0) rows[u].splice(i, 1);
          return;
        }
        if (i >= 0)
          rows[u][i].amount = amount; // a rebuilt row keeps its id and mark
        else
          rows[u].push({
            _id: `r${String(++rid).padStart(5, '0')}`,
            term: m,
            amount,
            inputAmount: amount * 2,
            description: 'Ρεύμα',
            expenseId: liveId,
            repairId: null,
            ...(carry ? { carry: true } : {})
          });
      };
      const unit = (u) => ({
        _id: `u-${u}`,
        propertyId: u,
        atakNumber: '0',
        isManaged: true,
        surface: 80,
        generalThousandths: 500,
        heatingThousandths: 0,
        elevatorThousandths: 0,
        owners: [],
        monthlyCharges: rows[u].map((r) => ({ ...r }))
      });
      const bld = () => ({
        _id: 'b1',
        name: 'ΟΔΟΣ ΒΗΤΑ 9',
        atakPrefix: '0',
        units: [unit('A'), unit('B')],
        expenses: [exp(liveId)],
        address: {},
        blockStreets: [],
        hasElevator: false,
        hasCentralHeating: false,
        contractors: [],
        repairs: []
      });
      const props = [
        {
          propertyId: 'A',
          rent: 300,
          expenses: [],
          entryDate: new Date('2026-09-01T00:00:00Z'),
          exitDate: new Date('2027-08-31T23:59:59Z'),
          property: { name: 'A', price: 300 }
        },
        {
          propertyId: 'B',
          rent: 0,
          expenses: [],
          entryDate: new Date('2026-09-01T00:00:00Z'),
          exitDate: new Date('2027-08-31T23:59:59Z'),
          property: { name: 'B', price: 0 }
        }
      ];
      if (rnd() < 0.5) setShare('A', OCT, 30, false); // a row from before the marks: not followed
      at(CLOCK[today]);
      let c = Contract.create({
        begin: Date.parse('2026-09-01T00:00:00Z'),
        end: Date.parse('2027-08-31T23:59:59Z'),
        frequency: 'months',
        properties: props,
        buildings: [bld()],
        autoPayThroughTerm: NOV
      });
      const cur = () => Contract.currentTermOf('months');
      const recomputeAll = () => {
        c = Contract.update(c, { properties: props, buildings: [bld()] });
      };
      const trail = [];
      // the scan's own reading of a window: the unit's entry and exit hold the month
      const holds = (u, m) => {
        const p = props.find((x) => x.propertyId === u);
        return (
          DAY(m) >=
            new Date(p.entryDate.toISOString().slice(0, 7) + '-01T00:00:00Z') &&
          DAY(m) <= p.exitDate
        );
      };
      for (let step = 0; step < 12; step++) {
        const closedBefore = new Map(
          c.rents
            .filter((r) => Contract.isClosedRent(r, cur()))
            .map((r) => [
              r.term,
              JSON.stringify([
                r.buildingCharges,
                r.total.grandTotal - r.total.balance
              ])
            ])
        );
        const r = rnd();
        if (r < 0.36) {
          const u = pick(['A', 'B']);
          const m = pick([OCT, NOV, DEC]);
          const a = pick([0, 12, 30, 45]);
          setShare(u, m, a);
          recomputeAll();
          trail.push(`${u}${(m % 1e6) / 1e4}=${a}`);
        } else if (r < 0.45) {
          const m = pick([OCT, NOV, DEC]);
          const from = pick(['A', 'B']);
          const to = from === 'A' ? 'B' : 'A';
          const row = rows[from].find(
            (x) => x.term === m && x.expenseId === liveId
          );
          if (row) {
            const a = row.amount;
            setShare(from, m, 0);
            setShare(to, m, a);
            recomputeAll();
            trail.push(`move${(m % 1e6) / 1e4}`);
          }
        } else if (r < 0.52) {
          const kept = ['A', 'B'].flatMap((u) =>
            rows[u]
              .filter((x) => x.expenseId === liveId)
              .map((x) => [u, x.term, x.amount])
          );
          rows.A = rows.A.filter((x) => x.expenseId !== liveId);
          rows.B = rows.B.filter((x) => x.expenseId !== liveId);
          liveId = `power-${n}-${++gen}`;
          kept.forEach(([u, m, a]) => {
            if (rnd() < 0.7) setShare(u, m, a);
          });
          recomputeAll();
          trail.push('recreate');
        } else if (r < 0.58) {
          // a unit's dates corrected: B's entry moved to another month's first day (or back)
          const m = pick([term(202609), OCT, NOV, DEC]);
          props[1].entryDate = DAY(m);
          recomputeAll();
          trail.push(`B-from-${(m % 1e6) / 1e4}`);
        } else if (r < 0.74) {
          const t = cur();
          const rent = c.rents.find((x) => x.term === t);
          if (rent && !Contract.isClosedRent(rent, t)) {
            c = Contract.payTerm(c, String(t), {
              payments: [
                {
                  amount:
                    Math.round(
                      (rent.total.grandTotal - rent.total.payment) * 100
                    ) / 100,
                  type: 'cash',
                  date:
                    CLOCK[today].slice(8, 10) +
                    '/' +
                    CLOCK[today].slice(5, 7) +
                    '/' +
                    CLOCK[today].slice(0, 4),
                  reference: ''
                }
              ]
            });
            trail.push('pay');
          }
        } else if (r < 0.81) {
          const t = cur();
          const rent = c.rents.find((x) => x.term === t);
          if (rent && (rent.payments || []).length) {
            c = Contract.payTerm(c, String(t), { payments: [] });
            trail.push('unpay');
          }
        } else if (today < CLOCK.length - 1) {
          today++;
          at(CLOCK[today]);
          recomputeAll();
          trail.push('month');
        }
        count.steps++;
        const where = `#${n}.${step} ${trail.join(' ')}`;
        // 1. THE MONEY: per lineage and past month, over the units whose window holds it
        const lineage = (id) => String(id).split('-').slice(0, 2).join('-');
        if (c.rents.some((x) => !Contract.isClosedRent(x, cur()))) {
          for (const m of [OCT, NOV, DEC]) {
            if (m >= cur()) continue;
            const units = ['A', 'B'].filter((u) => holds(u, m));
            const rowsToday = units
              .flatMap((u) => rows[u].filter((x) => x.term === m))
              .reduce((s, x) => s + Math.round(x.amount * 100), 0);
            const held = c.rents
              .flatMap((x) =>
                (x.buildingCharges || []).filter(
                  (l) =>
                    units.includes(l.propertyId) &&
                    lineage(l.expenseId) === `power-${n}` &&
                    (l.forTerm ?? x.term) === m
                )
              )
              .reduce((s, l) => s + Math.round(l.amount * 100), 0);
            count.money++;
            if (rowsToday !== held) {
              count.moneyBad++;
              if (bad.length < 6)
                bad.push(
                  `money ${where} month ${m}: rows ${rowsToday} held ${held}`
                );
            }
          }
        }
        // 2. A CLOSED MONTH NEVER CHANGES (but the month a removed payment re-opened)
        const reopened = trail[trail.length - 1] === 'unpay' ? cur() : null;
        c.rents.forEach((x) => {
          if (
            x.term !== reopened &&
            closedBefore.has(x.term) &&
            JSON.stringify([
              x.buildingCharges,
              x.total.grandTotal - x.total.balance
            ]) !== closedBefore.get(x.term)
          ) {
            count.frozenBad++;
            if (bad.length < 6) bad.push(`frozen ${where} ${x.term}`);
          }
        });
        // 3. THE MARK: on a line with ids and a month it is for exactly when an EARLIER closed
        // rent holds a marked line of its key; never on a line of the month itself
        const closed = c.rents.filter((x) => Contract.isClosedRent(x, cur()));
        c.rents.forEach((R) =>
          (R.buildingCharges || []).forEach((L) => {
            if (!L || !L.expenseId || !L.propertyId || L.repairId) return;
            count.marks++;
            if (L.followsShare === true) count.difference++;
            if (!Number.isInteger(L.forTerm)) {
              if (L.followsShare !== undefined) count.markBad++;
              return;
            }
            const H = closed
              .filter((x) => x.term < R.term)
              .some((x) =>
                (x.buildingCharges || []).some(
                  (h) =>
                    h &&
                    h.propertyId === L.propertyId &&
                    h.expenseId === L.expenseId &&
                    (h.forTerm ?? x.term) === L.forTerm &&
                    (h.fromRow === true || h.followsShare === true)
                )
              );
            if (H !== (L.followsShare === true)) {
              count.markBad++;
              if (bad.length < 6)
                bad.push(`mark ${where} ${R.term} for ${L.forTerm}`);
            }
          })
        );
      }
    }
    process.stdout.write(`random histories: ${JSON.stringify(count)}\n`);
    expect(bad).toEqual([]);
    expect(count.difference).toBeGreaterThan(100);
    expect(count.money).toBeGreaterThan(5000);
  });
});

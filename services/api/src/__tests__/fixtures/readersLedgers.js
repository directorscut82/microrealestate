// Ledgers for the L1B-READERS tests (readersNoOp / readersFollowedLines / readersRefundRow /
// readersTakeBack):
// stored shapes as the database holds them, a random generator, and the SCANS the tests check
// the readers against — written here, from the order's words, never from carriedshares.ts.
// Synthetic data only: invented names, round amounts.

export const SEP = 2026090100;
export const OCT = 2026100100;
export const NOV = 2026110100;
export const DEC = 2026120100; // the current month
export const TERMS = [SEP, OCT, NOV, DEC];

export const E1 = {
  _id: 'e1',
  name: 'ΔΟΚΙΜΗ Ρεύμα',
  type: 'electricity_common',
  amount: 0,
  allocationMethod: 'general_thousandths',
  isRecurring: true,
  isVariable: true,
  startTerm: 2026010100,
  customAllocations: []
};
export const E2 = {
  ...E1,
  _id: 'e2',
  name: 'ΔΟΚΙΜΗ Νερό',
  type: 'water_common'
};
export const E3 = {
  ...E1,
  _id: 'e3',
  name: 'ΔΟΚΙΜΗ Θέρμανση',
  type: 'heating'
};
const EXPENSES = [E1, E2, E3];

// a line of a rent as the engine stores it: priced from a row (`fromRow`, both ids)
export const line = (amount, o = {}) => {
  const expense = EXPENSES.find((e) => e._id === (o.expenseId || 'e1')) || E1;
  return {
    description: expense.name,
    amount,
    buildingName: 'ΔΟΚΙΜΗ ΟΔΟΣ ΑΛΦΑ 1',
    type: expense.type,
    propertyId: o.propertyId || 'p1',
    expenseId: expense._id,
    ...(o.forTerm !== undefined ? { forTerm: o.forTerm } : {}),
    fromRow: true,
    ...(o.extra || {})
  };
};
// a DIFFERENCE line as the engine of order 6 will store it: the mark `followsShare: true`
export const diff = (amount, o = {}) =>
  line(amount, { ...o, extra: { followsShare: true, ...(o.extra || {}) } });
export const repairLine = (amount) => ({
  description: 'ΔΟΚΙΜΗ ΕΠΙΣΚΕΥΗ',
  amount,
  buildingName: 'ΔΟΚΙΜΗ ΟΔΟΣ ΑΛΦΑ 1',
  type: 'repair'
});
export const rent = (term, lines, paid = false) => ({
  term,
  total: { grandTotal: 300, payment: paid ? 300 : 0 },
  payments: paid ? [{ amount: 300 }] : [],
  buildingCharges: lines
});
let rowSeq = 0;
export const row = (term, amount, expenseId = 'e1') => ({
  _id: `row-${String(++rowSeq).padStart(6, '0')}`,
  term,
  amount,
  description: (EXPENSES.find((e) => e._id === expenseId) || E1).name,
  expenseId,
  repairId: null,
  carry: true
});
export const tenantOf = (id, name, windows, rents) => ({
  _id: id,
  name,
  frequency: 'months',
  properties: windows.map(([propertyId, from, to]) => ({
    propertyId,
    entryDate: new Date(`${from}T00:00:00Z`),
    exitDate: new Date(`${to}T23:59:59Z`)
  })),
  rents
});

// ── the named cases of the preparation (PREP-READERS §2.1), as stored ledgers ───────────────
// units: [{ propertyId, thousandths, rows }]; tenants as stored; the unit's tenant of DECEMBER
export function namedCases() {
  const LEASE = [['p1', '2026-11-01', '2027-10-31']];
  const one = (rows, rents, expenses = [E1]) => ({
    expenses,
    units: [{ propertyId: 'p1', thousandths: 1000, rows, holder: 't1' }],
    tenants: [tenantOf('t1', 'ΔΟΚΙΜΗ ΑΛΦΑ', LEASE, rents)]
  });
  return {
    // −16 beside 20 (absorbed)
    A: one(
      [row(NOV, 4), row(DEC, 20)],
      [
        rent(NOV, [line(20)], true),
        rent(DEC, [line(20), diff(-16, { forTerm: NOV })])
      ]
    ),
    // −50 beside 20 (an excess)
    B: one(
      [row(NOV, 20), row(DEC, 20)],
      [
        rent(NOV, [line(70)], true),
        rent(DEC, [line(20), diff(-50, { forTerm: NOV })])
      ]
    ),
    // −40 alone: November's row set to 0
    C: one(
      [row(NOV, 0)],
      [rent(NOV, [line(40)], true), rent(DEC, [diff(-40, { forTerm: NOV })])]
    ),
    // −40 alone: November's row deleted
    C2: one(
      [],
      [rent(NOV, [line(40)], true), rent(DEC, [diff(-40, { forTerm: NOV })])]
    ),
    // two credits and two expense lines with a repair between
    D: one(
      [row(NOV, 4), row(NOV, 20, 'e2'), row(DEC, 20), row(DEC, 25, 'e2')],
      [
        rent(NOV, [line(20), line(30, { expenseId: 'e2' })], true),
        rent(DEC, [
          line(20),
          repairLine(30),
          line(25, { expenseId: 'e2' }),
          diff(-16, { forTerm: NOV }),
          diff(-10, { expenseId: 'e2', forTerm: NOV })
        ])
      ],
      [E1, E2]
    ),
    // two tenants of one unit across the months: ΑΛΦΑ held p1 in November, p2 from December;
    // ΒΗΤΑ holds p1 from December; the credit for p1's November is on ΑΛΦΑ's December
    G: {
      expenses: [E1],
      units: [
        {
          propertyId: 'p1',
          thousandths: 500,
          rows: [row(NOV, 4), row(DEC, 20)],
          holder: 't2'
        },
        {
          propertyId: 'p2',
          thousandths: 500,
          rows: [row(NOV, 4), row(DEC, 20)],
          holder: 't1'
        }
      ],
      tenants: [
        tenantOf(
          't1',
          'ΔΟΚΙΜΗ ΑΛΦΑ',
          [
            ['p1', '2026-11-01', '2026-11-30'],
            ['p2', '2026-12-01', '2027-10-31']
          ],
          [
            rent(NOV, [line(20)], true),
            rent(DEC, [
              line(20, { propertyId: 'p2' }),
              diff(-16, { forTerm: NOV })
            ])
          ]
        ),
        tenantOf(
          't2',
          'ΔΟΚΙΜΗ ΒΗΤΑ',
          [['p1', '2026-12-01', '2027-11-30']],
          [rent(DEC, [line(20)])]
        )
      ]
    },
    // the only bill of November taken back: the row 0, its 20 back on December
    H: one(
      [row(NOV, 0), row(DEC, 20)],
      [
        rent(NOV, [line(20)], true),
        rent(DEC, [line(20), diff(-20, { forTerm: NOV })])
      ]
    ),
    // the second of two bills (20 + 10) taken back: the row 10, the 20 back on December
    H2: one(
      [row(NOV, 10), row(DEC, 20)],
      [
        rent(NOV, [line(30)], true),
        rent(DEC, [line(20), diff(-20, { forTerm: NOV })])
      ]
    )
  };
}

// The building as the page has it for `term`: each unit with its rows and its tenant of that
// month (the page shows the unit's tenant of today for every month: so does the main branch)
export function buildingOf(world) {
  return {
    _id: 'b1',
    name: 'ΔΟΚΙΜΗ ΟΔΟΣ ΑΛΦΑ 1',
    atakPrefix: '011172',
    units: world.units.map((u, i) => ({
      _id: `unit-${u.propertyId}`,
      propertyId: u.propertyId,
      atakNumber: `0112233445${i}`,
      isManaged: true,
      surface: 80,
      generalThousandths: u.thousandths,
      heatingThousandths: 0,
      elevatorThousandths: 0,
      owners: [],
      monthlyCharges: u.rows,
      property: { name: `ΔΟΚΙΜΗ Δ-${u.propertyId}` },
      tenant: u.holder
        ? {
            _id: u.holder,
            name: world.tenants.find((t) => t._id === u.holder)?.name
          }
        : null
    })),
    expenses: world.expenses,
    address: {},
    blockStreets: [],
    hasElevator: false,
    hasCentralHeating: false,
    contractors: [],
    repairs: []
  };
}

export const ledgerInput = (world, term, currentTerm = DEC) => ({
  term,
  currentTerm,
  buildingName: 'ΔΟΚΙΜΗ ΟΔΟΣ ΑΛΦΑ 1',
  units: world.units.map((u) => ({ propertyId: u.propertyId, rows: u.rows })),
  expenseIds: world.expenses.map((e) => e._id),
  billedLiveNames: [],
  tenants: world.tenants
});

// ── a small deterministic random generator ────────────────────────────────────────────────
export function rng(seed) {
  let s = seed >>> 0 || 1;
  const next = () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
  return {
    next,
    int: (a, b) => a + Math.floor(next() * (b - a + 1)),
    pick: (list) => list[Math.floor(next() * list.length)],
    chance: (p) => next() < p
  };
}

// A random world: 1–3 tenants, 1–2 units, 1–3 expenses, 1–4 months (the last the current one).
// `mark`: some lines of an earlier month carry the mark of a difference line; without, NONE
// does, and the world holds everything else: lines below 0, lines of one key on several rents,
// lines for an earlier month of any sign, priced from a row or not, rents in any order, two
// rents of one term, amounts as text or garbage, a unit whose id holds «|».
export function randomWorld(seed, { mark = false } = {}) {
  const r = rng(seed);
  const months = TERMS.slice(4 - r.int(1, 4));
  const currentTerm = months[months.length - 1];
  const expenses = EXPENSES.slice(0, r.int(1, 3));
  const unitIds = (
    mark ? ['p1', 'p2'] : r.chance(0.2) ? ['p|x', 'p1'] : ['p1', 'p2']
  ).slice(0, r.int(1, 2));
  const money = () => Math.round(r.int(1, 10000)) / 100; // 0,01 to 100
  const odd = () =>
    mark
      ? money()
      : r.pick([
          money(),
          money(),
          money(),
          -money(),
          0,
          '12.5',
          'abc',
          '-Infinity',
          null
        ]);
  const units = unitIds.map((propertyId) => ({
    propertyId,
    thousandths: Math.round(1000 / unitIds.length),
    rows: months.flatMap((term) =>
      expenses
        .filter(() => r.chance(0.8))
        .flatMap((e) => {
          const one = row(
            term,
            r.chance(0.1) ? 0 : !mark && r.chance(0.05) ? -money() : money(),
            e._id
          );
          // two rows of one unit, expense and month
          return !mark && r.chance(0.05)
            ? [one, row(term, money(), e._id)]
            : [one];
        })
    ),
    holder: null
  }));
  const tenants = [];
  const nTenants = r.int(1, 3);
  for (let i = 0; i < nTenants; i++) {
    const id = `t${i + 1}`;
    const mine = unitIds.filter(() => r.chance(0.7));
    if (!mine.length) mine.push(r.pick(unitIds));
    const windows = mine.map((p) => [
      p,
      '2026-09-01',
      r.chance(0.2) ? '2026-10-31' : '2027-08-31'
    ]);
    const rents = months.map((term) => {
      const lines = [];
      for (const p of mine)
        for (const e of expenses) {
          if (r.chance(0.75)) {
            const l = line(r.chance(0.1) ? odd() : money(), {
              propertyId: p,
              expenseId: e._id
            });
            if (r.chance(0.2)) delete l.fromRow;
            lines.push(l);
          }
          // lines for EARLIER months on this rent: a carried share, a second row's, a typed one…
          const earlier = months.filter((m) => m < term);
          for (let k = 0; earlier.length && k < 2 && r.chance(0.35); k++) {
            const forTerm = r.pick(earlier);
            const amount = r.chance(0.5)
              ? -money()
              : r.chance(0.1)
                ? odd()
                : money();
            const l = line(amount, {
              propertyId: p,
              expenseId: e._id,
              forTerm
            });
            if (r.chance(0.3)) delete l.fromRow;
            if (mark && r.chance(0.6) && Math.round(Number(amount) * 100) !== 0)
              l.followsShare = true;
            lines.push(l);
          }
        }
      if (r.chance(0.2))
        lines.splice(r.int(0, lines.length), 0, repairLine(money()));
      if (r.chance(0.1))
        lines.push(line(-money(), { propertyId: r.pick(mine) })); // a line typed below 0
      if (!mark && r.chance(0.05)) lines.push(null);
      return rent(term, lines, term < currentTerm || r.chance(0.3));
    });
    // two rents of one term
    if (!mark && r.chance(0.1)) rents.push(structuredClone(r.pick(rents)));
    // rents in any order
    if (r.chance(0.3)) rents.reverse();
    tenants.push(tenantOf(id, `ΔΟΚΙΜΗ ${i + 1}`, windows, rents));
  }
  units.forEach((u) => {
    const holder = tenants.find((t) =>
      t.properties.some((p) => p.propertyId === u.propertyId)
    );
    u.holder = holder ? holder._id : null;
  });
  return { expenses, units, tenants, months, currentTerm };
}

// ── the scans: the order's words, line by line ───────────────────────────────────────────
const cents = (v) => Math.round((Number(v) || 0) * 100);
const termOf = (v) =>
  typeof v === 'number'
    ? v
    : typeof v === 'string' && /^\d{10}$/.test(v)
      ? Number(v)
      : null;

// THE MARK, as the order words it: `followsShare: true` on a line that is not a repair's, carries
// its unit, its expense and the month it is for, and holds a finite amount not 0 in cents.
export const carriesTheMark = (l) =>
  !!l &&
  typeof l === 'object' &&
  l.followsShare === true &&
  !l.repairId &&
  l.type !== 'repair' &&
  !!l.propertyId &&
  !!l.expenseId &&
  Number.isInteger(l.forTerm) &&
  Number.isFinite(Number(l.amount)) &&
  Math.round(Number(l.amount) * 100) !== 0;

// Every share line of a tenant (not a repair), with its rent's term, its key, whether it was
// priced from a row and whether it is a difference line; in the order they are stored.
export function scanLines(tenant) {
  const out = [];
  for (const r of Array.isArray(tenant?.rents) ? tenant.rents : []) {
    const rentTerm = termOf(r?.term);
    if (rentTerm === null) continue;
    for (const l of Array.isArray(r.buildingCharges) ? r.buildingCharges : []) {
      if (!l || typeof l !== 'object' || l.repairId || l.type === 'repair')
        continue;
      const month =
        l.expenseId && Number.isInteger(l.forTerm) ? l.forTerm : rentTerm;
      out.push({
        raw: l,
        rentTerm,
        month,
        key: [String(l.propertyId ?? ''), String(l.expenseId ?? ''), month],
        priced: l.fromRow === true && !!l.propertyId && !!l.expenseId,
        difference: carriesTheMark(l),
        cents: cents(l.amount)
      });
    }
  }
  return out;
}
const sameKey = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

// What a share's `held` / `followed` must be: nothing unless its key has a difference line.
export function scanFields(tenant, key) {
  const lines = scanLines(tenant).filter((l) => sameKey(l.key, key));
  const later = lines
    .filter((l) => l.difference)
    .map((l, at) => ({ l, at }))
    .sort((a, b) => a.l.rentTerm - b.l.rentTerm || a.at - b.at)
    .map(({ l }) => ({ term: l.rentTerm, amount: l.cents / 100 }));
  if (!later.length) return {};
  return {
    held:
      lines
        .filter((l) => l.priced || l.difference)
        .reduce((s, l) => s + l.cents, 0) / 100,
    followed: later
  };
}

// The difference lines of a tenant, as the scan finds them
export const scanDifferences = (tenant) =>
  scanLines(tenant).filter((l) => l.difference);

// The ledger without its lines carrying the mark. A copy; the world given is not touched.
export function withoutTheMarked(world) {
  const copy = structuredClone(world);
  for (const t of copy.tenants)
    for (const r of t.rents || [])
      if (Array.isArray(r.buildingCharges))
        r.buildingCharges = r.buildingCharges.filter((l) => !carriesTheMark(l));
  return copy;
}

// a ledger without one line carrying the mark
export const isUnmarked = (world) =>
  world.tenants.every((t) =>
    (t.rents || []).every((r) =>
      (r.buildingCharges || []).every((l) => !l || l.followsShare === undefined)
    )
  );

// the renter rows of a month as the engine's breakdown lists them, for the units' rows
export function pageRows(world, term) {
  const rows = [];
  for (const u of world.units) {
    if (!u.holder) continue;
    for (const r of u.rows.filter((x) => Number(x.term) === term)) {
      const e = world.expenses.find((x) => x._id === r.expenseId);
      rows.push({
        expenseId: r.expenseId,
        expenseName: e?.name,
        expenseType: e?.type,
        allocationMethod: 'general_thousandths',
        propertyId: u.propertyId,
        propertyName: `ΔΟΚΙΜΗ Δ-${u.propertyId}`,
        recipient: 'renter',
        recipientName: world.tenants.find((t) => t._id === u.holder)?.name,
        amount: r.amount,
        basis: { kind: 'none' }
      });
    }
  }
  return rows;
}

// The main branch's rentLinesHolding (22bbba21), written out: the lines of the expense and month
// on the building's units, above 0, summed per tenant, unit and «closed».
export function mainHeld(tenants, units, expenseId, term, isClosed) {
  const out = [];
  for (const t of tenants) {
    const lines = scanLines(t).filter(
      (l) =>
        String(l.raw.expenseId ?? '') === expenseId &&
        l.month === term &&
        units.has(String(l.raw.propertyId ?? '')) &&
        (Number(l.raw.amount) || 0) > 0
    );
    for (const l of lines) {
      const r = t.rents.find((x) => Number(x?.term) === l.rentTerm);
      if (!r) continue;
      const closed = isClosed(r);
      const same = out.find(
        (h) =>
          h.tenantId === String(t._id) &&
          h.propertyId === String(l.raw.propertyId) &&
          h.closed === closed
      );
      if (same) {
        same.held += Number(l.raw.amount) || 0;
        continue;
      }
      out.push({
        tenantId: String(t._id),
        tenantName: String(t.name ?? ''),
        propertyId: String(l.raw.propertyId),
        term: l.rentTerm,
        amount: 0,
        held: Number(l.raw.amount) || 0,
        closed
      });
    }
  }
  return out;
}

// «closed», as contract.ts says it for the tests' ledgers: a month before the current one, or
// the current one paid in full
export const closedBefore = (current) => (r) =>
  Number(r?.term) < current ||
  (Number(r?.term) === current &&
    (r?.total?.grandTotal || 0) > 0 &&
    (r?.payments || []).reduce((s, p) => s + (Number(p?.amount) || 0), 0) >=
      (r?.total?.grandTotal || 0) - 0.01);

// L1B-ENDED (order 6c): a page's answer (placeTenantShares) without what that order adds. A share
// whose figure changed with no open rent left carries `followedNowhere`, and its row lists its
// billing to say so, where the row needed no word before. Taken out: the field, and then the
// billing of a row whose every entry reads as the main branch's «as shown» (billed on its month
// at the row's amount, no difference line). Everything else is left as it is.
export function withoutLeaseEnded(placed) {
  const rows = (placed?.rows || []).map((row) => {
    if (!Array.isArray(row.billing)) return row;
    if (!row.billing.some((b) => b && b.followedNowhere)) return row;
    const billing = row.billing.map(({ followedNowhere: _n, ...b }) => b);
    const asShown = billing.every(
      (b) =>
        b.status === 'billed' &&
        !b.followed &&
        Math.abs((b.billedAmount ?? 0) - (Number(row.amount) || 0)) < 0.005
    );
    if (!asShown) return { ...row, billing };
    const { billing: _b, ...bare } = row;
    return bare;
  });
  return { ...placed, rows };
}
// …and whether it carried one
export const saysLeaseEnded = (placed) =>
  (placed?.rows || []).some(
    (row) =>
      Array.isArray(row.billing) &&
      row.billing.some((b) => b && b.followedNowhere)
  );

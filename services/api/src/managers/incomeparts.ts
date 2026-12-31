// Which part of a tenant's money is the owner's INCOME and which part is only passing through.
//
// A month's bill holds rent lines, the expenses charged with the rent and `buildingCharges[]`:
// the κοινόχρηστα (and the repair shares) the tenant pays for the building's shared expenses.
// Those pass through to the providers; they are not income. «Pass-through» below is exactly
// the `buildingCharges[]` lines. VAT, an extra charge and a discount stay where each place has
// always put them: with the income.
//
// ONE attribution per ledger, at line level, answers every question an income figure asks. The
// months are taken in order, as the money arrived:
//   · a credit carried into a month (what an earlier payment paid beyond its own bills) has
//     already paid that month's lines, in the order a payment pays them (rentmanager
//     `_computeOwedLines`): the rent, the expenses charged with the rent, the building charges in
//     stored order, VAT, the extra charge;
//   · then the month's payments: a stored `allocation` reduces the line it names, UP TO THE ROOM
//     THAT LINE STILL HAS (the payment window's «Πριν / Μετά»);
//   · money that names no line — no allocation, the part of an allocation that finds no room, a
//     `previousBalance` entry — settles the OLDEST unpaid bill first, in the same line order.
// A CREDIT LINE (a negative building line: a building's bill fell after the month it was for had
// closed; L1B) is read through its TWIN (R18): the same ledger where, on that month, the expense
// lines hold what is left of them once the month's negative EXPENSE lines (never a repair's, as
// rentmanager `_negativeExpenseSum`) are taken off them, each first off the lines of its own unit
// and expense, what is left of them in stored order, as `_computeOwedLines` takes them off
// (L1B-OWNEXP; a negative line and a line brought to 0 read 0, in place); and where what they
// cannot absorb, THE EXCESS, is a payment: the bill and the paid total higher by it, and the month's
// FIRST payment one of the excess, dated the first day of its term, naming the month's own lines in
// the order a payment pays them (each up to its amount; what finds none names nothing). Every
// figure below is the twin's, except that pass-through billed, cash and due are the twin's MINUS
// the excess (handed back: they may read below 0), the month's `bill` is the twin's minus the
// excess too (so that bill − billed pass-through, its income, is the twin's), and its `payments`
// are the twin's without that first one. A ledger without a negative expense line is its own twin,
// and so is a row the main branch cannot read as the bill of a month: its `total.grandTotal` holds
// no figure (R20), or its `term` holds no whole YYYYMMDDHH figure naming a real day, hour 00 to 23
// (R23); such a row
// is left exactly as stored, its negative lines read as the main branch reads them. The excess's
// payment is dated the first day of the term as that figure gives it, never from the stored text.
// From that one pass, per row:
//   · cashPassThrough: of the money recorded on the row, what paid building-charge lines;
//   · leftPassThrough: what is left of the row's building-charge lines (`left`: of every kind of
//     line);
//   · billedPassThrough: the row's building-charge lines (never more than its bill);
//   · duePassThrough: of the month's bill AFTER the credit carried into it (its negative
//     `total.balance`), before its own payments, what its building-charge lines still ask. The
//     credit pays the rent first, so it is never more than the bill after credit, which is what
//     the month's whole «due» figures carry.
// The rest of a figure is income. Nothing is stored: it is derived when read.
//
// WHAT A TENANT OWES is not worked out here: it stays `owedByMonth`, one running account in which
// the money settles the oldest bill first. For any bound T a screen uses (the months that have
// come, up to the end of the year viewed), the part of that debt which is pass-through is
// Σ(rows ≤ T) leftPassThrough, never more than Σ(rows ≤ T) owedByMonth; income owed(≤T) is the
// rest. `owedPassThrough` is that, month by month: the amount the running sum of
// `leftPassThrough` (oldest month first) adds beyond the debt already counted, so that for every
// T the rows up to T add up to the clamp. With no stored allocation anywhere a month's own
// `leftPassThrough` is never more than its own debt and `owedPassThrough` is `leftPassThrough`.
//
// Amounts are worked in whole cents so that no sum drifts.

type AnyRecord = Record<string, unknown>;
type Row = {
  term?: unknown;
  total?: {
    grandTotal?: unknown;
    balance?: unknown;
    payment?: unknown;
    vat?: unknown;
  } | null;
  preTaxAmounts?: unknown;
  charges?: unknown;
  buildingCharges?: unknown;
  vats?: unknown;
  debts?: unknown;
  payments?: unknown;
};

// What is left of each kind of line of a row, in euros.
export type LeftByKind = {
  rent: number;
  propertyCharge: number;
  buildingCharge: number;
  repair: number;
  vat: number;
  extracharge: number;
};

export type RowIncomeParts = {
  term: number | null;
  // The row's own bill (its total without what it carried in), in euros: never negative, except on
  // a row holding a credit line's excess larger than its bill (the twin's bill less the excess).
  bill: number;
  // The money recorded on this row that paid pass-through lines (all payments, euros).
  cashPassThrough: number;
  // The same per payment, in the order of the row's `payments`.
  payments: number[];
  // The pass-through lines of this row's own bill; never more than the bill.
  billedPassThrough: number;
  // Of the month's bill after the credit carried into it, what its pass-through lines still ask.
  duePassThrough: number;
  // What is left of those lines once every payment of the ledger is attributed.
  leftPassThrough: number;
  // Only on a row holding a credit line's excess: of cashPassThrough, the excess handed back (minus
  // the excess, plus what of it paid pass-through lines). cashPassThrough = this + Σ payments when
  // the row's payments explain its paid total (a paid total with no payments list pays lines too).
  excessPassThrough?: number;
  // What is left of each kind of line (the rent includes what no line explains).
  left: LeftByKind;
  // The pass-through part of the month's debt (owedByMonth), see above; 0 for a month that has
  // not come.
  owedPassThrough: number;
};

type Category = keyof LeftByKind;
// A place money can go, one line of a bill: what a payment pays is taken out of its `room`.
type Lane = { category: Category; key: string; amount: number; room: number };
type Entry = { category: string; lineKey: string; amount: number };
type Unit = {
  // index in the row's payments, or null for the part of total.payment no payment explains
  paymentIndex: number | null;
  amount: number;
  entries: Entry[];
  // paid on the lines it names
  placed: number;
  // what it paid on building-charge lines, named or poured
  onBuilding: number;
};
type Prepared = {
  index: number;
  term: number;
  bill: number;
  paid: number;
  credit: number;
  // what the building lines ask once the credit carried in has paid its share (see prepare)
  dueBuilding: number;
  // a month that has not come: its money cannot pay the months that have
  ahead: boolean;
  // the lines of the bill, in the order a payment pays them
  lanes: Lane[];
  units: Unit[];
};

const NAMING = new Set([
  'rent',
  'propertyCharge',
  'expenses',
  'buildingCharge',
  'repair',
  'repairs',
  'vat',
  'extracharge'
]);
const isBuilding = (lane: Lane) =>
  lane.category === 'buildingCharge' || lane.category === 'repair';

const cents = (value: unknown): number =>
  Math.round((Number(value) || 0) * 100);

const figure = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

// A month's own bill, as owedbymonth.ts reads it: its total without what it carried in. A row
// whose total holds no figure says nothing about its bill.
const ownOf = (rent: Row): number => {
  const total = figure(rent.total?.grandTotal);
  return total === null
    ? 0
    : Math.round((total - (Number(rent.total?.balance) || 0)) * 100) / 100;
};

const sumOfAmounts = (list: unknown, onlyPositive = true): number =>
  Array.isArray(list)
    ? list.reduce((s: number, x: AnyRecord | null) => {
        const c = cents(x?.amount);
        return s + (onlyPositive ? Math.max(0, c) : c);
      }, 0)
    : 0;

// The key a payment's allocation names a building line by (chargecarry.ts `buildingLineKey`): its
// position, or for a share carried in from another month what it is.
const lineKeyOf = (line: AnyRecord | null, index: number): string =>
  Number.isInteger(line?.forTerm) && line?.expenseId && line?.propertyId
    ? `building:${line.propertyId}:${line.expenseId}:${String(
        Math.floor((line.forTerm as number) / 10000) % 10000
      ).padStart(4, '0')}`
    : `building:${index}`;

// The positive lines of an array of `{ amount }`, with the position they are named by.
const positiveLines = (
  list: unknown
): { index: number; line: AnyRecord; amount: number }[] =>
  (Array.isArray(list) ? (list as AnyRecord[]) : [])
    .map((line, index) => ({ index, line, amount: cents(line?.amount) }))
    .filter((l) => l.amount > 0);

function prepare(rent: Row, index: number, term: number): Prepared {
  const own = Math.round(ownOf(rent) * 100);
  const bill = Math.max(0, own);
  // the building lines, as rentmanager _computeOwedLines lists them; a bill smaller than its
  // lines (a discount) cuts the last ones, never the rent
  let budget = bill;
  const building: Lane[] = [];
  for (const { index: i, line, amount } of positiveLines(
    rent.buildingCharges
  )) {
    const room = Math.min(amount, budget);
    if (room <= 0) continue;
    budget -= room;
    building.push({
      category: line.type === 'repair' ? 'repair' : 'buildingCharge',
      key: lineKeyOf(line, i),
      amount: room,
      room
    });
  }
  const buildingTotal = bill - budget;
  // VAT, then the extra charge, last in a bill; a bill that holds less pays them last
  const vatTotal = Number(rent.total?.vat);
  const vat = Math.max(
    0,
    vatTotal ? cents(vatTotal) : sumOfAmounts(rent.vats, false)
  );
  const extra = Math.max(0, sumOfAmounts(rent.debts, false));
  const other = Math.min(bill - buildingTotal, vat + extra);
  const vatRoom = Math.min(other, vat);
  // the rent, then the expenses charged with it: what the bill holds beyond the building charges,
  // VAT and the extra charge (a discount takes from the rent first), and what no line explains
  let incomeBudget = bill - buildingTotal - other;
  const income: Lane[] = [];
  for (const [category, key, list] of [
    ['rent', 'preTax', rent.preTaxAmounts],
    ['propertyCharge', 'charges', rent.charges]
  ] as const) {
    for (const { index: i, amount } of positiveLines(list)) {
      const room = Math.min(amount, incomeBudget);
      if (room <= 0) continue;
      incomeBudget -= room;
      income.push({ category, key: `${key}:${i}`, amount: room, room });
    }
  }
  if (incomeBudget > 0) {
    income.push({
      category: 'rent',
      key: 'unexplained',
      amount: incomeBudget,
      room: incomeBudget
    });
  }
  // what the building lines ask once the credit the row carries in (its negative balance) has paid
  // its share, the rent first: the figure the month's whole «due» carries
  let carried = Math.max(0, -cents(rent.total?.balance));
  carried -= Math.min(
    carried,
    income.reduce((n, l) => n + l.amount, 0)
  );
  let dueBuilding = 0;
  for (const lane of building) {
    const taken = Math.min(carried, lane.amount);
    carried -= taken;
    dueBuilding += lane.amount - taken;
  }
  const lanes: Lane[] = [...income, ...building];
  if (vatRoom > 0)
    lanes.push({ category: 'vat', key: 'vat', amount: vatRoom, room: vatRoom });
  if (other - vatRoom > 0) {
    lanes.push({
      category: 'extracharge',
      key: 'extracharge',
      amount: other - vatRoom,
      room: other - vatRoom
    });
  }
  const paid = cents(rent.total?.payment);
  const payments = Array.isArray(rent.payments)
    ? (rent.payments as AnyRecord[])
    : [];
  const units: Unit[] = payments.map((p, i) => ({
    paymentIndex: i,
    amount: Math.max(0, cents(p?.amount)),
    entries: (Array.isArray(p?.allocation) ? (p.allocation as AnyRecord[]) : [])
      .map((a) => ({
        category: String(a?.category || ''),
        lineKey: String(a?.lineKey ?? ''),
        amount: cents(a?.amount)
      }))
      .filter((e) => NAMING.has(e.category) && e.amount > 0),
    placed: 0,
    onBuilding: 0
  }));
  const explained = payments.reduce((s, p) => s + cents(p?.amount), 0);
  // a row that holds a total.payment its payments do not explain (no payments list at all, in a
  // ledger kept short): that money names no line
  if (paid > explained) {
    units.push({
      paymentIndex: null,
      amount: paid - explained,
      entries: [],
      placed: 0,
      onBuilding: 0
    });
  }
  return {
    index,
    term,
    bill,
    paid,
    credit: Math.max(0, -own),
    dueBuilding,
    ahead: false,
    lanes,
    units
  };
}

// Pays `want` on the lines `matches` names, in the order of the bill, as far as they have room.
function payLines(
  row: Prepared,
  want: number,
  matches: (l: Lane) => boolean
): { placed: number; building: number } {
  let placed = 0;
  let building = 0;
  for (const lane of row.lanes) {
    if (placed >= want) break;
    if (!matches(lane)) continue;
    const take = Math.min(want - placed, lane.room);
    lane.room -= take;
    placed += take;
    if (isBuilding(lane)) building += take;
  }
  return { placed, building };
}

// Money that names a line pays that line, as far as the line's room and the payment allow; what
// finds no room names nothing and is poured with the rest.
function placeNamedMoney(row: Prepared): void {
  for (const unit of row.units) {
    for (const entry of unit.entries) {
      const want = Math.min(entry.amount, unit.amount - unit.placed);
      if (want <= 0) break;
      let matches: (l: Lane) => boolean;
      if (entry.category === 'expenses') {
        // the legacy aggregate: the charges with the rent, then the non-repair building lines
        const charges = payLines(
          row,
          want,
          (l) => l.category === 'propertyCharge'
        );
        const more = payLines(
          row,
          want - charges.placed,
          (l) => l.category === 'buildingCharge'
        );
        unit.placed += charges.placed + more.placed;
        unit.onBuilding += more.building;
        continue;
      }
      if (entry.category === 'repairs') {
        matches = (l) => l.category === 'repair';
      } else if (entry.lineKey) {
        // the line the key names, and no other; a key of a line that is gone names nothing
        matches = (l) => l.key === entry.lineKey;
      } else {
        matches = (l) => l.category === entry.category;
      }
      const { placed, building } = payLines(row, want, matches);
      unit.placed += placed;
      unit.onBuilding += building;
    }
  }
}

// The months in order, as the money arrived. Money that names a line (placeNamedMoney) pays that
// line first; the rest pours over the lines still free, oldest bill first and, inside a bill, in
// the order a payment pays them, and what the bills up to the month do not take goes on to the
// months after it: that is the credit those months carry in, which pays their lines BEFORE their
// own payments (named or not) are counted. Money of a month that has not come stays with the
// months that have not come. Whatever finds no room at all (an overpayment) pays nothing and
// stays income.
function settle(rows: Prepared[]): void {
  const lanes: Lane[] = [];
  const first = new Map<Prepared, number>();
  for (const row of rows) {
    first.set(row, lanes.length);
    lanes.push(...row.lanes);
  }
  const ahead = rows.find((r) => r.ahead);
  const aheadFrom = ahead ? (first.get(ahead) as number) : lanes.length;
  const pourOver = (amount: number, from: number, unit: Unit | null) => {
    let left = amount;
    for (let at = from; left > 0 && at < lanes.length; at++) {
      const take = Math.min(left, lanes[at].room);
      if (take <= 0) continue;
      lanes[at].room -= take;
      left -= take;
      if (unit && isBuilding(lanes[at])) unit.onBuilding += take;
    }
  };
  for (const row of rows) {
    const from = row.ahead ? aheadFrom : 0;
    // a month whose own bill is negative is money in the tenant's favour (owedbymonth.ts)
    if (row.credit > 0) pourOver(row.credit, from, null);
    placeNamedMoney(row);
    for (const unit of row.units)
      pourOver(unit.amount - unit.placed, from, unit);
  }
}

const sumRoom = (row: Prepared, matches: (l: Lane) => boolean): number =>
  row.lanes.filter(matches).reduce((s, l) => s + l.room, 0);

// The twin of a ledger (see the header): `rows` aligned with the input, `excess` in cents per row.
// A row has a twin only if the main branch can read it as the bill of a month (R20, R23): its
// `total.grandTotal` holds a figure, and its `term` holds one (as `figure` reads it: a finite
// number, or text holding one) that is a whole YYYYMMDDHH naming a real calendar day, hour 00 to 23.
// Any other row is left exactly as stored: no netting, no excess. The excess's payment is dated
// from that figure's digits (DD/MM/YYYY), never from the stored text.
export function _twinOf(
  rents: ReadonlyArray<Row | null | undefined> | null | undefined
): { rows: (Row | null | undefined)[]; excess: number[] } {
  const list = rents || [];
  const excess = list.map(() => 0);
  const rows = list.map((rent, index) => {
    const lines = Array.isArray(rent?.buildingCharges)
      ? (rent!.buildingCharges as AnyRecord[])
      : [];
    let credit = lines.reduce(
      (s: number, l: AnyRecord | null) =>
        l?.type === 'repair' ? s : s + Math.max(0, -cents(l?.amount)),
      0
    );
    // R23: the term as the main branch reads it (`figure`), a whole YYYYMMDDHH naming a real day
    const t = figure(rent?.term);
    const digits =
      t !== null && Number.isInteger(t) && t >= 1e9 && t < 1e10
        ? String(t)
        : '';
    const [y, m, d, h] = [0, 4, 6, 8].map((at) =>
      Number(digits.slice(at, at === 0 ? 4 : at + 2))
    );
    const realDay =
      digits !== '' &&
      m >= 1 &&
      m <= 12 &&
      d >= 1 &&
      d <= new Date(Date.UTC(y, m, 0)).getUTCDate() &&
      h <= 23;
    // R20, R23: a row the main branch cannot read as the bill of a month is its own twin
    if (
      !rent ||
      credit <= 0 ||
      figure(rent.total?.grandTotal) === null ||
      !realDay
    )
      return rent;
    // L1B-OWNEXP: each negative expense line first off the month's expense lines of its OWN unit
    // and expense (`propertyId` and `expenseId`; a line without them matches none), in stored
    // order among them; what is left of them, off the expense lines in stored order, as
    // rentmanager `_ownExpenseFirst` and `_computeOwedLines` take them off
    const room = lines.map((l) =>
      !l || l.type === 'repair' ? 0 : Math.max(0, cents(l.amount))
    );
    const keyOf = (l: AnyRecord | null) =>
      l?.propertyId && l?.expenseId
        ? JSON.stringify([String(l.propertyId), String(l.expenseId)])
        : null;
    lines.forEach((l) => {
      if (!l || l.type === 'repair' || cents(l.amount) >= 0) return;
      const key = keyOf(l);
      if (key === null) return;
      let need = -cents(l.amount);
      lines.forEach((m, j) => {
        if (need <= 0 || !m || m.type === 'repair' || keyOf(m) !== key) return;
        const used = Math.min(need, room[j]);
        room[j] -= used;
        need -= used;
        credit -= used;
      });
    });
    const netted = lines.map((l, j) => {
      if (!l || l.type === 'repair') return l;
      const used = Math.min(credit, room[j]);
      credit -= used;
      return { ...l, amount: (room[j] - used) / 100 };
    });
    excess[index] = credit;
    const twin: Row = { ...rent, buildingCharges: netted };
    if (credit <= 0) return twin;
    // the excess as the month's first payment, naming its own lines in the order a payment pays them
    const allocation: AnyRecord[] = [];
    let left = credit;
    const name = (category: string, lineKey: string, amount: number) => {
      const take = Math.min(left, amount);
      if (take <= 0) return;
      allocation.push({ category, lineKey, amount: take / 100 });
      left -= take;
    };
    for (const { index: i, amount } of positiveLines(rent.preTaxAmounts))
      name('rent', `preTax:${i}`, amount);
    for (const { index: i, amount } of positiveLines(rent.charges))
      name('propertyCharge', `charges:${i}`, amount);
    for (const { index: i, line, amount } of positiveLines(netted))
      name(
        line.type === 'repair' ? 'repair' : 'buildingCharge',
        lineKeyOf(line, i),
        amount
      );
    name(
      'vat',
      'vat',
      cents(rent.total?.vat) || sumOfAmounts(rent.vats, false)
    );
    name('extracharge', 'extracharge', sumOfAmounts(rent.debts, false));
    // in whole cents, as the excess is
    twin.total = {
      ...rent.total,
      grandTotal: (cents(rent.total?.grandTotal) + credit) / 100,
      payment: (cents(rent.total?.payment) + credit) / 100
    };
    twin.payments = [
      {
        amount: credit / 100,
        // R23: from the figure's digits, never the stored text
        date: `${digits.slice(6, 8)}/${digits.slice(4, 6)}/${digits.slice(0, 4)}`,
        allocation
      },
      ...(Array.isArray(rent.payments) ? (rent.payments as AnyRecord[]) : [])
    ];
    return twin;
  });
  return { rows, excess };
}

// The figures of a ledger, through its twin (see the header).
export function incomeParts(
  rents: ReadonlyArray<Row | null | undefined> | null | undefined,
  nowTerm: number = Number.POSITIVE_INFINITY
): RowIncomeParts[] {
  const { rows, excess } = _twinOf(rents);
  const out = readParts(rows, nowTerm);
  excess.forEach((e, i) => {
    if (e <= 0) return;
    const o = out[i];
    const less = (x: number) => (Math.round(x * 100) - e) / 100;
    o.bill = less(o.bill);
    o.billedPassThrough = less(o.billedPassThrough);
    o.cashPassThrough = less(o.cashPassThrough);
    o.duePassThrough = less(o.duePassThrough);
    o.excessPassThrough = less(o.payments[0]);
    o.payments = o.payments.slice(1);
  });
  return out;
}

// The main branch's reading of a ledger (its twin's).
function readParts(
  rents: ReadonlyArray<Row | null | undefined> | null | undefined,
  nowTerm: number = Number.POSITIVE_INFINITY
): RowIncomeParts[] {
  const list = rents || [];
  const out: RowIncomeParts[] = list.map((rent) => ({
    term: figure(rent?.term),
    bill: 0,
    cashPassThrough: 0,
    payments: (Array.isArray(rent?.payments)
      ? (rent!.payments as unknown[])
      : []
    ).map(() => 0),
    billedPassThrough: 0,
    duePassThrough: 0,
    leftPassThrough: 0,
    left: {
      rent: 0,
      propertyCharge: 0,
      buildingCharge: 0,
      repair: 0,
      vat: 0,
      extracharge: 0
    },
    owedPassThrough: 0
  }));
  const prepared: Prepared[] = [];
  list.forEach((rent, index) => {
    const term = figure(rent?.term);
    if (rent && term !== null) prepared.push(prepare(rent, index, term));
  });
  prepared.sort((a, b) => a.term - b.term); // stable: rows of one term keep their order
  for (const row of prepared) row.ahead = !(row.term <= Number(nowTerm));
  const come = prepared.filter((r) => !r.ahead);

  // which payment paid what
  settle(prepared);

  for (const row of prepared) {
    const o = out[row.index];
    o.bill = row.bill / 100;
    o.billedPassThrough =
      row.lanes.filter(isBuilding).reduce((s, l) => s + l.amount, 0) / 100;
    o.duePassThrough = row.dueBuilding / 100;
    o.leftPassThrough = sumRoom(row, isBuilding) / 100;
    for (const lane of row.lanes) o.left[lane.category] += lane.room / 100;
    let cash = 0;
    for (const unit of row.units) {
      cash += unit.onBuilding;
      if (unit.paymentIndex !== null) {
        o.payments[unit.paymentIndex] = unit.onBuilding / 100;
      }
    }
    o.cashPassThrough = cash / 100;
  }

  // what each month that has come still owes, from ONE running account (owedbymonth.ts): the
  // pass-through part of it is the running sum of what is left of the building lines, no more
  // than the running sum of the debt
  let available = come.reduce((s, r) => s + r.paid + r.credit, 0);
  let owed = 0;
  let left = 0;
  let counted = 0;
  for (const row of come) {
    const settled = Math.min(row.bill, available);
    available -= settled;
    owed += row.bill - settled;
    left += sumRoom(row, isBuilding);
    const total = Math.min(left, owed);
    out[row.index].owedPassThrough = (total - counted) / 100;
    counted = total;
  }
  return out;
}

// The building lines of one rent as a payment can pay them ([line key, euros]): those of its twin,
// what rentmanager `_computeOwedLines` lists, unless a bill smaller than its lines cuts the last
// ones. Exported for the tests.
export function _buildingLanesOf(rent: Row): [string, number][] {
  return prepare(_twinOf([rent]).rows[0] as Row, 0, 0)
    .lanes.filter(isBuilding)
    .map((l) => [l.key, l.amount / 100]);
}

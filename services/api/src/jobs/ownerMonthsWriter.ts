/**
 * Writes the owner rows a month should hold and the building does not.
 *
 * `_recomputeVacantOwnerCharges` writes a month only when something is SAVED. For every
 * building this job runs it, on a COPY that is never saved, for every month from the
 * earliest expense start to the organisation's current month, and appends the rows of the
 * sources `owner-fixed`, `vacant` and `owner-resident` that the building does not hold.
 * Write-if-absent: a stored row is never removed, re-priced, re-created or given a new
 * `_id`, so recorded payments stay and a second run (or a second api process, or a
 * restart) appends nothing. No marker is stored.
 *
 * The unit of "stored" is the EXPENSE-MONTH within a source group: a computed row is
 * appended only when the building holds no row of that group for that expense and month,
 * whatever the unit (a unit's row or a building-wide one); an expense-month stored in any
 * part is left alone entirely. A month stored under an older allocation, or before a
 * unit was added to the building, would otherwise gain rows for the units that hold none
 * and total more than the expense; a month that came and went without any save holds no
 * row of the expense at all, and that is the case this writer exists for. `vacant` and
 * `owner-resident` are ONE group (the function's own 'vr' namespace: one money, labelled
 * by the unit's occupancy of today), `owner-fixed` is the other; rows of any other source
 * never count.
 */
import { Collections, logger } from '@microrealestate/common';
import {
  _recomputeVacantOwnerCharges,
  _saveBuildingWithVersionCheck
} from '../managers/buildingmanager.js';
import { orgTerm, orgToday } from '../utils/orgclock.js';

export interface OwnerMonthsSummary {
  buildings: number;
  saved: number;
  rows: number;
  /** version conflicts met; a building given up after three is counted here, not in errors */
  conflicts: number;
  /** buildings that failed for any other reason */
  errors: number;
}

export interface AppendedRow {
  expenseId: string;
  term: number;
  amount: number;
  description: string;
  propertyId: string | null;
  source: string;
}

export interface BuildingReport {
  buildingId: string;
  realmId: string;
  rows: AppendedRow[];
  /** computed rows left unwritten because their expense-month is stored in some part */
  heldBack: number;
  saved: boolean;
}

export interface OwnerMonthsDeps {
  /** Called once per building with what was appended (nothing, for a building left alone). */
  onBuilding?: (report: BuildingReport) => void;
}

const MAX_ATTEMPTS = 3;
const OWNED_SOURCES = new Set(['owner-fixed', 'vacant', 'owner-resident']);

const groupOf = (source: string) =>
  source === 'owner-fixed' ? 'fixed' : 'share';
const monthOf = (term: unknown) => Math.floor(Number(term) / 10000);
const keyOf = (row: any) =>
  `${groupOf(row.source)}|${String(row.expenseId)}|${monthOf(row.term)}`;

// One stored row per group, expense and month: all `_planBuilding` asks is whether there is one.
function _indexStored(rows: any[]): Map<string, any> {
  const index = new Map<string, any>();
  for (const row of rows || []) {
    if (OWNED_SOURCES.has(row.source)) index.set(keyOf(row), row);
  }
  return index;
}

// YYYYMM0100 for every month from the earliest expense start up to `currentTerm`, or from the
// earliest unit row of an expense the building still holds when that is earlier: a bill recorded
// for a month before its expense's start is charged there (OUTOFRANGE-A), and its owner rows are
// written like any month's. (Rows of repairs, manual charges and gone expenses do not count.)
function _termsToWrite(
  expenses: any[],
  currentTerm: number,
  units: any[] = []
): number[] {
  let first = Infinity;
  for (const expense of expenses) {
    const month = monthOf(expense.startTerm);
    if (month % 100 >= 1 && month % 100 <= 12 && month < first) first = month;
  }
  const holds = new Set(expenses.map((expense) => String(expense?._id)));
  for (const unit of units) {
    for (const row of unit?.monthlyCharges || []) {
      if (!row?.expenseId || row.repairId || !holds.has(String(row.expenseId))) continue;
      const month = monthOf(row.term);
      if (month % 100 >= 1 && month % 100 <= 12 && month < first) first = month;
    }
  }
  const last = monthOf(currentTerm);
  const terms: number[] = [];
  for (let m = first; m <= last; m = m % 100 === 12 ? m + 89 : m + 1) {
    terms.push(m * 10000 + 100);
  }
  return terms;
}

// The function mutates what it is given and needs `pull` on the rows, as a Mongoose array has.
function _copyForComputation(building: any): any {
  const copy = building.toObject();
  const rows: any = [...(copy.ownerMonthlyExpenses || [])];
  rows.pull = (id: unknown) => {
    const i = rows.findIndex((e: any) => String(e._id) === String(id));
    if (i >= 0) rows.splice(i, 1);
  };
  copy.ownerMonthlyExpenses = rows;
  return copy;
}

async function _planBuilding(
  building: any,
  realmId: string,
  currentTerm: number
): Promise<{ rows: AppendedRow[]; heldBack: number }> {
  const stored = _indexStored(building.ownerMonthlyExpenses);
  const copy = _copyForComputation(building);
  const rows: AppendedRow[] = [];
  let heldBack = 0;
  for (const term of _termsToWrite(
    copy.expenses || [],
    currentTerm,
    copy.units || []
  )) {
    await _recomputeVacantOwnerCharges(copy, realmId, term);
    for (const computed of copy.ownerMonthlyExpenses) {
      if (
        Number(computed.term) !== term ||
        !OWNED_SOURCES.has(computed.source)
      ) {
        continue;
      }
      if (stored.has(keyOf(computed))) {
        heldBack++;
        continue;
      }
      rows.push({
        expenseId: String(computed.expenseId),
        term,
        amount: computed.amount,
        description: computed.description,
        propertyId: computed.propertyId || null,
        source: computed.source
      });
    }
  }
  return { rows, heldBack };
}

class NoVersionError extends Error {
  constructor() {
    super('building has no version');
    this.name = 'NoVersionError';
  }
}

// Mongoose leaves the version out of a save's filter when the document has none (a
// restored one), and two writers would both append: give it one, atomically and only
// while it has none, then read it again.
async function _readWithVersion(id: unknown, realmId: unknown): Promise<any> {
  await Collections.Building.updateOne(
    { _id: id, realmId, __v: { $exists: false } } as any,
    { $set: { __v: 0 } } as any
  );
  const building: any = await Collections.Building.findOne({
    _id: id,
    realmId
  });
  if (building && typeof building.__v !== 'number') throw new NoVersionError();
  return building;
}

// Never an error's message: a validation error carries the offending value.
function _describeError(err: any): string {
  const name = String(err?.name || 'Error');
  const paths =
    name === 'ValidationError' ? Object.keys(err?.errors || {}) : [];
  return paths.length ? `${name} (${paths.join(', ')})` : name;
}

// read → compute → append → ONE version-checked save; on a conflict read again.
async function _completeBuilding(
  id: unknown,
  realmId: unknown,
  currentTerm: number,
  summary: OwnerMonthsSummary,
  deps: OwnerMonthsDeps
): Promise<void> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let building: any = await Collections.Building.findOne({
      _id: id,
      realmId
    });
    if (building && typeof building.__v !== 'number') {
      building = await _readWithVersion(id, realmId);
    }
    if (!building) return;
    const { rows, heldBack } = await _planBuilding(
      building,
      String(realmId),
      currentTerm
    );
    if (rows.length > 0) {
      for (const row of rows) {
        building.ownerMonthlyExpenses.push({
          ...row,
          payments: [],
          paid: false
        });
      }
      try {
        await _saveBuildingWithVersionCheck(building);
      } catch (err: any) {
        if (err?.statusCode !== 409) throw err;
        summary.conflicts++;
        continue;
      }
      summary.saved++;
      summary.rows += rows.length;
    }
    deps.onBuilding?.({
      buildingId: String(id),
      realmId: String(realmId),
      rows,
      heldBack,
      saved: rows.length > 0
    });
    return;
  }
  logger.error(
    `owner-months-writer: building ${String(id)} was modified concurrently ${MAX_ATTEMPTS} times, left for the next run`
  );
}

export async function writeMissingOwnerMonths(
  deps: OwnerMonthsDeps = {}
): Promise<OwnerMonthsSummary> {
  const summary: OwnerMonthsSummary = {
    buildings: 0,
    saved: 0,
    rows: 0,
    conflicts: 0,
    errors: 0
  };
  const currentTerm = orgTerm();
  const buildings: any[] = await Collections.Building.find(
    {},
    { _id: 1, realmId: 1 }
  ).lean();
  for (const { _id, realmId } of buildings) {
    summary.buildings++;
    try {
      await _completeBuilding(_id, realmId, currentTerm, summary, deps);
    } catch (err: any) {
      summary.errors++;
      logger.error(
        `owner-months-writer: building ${String(_id)} failed: ${_describeError(err)}`
      );
    }
  }
  logger.info(
    `owner-months-writer: buildings=${summary.buildings} saved=${summary.saved} rows=${summary.rows} conflicts=${summary.conflicts} errors=${summary.errors}`
  );
  return summary;
}

// Its own gate, beside runOncePerUtcDay's: the organisation's day, so a new month is
// written within the first hour of the 1st, Greek time. Process memory only.
let lastRunOrgDay: string | null = null;
let running = false;

export async function runOwnerMonthsOncePerOrgDay(
  deps: OwnerMonthsDeps = {}
): Promise<OwnerMonthsSummary | null> {
  const day = orgToday().format('YYYY-MM-DD');
  if (lastRunOrgDay === day || running) return null;
  running = true;
  try {
    const summary = await writeMissingOwnerMonths(deps);
    lastRunOrgDay = day;
    return summary;
  } finally {
    running = false;
  }
}

export function resetOwnerMonthsGate(): void {
  lastRunOrgDay = null;
  running = false;
}

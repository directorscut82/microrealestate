// The rows of a month in «Μηνιαία Καταχώρηση», read from the building as the api answers it.
// Moved out of components/buildings/BuildingExpensePanel.js unchanged (STATEMENT R4), so that the
// api suite can run the panel's own owner-box reading against the save: the grid of
// services/api/src/__tests__/statementWritesWhatWasSent.test.js «R4». No React here.
import { isVariableExpense } from './variableExpense';
import { isRowOfExpense } from './expenseRows';

// Mirrors services/api/src/businesslogic/tasks/1_base.ts isExpenseActiveForTerm
export function isExpenseActiveForTerm(expense, term) {
  if (!expense) return false;
  if (!expense.startTerm) return false;
  if (expense.isRecurring === false) {
    const expMonth = Math.floor(Number(expense.startTerm) / 10000);
    const tMonth = Math.floor(Number(term) / 10000);
    return expMonth === tMonth;
  }
  // Step-7 DASH-ACTIVEFORTERM-GRANULARITY (sibling fix): compare the recurring
  // window at MONTH granularity, matching the server (1_base.ts) so a recurring
  // expense with a mid-month startTerm (day != 01 via seed/legacy/import) isn't
  // wrongly excluded from the breakdown.
  const tMonth2 = Math.floor(Number(term) / 10000);
  if (tMonth2 < Math.floor(Number(expense.startTerm) / 10000)) return false;
  if (expense.endTerm && tMonth2 > Math.floor(Number(expense.endTerm) / 10000))
    return false;
  return true;
}

// The figure stored for `expense` in the month `term`, or null when the month holds no
// row of it.
export function storedAmountOfTerm(units, expense, expenses, term) {
  let persisted = 0;
  let hasPersisted = false;
  // Read back the ENTERED statement figure (inputAmount), not the
  // sum of per-unit shares. Summing shares under-reports whenever a
  // unit is vacant or a share rounds, so re-saving the summed value
  // eroded the amount toward zero. Every per-unit charge for this
  // expense+term carries the same inputAmount, so take the first.
  // Fall back to summing shares only for legacy rows written before
  // inputAmount existed (inputAmount == null).
  let legacyShareSum = 0;
  let sawLegacy = false;
  for (const unit of units) {
    if (!unit.monthlyCharges) continue;
    for (const c of unit.monthlyCharges) {
      // By the row's id; by its text for a row with no id, or with an id that
      // names no expense, and then only if no other expense has the name
      // (utils/expenseRows.js).
      if (c.term === Number(term) && isRowOfExpense(c, expense, expenses)) {
        if (c.inputAmount != null) {
          persisted = c.inputAmount;
          hasPersisted = true;
        } else {
          legacyShareSum += c.amount || 0;
          sawLegacy = true;
        }
      }
    }
  }
  if (!hasPersisted && sawLegacy) {
    persisted = legacyShareSum;
    hasPersisted = true;
  }
  return hasPersisted ? persisted : null;
}

// Build, for a given term, the list of expense rows the landlord should
// see. Each row is { expenseId, name, amount, kind, allocationMethod,
// isOwner } where kind ∈ {'variable','fixed'}.
//   - variable: recurring with NO fixed amount → needs monthly entry.
//     amount comes from persisted monthlyCharges (sum across units) for
//     this term, else blank.
//   - fixed: has a known amount (one-off or recurring-with-amount).
// Exported for tests ONLY. These two decide, per expense and per month, whether the
// landlord sees an editable κυμαινόμενο input, a read-only figure, or nothing at
// all — and whether the month gets a calendar dot. Every branch is a money
// statement, so they are pinned by an exhaustive shape matrix rather than by
// asserting on the source text.
export function buildRowsForTerm(building, term, isOwnerSide) {
  const units = building?.units || [];
  const expenses = building?.expenses || [];
  const ownerEntries = building?.ownerMonthlyExpenses || [];
  const rows = [];

  for (const expense of expenses) {
    if (!expense || typeof expense !== 'object') continue;
    const tracksOwner = !!expense.trackOwnerExpense;
    // Owner side shows owner-tracked expenses; tenant side shows all
    // expenses (owner-tracked ones still bill tenants for their share).
    if (isOwnerSide && !tracksOwner) continue;

    // The tenant-side monthly cost of a `fixed`-allocation expense lives in
    // `customAllocations`, NOT in `amount` — `amount` is legitimately 0 there and
    // the rent engine still bills the per-unit figures (1_base.ts: the
    // `total <= 0` skip explicitly exempts `fixed`). Reading `amount` alone made
    // this panel call such an expense "variable" and render a blank input, i.e. it
    // said «nothing entered yet» about money already on the tenants' rents, and
    // contributed 0 to the month total while the ΧΡΕΩΣΕΙΣ breakdown underneath —
    // computed by the server — showed the real figures. Same resolution as
    // buildingprojection.expenseMonthlyCost and BuildingDashboard.
    const fixedAmount = isOwnerSide
      ? Number(expense.ownerAmount) || 0
      : expense.allocationMethod === 'fixed'
        ? (expense.customAllocations || []).reduce(
            (sum, a) => sum + (Number(a?.value) || 0),
            0
          )
        : Number(expense.amount) || 0;

    // The κυμαινόμενο decision goes through the SHARED predicate. This file had
    // its own hand-written copy (`expense.isRecurring && !fixedAmount`), so the
    // explicit `isVariable` flag added 2026-08-12 had NO effect on the panel the
    // landlord actually reads. Worst shape: `{isVariable: true, amount: 120}` with
    // an imported charge of 78,40 for the term — the panel showed a read-only
    // «120,00 €» and added 120 to the month total, while the breakdown below it
    // showed 78,40. One screen, two figures, and the 120 was charged to nobody.
    const isVariable = isVariableExpense(expense, fixedAmount);

    if (isVariable) {
      // Only surface if active for this term.
      if (!isExpenseActiveForTerm(expense, term)) continue;
      let persisted = 0;
      let hasPersisted = false;
      if (isOwnerSide) {
        // The owner amount that was ENTERED for this month: what the statement
        // save wrote as `source: 'expense'` entries — one per apartment, or one
        // building-wide entry before the per-apartment split (entries from before
        // `source` existed carry none) — added back up. NOT «the first owner
        // entry of the month that names the expense»: the share of an empty
        // apartment (`source: 'vacant'`) or of one its owner lives in, a fixed
        // owner row and a credit name it too. Reading one of those pre-filled
        // this input with a figure nobody had entered — the «Ιδιοκτήτες» total
        // was that much too high — and the next «Αποθήκευση» sent it as the
        // building's owner amount: new owner charges out of nothing (found
        // 24/11/2026 on a copy of the real data: 100 → 20 → 4 € per apartment,
        // save after save, because one per-apartment entry read back alone is a
        // fifth of what was entered).
        // The sum IS what was entered when the split hands out the whole amount.
        // Custom shares that cover less than 100% still read back less than was
        // typed — the typed owner amount is not stored: MONEY_SURFACE_MATRIX.
        const entered = ownerEntries.filter(
          (o) =>
            o &&
            Number(o.term) === Number(term) &&
            String(o.expenseId) === String(expense._id) &&
            (o.source || 'expense') === 'expense'
        );
        if (entered.length > 0) {
          persisted =
            Math.round(
              entered.reduce((sum, o) => sum + (Number(o.amount) || 0), 0) * 100
            ) / 100;
          hasPersisted = true;
        }
      } else {
        const stored = storedAmountOfTerm(units, expense, expenses, term);
        if (stored != null) {
          persisted = stored;
          hasPersisted = true;
        }
      }
      rows.push({
        expenseId: String(expense._id),
        name: expense.name,
        type: expense.type,
        kind: 'variable',
        amount: hasPersisted ? persisted : '',
        allocationMethod: expense.allocationMethod,
        isOwner: isOwnerSide
      });
      // `expense.isVariable === false` at a 0 amount is the UNFINISHED expense —
      // the state the flag was added to make distinguishable from a deliberate
      // κυμαινόμενο one. It must still be listed: routing it through the shared
      // predicate correctly stops calling it variable, and without this clause the
      // old `else if (fixedAmount)` dropped it, so the expense disappeared from the
      // panel altogether. Rendered read-only at 0 (its real amount) rather than as
      // an input, because a fixed amount is edited in the expense dialog.
    } else if (fixedAmount || expense.isVariable === false) {
      if (!isExpenseActiveForTerm(expense, term)) continue;
      // A month that holds rows of this expense (a bill recorded on it) is billed
      // those rows INSTEAD of the configured amount (1_base.ts): the line says so.
      const stored = isOwnerSide
        ? null
        : storedAmountOfTerm(units, expense, expenses, term);
      rows.push({
        expenseId: String(expense._id),
        name: expense.name,
        type: expense.type,
        kind: 'fixed',
        amount: stored != null ? stored : Number(fixedAmount) || 0,
        allocationMethod: expense.allocationMethod,
        isOwner: isOwnerSide
      });
    }
  }
  return rows;
}

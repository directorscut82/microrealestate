// What a stored bill charged, and the expense-months recorded bills hold (OUTOFRANGE-A).
//
// PURE (no database, no moment): billmanager (the confirm, the take-back), the statement save,
// the owner writer and every owner reader (the api's, the PDF service's, the emailer's) read a
// bill the same way from here. billmanager re-exports the readings of a bill under the same names.

/**
 * «The same figure to the cent»: the statement rounds a figure to the cent, so two amounts half
 * a cent apart or less (inclusive, and a float's breadth) are the same figure. THE one reading:
 * the confirm (is the month's figure the bill's?), the take-back, the legacy rule and
 * `billHeldMonths` all ask it here, so what the confirm calls charged is held.
 */
export function sameFigure(a: number, b: number): boolean {
  return Math.abs(Number(a) - Number(b)) <= 0.005 + 1e-9;
}

/** What a bill puts into its month's figure when it is charged: its chargeable amount, else its total. */
export function ownChargeOf(bill: any): number {
  return Number(
    bill?.chargeableAmount === undefined || bill?.chargeableAmount === null
      ? bill?.totalAmount
      : bill.chargeableAmount
  );
}

/**
 * B3 (TWOBILLS): what a bill stored before `chargedAmount` existed put into the month's
 * figure. Nothing on such a bill says whether it was charged, and the month held one bill
 * then, so: its chargeable amount (else its total) when the month's figure of the expense
 * equals that amount to the cent, else nothing (the charge was off, or the figure was
 * changed by hand since — and then the figure is not this bill's).
 */
export function legacyChargedOf(bill: any, monthFigure: number | null): number {
  const own = ownChargeOf(bill);
  return monthFigure !== null &&
    Number.isFinite(own) &&
    sameFigure(monthFigure, own)
    ? own
    : 0;
}

/**
 * Whether a stored bill has been charged: what it put in is more than 0; a bill stored
 * before `chargedAmount` existed by the legacy rule (B3) against the month's figure.
 */
export function isChargedBill(bill: any, monthFigure: number | null): boolean {
  const put =
    bill?.chargedAmount === undefined || bill?.chargedAmount === null
      ? legacyChargedOf(bill, monthFigure)
      : Number(bill.chargedAmount);
  return Number.isFinite(put) && put > 0;
}

/**
 * The month's figure of an expense, from its bills (B2): the sum of what each one charged,
 * and how many bills that sum holds. Never «the figure that is there plus this one»: a
 * confirm that is repeated, or a figure typed by hand meanwhile, gives the same sum.
 */
export function monthChargeOf(bills: any[]): {
  sum: number;
  count: number;
  stored: number;
} {
  let sum = 0;
  let count = 0;
  for (const b of bills || []) {
    const charged = Number(b?.chargedAmount);
    if (!Number.isFinite(charged) || charged <= 0) continue;
    sum += charged;
    count += 1;
  }
  // T3: the contributions are added as they are and the statement route rounds them, as
  // it always did — one bill sends exactly its own amount. (Only the float noise of
  // the addition goes, at the sixth decimal.)
  return {
    sum: Math.round(sum * 1e6) / 1e6,
    count,
    stored: (bills || []).length
  };
}

/** The month's figure of one expense as the building holds it today; null when none. */
export function monthFigureOf(
  building: any,
  expenseId: string,
  term: number
): number | null {
  const entry = monthStatementEntries(building, term).find(
    (e) => e.expenseId === String(expenseId)
  );
  return entry ? entry.amount : null;
}

// Every expense entry of `term` as the building's rows hold it (see billmanager
// buildStatementEntries).
export function monthStatementEntries(
  building: any,
  term: number
): { expenseId: string; amount: number; description: string }[] {
  // H1: monthlyCharges also carry REPAIR charges (repairId set, expenseId=null —
  // building schema defaults expenseId to null). Those must NOT be echoed as
  // expense entries: String(null)==='null' would send {expenseId:'null'} and
  // saveMonthlyStatement 422s "Unknown expenseId". saveMonthlyStatement owns only
  // source:'expense' rows; repair rows are rebuilt by their own recompute. Skip them.
  const byExpense = new Map<
    string,
    { inputAmount: number | null; shareSum: number; description: string }
  >();
  for (const unit of building.units || []) {
    for (const c of unit.monthlyCharges || []) {
      if (Number(c.term) !== Number(term)) continue;
      if (!c.expenseId || (c as any).repairId) continue; // skip repair/null rows
      const eid = String(c.expenseId);
      const prev = byExpense.get(eid);
      if (prev) {
        // M1: accumulate per-unit shares so a legacy row with no inputAmount can
        // reconstruct the FULL figure by summing shares across units — never fall
        // back to a single unit's per-unit slice (that halves the statement).
        prev.shareSum += Number(c.amount) || 0;
        if (prev.inputAmount == null && c.inputAmount != null) {
          prev.inputAmount = Number(c.inputAmount);
        }
      } else {
        byExpense.set(eid, {
          inputAmount: c.inputAmount != null ? Number(c.inputAmount) : null,
          shareSum: Number(c.amount) || 0,
          description: c.description || ''
        });
      }
    }
  }
  // O6 (destructive-write audit 2026-07): for a THOUSANDTHS-allocated expense
  // the sum of per-unit monthlyCharges (shareSum) OMITS unmanaged units'
  // slices (they never get a monthlyCharge row), so shareSum under-reports the
  // full figure. A legacy row (inputAmount null) reconstructed from shareSum
  // alone would then be re-saved SHORT and permanently under-bill. When we can,
  // scale shareSum back up by the thousandths ratio (total / managed). Rows
  // written since inputAmount landed (22316220, Jun 2026) carry the exact
  // figure and never hit this path.
  const THOUSANDTHS_FIELD: Record<string, string> = {
    general_thousandths: 'generalThousandths',
    heating_thousandths: 'heatingThousandths',
    elevator_thousandths: 'elevatorThousandths'
  };
  const reconstructLegacy = (eid: string, shareSum: number): number => {
    const exp = (building.expenses || []).find(
      (e: any) => String(e._id) === eid
    );
    const field = exp && THOUSANDTHS_FIELD[String(exp.allocationMethod)];
    if (!field) return shareSum; // non-thousandths: shareSum is complete
    let total = 0;
    let managed = 0;
    for (const u of building.units || []) {
      const th = Number(u[field]) || 0;
      total += th;
      if (u.propertyId) managed += th;
    }
    // Scale up only when some thousandths sit on unmanaged units (managed <
    // total) and the ratio is sound; otherwise shareSum already equals the
    // full figure.
    if (managed > 0 && total > managed) {
      return Math.round(shareSum * (total / managed) * 100) / 100;
    }
    return shareSum;
  };
  return [...byExpense.entries()].map(([eid, v]) => ({
    expenseId: eid,
    // Prefer the landlord-typed full figure (inputAmount); else reconstruct the
    // full statement amount for legacy rows (thousandths-aware, O6).
    amount:
      v.inputAmount != null
        ? v.inputAmount
        : reconstructLegacy(eid, v.shareSum),
    description: v.description
  }));
}

/** The key of an expense-month in `billHeldMonths`'s answer: ids in any letter case, the month as a number. */
export function billHeldKey(
  buildingId: unknown,
  expenseId: unknown,
  term: unknown
): string {
  return `${String(buildingId ?? '').toLowerCase()}|${String(expenseId ?? '').toLowerCase()}|${Number(term)}`;
}

/**
 * The expense-months that recorded bills HOLD, as `billHeldKey`s: (a) at least one bill of
 * that building, expense and month is recorded with a charge (`isChargedBill`), and (b) the
 * month's stored figure of the expense (`monthFigureOf`) equals, to the cent, what those
 * bills charge together (each its `chargedAmount`; one stored before it, by the legacy rule).
 * A figure typed over the bill's is not the bill's: such a month is not held. A month the
 * building holds no figure for, and an expense the building no longer has, are not held.
 *
 * Read for an expense NOT in force in the month (OUTOFRANGE-A): a save from the panel keeps
 * its rows, the owner writer writes their owner rows and every owner surface counts them only
 * when the month is held; the dates decide only what the app charges by itself. `bills` are
 * the organisation's (lean: buildingId, expenseId, term, chargedAmount, chargeableAmount,
 * totalAmount), `buildings` those the caller reads.
 */
export function billHeldMonths(bills: any[], buildings: any[]): Set<string> {
  const held = new Set<string>();
  const byKey = new Map<string, any[]>();
  for (const bill of bills || []) {
    if (!bill || bill.buildingId == null || bill.expenseId == null) continue;
    if (
      bill.term === null ||
      bill.term === '' ||
      !Number.isFinite(Number(bill.term))
    ) {
      continue;
    }
    const key = billHeldKey(bill.buildingId, bill.expenseId, bill.term);
    const group = byKey.get(key);
    if (group) group.push(bill);
    else byKey.set(key, [bill]);
  }
  if (!byKey.size) return held;
  for (const building of buildings || []) {
    if (!building || building._id == null) continue;
    for (const expense of building.expenses || []) {
      if (!expense || expense._id == null) continue;
      const prefix = `${String(building._id).toLowerCase()}|${String(expense._id).toLowerCase()}|`;
      for (const [key, group] of byKey) {
        if (!key.startsWith(prefix)) continue;
        const term = Number(key.slice(prefix.length));
        const figure = monthFigureOf(building, String(expense._id), term);
        if (figure === null || !Number.isFinite(figure)) continue;
        if (!group.some((bill) => isChargedBill(bill, figure))) continue;
        const charged = group.reduce((sum, bill) => {
          const put =
            bill.chargedAmount === undefined || bill.chargedAmount === null
              ? legacyChargedOf(bill, figure)
              : Number(bill.chargedAmount);
          return sum + (Number.isFinite(put) && put > 0 ? put : 0);
        }, 0);
        if (sameFigure(figure, charged)) held.add(key);
      }
    }
  }
  return held;
}

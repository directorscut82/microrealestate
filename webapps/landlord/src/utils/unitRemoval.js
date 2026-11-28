// What goes with a unit when it is removed: the owner charges of its apartment that
// hold no settlement.
//
// The server (removeUnit, services/api/src/managers/buildingmanager.ts) deletes
// exactly those rows, and REFUSES the removal when one of them is paid or holds a
// payment. In that case nothing will be deleted, so nothing is announced: the
// answer is zero, and the server's own message says why the unit stays.
export function unpaidOwnerChargesOf(building, unit) {
  const propertyId = unit?.propertyId ? String(unit.propertyId) : null;
  if (!propertyId) {
    return { count: 0, amount: 0 };
  }
  const rows = (building?.ownerMonthlyExpenses || []).filter(
    (row) => String(row.propertyId) === propertyId
  );
  const settled = (row) =>
    row.paid === true ||
    (row.payments || []).some((payment) => Number(payment?.amount) > 0);
  if (rows.some(settled)) {
    return { count: 0, amount: 0 };
  }
  const cents = rows.reduce(
    (sum, row) => sum + Math.round((Number(row.amount) || 0) * 100),
    0
  );
  return { count: rows.length, amount: cents / 100 };
}

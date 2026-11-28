// A repair that charges TENANTS cannot be put on a month that has ended.
//
// A month that is over is closed for every tenant: nothing is added to its rent
// (contract.ts `_isFrozen`). A repair placed there was saved, the window said
// «Η επισκευή προστέθηκε», and the tenants' shares reached no rent in any month;
// when a tenant had paid that month the server refused in English and the window
// read «Κάτι πήγε στραβά». The owner's rule (2026-11-22): the form refuses and says
// why. An owner-only repair may still be backdated (owner charges of past months
// are written), and an edit that leaves a past month where it already was (a title,
// a status, an invoice) is not a new placement.

const monthOf = (term) => Math.floor(Number(term) / 10000);

// Same reading as the server's repairTenantSharePercentage (1_base.ts) and cost
// (actualCost || estimatedCost): does this repair put any money on tenants?
export function chargesTenants(repair) {
  if (!repair?.chargeTerm || repair.status === 'cancelled') {
    return false;
  }
  const cost = Number(repair.actualCost) || Number(repair.estimatedCost) || 0;
  if (cost <= 0) {
    return false;
  }
  if (repair.chargeableTo === 'tenants') {
    return true;
  }
  if (repair.chargeableTo === 'split') {
    return Number(repair.tenantSharePercentage) > 0;
  }
  return false;
}

/**
 * Would saving `next` put tenant shares on a month before `currentTerm`, where
 * `stored` (the repair as it is saved; null for a new one) did not have them?
 */
export function landsOnAClosedMonth(next, { currentTerm, stored = null }) {
  if (
    !chargesTenants(next) ||
    monthOf(next.chargeTerm) >= monthOf(currentTerm)
  ) {
    return false;
  }
  const alreadyThere =
    chargesTenants(stored) &&
    monthOf(stored.chargeTerm) === monthOf(next.chargeTerm);
  return !alreadyThere;
}

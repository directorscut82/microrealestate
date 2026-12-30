// Wave-26 round-3u: shared label rule for rent / property-charge /
// building-charge lines. Used by every surface that renders these:
//   - RentDetails (Πρόγραμμα tile)
//   - RentTable.MonthlyBreakdown tooltip on /rents
//   - PaymentTabs saved-tile bullet (via _resolveLineSource)
//   - AllocationBlock dropdown + preview rows
//   - PDF body (mirrored in invoicebody.ejs)
//
// Rule:
//   preTaxAmounts[i]                     → Ενοίκιο  (<description>)
//   charges[i]                           → Δαπάνη επί του ενοικίου  (<description>)
//   buildingCharges[i] (type !== repair) → <TypeLabel>  (<buildingName> - <description>)
//   buildingCharges[i] (type === repair) → Επισκευή  (<buildingName> - <description>)
//
// Empty-description fallbacks:
//   preTax empty   → Ενοίκιο (no paren)
//   charges empty  → Δαπάνη επί του ενοικίου (no paren)
//   bldg empty     → <TypeLabel>  (<buildingName>)
//   debts empty    → Έκτακτη χρέωση
//
// A building line billed on a LATER month than the one it is for (`forTerm`)
// says which month it is for: «… · για Οκτώβριο 2026» (forMonthSuffix).

import moment from 'moment';
import { monthYearAccusative } from './greekMonths';

// SINGLE source of truth for the building-expense type → label. These MUST be
// the SAME label keys the expense table (ExpenseList.js EXPENSE_TYPES) and the
// PDF (invoicebody.ejs) use, so the SAME type reads identically on EVERY surface
// (payment lines, rents tooltip, dashboard chart, owner ledger, PDF, the expense
// table). Previously this map used ABBREVIATED keys (Water/Electricity/
// Management) while the table used the full keys (Water Common/Electricity
// Common/Management Fee) — so «Κοινόχρηστο Ρεύμα» in the table became
// «Ηλεκτρισμός» in a payment. Aligned to the full expense-table labels.
export const BUILDING_TYPE_LABEL_KEY = {
  heating: 'Heating',
  elevator: 'Elevator',
  cleaning: 'Cleaning',
  water_common: 'Water Common',
  electricity_common: 'Electricity Common',
  electricity_private: 'Electricity Private',
  water_private: 'Water Private',
  gas_private: 'Gas Private',
  telecom_private: 'Telecom Private',
  telecom_common: 'Telecom Common',
  insurance: 'Insurance',
  management_fee: 'Management Fee',
  garden: 'Garden',
  repairs_fund: 'Repairs Fund',
  pest_control: 'Pest Control',
  monthly_charge: 'Other',
  other: 'Other',
  repair: 'Repair'
};

const _trim = (s) => (s == null ? '' : String(s).trim());

export function rentLineLabel(t, preTaxItem) {
  const d = _trim(preTaxItem?.description);
  return d ? `${t('Rent')}  (${d})` : t('Rent');
}

export function chargeLineLabel(t, charge) {
  const d = _trim(charge?.description);
  return d ? `${t('Property charge')}  (${d})` : t('Property charge');
}

// « · για Οκτώβριο 2026» for a share of a building charge that is billed on a
// later month than the one it is for: that month was closed for the tenant —
// over, or paid in full — when the bill arrived, so the share went on the
// tenant's next open month (services/api/src/businesslogic/tasks/1_base.ts
// `_carriedInto`, DEFERRED_DECISIONS D-10). '' for every other line.
// `lang` is the active locale (useTranslation): Greek needs the accusative.
// The words of the suffix are joined by no-break spaces: where a label wraps, it
// wraps BEFORE «· για Οκτώβριο 2026», never in the middle of it (a «2026» left alone
// on a second line of the building page read as a figure).
// A building line below 0 that is not a repair is a credit (its month's bill fell after
// the month had closed): below −0,005 after rounding, as the server reads a credit line
// (rentmanager.ts _negativeExpenseSum). It is named a refund (forMonthSuffix) and no
// payment is ever named after it (PaymentTabs.js _resolveLineSource).
export function isCreditLine(charge) {
  if (!charge || charge.type === 'repair') return false;
  return Math.round((Number(charge.amount) || 0) * 100) / 100 < -0.005;
}

export function forMonthSuffix(t, charge, lang) {
  if (!Number.isInteger(charge?.forTerm)) return '';
  // a month only when the term parses STRICTLY as YYYYMMDDHH, as the PDF, the e-mail and
  // the SMS read it (202611 or 2026113100 is none; 2026113024 is 1 December)
  const month = monthYearAccusative(
    moment.utc(String(charge.forTerm), 'YYYYMMDDHH', true),
    lang
  );
  if (!month) return '';
  // A credit carried from another month: « · επιστροφή για Νοέμβριο 2026». The PDF, the
  // e-mail and the SMS name it alike: refundLine.cases.json. Its first word may wrap
  // apart from «για Νοέμβριο 2026» (held together as above): the whole phrase in one
  // piece was wider than a phone's column and pushed the amount out.
  if (isCreditLine(charge)) {
    const refund = t('refund for {{month}}', { month }).replace(/ /g, '\u00a0');
    return ` ·\u00a0${refund.replace('\u00a0', ' ')}`;
  }
  const phrase = t('for {{month}}', { month }).replace(/ /g, '\u00a0');
  return ` ·\u00a0${phrase}`;
}

export function buildingLineLabel(t, charge, lang) {
  const typeKey = BUILDING_TYPE_LABEL_KEY[charge?.type] || 'Other';
  const typeLabel = t(typeKey);
  // Strip the server's legacy English "Repair: <title>" prefix so a repair
  // buildingCharge doesn't render «Επισκευή (Building - Repair: <title>)» — the
  // type label already says «Επισκευή». Mirrors chargeLineLabel/ownerChargeLabel.
  const d = _trim(charge?.description).replace(/^Repair:\s*/i, '');
  const b = _trim(charge?.buildingName);
  let paren = '';
  if (b && d) paren = ` (${b} - ${d})`;
  else if (b) paren = ` (${b})`;
  else if (d) paren = ` (${d})`;
  const label = paren
    ? `${typeLabel} ${paren}`.replace(/\s+\(/, '  (')
    : typeLabel;
  return `${label}${forMonthSuffix(t, charge, lang)}`;
}

export function debtLineLabel(t, debt) {
  const d = _trim(debt?.description);
  return d || t('Additional cost');
}

// Localized label for an OWNER ledger charge (ownerMonthlyExpenses row). Used
// by the owner detail page + owner payment dialog so neither leaks a raw
// English source enum ('repair-vacant', 'owner-fixed') or 'Repair:' prefix.
// Rule (user, 2026-06): ALWAYS show "Τύπος (Όνομα)" — the type label PLUS the
// name the user declared, so the kind AND the name are both visible. Drop the
// parenthetical ONLY when the name is exactly the type label (pure duplicate).
// Never silently hide a user-typed name (even hash-looking ones — the user
// must SEE a junk name to fix it).
const _SOURCE_LABEL_KEY = {
  expense: 'Owner expense',
  'owner-fixed': 'Owner expense',
  vacant: 'Vacant-unit share',
  'owner-resident': 'Owner-resident share',
  repair: 'Repair',
  'repair-vacant': 'Repair',
  // a credit with no live expense (a payment's extra, a deleted expense or repair): «Λοιπά», as the
  // statement prints it (invoicebody.ejs falls back to 'Other')
  credit: 'Other'
};
export function ownerChargeLabel(t, charge) {
  const typeKey = charge?.expenseType
    ? BUILDING_TYPE_LABEL_KEY[charge.expenseType]
    : null;
  // strip a hardcoded legacy "Repair: <title>" English prefix if present
  const desc = _trim(charge?.description).replace(/^Repair:\s*/i, '');
  const base = typeKey
    ? t(typeKey)
    : t(_SOURCE_LABEL_KEY[charge?.source] || 'Owner expense');
  if (desc && desc !== base) return `${base}  (${desc})`;
  return base;
}

/**
 * Per-unit scope label for an owner charge. The server sends `scope`
 * ('building' | 'unit') plus `unitFloor` / `unitVacant` (ownermanager.ts
 * OwnerCharge) precisely so identical-looking lines can be told apart: a
 * building-wide owner-portion reads «Ολόκληρο κτίριο», a unit line reads its
 * floor (Ισόγειο / Όροφος N), suffixed ΚΕΝΟ when that unit is vacant.
 *
 * Returns '' when the scope is unknown, so callers can omit the suffix.
 *
 * This lived privately in owners/[id].js, which is why the OwnerPaymentDialog
 * still rendered five visually-identical «Θέρμανση (…) / <κτίριο>» rows for
 * five different units — the discriminator existed server-side and simply was
 * not read on that surface. One implementation, both surfaces.
 */
export function ownerChargeScopeLabel(t, charge) {
  if (charge?.scope === 'building') return t('Whole building');
  if (charge?.scope !== 'unit') return '';
  let floorLabel = '';
  if (charge.unitFloor === 0) floorLabel = t('Ground floor');
  else if (typeof charge.unitFloor === 'number')
    floorLabel = `${t('Floor')} ${charge.unitFloor}`;
  if (charge.unitVacant) {
    // ΚΕΝΟ (neuter) per the user. With a known floor: "Ισόγειο — ΚΕΝΟ".
    return floorLabel
      ? `${floorLabel} — ${t('Vacant unit')}`
      : t('Vacant unit');
  }
  return floorLabel;
}

// OwnerStatement is the shared statement builder — the SAME data source the
// PDF uses (services/common/src/utils/ownerstatement.ts), so the email and
// its attached PDF can never disagree.
import { Collections, OwnerStatement } from '@microrealestate/common';
import moment from 'moment';

/**
 * Email data builder for the owner expense statement. `recordId` is the
 * canonical ownerKey (m:<memberId> | n:<name>|<taxId>), NOT a tenantId.
 * params: { term, realmId }.
 */
export async function get(ownerKey: string, params: Record<string, any>) {
  const realmId = String(params?.realmId || '');
  if (!ownerKey || !realmId) {
    throw new Error('owner_statement requires ownerKey + realmId');
  }
  if (OwnerStatement.isLoipoiKey(ownerKey)) {
    throw new Error(
      'owner_statement cannot be sent to the «Λοιποί ιδιοκτήτες» placeholder'
    );
  }

  const realm: any = await Collections.Realm.findById(realmId).lean();
  if (!realm) throw new Error(`realm ${realmId} not found`);
  const buildings: any[] = await Collections.Building.find({ realmId }).lean();
  // The expense-months the organisation's recorded bills hold (OUTOFRANGE-A): a share of an
  // expense not in force there is the owner's, as his account counts it. Read only when an owner
  // row needs it.
  const held: Set<string> = OwnerStatement.ownerRowsNeedHeld(buildings)
    ? OwnerStatement.billHeldMonths(
        await Collections.Bill.find(
          { realmId },
          {
            buildingId: 1,
            expenseId: 1,
            term: 1,
            chargedAmount: 1,
            chargeableAmount: 1,
            totalAmount: 1
          }
        ).lean(),
        buildings
      )
    : new Set();

  const termParam = String(params?.term || '').trim();
  const subTerms = termParam ? termParam.split(',').filter(Boolean) : [];
  const all = OwnerStatement.buildOwnerStatement(
    buildings,
    ownerKey,
    [],
    undefined,
    'all',
    held
  );
  const allTerms = [
    ...new Set(all.charges.map((c: any) => c.term))
  ] as number[];
  let terms: number[] = [];
  if (subTerms.length === 0) {
    terms = allTerms;
  } else {
    terms = allTerms.filter((t: any) =>
      subTerms.some((st: string) => String(t).startsWith(st))
    ) as number[];
  }

  // Same occupancy staleness-guard as the PDF (one algorithm, common), resolved for EVERY term of
  // the owner: the balance reads the months before the chosen ones too.
  const unitPropIds: string[] = [];
  for (const b of buildings) {
    for (const u of b.units || []) {
      if (u.propertyId) unitPropIds.push(String(u.propertyId));
    }
  }
  const occTenants = unitPropIds.length
    ? await Collections.Tenant.find(
        { realmId, 'properties.propertyId': { $in: unitPropIds } },
        {
          beginDate: 1,
          endDate: 1,
          terminationDate: 1,
          'properties.propertyId': 1,
          'properties.entryDate': 1,
          'properties.exitDate': 1
        }
      ).lean()
    : [];
  const occupiedKeys = OwnerStatement.occupiedPropertyTermKeys(
    occTenants,
    allTerms
  );

  // O1: when a specific term was requested but filtered to zero charges,
  // emptyTermsMeans:'none' keeps the statement empty (not all-history). When
  // no term was requested at all, terms == every term, so this never triggers.
  const statement = OwnerStatement.buildOwnerStatement(
    buildings,
    ownerKey,
    terms,
    occupiedKeys,
    subTerms.length ? 'none' : 'all',
    held
  );
  if (!statement.owner) {
    throw new Error(`owner ${ownerKey} not found in realm ${realmId}`);
  }
  // O1: a specific-month request with no charges is now a legitimately empty
  // statement (not all-history). Refuse to send an empty notice rather than
  // email an owner a €0 / blank statement for a month they owe nothing.
  if (subTerms.length && statement.charges.length === 0) {
    throw new Error(
      `no owner charges for ${ownerKey} in the requested period`
    );
  }

  // What the attached PDF's last page asks for: the SAME computation (common), from the owner's
  // charges of EVERY month under the same guard.
  const history = OwnerStatement.buildOwnerStatement(
    buildings,
    ownerKey,
    [],
    occupiedKeys,
    'all',
    held
  );
  const balance = OwnerStatement.ownerStatementBalance(
    history.charges,
    statement.charges
  );
  // «Υπόλοιπο πληρωτέο» is what the buildings that owe ask for (never below 0: a building in credit is
  // named apart, «Πιστωτικό υπόλοιπο», and never pays another's debt), and
  // its row is added whenever it differs from the figure the e-mail would otherwise end with.
  const payable = balance ? balance.payable : 0;
  const credit = balance ? balance.credit : 0;
  const lastFigure = statement.totals.paid
    ? statement.totals.outstanding
    : statement.totals.amount;
  const showPayable = !!balance && Math.abs(payable - lastFigure) > 0.005;

  const landlord: any = { ...realm };
  landlord.name =
    (realm.isCompany ? realm.companyInfo?.name : realm.contacts?.[0]?.name) ||
    realm.name ||
    '';
  landlord.hasCompanyInfo = !!realm.companyInfo;
  landlord.hasBankInfo = !!realm.bankInfo;
  landlord.hasAddress = !!realm.addresses?.length;
  landlord.hasContact = !!realm.contacts?.length;

  return {
    landlord,
    owner: statement.owner,
    ownerKey,
    charges: statement.charges,
    totals: statement.totals,
    previousBalance: balance ? balance.previous : 0,
    payable,
    showPayable,
    credit,
    period: termParam,
    today: moment().format('DD/MM/YYYY')
  };
}

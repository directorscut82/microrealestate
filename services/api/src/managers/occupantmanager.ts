import type { CollectionTypes } from '@microrealestate/types';
import * as Contract from './contract.js';
import * as FD from './frontdata.js';
import {
  Collections,
  logger,
  Pagination,
  Service,
  ServiceError
} from '@microrealestate/common';
import type { ServiceRequest, ServiceResponse } from '@microrealestate/types';
import axios from 'axios';
import { customAlphabet } from 'nanoid';
import moment from 'moment';
import { dmy, euro } from '../utils/greektext.js';
import { orgNow, orgTerm, orgToday } from '../utils/orgclock.js';
import { refusal } from '../utils/refusal.js';
import { applyWriteOffs } from './writeoff.js';
import { pushNotice } from '../jobs/noticeHelpers.js';
import {
  validateObjectId,
  validateFiniteNumber,
  validateStringField,
  validateArrayMaxLength,
  validateGreekAFM,
  isValidPhone,
  isValidEmail
} from '../validators.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Req = ServiceRequest<any, any, any>;
type Res = ServiceResponse;
type AnyRecord = Record<string, any>;

// What a failed Contract.create / Contract.update becomes: a 422 with the same text.
// contract.ts marks the sentences it writes in Greek (an `el` it sets itself); the mark
// is carried over, never read off the text.
function _contractRefusal(error: unknown): ServiceError {
  const text = error instanceof Error ? error.message : String(error);
  const marked =
    typeof error === 'object' &&
    error !== null &&
    Object.prototype.hasOwnProperty.call(error, 'el') &&
    (error as AnyRecord).el === true;
  return marked ? refusal(text, 422) : new ServiceError(text, 422);
}

const nanoid = customAlphabet('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ', 12);

function _stringToDate(dateString?: string): Date | undefined {
  if (!dateString) return undefined;
  // Strict parse — without this, `Invalid Date` flows down through
  // _formatTenant into Mongoose, where the schema cast errors as a generic
  // 500. Surface a clean 422 to the client instead.
  const m = moment.utc(dateString, 'DD/MM/YYYY', true);
  if (!m.isValid()) {
    throw new ServiceError(`Invalid date: ${dateString}`, 422);
  }
  return m.toDate();
}

// `botReceipts`, or a part of it, in any letter case
const BOT_RECEIPTS_KEY = /^botreceipts(?:$|[.[])/i;

function _formatTenant(tenant: AnyRecord): AnyRecord {
  const formattedTenant: AnyRecord = {
    ...tenant,
    beginDate: _stringToDate(tenant.beginDate),
    endDate: _stringToDate(tenant.endDate),
    terminationDate: _stringToDate(tenant.terminationDate),
    properties: tenant.properties?.map((property: AnyRecord) => ({
      ...property,
      entryDate:
        _stringToDate(property.entryDate) || _stringToDate(tenant.beginDate),
      exitDate:
        _stringToDate(property.exitDate) || _stringToDate(tenant.endDate),
      expenses: property.expenses?.map((expense: AnyRecord) => ({
        ...expense,
        beginDate: _stringToDate(expense.beginDate),
        endDate: _stringToDate(expense.endDate)
      }))
    })),
    reference: tenant.reference || nanoid()
  };
  // The bot's receipts are written by its own payment write alone (rentmanager.ts
  // recordBotRentPayment): a request never sets, empties or replaces them, nor any part of
  // them — a key such as `botReceipts.0.dialogueId` would be a path of the `$set`.
  Object.keys(formattedTenant)
    .filter((key) => BOT_RECEIPTS_KEY.test(key))
    .forEach((key) => delete formattedTenant[key]);

  if (!formattedTenant.isCompany) {
    formattedTenant.company = null;
    formattedTenant.legalForm = null;
    formattedTenant.siret = null;
    formattedTenant.capital = null;
    formattedTenant.name = formattedTenant.name || formattedTenant.manager;
  } else {
    formattedTenant.name = formattedTenant.company;
  }

  return formattedTenant;
}

async function _buildPropertyMap(realm: Req['realm']): Promise<AnyRecord> {
  const properties: any[] = await Collections.Property.find({
    realmId: realm!._id
  }).lean();

  return properties.reduce((acc: AnyRecord, property: AnyRecord) => {
    property._id = String(property._id);
    acc[property._id] = property;
    return acc;
  }, {});
}

async function _fetchBuildingsForProperties(
  realmId: string,
  properties: AnyRecord[],
  inFlightTenant?: { _id?: string; properties: AnyRecord[] }
): Promise<CollectionTypes.Building[]> {
  const propertyIds = properties.map((p) => p.propertyId).filter(Boolean);

  if (propertyIds.length === 0) return [];

  const buildings = await Collections.Building.find({
    realmId,
    'units.propertyId': { $in: propertyIds }
  }).lean();

  // Pass the in-flight tenant so add()/update() (where the tenant is not yet
  // persisted, or persisted with stale property assignments) sees the
  // current property list rather than what's already in the DB. Without
  // this, the FIRST tenant created in a building falls into the per-unit
  // fallback (zero groups), and a multi-unit tenant on a fresh building
  // gets double-billed for "equal" allocation.
  await _attachTenantGroupsToBuildings(
    realmId,
    buildings as any[],
    inFlightTenant
  );

  return buildings as CollectionTypes.Building[];
}

// Wave-17 B1: attach `_tenantGroups` to every building so per-tenant
// allocation methods ("equal") can divide by the number of UNIQUE tenants
// occupying the building rather than by the number of managed units.
//
// Each entry in _tenantGroups is the sorted list of propertyIds owned by
// ONE tenant within that building. A tenant occupying parking + storage
// in the same building appears as a single group of two propertyIds and
// is counted once in the denominator.
//
// Without this metadata, "equal" allocation double-bills any tenant that
// holds more than one unit (the allocator runs once per property and
// emits a line for each), which silently inflates the koinochrista their
// rent statement carries.
export async function _attachTenantGroupsToBuildings(
  realmId: string,
  buildings: any[],
  inFlightTenant?: { _id?: string; properties: AnyRecord[] }
): Promise<void> {
  if (!buildings.length) return;

  const allUnitPropIds = Array.from(
    new Set(
      buildings
        .flatMap((b) => (b.units || []) as AnyRecord[])
        .map((u) => u.propertyId)
        .filter(Boolean)
        .map((id) => String(id))
    )
  );
  if (!allUnitPropIds.length) {
    buildings.forEach((b) => (b._tenantGroups = []));
    return;
  }

  // Find every tenant in this realm that occupies at least one of these
  // propertyIds. Project tenant- and property-level date fields so the
  // allocation tasks (1_base) can filter to tenants whose lease window
  // actually covers the rent term being computed (Wave-18 B4 fix).
  let tenants: any[] = await Collections.Tenant.find(
    {
      realmId,
      'properties.propertyId': { $in: allUnitPropIds }
    },
    {
      beginDate: 1,
      endDate: 1,
      terminationDate: 1,
      'properties.propertyId': 1,
      'properties.entryDate': 1,
      'properties.exitDate': 1
    }
  ).lean();

  // Splice in the in-flight tenant so the equal-allocation grouping reflects
  // the create/update we're currently processing — not the stale persisted
  // state. Without this, a tenant being created sees its OWN units left out
  // of every group and ends up with no buildingCharges line at all (carrier
  // logic returns 0 because no group contains the queried propertyId).
  if (inFlightTenant && Array.isArray(inFlightTenant.properties)) {
    const inFlightId = inFlightTenant._id ? String(inFlightTenant._id) : null;
    if (inFlightId) {
      tenants = tenants.filter((t) => String(t._id) !== inFlightId);
    }
    tenants.push({
      _id: inFlightId || '__inflight__',
      beginDate: (inFlightTenant as AnyRecord).beginDate,
      endDate: (inFlightTenant as AnyRecord).endDate,
      terminationDate: (inFlightTenant as AnyRecord).terminationDate,
      properties: inFlightTenant.properties
    });
  }

  for (const building of buildings) {
    const buildingPropIds = new Set(
      ((building.units || []) as AnyRecord[])
        .map((u) => u.propertyId)
        .filter(Boolean)
        .map((id: string) => String(id))
    );
    // Wave-18 B4: each group now carries the tenant's lease + per-property
    // windows so 1_base can drop tenants whose lease doesn't cover the
    // rent term currently being computed. Without this, equal-allocation
    // splits across the LIFETIME tenant universe of the building (e.g.
    // four ever-tenants), even when only two were active in the queried
    // month — silently shrinking each active tenant's share.
    const groups: AnyRecord[] = [];
    for (const t of tenants) {
      const owned = ((t.properties || []) as AnyRecord[])
        .filter(
          (p) => p.propertyId && buildingPropIds.has(String(p.propertyId))
        )
        .map((p) => ({
          propertyId: String(p.propertyId),
          entryDate: p.entryDate || null,
          exitDate: p.exitDate || null
        }));
      if (owned.length === 0) continue;
      owned.sort((a, b) => a.propertyId.localeCompare(b.propertyId));
      groups.push({
        propertyIds: owned.map((o) => o.propertyId),
        properties: owned,
        beginDate: t.beginDate || null,
        endDate: t.endDate || null,
        terminationDate: t.terminationDate || null
      });
    }
    building._tenantGroups = groups;
  }
}

// Wave-20 F1: building-wide sibling recompute.
//
// Equal allocation expenses divide a fixed pool by the number of UNIQUE
// active tenants in the building. The denominator changes whenever any
// tenant lifecycle event (add/update/remove/terminate) changes the cohort,
// so every SIBLING tenant in the same building must be recomputed — not
// only the tenant being mutated. Without this, the FIRST tenant created
// keeps its old €120 share even after three more tenants join (they should
// all see €30). Same staleness on terminationDate edits and removes.
//
// Excluding the just-mutated tenant prevents redundant work and avoids
// fighting the upstream computation (which already wrote the correct
// rents for that tenant). The freeze logic in contract.ts protects paid
// historical rents from being repriced.
async function _recomputeSiblingTenantsInBuildings(
  realmId: string,
  propertyIds: string[],
  excludeTenantId?: string
): Promise<void> {
  if (!propertyIds.length) return;

  // Find all buildings that contain ANY of the affected propertyIds.
  const buildings: any[] = await Collections.Building.find({
    realmId,
    'units.propertyId': { $in: propertyIds }
  }).lean();
  if (!buildings.length) return;

  // Collect every propertyId across all touched buildings — these are the
  // siblings whose tenants need recomputing.
  const siblingPropIds = new Set<string>();
  for (const b of buildings) {
    for (const u of (b.units || []) as AnyRecord[]) {
      if (u.propertyId) siblingPropIds.add(String(u.propertyId));
    }
  }
  if (!siblingPropIds.size) return;

  const tenantFilter: AnyRecord = {
    realmId,
    'properties.propertyId': { $in: Array.from(siblingPropIds) }
  };
  if (excludeTenantId) {
    tenantFilter._id = { $ne: new Collections.ObjectId(excludeTenantId) };
  }
  const siblings: AnyRecord[] =
    await Collections.Tenant.find(tenantFilter).lean();
  if (!siblings.length) return;

  // Wave-26 round-3u: see buildingmanager._saveRecomputedRentsWithRetry.
  // Sibling-tenant recompute used to do a blind updateOne, which races with
  // concurrent payment PATCHes (rentmanager._updateByTerm) and overwrote
  // the just-saved payment-derived state. Optimistic-concurrency retry
  // closes the race; re-reading the tenant on each attempt ensures the
  // recompute is based on the latest rent state including any racing
  // payment write that won this round.
  // Wave-26 round-3v: 5→8 with exponential backoff. See buildingmanager
  // for the rationale — short linear backoff exhausted before slow racing
  // writes committed, leaving total.grandTotal permanently inconsistent.
  const SIBLING_MAX_ATTEMPTS = 8;
  const siblingBackoffMs = (attempt: number) =>
    Math.min(50 * Math.pow(2, attempt - 1), 800);
  for (const tenantInitial of siblings) {
    const initialId = String((tenantInitial as AnyRecord)._id);
    let done = false;
    for (let attempt = 1; attempt <= SIBLING_MAX_ATTEMPTS; attempt++) {
      const fresh =
        attempt === 1
          ? tenantInitial
          : ((await Collections.Tenant.findOne({
              _id: initialId,
              realmId
            }).lean()) as AnyRecord | null);
      if (!fresh) {
        done = true;
        break;
      }
      const tenantObj: AnyRecord = fresh;
      if (!tenantObj.beginDate || !tenantObj.endDate) {
        done = true;
        break;
      }
      if (!tenantObj.properties?.length) {
        done = true;
        break;
      }
      const tenantPropIds = (tenantObj.properties as AnyRecord[])
        .map((p) => p.propertyId)
        .filter(Boolean);
      if (!tenantPropIds.length) {
        done = true;
        break;
      }

      const props: any[] = await Collections.Property.find({
        realmId,
        _id: { $in: tenantPropIds }
      }).lean();
      const propMap = props.reduce((acc: AnyRecord, p: any) => {
        acc[String(p._id)] = p;
        return acc;
      }, {});
      (tenantObj.properties as AnyRecord[]).forEach((p) => {
        p.property = propMap[String(p.propertyId)] || p.property;
      });

      const tenantBuildings: any[] = await Collections.Building.find({
        realmId,
        'units.propertyId': { $in: tenantPropIds }
      }).lean();
      await _attachTenantGroupsToBuildings(realmId, tenantBuildings);

      try {
        const termFrequency = tenantObj.frequency || 'months';
        const contractIn = {
          begin: tenantObj.beginDate,
          end: tenantObj.endDate,
          frequency: termFrequency,
          terms: Math.ceil(
            moment(tenantObj.endDate).diff(
              moment(tenantObj.beginDate),
              termFrequency as moment.unitOfTime.Diff,
              true
            )
          ),
          properties: tenantObj.properties,
          buildings: tenantBuildings,
          vatRate: tenantObj.vatRatio,
          discount: tenantObj.discount,
          rents: tenantObj.rents || []
        };
        const updated = Contract.update(contractIn as any, {
          begin: tenantObj.beginDate,
          end: tenantObj.endDate,
          termination: tenantObj.terminationDate,
          properties: tenantObj.properties,
          frequency: termFrequency
        });
        // Wave-26 round-3v: realmId added to the filter and the existence
        // re-read so a stale tenantId from another realm cannot be touched
        // by this realm's sibling-recompute.
        const result = await Collections.Tenant.findOneAndUpdate(
          { _id: tenantObj._id, realmId, __v: Number(tenantObj.__v) || 0 },
          { $set: { rents: updated.rents }, $inc: { __v: 1 } },
          { new: true }
        ).lean();
        if (result) {
          done = true;
          break;
        }
        const stillExists = await Collections.Tenant.findOne(
          { _id: tenantObj._id, realmId },
          { _id: 1 }
        ).lean();
        if (!stillExists) {
          done = true;
          break;
        }
        await new Promise((r) => setTimeout(r, siblingBackoffMs(attempt)));
      } catch (error) {
        logger.error(
          `sibling recompute failed for tenant ${tenantObj._id}: ${error}`
        );
        done = true;
        break;
      }
    }
    if (!done) {
      logger.error(
        'sibling recompute failed for tenant after exhausting version-conflict retries',
        {
          tenantId: initialId,
          realmId,
          finalAttempt: SIBLING_MAX_ATTEMPTS
        }
      );
    }
  }
}

// Tenancy changed → a unit may have gone vacant/occupied. Recompute
// owner-billed vacant shares (chargeOwnerWhenVacant) for the affected
// buildings so a tenant moving out immediately accrues the owner's share
// of the now-vacant months — not only when an expense is next edited.
// Separate from _recomputeSiblingTenantsInBuildings because that function
// early-returns when there are no remaining siblings — which is EXACTLY
// the full-vacancy case we must still handle. Dynamic import avoids a
// static cycle (buildingmanager imports this module). Best-effort: a
// failure here must not fail the lifecycle write.
async function _recomputeVacantOwnerForProperties(
  realmId: string,
  propertyIds: string[]
): Promise<void> {
  if (!propertyIds || !propertyIds.length) return;
  try {
    const buildingManager = await import('./buildingmanager.js');
    if (
      typeof buildingManager.recomputeVacantOwnerForProperties === 'function'
    ) {
      await buildingManager.recomputeVacantOwnerForProperties(
        realmId,
        propertyIds
      );
    }
  } catch (error) {
    logger.error(`vacant-owner recompute failed for buildings: ${error}`);
  }
}

// REPAIR twin of the vacant-owner recompute. _distributeRepairCharge (the
// repair→rent writer) only fires on repair add/edit, so when a unit's occupancy
// changes, a repair share distributed while the unit was vacant stays stuck in
// the vacant/owner bucket and is never moved onto the new tenant's rent (the
// ΟΔΟΣ ΗΤΑ 24 lift-repair under-billing). Re-fire the already-correct writer for
// every active repair on the affected buildings so occupancy changes re-route
// repair shares between tenant-rent and owner-ledger. MUST run BEFORE
// _recomputeSiblingTenantsInBuildings so the freshly-written repair
// monthlyCharges are included when the tenant rents are recomputed. Best-effort:
// a recompute failure must not fail the lifecycle write.
async function _redistributeRepairsForProperties(
  realmId: string,
  propertyIds: string[]
): Promise<void> {
  if (!propertyIds || !propertyIds.length) return;
  try {
    const buildingManager = await import('./buildingmanager.js');
    if (
      typeof buildingManager.redistributeRepairsForProperties === 'function'
    ) {
      await buildingManager.redistributeRepairsForProperties(
        realmId,
        propertyIds
      );
    }
  } catch (error) {
    logger.error(`repair re-distribution failed for buildings: ${error}`);
  }
}

// Update building unit occupancyType based on tenant assignments.
// Call after tenant add/update/delete to keep building overview in sync.
async function _syncOccupancyForProperties(
  realmId: string,
  propertyIds: string[],
  action: 'link' | 'unlink'
): Promise<void> {
  if (!propertyIds.length) return;

  const buildings = await Collections.Building.find({
    realmId,
    'units.propertyId': { $in: propertyIds }
  });

  for (const building of buildings) {
    let changed = false;
    // Units that actually flipped rented→vacant in THIS pass. The notice must
    // fire only AFTER building.save() succeeds: Building carries
    // optimisticConcurrency, so a concurrent write makes save() throw
    // VersionError and the flip never persists — notifying before the save
    // would alert the landlord about a vacancy that was rolled back.
    const wentVacant: any[] = [];
    for (const unit of (building as any).units) {
      if (!unit.propertyId || !propertyIds.includes(String(unit.propertyId)))
        continue;
      // owner_occupied and parking are NOT auto-derived occupancy: the stored
      // occupancyType is the money-authoritative flag (owner_occupied routes the
      // expense share to the resident owner; a per-term recompute reads it), and
      // a SCALAR field cannot encode "owner-occupied through August, rented from
      // September" for a future-dated lease. So this sync must NOT flip them on a
      // tenant link/unlink — doing so dropped the owner-resident share for the
      // still-resident months (Step-7). The building-view display/count instead
      // derives "rented" from an ACTIVE tenant on top of the flag
      // (BuildingDashboard.deriveEffectiveOccupancy), so an occupied
      // owner-occupied unit reads as rented WITHOUT mutating the money flag.
      if (
        unit.occupancyType === 'owner_occupied' ||
        unit.occupancyType === 'parking'
      )
        continue;

      const newType = action === 'link' ? 'rented' : 'vacant';
      if (unit.occupancyType !== newType) {
        // A rented→vacant flip is a silent money event when the building has
        // chargeOwnerWhenVacant expenses: the owner starts accruing the
        // unit's share (see _recomputeVacantOwnerForProperties). Collect the
        // unit now, notify after the save lands.
        if (unit.occupancyType === 'rented' && newType === 'vacant') {
          // Snapshot the identifying fields — `unit` is a live subdocument
          // and the message must describe the unit as it was flipped.
          wentVacant.push({
            name: unit.name,
            unitLabel: unit.unitLabel,
            atakNumber: unit.atakNumber,
            propertyId: unit.propertyId
          });
        }
        unit.occupancyType = newType;
        changed = true;
      }
    }
    if (changed) {
      (building as any).updatedDate = new Date();
      await building.save();
      // Post-save: the flip is durable, so the notice can't describe a
      // rolled-back state. Best-effort and NEVER past the lifecycle write
      // (same rule as the repair recompute: a notification failure must not
      // fail the tenant update).
      //
      // ORDERING, deliberately accepted (destructive-write audit 2026-08-03):
      // this runs BEFORE the caller's _recomputeVacantOwnerForProperties, which
      // is what actually materialises the owner charge rows. So a landlord who
      // opens the notice's /buildings/{id} link within the same request may not
      // see the new owner charge yet. That is acceptable and NOT worth fixing
      // by moving the notice after the recompute:
      //   - the notice is fire-and-forget, so it does not delay the response;
      //   - the recompute is best-effort too and can legitimately no-op, so
      //     gating the notice on it would DROP alerts for a real vacancy;
      //   - the condition being reported ("this unit is now vacant and its
      //     koinochrista fall to the owner") is true at save time regardless of
      //     whether the derived rows have been written yet.
      // The wrong fix would be to make the notice conditional on the rebuild.
      for (const unit of wentVacant) {
        _notifyUnitVacant(realmId, building, unit).catch((err) =>
          logger.warn(
            `unit-vacant notice failed (non-blocking): ${err?.message || err}`
          )
        );
      }
    }
  }
}

// Bell + Telegram notice for a unit that just went vacant while the building
// carries active chargeOwnerWhenVacant expenses.
//
// Deduped per (building, unit, UTC DAY) — deliberately NOT per month. A month
// key swallowed a real money event: unit goes vacant on the 3rd, is re-let on
// the 10th, the tenant leaves again on the 25th — the second rented→vacant flip
// resumes the owner's koinochrista share, but the identical month key made
// createNotice report {created:false} and neither channel said anything. A day
// key still collapses same-day relink/unlink churn (the case the dedupe is
// actually for) while letting a genuine re-vacate through.
//
// UTC, matching every other dedupeKey in the feature and the scanners' UTC day
// boundaries — a local-time key rolls over at Athens midnight (UTC+2/+3), so a
// late-evening flip and the next morning's re-flip could land on the same or
// different keys depending on the hour.
async function _notifyUnitVacant(
  realmId: string,
  building: any,
  unit: any
): Promise<void> {
  const currentTerm = Number(orgNow().format('YYYYMM') + '0100');
  // Same soft-delete predicate billmanager uses (endTerm < current — skip).
  const hasOwnerBorneExpense = (building.expenses || []).some(
    (e: any) =>
      e.chargeOwnerWhenVacant && !(e.endTerm && Number(e.endTerm) < currentTerm)
  );
  if (!hasOwnerBorneExpense) return;
  const service = Service.getInstance();
  const emailerUrl = service.envConfig.getValues().EMAILER_URL as string;
  await pushNotice(
    {
      realmId,
      code: 'unit-vacant',
      // Same guard as the bill-due notice: parenthesise the building only when
      // it has a name, so an unnamed building can't render «Η μονάδα Α1 ()».
      message: `🏠 Η μονάδα ${unit.name || unit.unitLabel || unit.atakNumber}${building.name ? ` (${building.name})` : ''} έμεινε κενή. Τα κοινόχρηστα βαρύνουν τον ιδιοκτήτη.`,
      link: `/buildings/${building._id}`,
      dedupeKey: `vacant:${building._id}:${unit.propertyId}:${moment.utc().format('YYYYMMDD')}`
    },
    emailerUrl,
    (role, rId) => service.createServiceToken(role, rId)
  );
}

// Auto-link properties to buildings by matching ATAK prefix.
// When a tenant is assigned a property with an ATAK number,
// the property gets linked to the correct building automatically.
async function _autoLinkPropertiesToBuildings(
  realmId: string,
  propertyIds: string[]
): Promise<void> {
  if (!propertyIds.length) return;

  const properties: any[] = await Collections.Property.find({
    realmId,
    _id: { $in: propertyIds },
    atakNumber: { $exists: true, $ne: '' },
    buildingId: { $exists: false }
  }).lean();

  if (!properties.length) return;

  // Fetch all buildings once and build prefix map
  const buildings: any[] = await Collections.Building.find(
    { realmId },
    { atakPrefix: 1 }
  ).lean();
  const prefixMap = new Map(
    buildings.map((b: any) => [b.atakPrefix, String(b._id)])
  );

  const bulkOps = properties
    .filter((p: any) => p.atakNumber && p.atakNumber.length >= 6)
    .map((p: any) => {
      const buildingId = prefixMap.get(p.atakNumber.substring(0, 6));
      return buildingId
        ? { updateOne: { filter: { _id: p._id }, update: { buildingId } } }
        : null;
    })
    .filter(Boolean);

  if (bulkOps.length) {
    await Collections.Property.bulkWrite(bulkOps as any[]);
  }
}

async function _fetchTenants(
  realmId: string,
  tenantId?: string | string[]
): Promise<AnyRecord[]> {
  const $match: AnyRecord = {
    realmId
  };
  if (Array.isArray(tenantId)) {
    $match._id = { $in: tenantId.map((id) => new Collections.ObjectId(id)) };
  } else if (tenantId) {
    $match._id = new Collections.ObjectId(tenantId);
  }

  const tenants: AnyRecord[] = await Collections.Tenant.aggregate([
    { $match },
    {
      $lookup: {
        from: 'templates',
        let: {
          tenant_realmId: '$realmId',
          tenant_tenantId: { $toString: '$_id' },
          tenant_leaseId: '$leaseId'
        },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ['$realmId', '$$tenant_realmId'] },
                  { $in: ['$$tenant_leaseId', '$linkedResourceIds'] },
                  { $eq: ['$type', 'fileDescriptor'] }
                ]
              }
            }
          },
          {
            $lookup: {
              from: 'documents',
              let: { template_templateId: { $toString: '$_id' } },
              pipeline: [
                {
                  $match: {
                    $expr: {
                      $and: [
                        { $eq: ['$realmId', '$$tenant_realmId'] },
                        { $eq: ['$tenantId', '$$tenant_tenantId'] },
                        { $eq: ['$leaseId', '$$tenant_leaseId'] },
                        { $eq: ['$type', 'file'] },
                        { $eq: ['$templateId', '$$template_templateId'] }
                      ]
                    }
                  }
                },
                {
                  $project: {
                    realmId: 0,
                    leaseId: 0,
                    tenantId: 0,
                    type: 0,
                    mimeType: 0,
                    templateId: 0,
                    url: 0
                  }
                }
              ],
              as: 'documents'
            }
          },
          {
            $project: {
              realmId: 0,
              linkedResourceIds: 0,
              type: 0,
              hasExpiryDate: 0
            }
          }
        ],
        as: 'filesToUpload'
      }
    },
    { $sort: { name: 1 } }
  ]);

  await Collections.Tenant.populate(tenants, [
    {
      path: 'leaseId'
    },
    {
      path: 'properties.propertyId'
    }
  ]);

  const now = orgNow();
  tenants.forEach((tenant) =>
    tenant.filesToUpload?.forEach((fileToUpload: AnyRecord) => {
      const { required, requiredOnceContractTerminated, documents } =
        fileToUpload;
      fileToUpload.missing =
        (required || (requiredOnceContractTerminated && tenant.terminated)) &&
        (!documents.length ||
          !documents.some(({ expiryDate }: AnyRecord) =>
            expiryDate ? moment(expiryDate).isSameOrAfter(now) : true
          ));
    })
  );

  return tenants;
}

// Wave-20 F7: validate per-property date windows. Without this guard, a
// payload like {entryDate:01/12, exitDate:01/01} silently collapses every
// rent term to €0 because the contract loop computes negative spans.
// Wave-20 F8: also reject duplicate propertyIds — the same propertyId
// appearing twice doubles the billing and corrupts the rent ledger.
function _validatePropertyWindows(tenant: AnyRecord): void {
  const props = tenant.properties as AnyRecord[] | undefined;
  if (!Array.isArray(props) || props.length === 0) return;

  // Wave-20 F8: dedupe propertyIds.
  const seen = new Set<string>();
  for (let i = 0; i < props.length; i++) {
    const pid = props[i]?.propertyId ? String(props[i].propertyId) : '';
    if (!pid) continue;
    if (seen.has(pid)) {
      throw refusal('Το ίδιο ακίνητο υπάρχει δύο φορές στη μίσθωση.', 422);
    }
    seen.add(pid);
  }

  const tenantBegin = tenant.beginDate ? moment.utc(tenant.beginDate) : null;
  const tenantEnd = tenant.endDate ? moment.utc(tenant.endDate) : null;

  for (let i = 0; i < props.length; i++) {
    const p = props[i];
    const entry = p?.entryDate ? moment.utc(p.entryDate) : null;
    const exit = p?.exitDate ? moment.utc(p.exitDate) : null;

    // Said in Greek only when the lease has both its dates, so the sentence can
    // name them; otherwise the refusals below keep their English text.
    const occupancyText =
      tenantBegin && tenantEnd
        ? `Ακίνητο #${i + 1}: η εγκατάσταση πρέπει να είναι από ${dmy(tenantBegin.toDate())} έως ${dmy(tenantEnd.toDate())}, και η έναρξη όχι μετά τη λήξη.`
        : null;
    const occupancyRefusal = (english: string) =>
      occupancyText ? refusal(occupancyText, 422) : new ServiceError(english, 422);

    if (entry && exit && entry.isAfter(exit)) {
      throw occupancyRefusal(
        `properties[${i}].entryDate must be on or before exitDate`
      );
    }
    if (tenantBegin && entry && entry.isBefore(tenantBegin)) {
      throw occupancyRefusal(
        `properties[${i}].entryDate cannot be before tenant beginDate`
      );
    }
    if (tenantEnd && exit && exit.isAfter(tenantEnd)) {
      throw occupancyRefusal(
        `properties[${i}].exitDate cannot be after tenant endDate`
      );
    }

    // Tier A5 (B2) — Expense window validation. Each per-property expense
    // must satisfy beginDate ≤ endDate (when both are set), AND its window
    // must fit within the property's effective window (entry / exit). Without
    // these guards an expense could persist with an inverted window and
    // silently never appear on the rent ledger, or appear in the wrong
    // months. amount must be non-negative.
    const expenses = Array.isArray(p?.expenses)
      ? (p.expenses as AnyRecord[])
      : [];
    for (let j = 0; j < expenses.length; j++) {
      const e = expenses[j];
      if (e?.amount !== undefined && e.amount !== null && e.amount !== '') {
        validateFiniteNumber(
          e.amount,
          `properties[${i}].expenses[${j}].amount`,
          { min: 0, max: 10000000 }
        );
      }
      const eBegin = e?.beginDate ? moment.utc(e.beginDate) : null;
      const eEnd = e?.endDate ? moment.utc(e.endDate) : null;
      // As occupancyText: Greek only when the property has both its dates.
      const expenseText =
        entry && exit
          ? `Ακίνητο #${i + 1}, δαπάνη «${e?.title || 'Πάγιο έξοδο'}»: οι ημερομηνίες πρέπει να είναι από ${dmy(entry.toDate())} έως ${dmy(exit.toDate())}, και το «Από» όχι μετά το «Έως».`
          : null;
      const expenseRefusal = (english: string) =>
        expenseText ? refusal(expenseText, 422) : new ServiceError(english, 422);
      if (eBegin && eEnd && eBegin.isAfter(eEnd)) {
        throw expenseRefusal(
          `properties[${i}].expenses[${j}].beginDate must be on or before endDate`
        );
      }
      // Expense window must sit within the property's window.
      if (entry && eBegin && eBegin.isBefore(entry)) {
        throw expenseRefusal(
          `properties[${i}].expenses[${j}].beginDate cannot be before property entryDate`
        );
      }
      if (exit && eEnd && eEnd.isAfter(exit)) {
        throw expenseRefusal(
          `properties[${i}].expenses[${j}].endDate cannot be after property exitDate`
        );
      }
    }
  }
}

function _propertiesHaveRentData(properties?: AnyRecord[]): boolean {
  return (
    !!properties?.length &&
    properties.every(
      ({ rent, entryDate, exitDate }: AnyRecord) =>
        rent && entryDate && exitDate
    )
  );
}

// Wave-24 A1+A5: shared body-shape validators applied by add() and update().
// Without a single helper, drift between POST and PATCH was the source of A1
// (PATCH had guaranty validators but POST didn't) and A5 (negative
// properties[].rent slipping through). Centralizing makes future drift
// impossible.
function _validateOccupantPayload(
  body: AnyRecord,
  opts: { isCreate?: boolean } = {}
): void {
  // Wave-24 A1: deposit field validators on add(). PATCH already had these
  // (wave-21 C28-B1/B2); POST silently persisted negatives.
  if (body.guaranty !== undefined) {
    validateFiniteNumber(body.guaranty, 'guaranty', {
      min: 0,
      max: 10000000
    });
  }
  if (body.guarantyPayback !== undefined) {
    validateFiniteNumber(body.guarantyPayback, 'guarantyPayback', {
      min: 0,
      max: 10000000
    });
  }
  // Compare EFFECTIVE payback against EFFECTIVE guaranty. On create there is
  // no persisted document, so an absent guaranty is 0 — the copy-from-tenant
  // flow used to send guarantyPayback WITHOUT guaranty and the old
  // both-must-be-present condition let it through, producing a tenant whose
  // accounting row refunded a deposit it never received. On update() an
  // absent guaranty means "keep the persisted one", which is resolved against
  // the stored doc further down; skip it here.
  const effectiveGuaranty =
    body.guaranty !== undefined
      ? Number(body.guaranty)
      : opts.isCreate
        ? 0
        : undefined;
  if (
    effectiveGuaranty !== undefined &&
    body.guarantyPayback !== undefined &&
    Number.isFinite(effectiveGuaranty) &&
    Number.isFinite(Number(body.guarantyPayback)) &&
    Number(body.guarantyPayback) > effectiveGuaranty
  ) {
    // Name both figures: "cannot exceed guaranty" alone left the landlord guessing
    // which number was wrong when the deposit had already been partly refunded.
    throw refusal(
      `Το ποσό επιστροφής εγγύησης (${euro(Number(body.guarantyPayback))}) δεν μπορεί να ξεπερνά την εγγύηση (${euro(effectiveGuaranty)}).`,
      422
    );
  }

  // Wave-24 A5: negative properties[].rent silently produced negative
  // grandTotal entries for the term. Validate each property.rent here.
  if (Array.isArray(body.properties)) {
    body.properties.forEach((p: AnyRecord, i: number) => {
      if (p?.rent !== undefined && p.rent !== null && p.rent !== '') {
        validateFiniteNumber(p.rent, `properties[${i}].rent`, {
          min: 0,
          max: 10000000
        });
      }
    });
  }

  _validateContacts(body.contacts);
}

// contacts[] carries the phone numbers and e-mail addresses the SMS / e-mail
// / Telegram channels actually dial (emailmanager._sendSms reads
// contacts[].phone1/phone2; frontdata.toOccupantData reads contacts[].email).
// The Mongoose subdoc types every field as a bare String and no manager
// validated any of it, so a direct POST/PATCH persisted "abc-not-a-phone" and
// it only failed months later at delivery time.
function _validateContacts(contacts: unknown): void {
  if (contacts === undefined || contacts === null) return;
  validateArrayMaxLength(contacts, 20, 'contacts');
  (contacts as AnyRecord[]).forEach((c: AnyRecord, i: number) => {
    if (c === null || typeof c !== 'object' || Array.isArray(c)) {
      throw new ServiceError(`contacts[${i}] must be an object`, 422);
    }
    validateStringField(c.contact, `contacts[${i}].contact`, { max: 200 });
    validateStringField(c.notes, `contacts[${i}].notes`, { max: 2000 });
    // Empty string is the "no channel on file" representation the form sends
    // for a co-tenant the landlord only has a name for — legitimate, so only
    // a NON-empty value is format-checked.
    ['phone', 'phone1', 'phone2'].forEach((field) => {
      const raw = validateStringField(c[field], `contacts[${i}].${field}`, {
        max: 30
      });
      if (raw && !isValidPhone(raw)) {
        throw new ServiceError(
          `contacts[${i}].${field} is not a valid phone number`,
          422
        );
      }
    });
    const email = validateStringField(c.email, `contacts[${i}].email`, {
      max: 200
    });
    if (email && !isValidEmail(email)) {
      throw new ServiceError(
        `contacts[${i}].email is not a valid email address`,
        422
      );
    }
  });
}

// Cross-tenant double-occupancy guard. For every propertyId in the incoming
// tenant's properties[], reject if another active tenant in the same realm
// occupies that SAME propertyId during an overlapping per-property date
// window. Compares PER-PROPERTY entryDate/exitDate (with tenant-level
// beginDate/endDate as fallback) instead of tenant-level windows — so a
// mid-year handover (T_OLD vacates apt2 30/06, T_NEW takes apt2 from 01/08)
// is correctly accepted even when both tenants' tenant-level windows still
// span the full year. The terminationDate further clamps the upper bound.
//
// Excludes the current tenant's own _id (so editing your own tenant doesn't
// fail) and tenants whose effective per-property window doesn't actually
// overlap the new assignment.
async function _assertNoDoubleOccupancy(
  realmId: string,
  incoming: AnyRecord,
  excludeTenantId?: string
): Promise<void> {
  if (!Array.isArray(incoming.properties) || !incoming.properties.length)
    return;

  const incomingBegin = incoming.beginDate
    ? moment.utc(incoming.beginDate)
    : null;
  const incomingTermination = incoming.terminationDate
    ? moment.utc(incoming.terminationDate)
    : null;
  const incomingTenantEnd = incoming.endDate
    ? moment.utc(incoming.endDate)
    : null;
  if (!incomingBegin || (!incomingTenantEnd && !incomingTermination)) return;

  // Build the per-property effective window for each propertyId in payload:
  //   from = max(tenant.beginDate, property.entryDate)
  //   to   = min(tenant.endDate, property.exitDate, terminationDate)
  type Window = { propertyId: string; from: moment.Moment; to: moment.Moment };
  const incomingWindows: Window[] = [];
  for (const p of incoming.properties as AnyRecord[]) {
    if (!p.propertyId) continue;
    const entry = p.entryDate ? moment.utc(p.entryDate) : null;
    const exit = p.exitDate ? moment.utc(p.exitDate) : null;
    // from = max(tenantBegin, propertyEntry || tenantBegin)
    const from = entry && entry.isAfter(incomingBegin) ? entry : incomingBegin;
    // candidate upper bounds: tenantEnd, propertyExit, termination
    const candidates: moment.Moment[] = [];
    if (incomingTenantEnd) candidates.push(incomingTenantEnd);
    if (exit) candidates.push(exit);
    if (incomingTermination) candidates.push(incomingTermination);
    if (!candidates.length) continue;
    let to = candidates[0];
    for (const c of candidates) if (c.isBefore(to)) to = c;
    if (!from.isSameOrBefore(to)) continue; // empty window
    incomingWindows.push({ propertyId: String(p.propertyId), from, to });
  }
  if (!incomingWindows.length) return;

  const propertyIds = incomingWindows.map((w) => w.propertyId);

  const filter: AnyRecord = {
    realmId,
    'properties.propertyId': { $in: propertyIds }
  };
  if (excludeTenantId) {
    filter._id = { $ne: new Collections.ObjectId(excludeTenantId) };
  }

  const others: AnyRecord[] = await Collections.Tenant.find(filter).lean();
  for (const other of others) {
    const otherBegin = other.beginDate ? moment.utc(other.beginDate) : null;
    const otherTermination = other.terminationDate
      ? moment.utc(other.terminationDate)
      : null;
    const otherTenantEnd = other.endDate ? moment.utc(other.endDate) : null;
    if (!otherBegin || (!otherTenantEnd && !otherTermination)) continue;

    for (const otherProp of (other.properties || []) as AnyRecord[]) {
      const otherPropId = String(otherProp.propertyId || '');
      if (!otherPropId) continue;
      const incomingW = incomingWindows.find(
        (w) => w.propertyId === otherPropId
      );
      if (!incomingW) continue;

      const oEntry = otherProp.entryDate
        ? moment.utc(otherProp.entryDate)
        : null;
      const oExit = otherProp.exitDate ? moment.utc(otherProp.exitDate) : null;

      const oFrom = oEntry && oEntry.isAfter(otherBegin) ? oEntry : otherBegin;
      const oCandidates: moment.Moment[] = [];
      if (otherTenantEnd) oCandidates.push(otherTenantEnd);
      if (oExit) oCandidates.push(oExit);
      if (otherTermination) oCandidates.push(otherTermination);
      if (!oCandidates.length) continue;
      let oTo = oCandidates[0];
      for (const c of oCandidates) if (c.isBefore(oTo)) oTo = c;
      if (!oFrom.isSameOrBefore(oTo)) continue;

      // Per-property window overlap.
      const overlaps =
        oFrom.isSameOrBefore(incomingW.to) && oTo.isSameOrAfter(incomingW.from);
      if (overlaps) {
        throw refusal(
          `Το ακίνητο είναι ήδη μισθωμένο στον ενοικιαστή ${other.name} σε αυτή την περίοδο.`,
          422
        );
      }
    }
  }
}

export async function add(req: Req, res: Res) {
  const realm = req.realm;

  // Wave-21 C30-B5: strip server-owned identity fields from the payload.
  // _id is also destructured later via _formatTenant, but stripping here
  // prevents accidental retention of __v/realmId from a round-tripped GET.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const {
    _id: _ignoredId,
    __v: _ignoredV,
    realmId: _ignoredRealmId,
    ...rest
  } = (req.body || {}) as any;
  req.body = rest;

  // Strict type guard for `name` — hits .trim() later. Mongoose string casts
  // would otherwise turn a non-string (e.g. {$ne: ''} NoSQL injection probe)
  // into a generic 500.
  if (req.body?.name !== undefined && typeof req.body.name !== 'string') {
    throw new ServiceError('name must be a string', 422);
  }

  // Optional fields that the frontend round-trips with `null` when the tenant
  // is an individual (non-company). Allow string OR null OR undefined; reject
  // anything else (numbers, objects, mongo operators) before _formatTenant.
  ['company', 'legalForm', 'siret', 'manager'].forEach((field) => {
    const v = req.body?.[field];
    if (v !== undefined && v !== null && typeof v !== 'string') {
      throw new ServiceError(
        `${field} must be a string, null, or omitted`,
        422
      );
    }
  });

  // Reject empty/whitespace propertyId entries early. _buildPropertyMap
  // would otherwise return undefined for `""`, _formatTenant happily passes
  // it through, and the rent computation crashes deep in Contract.create
  // with an opaque message — or worse, persists a tenant with an unusable
  // properties[] entry.
  if (Array.isArray(req.body.properties)) {
    req.body.properties.forEach((p: AnyRecord, i: number) => {
      if (
        p?.propertyId !== undefined &&
        p?.propertyId !== null &&
        (typeof p.propertyId !== 'string' || !p.propertyId.trim())
      ) {
        throw new ServiceError(
          `properties[${i}].propertyId must be a valid id or omitted`,
          422
        );
      }
    });
  }

  // Wave-24 A2: empty-string leaseId from the frontend was being passed
  // through to Mongoose, which then cast-failed on every subsequent GET that
  // populated `leaseId`. Normalize to undefined so the doc has no leaseId.
  if (req.body.leaseId === '' || req.body.leaseId === null) {
    delete req.body.leaseId;
  }

  // Wave-24 A1+A5: shared body-shape validators (deposit + per-property rent).
  _validateOccupantPayload(req.body, { isCreate: true });

  // Tenant-import directive (NOT a Tenant schema field): "mark all past months
  // paid". Capture it from the raw body BEFORE formatting, then ensure it never
  // reaches the persisted occupant doc. Consumed only by Contract.create below.
  const markPastPaid = req.body?.markPastPaid === true;

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { _id, markPastPaid: _mpp, ...occupant } = _formatTenant(req.body);
  void _mpp;

  // Validate + normalize name (trim, length cap, non-empty)
  const trimmedName = validateStringField(occupant.name, 'name', {
    min: 1,
    max: 200,
    required: true
  });
  occupant.name = trimmedName;

  if (!occupant.name) {
    logger.error('missing tenant name');
    throw new ServiceError('missing fields', 422);
  }

  // Tier A1 — Tenant min-required at creation.
  // Natural persons MUST carry firstName + lastName + taxId.
  // Legal entities MUST carry company + taxId + legalForm.
  // AADE PDF import paths (greekleaseparser / pdfimportmanager) supply these
  // fields, so import flow is unaffected. Phone/email are intentionally NOT
  // required at creation — the AADE PDF doesn't carry them, and the tile
  // missing-info warning surfaces them post-create instead.
  const isCompanyTenant = occupant.isCompany === true;
  if (isCompanyTenant) {
    if (
      !occupant.company ||
      typeof occupant.company !== 'string' ||
      !occupant.company.trim()
    ) {
      throw new ServiceError(
        'company is required for legal-entity tenants',
        422
      );
    }
    if (
      !occupant.legalForm ||
      typeof occupant.legalForm !== 'string' ||
      !occupant.legalForm.trim()
    ) {
      throw new ServiceError(
        'legalForm is required for legal-entity tenants',
        422
      );
    }
  } else {
    if (
      !occupant.firstName ||
      typeof occupant.firstName !== 'string' ||
      !occupant.firstName.trim()
    ) {
      throw new ServiceError(
        'firstName is required for natural-person tenants',
        422
      );
    }
    if (
      !occupant.lastName ||
      typeof occupant.lastName !== 'string' ||
      !occupant.lastName.trim()
    ) {
      throw new ServiceError(
        'lastName is required for natural-person tenants',
        422
      );
    }
  }
  if (
    !occupant.taxId ||
    typeof occupant.taxId !== 'string' ||
    !occupant.taxId.trim()
  ) {
    throw new ServiceError('taxId is required', 422);
  }
  // Tier C1 — AFM checksum. Reject obviously-invalid AFMs at creation
  // (typo, transposition, partial entry). AADE PDF imports always carry
  // a checksum-valid AFM; manual entry can mistype.
  validateGreekAFM(occupant.taxId, 'taxId');
  if (occupant.leaseId) {
    validateObjectId(occupant.leaseId, 'leaseId');
    const leaseExists = await Collections.Lease.exists({
      _id: occupant.leaseId,
      realmId: realm!._id
    });
    if (!leaseExists) {
      throw new ServiceError('Lease not found', 404);
    }
    // A tenant attached to a lease but with no properties materializes the
    // configured number of zero-rent terms (e.g. 12 monthly entries with
    // grandTotal=0), polluting the rent ledger and dashboards. Refuse
    // upfront — the UI should pick at least one property before save.
    if (!occupant.properties || occupant.properties.length === 0) {
      throw new ServiceError(
        'Tenant with a lease must have at least one property',
        422
      );
    }
  }
  validateFiniteNumber(occupant.vatRatio, 'vatRatio', { min: 0, max: 1 });
  validateFiniteNumber(occupant.discount, 'discount', {
    min: 0,
    max: 10000000
  });
  // Use isSameOrBefore so equal begin/end dates surface here as 422 rather
  // than later inside Contract.create as a 409 (the contract layer treats
  // equal dates as a duration error).
  if (
    occupant.beginDate &&
    occupant.endDate &&
    moment(occupant.endDate).isSameOrBefore(moment(occupant.beginDate))
  ) {
    throw refusal(
      'Η ημερομηνία λήξης πρέπει να είναι μετά την ημερομηνία έναρξης.',
      422
    );
  }

  // Wave-20 F7+F8: per-property date windows + duplicate propertyId guard.
  _validatePropertyWindows(occupant);

  // Cross-tenant overlap guard: block double-booking the same property in
  // overlapping date windows within the same realm.
  await _assertNoDoubleOccupancy(realm!._id, occupant);

  const propertyMap = await _buildPropertyMap(realm);

  // Cross-realm guard: every propertyId in the body must resolve to a
  // property in THIS realm. Without this, the .price access on the next
  // line throws an opaque TypeError 500 when a foreign propertyId is
  // passed; turn that into a clear 422 instead.
  occupant.properties?.forEach((p: AnyRecord, i: number) => {
    if (p?.propertyId && !propertyMap[String(p.propertyId)]) {
      throw new ServiceError(
        `properties[${i}].propertyId not found in this organization`,
        422
      );
    }
  });

  occupant.properties?.forEach((property: AnyRecord) => {
    property.property = propertyMap[property.propertyId];
    property.rent = property.rent || property.property.price;
    property.expenses =
      property.expenses ||
      (property.property.expense && [
        { title: 'general expense', amount: property.property.expense }
      ]) ||
      [];
  });

  // Reject discounts that exceed the rentable amount. Without this, a 600€
  // discount on a 500€ rent slips through, produces a negative preTaxAmount
  // (-100€), and task 4_vats then computes a negative VAT (e.g. -13€) and a
  // negative grandTotal (-113€) — values that propagate into accounting,
  // dashboard totals and CSV exports.
  if (
    Number(occupant.discount) > 0 &&
    Array.isArray(occupant.properties) &&
    occupant.properties.length
  ) {
    const totalRent = occupant.properties.reduce(
      (sum: number, p: AnyRecord) =>
        sum + (Number(p.rent) || Number(p.property?.price) || 0),
      0
    );
    if (Number(occupant.discount) > totalRent) {
      throw refusal(
        `Η έκπτωση (${euro(occupant.discount)}) δεν μπορεί να ξεπερνά το σύνολο του ενοικίου (${euro(totalRent)}).`,
        422
      );
    }
  }

  try {
    occupant.rents = [];
    if (
      occupant.beginDate &&
      occupant.endDate &&
      _propertiesHaveRentData(occupant.properties)
    ) {
      // Auto-link properties to buildings by ATAK prefix
      const propIds = occupant.properties
        .map((p: AnyRecord) => p.propertyId)
        .filter(Boolean);
      await _autoLinkPropertiesToBuildings(realm!._id, propIds);

      const buildings = await _fetchBuildingsForProperties(
        realm!._id,
        occupant.properties,
        // Wave-17 B1: include the in-flight tenant so equal-allocation
        // tenant groups already reflect this NEW tenant on first save.
        { properties: occupant.properties }
      );

      // Tenant import "mark all past months paid": when the client sets
      // markPastPaid, seed every term strictly before the CURRENT term as
      // already fully paid (see contract.ts create() autoPayThroughTerm). This
      // replaces the old client PATCH loop that paid each month's CUMULATIVE
      // grandTotal (over-recording collected N-fold — the ΟΔΟΣ ΗΤΑ 24 garbage).
      // Current term = the ledger's own (Contract.currentTermOf).
      const freq = occupant.frequency || 'months';
      const autoPayThroughTerm = markPastPaid
        ? Contract.currentTermOf(freq)
        : undefined;

      // Schema default ('months') applies at persistence time. Fall back
      // here too because Contract.create requires frequency for the rent
      // term math regardless of what Mongoose will set on save.
      const contract = Contract.create({
        begin: occupant.beginDate,
        end: occupant.endDate,
        frequency: freq,
        properties: occupant.properties,
        buildings,
        vatRate: occupant.vatRatio,
        discount: occupant.discount || 0,
        rents: [],
        autoPayThroughTerm
      });

      occupant.rents = contract.rents;
    }
  } catch (error) {
    // Contract.create throws on validation issues (bad frequency, empty
    // properties, termination out of range, end<=begin). These are
    // unprocessable entity (422), not concurrency conflicts (409).
    throw _contractRefusal(error);
  }

  const newOccupant: any = await Collections.Tenant.create({
    ...occupant,
    realmId: realm!._id
  });

  // Sync building occupancy
  const linkedPropIds =
    (newOccupant as any).properties
      ?.map((p: AnyRecord) => p.propertyId)
      .filter(Boolean) || [];
  await _syncOccupancyForProperties(realm!._id, linkedPropIds, 'link');

  // Wave-20 F1: cohort changed — sibling tenants in the same building(s)
  // need re-allocation (equal-method denominator depends on cohort size).
  if (linkedPropIds.length) {
    // Re-route repair shares BEFORE the sibling rent recompute so a repair
    // distributed while this unit was vacant lands on the new tenant's rent.
    await _redistributeRepairsForProperties(realm!._id, linkedPropIds);
    await _recomputeSiblingTenantsInBuildings(
      realm!._id,
      linkedPropIds,
      String(newOccupant._id)
    );
    await _recomputeVacantOwnerForProperties(realm!._id, linkedPropIds);
  }

  const occupants = await _fetchTenants(req.realm!._id, newOccupant._id);
  res.json(FD.toOccupantData(occupants.length ? occupants[0] : (null as any)));
}

export async function update(req: Req, res: Res) {
  const realm = req.realm;
  const occupantId = req.params.id;
  validateObjectId(occupantId, 'tenant id');

  // Wave-24 A2: empty-string leaseId on edit poisons populate() in tenantmanager.
  if (req.body.leaseId === '' || req.body.leaseId === null) {
    delete req.body.leaseId;
  }

  // Wave-24 A5: per-property rent validation (mirror add()).
  _validateOccupantPayload(req.body);

  // Strict type guard for `name` — hits .trim() later. Mongoose string casts
  // would otherwise turn a non-string (e.g. {$ne: ''} NoSQL injection probe)
  // into a generic 500.
  if (req.body?.name !== undefined && typeof req.body.name !== 'string') {
    throw new ServiceError('name must be a string', 422);
  }

  // Optional fields that the frontend round-trips with `null` when the tenant
  // is an individual (non-company). Allow string OR null OR undefined; reject
  // anything else (numbers, objects, mongo operators) before _formatTenant.
  ['company', 'legalForm', 'siret', 'manager'].forEach((field) => {
    const v = req.body?.[field];
    if (v !== undefined && v !== null && typeof v !== 'string') {
      throw new ServiceError(
        `${field} must be a string, null, or omitted`,
        422
      );
    }
  });

  const newOccupant = _formatTenant(req.body);

  // «Write off what is unpaid» is a request, not a field of the tenant: a strict `true`,
  // alongside a termination date, and it is never stored. It is acted on only once every
  // validation below has passed (see after Contract.update).
  const writeOffRequested =
    newOccupant.writeOffUnpaid === true && !!newOccupant.terminationDate;
  delete newOccupant.writeOffUnpaid;
  let writtenOff = { months: 0, amount: 0 };

  // _formatTenant sets company/legalForm/siret/capital to null for non-company
  // tenants. When the frontend round-trips that document back on edit, the
  // null values reach validateStringField (which only accepts string) and
  // 422 on the second save. Normalize null → undefined so the validators
  // simply skip these optional fields.
  ['company', 'legalForm', 'siret', 'manager'].forEach((field) => {
    if (newOccupant[field] === null) newOccupant[field] = undefined;
  });

  if (!newOccupant.properties) {
    newOccupant.properties = [];
  }

  // Validate + normalize name (trim, length cap, non-empty) — mirror add().
  // After _formatTenant, .name has already been derived from manager/company
  // when applicable, so we apply the same field-level validation here.
  newOccupant.name = validateStringField(newOccupant.name, 'name', {
    min: 1,
    max: 200,
    required: true
  });
  if (newOccupant.manager !== undefined) {
    const trimmedManager = validateStringField(newOccupant.manager, 'manager', {
      min: 1,
      max: 200
    });
    if (trimmedManager !== undefined) newOccupant.manager = trimmedManager;
  }
  if (newOccupant.company !== undefined) {
    const trimmedCompany = validateStringField(newOccupant.company, 'company', {
      min: 1,
      max: 200
    });
    if (trimmedCompany !== undefined) newOccupant.company = trimmedCompany;
  }

  if (!newOccupant.name) {
    logger.error('missing tenant name');
    throw new ServiceError('missing fields', 422);
  }
  if (newOccupant.leaseId) {
    validateObjectId(newOccupant.leaseId, 'leaseId');
    const leaseExists = await Collections.Lease.exists({
      _id: newOccupant.leaseId,
      realmId: realm!._id
    });
    if (!leaseExists) {
      throw new ServiceError('Lease not found', 404);
    }
  }
  validateFiniteNumber(newOccupant.vatRatio, 'vatRatio', { min: 0, max: 1 });
  validateFiniteNumber(newOccupant.discount, 'discount', {
    min: 0,
    max: 10000000
  });
  // Wave-21 C28-B1/B2: deposit field validators. Without these, negative
  // values for guaranty / guarantyPayback are silently persisted and break
  // accounting aggregations downstream.
  validateFiniteNumber(newOccupant.guaranty, 'guaranty', {
    min: 0,
    max: 10000000
  });
  validateFiniteNumber(newOccupant.guarantyPayback, 'guarantyPayback', {
    min: 0,
    max: 10000000
  });
  // Use isSameOrBefore so equal begin/end dates surface here as 422 rather
  // than later inside Contract.update/create as a 409.
  if (
    newOccupant.beginDate &&
    newOccupant.endDate &&
    moment(newOccupant.endDate).isSameOrBefore(moment(newOccupant.beginDate))
  ) {
    throw refusal(
      'Η ημερομηνία λήξης πρέπει να είναι μετά την ημερομηνία έναρξης.',
      422
    );
  }

  const originalOccupantDoc: any = await Collections.Tenant.findOne({
    _id: occupantId,
    realmId: realm!._id
  }).lean();

  if (!originalOccupantDoc) {
    throw new ServiceError('tenant not found', 404);
  }
  const originalOccupant = originalOccupantDoc;

  // Wave-21 C28-B3: guarantyPayback may not exceed guaranty. The "effective"
  // guaranty is the new value if supplied else the persisted one.
  const effGuaranty =
    newOccupant.guaranty != null
      ? Number(newOccupant.guaranty)
      : Number(originalOccupant.guaranty || 0);
  const effPayback =
    newOccupant.guarantyPayback != null
      ? Number(newOccupant.guarantyPayback)
      : Number(originalOccupant.guarantyPayback || 0);
  if (
    Number.isFinite(effGuaranty) &&
    Number.isFinite(effPayback) &&
    effPayback > effGuaranty
  ) {
    throw refusal(
      `Το ποσό επιστροφής εγγύησης (${euro(effPayback)}) δεν μπορεί να ξεπερνά την εγγύηση (${euro(effGuaranty)}).`,
      422
    );
  }

  // Wave-21 C28-B4: guaranty itself is locked once a terminationDate is on
  // file. The post-termination workflow expects guaranty to be the agreed
  // deposit amount; refunding (guarantyPayback) is the only thing that
  // changes after termination.
  if (
    newOccupant.guaranty !== undefined &&
    originalOccupant.terminationDate &&
    Number(newOccupant.guaranty) !== Number(originalOccupant.guaranty || 0)
  ) {
    throw refusal(
      'Η εγγύηση δεν μπορεί να αλλάξει μετά τον τερματισμό της μίσθωσης.',
      422
    );
  }
  // E15: __v is REQUIRED on the PATCH body. Falling back to the freshly
  // re-read __v silently disabled optimistic locking the moment a client
  // forgot to round-trip the field — two concurrent editors would each
  // miss the conflict signal because the server kept "winning" each
  // race against itself. A missing __v now surfaces as 422 so the
  // client gets a deterministic error and the user is forced to refresh.
  const requestedVersion = Number(req.body.__v);
  if (!Number.isFinite(requestedVersion)) {
    throw new ServiceError(
      'tenant __v is required on PATCH (optimistic lock)',
      422
    );
  }
  const documentVersion = requestedVersion;

  if (originalOccupant.documents) {
    newOccupant.documents = originalOccupant.documents;
  }

  // Wave-20 F7+F8: per-property date windows + duplicate propertyId guard.
  _validatePropertyWindows(newOccupant);

  // Wave-21 C26-B5: refuse endDate shrinks that would orphan PAID rents.
  // A landlord may legitimately shrink the lease (lease was actually
  // shorter than registered), so we don't block unpaid orphans — but
  // discarding a rent that was already paid corrupts the audit trail.
  if (
    newOccupant.endDate &&
    originalOccupantDoc.endDate &&
    moment
      .utc(newOccupant.endDate)
      .isBefore(moment.utc(originalOccupantDoc.endDate))
  ) {
    const newEndTerm = Number(
      moment.utc(newOccupant.endDate).format('YYYYMMDDHH')
    );
    const orphanPaid = (
      (originalOccupantDoc.rents || []) as AnyRecord[]
    ).filter((rent: AnyRecord) => {
      if (!Number.isFinite(Number(rent.term))) return false;
      if (Number(rent.term) <= newEndTerm) return false;
      const paidByPayments =
        rent.payments &&
        rent.payments.some((payment: AnyRecord) => Number(payment.amount) > 0);
      const paidBySettlement = (rent.discounts || []).some(
        (discount: AnyRecord) =>
          discount.origin === 'settlement' || discount.origin === 'writeoff'
      );
      // R4: settlement-origin debts (extra charges) are recorded money too.
      const hasSettlementDebt = (rent.debts || []).some(
        (debt: AnyRecord) => Number(debt.amount) > 0
      );
      return !!(paidByPayments || paidBySettlement || hasSettlementDebt);
    });
    if (orphanPaid.length) {
      throw refusal(
        orphanPaid.length === 1
          ? '1 μήνας με καταβολή μένει εκτός της νέας ημερομηνίας λήξης. Διαγράψτε πρώτα αυτή την καταβολή.'
          : `${orphanPaid.length} μήνες με καταβολές μένουν εκτός της νέας ημερομηνίας λήξης. Διαγράψτε πρώτα αυτές τις καταβολές.`,
        422
      );
    }
  }

  // Cross-tenant overlap guard for edits — exclude this tenant's own _id so
  // extending dates doesn't conflict with itself.
  await _assertNoDoubleOccupancy(realm!._id, newOccupant, occupantId);

  const propertyMap = await _buildPropertyMap(realm);

  // Cross-realm guard. propertyMap is realm-scoped; if a propertyId in
  // the body does not resolve here it either belongs to a different
  // realm or does not exist. Persisting a foreign propertyId on this
  // tenant would leave a dangling reference (the rent pipeline would
  // silently drop the line, but the orphan stays in mongo and pollutes
  // future queries). Reject loudly instead.
  newOccupant.properties.forEach((rentedProperty: AnyRecord) => {
    if (!rentedProperty.propertyId) return;
    const inRealm = !!propertyMap[String(rentedProperty.propertyId)];
    const wasOriginallyAssigned = (originalOccupant.properties || []).some(
      ({ propertyId }: AnyRecord) =>
        String(propertyId) === String(rentedProperty.propertyId)
    );
    if (!inRealm && !wasOriginallyAssigned) {
      throw new ServiceError(
        `Property ${rentedProperty.propertyId} not found in this organization`,
        422
      );
    }
  });

  newOccupant.properties = newOccupant.properties.map(
    (rentedProperty: AnyRecord) => {
      if (!rentedProperty.property) {
        const orignalProperty = originalOccupant.properties?.find(
          ({ propertyId }: AnyRecord) =>
            propertyId === rentedProperty.propertyId
        );

        rentedProperty.property =
          orignalProperty?.property || propertyMap[rentedProperty.propertyId];
      }

      return rentedProperty;
    }
  );

  // Mirror the cap check from add(): a discount > total rent silently
  // produces negative preTaxAmount → negative VAT → negative grandTotal,
  // which then poisons every aggregator that consumes it.
  if (
    Number(newOccupant.discount) > 0 &&
    Array.isArray(newOccupant.properties) &&
    newOccupant.properties.length
  ) {
    const totalRent = newOccupant.properties.reduce(
      (sum: number, p: AnyRecord) =>
        sum + (Number(p.rent) || Number(p.property?.price) || 0),
      0
    );
    if (Number(newOccupant.discount) > totalRent) {
      throw refusal(
        `Η έκπτωση (${euro(newOccupant.discount)}) δεν μπορεί να ξεπερνά το σύνολο του ενοικίου (${euro(totalRent)}).`,
        422
      );
    }
  }

  if (
    newOccupant.beginDate &&
    newOccupant.endDate &&
    _propertiesHaveRentData(newOccupant.properties)
  ) {
    // L2 (destructive-write audit 2026-07): changing the lease FREQUENCY
    // re-derives every rent term key, and Contract.update restores recorded
    // payments to rebuilt rents by EXACT term number — so a re-keyed paid term
    // is silently dropped (and _checkLostPayments misses it: the payment DATE
    // still falls in-window). There is no faithful monthly→yearly payment
    // remap, so refuse the change when the PERSISTED tenant has recorded
    // payments/settlements. Compare against originalOccupantDoc.frequency (the
    // real prior value) — a guard inside Contract.update can't see it because
    // every caller reconstructs the contract's frequency from the new value.
    const newFreq = newOccupant.frequency || 'months';
    const oldFreq = originalOccupantDoc.frequency || 'months';
    if (newFreq !== oldFreq) {
      const hasRecorded = (originalOccupantDoc.rents || []).some(
        (rent: AnyRecord) =>
          (rent.payments || []).some((p: AnyRecord) => Number(p.amount) > 0) ||
          (rent.discounts || []).some(
            (d: AnyRecord) =>
              (d.origin === 'settlement' || d.origin === 'writeoff') &&
              Number(d.amount) > 0
          ) ||
          (rent.debts || []).some((d: AnyRecord) => Number(d.amount) > 0)
      );
      if (hasRecorded) {
        throw refusal(
          "Ο ενοικιαστής έχει καταχωρημένες καταβολές, γι' αυτό η μίσθωση δεν μπορεί να περάσει σε συμβόλαιο με άλλο τύπο προγράμματος. Διαλέξτε συμβόλαιο με τον ίδιο τύπο ή διαγράψτε πρώτα τις καταβολές.",
          422
        );
      }
    }
    try {
      const termFrequency = newOccupant.frequency || 'months';

      // Auto-link new properties to buildings by ATAK prefix
      const newPropIds = newOccupant.properties
        .map((p: AnyRecord) => p.propertyId)
        .filter(Boolean);
      await _autoLinkPropertiesToBuildings(realm!._id, newPropIds);

      // Fetch buildings for both old and new properties to cover property changes
      const allPropertyIds = [
        ...new Set([
          ...originalOccupant.properties.map((p: AnyRecord) => p.propertyId),
          ...newOccupant.properties.map((p: AnyRecord) => p.propertyId)
        ])
      ];
      const buildings = await _fetchBuildingsForProperties(
        realm!._id,
        allPropertyIds.map((id: string) => ({ propertyId: id })),
        // Wave-17 B1: include the in-flight tenant (with its CURRENT
        // properties[]) so the grouping reflects this UPDATE, not the
        // persisted stale state.
        { _id: occupantId, properties: newOccupant.properties }
      );

      const contract = {
        begin: originalOccupant.beginDate,
        end: originalOccupant.endDate,
        frequency: termFrequency,
        terms: Math.ceil(
          moment(originalOccupant.endDate).diff(
            moment(originalOccupant.beginDate),
            termFrequency as moment.unitOfTime.Diff,
            true
          )
        ),
        properties: originalOccupant.properties,
        buildings,
        vatRate: originalOccupant.vatRatio,
        discount: originalOccupant.discount,
        rents: originalOccupant.rents
      };

      const modification: AnyRecord = {
        begin: newOccupant.beginDate,
        end: newOccupant.endDate,
        termination: newOccupant.terminationDate,
        properties: newOccupant.properties,
        frequency: termFrequency
      };
      if (newOccupant.vatRatio !== undefined) {
        modification.vatRate = newOccupant.vatRatio;
      }
      if (newOccupant.discount !== undefined) {
        modification.discount = newOccupant.discount;
      }

      const newContract = Contract.update(contract, modification);
      // The terminated ledger is built; the debt of the months that have come is written
      // off in it, in memory, so the ONE versioned save below stores both or neither.
      if (writeOffRequested) {
        writtenOff = applyWriteOffs(newContract, orgTerm());
      }
      newOccupant.rents = newContract.rents;
    } catch (e) {
      // Contract.update throws on validation issues (e.g. termination out of
      // contract time frame, bad date ranges). These are 422, not 409.
      // 409 is reserved below for genuine optimistic-lock concurrency
      // conflicts (the __v mismatch).
      throw _contractRefusal(e);
    }
  } else {
    // R4 (destructive-write audit 2026-07): a rent counts as "has recorded
    // money state" if it carries payments OR settlement-origin discounts OR
    // settlement-origin debts (extra charges recorded via the payment dialog
    // with zero payment). The old predicate omitted debts, so a tenant whose
    // ledger held ONLY a settlement debt was wiped (rents=[]) on an edit that
    // dropped rent-data. Mirror Contract._isPayment, which treats debts as
    // recorded state.
    const _rentHasRecordedMoney = (rent: AnyRecord) =>
      (rent.payments &&
        rent.payments.some((p: AnyRecord) => Number(p.amount) > 0)) ||
      (rent.discounts || []).some(
        (d: AnyRecord) =>
          (d.origin === 'settlement' || d.origin === 'writeoff') &&
          Number(d.amount) > 0
      ) ||
      (rent.debts || []).some((d: AnyRecord) => Number(d.amount) > 0);

    const hasPaidRents = (newOccupant.rents || []).some(_rentHasRecordedMoney);

    if (hasPaidRents) {
      throw refusal(
        "Ο ενοικιαστής έχει καταχωρημένες καταβολές, γι' αυτό κάθε ακίνητο της μίσθωσης χρειάζεται ενοίκιο και ημερομηνίες εγκατάστασης. Συμπληρώστε τα και αποθηκεύστε ξανά.",
        422
      );
    }

    // Refuse to wipe historical paid rents on the original document either —
    // _propertiesHaveRentData() returning false (e.g. user removed entryDate
    // on a property) would otherwise silently delete the rent ledger.
    const originalHasPaidRents = (originalOccupant.rents || []).some(
      _rentHasRecordedMoney
    );
    if (originalHasPaidRents) {
      throw refusal(
        "Ο ενοικιαστής έχει καταχωρημένες καταβολές, γι' αυτό κάθε ακίνητο της μίσθωσης χρειάζεται ενοίκιο και ημερομηνίες εγκατάστασης. Συμπληρώστε τα και αποθηκεύστε ξανά.",
        422
      );
    }

    newOccupant.rents = [];
  }

  // Strip identity / version fields from the payload — $set must not target
  // the same paths that the filter clause (_id, realmId) and $inc (__v) own,
  // otherwise MongoDB rejects the update with "Updating the path '__v' would
  // create a conflict at '__v'". The frontend POSTs the full tenant document
  // back on edit, including these fields.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { _id, __v, realmId: _realmId, ...occupantPatch } = newOccupant;
  // Wave-21 H7 (round-1 audit): un-terminate. When the edit clears
  // terminationDate, _stringToDate('') → undefined and Mongo `$set` SILENTLY
  // DROPS undefined keys, so the stale terminationDate would survive and the
  // tenant reads terminated-but-active (double-billing vacant-owner shares).
  // Mirror extendLease's explicit `$unset` (line ~2161) so the field is
  // actually removed.
  const _clearTermination = occupantPatch.terminationDate === undefined;
  let _unsetOps = {};
  if (_clearTermination) {
    // Drop the undefined key from $set so $set and $unset never target the
    // same path (Mongo rejects "conflict at terminationDate" when both do).
    delete occupantPatch.terminationDate;
    _unsetOps = { $unset: { terminationDate: '' } };
  }
  const updated = await Collections.Tenant.findOneAndUpdate(
    {
      realmId: realm!._id,
      _id: occupantId,
      __v: documentVersion
    },
    { $set: occupantPatch, $inc: { __v: 1 }, ..._unsetOps }
  );
  if (!updated) {
    throw new ServiceError(
      'Update conflict: tenant was modified simultaneously. Please retry.',
      409
    );
  }

  // Sync building occupancy for added/removed properties
  const oldPropIds = (originalOccupant.properties || [])
    .map((p: AnyRecord) => String(p.propertyId))
    .filter(Boolean);
  const newPropIds = (newOccupant.properties || [])
    .map((p: AnyRecord) => String(p.propertyId))
    .filter(Boolean);
  const removedPropIds = oldPropIds.filter(
    (id: string) => !newPropIds.includes(id)
  );
  const addedPropIds = newPropIds.filter(
    (id: string) => !oldPropIds.includes(id)
  );

  if (addedPropIds.length)
    await _syncOccupancyForProperties(realm!._id, addedPropIds, 'link');
  if (removedPropIds.length)
    await _syncOccupancyForProperties(realm!._id, removedPropIds, 'unlink');

  // Wave-20 F1: any change in cohort membership (added/removed properties)
  // OR change to lease window (terminationDate, endDate) requires sibling
  // tenants in the affected building(s) to re-allocate equal-method
  // expenses for current/future terms.
  const allTouchedPropIds = Array.from(new Set([...oldPropIds, ...newPropIds]));
  if (allTouchedPropIds.length) {
    // Re-route repair shares BEFORE the sibling rent recompute so an occupancy
    // change (move-in / move-out / termination) re-bills or releases each
    // repair share onto the right ledger before rents are recomputed.
    await _redistributeRepairsForProperties(realm!._id, allTouchedPropIds);
    await _recomputeSiblingTenantsInBuildings(
      realm!._id,
      allTouchedPropIds,
      occupantId
    );
    // Termination / property change may have vacated a unit — accrue the
    // owner's vacant share for the affected buildings.
    await _recomputeVacantOwnerForProperties(realm!._id, allTouchedPropIds);
  }

  const newOccupants = await _fetchTenants(req.realm!._id, occupantId);
  const answer = FD.toOccupantData(
    newOccupants.length ? newOccupants[0] : (null as any)
  );
  res.json(writeOffRequested ? { ...answer, writtenOff } : answer);
}

export async function remove(req: Req, res: Res) {
  const realm = req.realm;
  const occupantIds = req.params?.ids.split(',') ?? [];

  if (!occupantIds.length) {
    throw new ServiceError('tenant not found', 404);
  }

  // Wave-21 cycle-25-1 follow-up: cap bulk delete to 50 ids. Mirrors
  // leasemanager.remove. Without this, a runaway client (or buggy script)
  // can issue an unbounded $in query.
  validateArrayMaxLength(occupantIds, 50, 'tenant ids');

  // Validate each id before using $in — prevents NoSQL injection /
  // CastError 500s when the URL contains a malformed id.
  occupantIds.forEach((id: string) => validateObjectId(id, 'tenant id'));

  const occupants: any[] = await Collections.Tenant.find({
    realmId: realm!._id,
    _id: { $in: occupantIds }
  });

  if (!occupants.length) {
    throw new ServiceError('tenant not found', 404);
  }

  // Admin escape hatch: ?force=true ARCHIVES tenants with paid rents
  // instead of physically deleting them — preserves the financial audit
  // trail (rents[]) while removing them from active counters/lists.
  const force = req.query?.force === 'true';

  // Identify tenants with paid rent history. These are NEVER physically
  // deleted; with force=true they are archived (terminationDate set to
  // today or last rent term, archived=true). Without force, hard-block.
  const occupantsWithPaidRents = occupants.filter((occupant: AnyRecord) => {
    return (occupant.rents || []).some(
      (rent: AnyRecord) =>
        (rent.payments &&
          rent.payments.some(
            (payment: AnyRecord) => Number(payment.amount) > 0
          )) ||
        (rent.discounts || []).some(
          (discount: AnyRecord) =>
            discount.origin === 'settlement' || discount.origin === 'writeoff'
        ) ||
        // R4/L3 (destructive-write audit 2026-07): settlement-origin debts
        // (extra charges) are recorded money — a debt-only ledger must not be
        // hard-deleted; force-archive preserves it like any paid tenant.
        (rent.debts || []).some((debt: AnyRecord) => Number(debt.amount) > 0)
    );
  });

  if (!force && occupantsWithPaidRents.length) {
    throw new ServiceError(
      `impossible to remove ${occupantsWithPaidRents[0].name} some rents have been paid`,
      422
    );
  }

  // Wave-21 C30-B7: force-delete archives tenants with paid rents instead
  // of physically deleting them. The CSV/dashboard counters then drop them
  // (filter on archived) while the rents[] history stays intact.
  const idsToArchive = new Set<string>(
    occupantsWithPaidRents.map((o: any) => String(o._id))
  );
  if (force && idsToArchive.size) {
    logger.warn(
      `force-archive tenant(s) ${Array.from(idsToArchive).join(',')} (paid rents preserved)`
    );
    for (const o of occupantsWithPaidRents as any[]) {
      // Pick the most recent rent term as the termination date when no
      // explicit termination is on the document yet. Falls back to today.
      let terminationDate: Date = o.terminationDate || null;
      if (!terminationDate) {
        const terms = ((o.rents || []) as any[])
          .map((r: any) => Number(r.term))
          .filter((n: number) => Number.isFinite(n))
          .sort((a: number, b: number) => b - a);
        if (terms.length) {
          // YYYYMMDDHH → first day of that month UTC
          const t = String(terms[0]).padStart(10, '0');
          const yr = Number(t.slice(0, 4));
          const mo = Number(t.slice(4, 6));
          terminationDate = new Date(Date.UTC(yr, mo - 1, 1));
        } else {
          terminationDate = orgToday().toDate();
        }
      }
      await Collections.Tenant.updateOne(
        { _id: o._id, realmId: realm!._id },
        { $set: { archived: true, terminationDate } }
      );
    }
  }

  // Note: active lease and unpaid balance are warned in the frontend,
  // not blocked here. Only paid rents are a hard block.

  // Mongo standalone (our local/dev deployment) does not support
  // transactions. Delete sequentially and let any per-step failure surface.
  const documents: any[] = await Collections.Document.find(
    {
      realmId: realm!._id,
      tenantId: { $in: occupantIds }
    },
    {
      _id: 1
    }
  );

  const { PDFGENERATOR_URL } = Service.getInstance().envConfig.getValues();
  const documentIds = documents.map(({ _id }: any) => _id).join(',');
  // E16: track partial-failure across the remove pipeline. The previous
  // code logged documents-DELETE failures to the operator but returned
  // 200 to the client — the user thought the tenant was fully cleaned
  // up while related documents were still on disk / in S3. Collect
  // failures and surface them as a 500 with structured info at the end.
  const _failureInfo: Record<string, string> = {};
  if (!documentIds) {
    logger.debug('no documents to delete for tenant');
  } else {
    const documentsEndPoint = `${PDFGENERATOR_URL}/documents/${documentIds}`;
    try {
      await axios.delete(documentsEndPoint, {
        headers: {
          authorization: req.headers.authorization,
          organizationid: req.headers.organizationid || String(req.realm!._id),
          'Accept-Language': req.headers['accept-language']
        }
      });
    } catch (error: any) {
      const errorMessage = error.response?.data?.message || error.message;
      logger.error('DELETE documents failed');
      logger.error(errorMessage);
      _failureInfo.documents = String(errorMessage || error);
    }
  }

  // Sync building occupancy for removed tenant's properties
  const removedPropIds = occupants.flatMap((o: any) =>
    (o.properties || [])
      .map((p: AnyRecord) => String(p.propertyId))
      .filter(Boolean)
  );
  if (removedPropIds.length) {
    await _syncOccupancyForProperties(realm!._id, removedPropIds, 'unlink');
  }

  // Wave-20 F1: deleting tenants shrinks the equal-allocation cohort —
  // sibling tenants in the same building(s) must recompute their share.
  // Run BEFORE the delete so the persistent state still reflects the
  // outgoing tenants when _attachTenantGroupsToBuildings reads, and
  // pass the deleted ids as exclusions.
  if (removedPropIds.length) {
    await _recomputeSiblingTenantsInBuildings(
      realm!._id,
      removedPropIds,
      undefined
    );
    // Note: `excludeTenantId` only takes a single id; with multiple
    // tenants being deleted we accept that the dying tenants may
    // briefly recompute before being removed. The subsequent
    // deleteMany is what removes them from the cohort permanently.
    // Run the recompute AGAIN after the delete so the cohort denominator
    // reflects the post-delete state.
  }

  // Wave-21 C30-B7: only physically delete tenants WITHOUT paid history.
  // Archived (paid-history) tenants are kept so the rents[] audit trail and
  // outgoing CSV reports stay correct.
  const idsToDelete = occupantIds.filter(
    (id: string) => !idsToArchive.has(String(id))
  );
  const tenantDeleteResult = idsToDelete.length
    ? await Collections.Tenant.deleteMany({
        realmId: realm!._id,
        _id: { $in: idsToDelete }
      })
    : { deletedCount: 0 };

  if (
    (tenantDeleteResult?.deletedCount ?? 0) === 0 &&
    idsToArchive.size === 0
  ) {
    throw new ServiceError('No records deleted (none of the ids matched)', 404);
  }

  // Wave-20 F1: post-delete sibling recompute now that the cohort has
  // truly shrunk. Equal-allocation buildings need this second pass so
  // the surviving tenants see the correct (smaller) denominator on
  // their NEXT current/future term.
  if (removedPropIds.length) {
    // The deleted tenant vacated these units — re-route their repair shares
    // (off the gone tenant's rent → owner/vacant bucket) BEFORE the sibling
    // recompute so the released shares are reflected correctly.
    await _redistributeRepairsForProperties(realm!._id, removedPropIds);
    await _recomputeSiblingTenantsInBuildings(
      realm!._id,
      removedPropIds,
      undefined
    );
    // Deleting the tenant left these units vacant — accrue the owner's
    // vacant share for chargeOwnerWhenVacant expenses in those buildings.
    await _recomputeVacantOwnerForProperties(realm!._id, removedPropIds);
  }

  // E16: if any side-step (documents cascade) failed, surface a 500 so
  // the operator knows orphan resources may exist — but include the
  // counts of what DID land so the client can refresh accurately.
  if (Object.keys(_failureInfo).length > 0) {
    logger.error(
      `tenant remove partial failure: ${JSON.stringify(_failureInfo)}`
    );
    return res.status(500).json({
      status: 500,
      message:
        'Partial failure deleting tenant(s). Some related records may not have been cleaned up.',
      deleted: tenantDeleteResult.deletedCount ?? 0,
      archived: idsToArchive.size,
      requested: occupantIds.length,
      failures: _failureInfo
    });
  }

  // Partial-success path: report counts so the client can detect drift.
  // Wave-21 C30-B7: include archived count (force-archived tenants are not
  // "deleted" but the operation succeeded; surface them separately).
  const totalProcessed =
    (tenantDeleteResult.deletedCount ?? 0) + idsToArchive.size;
  if (totalProcessed < occupantIds.length || idsToArchive.size > 0) {
    return res.status(200).json({
      deleted: tenantDeleteResult.deletedCount ?? 0,
      archived: idsToArchive.size,
      requested: occupantIds.length
    });
  }

  res.sendStatus(200);
}

export async function all(req: Req, res: Res) {
  const includeArchived = req.query?.includeArchived === 'true';

  // Optional ?expiringWithin=N filter — restrict the response to tenants
  // whose lease ends within the next N days, are not archived, and have no
  // terminationDate. Used by the dashboard "Expiring leases" tile. Default
  // response shape is preserved when the param is absent.
  const expiringWithinRaw = req.query?.expiringWithin;
  let expiringWithinDays: number | null = null;
  if (typeof expiringWithinRaw === 'string' && expiringWithinRaw.length) {
    const parsed = Number(expiringWithinRaw);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 3650) {
      throw new ServiceError(
        'expiringWithin must be a non-negative number of days <= 3650',
        422
      );
    }
    expiringWithinDays = Math.floor(parsed);
  }

  const { page, limit, skip, isPaginated } = Pagination.parsePagination(
    req as any
  );
  const countFilter: AnyRecord = { realmId: req.realm!._id };
  if (!includeArchived) {
    countFilter.$or = [{ archived: { $exists: false } }, { archived: false }];
  }

  // Helper applied client-side after the standard fetch so we don't need to
  // duplicate the (heavier) _fetchTenants aggregation. The N parameter is a
  // small bound (0..3650) so this is O(realm tenant count) which the rest of
  // the code already iterates anyway.
  const _isExpiringSoon = (t: AnyRecord, days: number): boolean => {
    if (!t.endDate) return false;
    if (t.archived) return false;
    if (t.terminationDate) return false;
    const today = orgToday();
    const horizon = orgNow().add(days, 'days').endOf('day');
    const end = moment.utc(t.endDate);
    return (
      end.isSameOrAfter(today, 'day') && end.isSameOrBefore(horizon, 'day')
    );
  };

  if (!isPaginated) {
    // No pagination params: return ALL items (backward compatible)
    const tenants = await _fetchTenants(req.realm!._id);
    let filtered = includeArchived
      ? tenants
      : tenants.filter((t) => !t.archived);
    if (expiringWithinDays !== null) {
      filtered = filtered.filter((t) =>
        _isExpiringSoon(t, expiringWithinDays!)
      );
    }
    res.json(filtered.map((tenant) => FD.toOccupantData(tenant)));
    return;
  } else {
    // Explicit pagination: apply skip/limit
    const [tenants, total] = await Promise.all([
      Collections.Tenant.aggregate<AnyRecord>([
        { $match: countFilter },
        { $sort: { name: 1 } },
        { $skip: skip },
        { $limit: limit }
      ]),
      Collections.Tenant.countDocuments(countFilter)
    ]);

    const meta = Pagination.buildPaginationMeta(total, page, limit);
    Pagination.setPaginationHeaders(res as any, meta);

    // Fetch full data (with $lookup) only for the paginated subset
    const tenantIds = tenants.map((t) => String(t._id));
    const fullTenants = tenantIds.length
      ? await _fetchTenants(req.realm!._id, tenantIds)
      : [];
    const tenantMap = new Map(fullTenants.map((t) => [String(t._id), t]));
    const sorted = tenantIds
      .map((id) => tenantMap.get(id))
      .filter(Boolean) as AnyRecord[];
    const finalSorted =
      expiringWithinDays !== null
        ? sorted.filter((t) => _isExpiringSoon(t, expiringWithinDays!))
        : sorted;
    res.json(finalSorted.map((tenant) => FD.toOccupantData(tenant)));
  }
}

export async function archive(req: Req, res: Res) {
  const tenantId = req.params.id;
  validateObjectId(tenantId, 'tenant id');
  const tenant = await Collections.Tenant.findOneAndUpdate(
    { _id: tenantId, realmId: req.realm!._id },
    { $set: { archived: true } },
    { new: true }
  );
  if (!tenant) {
    throw new ServiceError('tenant not found', 404);
  }
  res.json({ status: 'archived' });
}

export async function unarchive(req: Req, res: Res) {
  const tenantId = req.params.id;
  validateObjectId(tenantId, 'tenant id');
  // Round-1 audit H8 was withdrawn after Step-7: unconditionally $unset-ing
  // terminationDate here DESTROYS a genuine move-out date for the common case
  // (a tenant legitimately terminated, then archived via the plain Archive
  // button — which preserves the real terminationDate — then unarchived). That
  // wrongly re-opens occupancy and silently drops the owner's vacant-unit
  // charges across every money surface. The tenant model has NO marker to tell
  // a force-archive-invented date from a real one, so unarchive cannot safely
  // clear it. The original edge (a ?force=true-deleted tenant left stuck
  // terminated) is reachable only via the raw API, not the UI, and is the
  // lesser evil — so unarchive only flips `archived`, preserving any real date.
  const tenant = await Collections.Tenant.findOneAndUpdate(
    { _id: tenantId, realmId: req.realm!._id },
    { $set: { archived: false } },
    { new: true }
  );
  if (!tenant) {
    throw new ServiceError('tenant not found', 404);
  }
  res.json({ status: 'unarchived' });
}

export async function one(req: Req, res: Res) {
  const occupantId = req.params.id;
  validateObjectId(occupantId, 'tenant id');
  const tenants = await _fetchTenants(req.realm!._id, occupantId);
  if (!tenants.length) {
    throw new ServiceError('tenant not found', 404);
  }
  res.json(FD.toOccupantData(tenants[0]));
}

export async function overview(req: Req, res: Res) {
  const realm = req.realm;
  const currentDate = orgNow();

  const occupants: any[] = await Collections.Tenant.find({
    realmId: realm!._id
  }).lean();

  let result: AnyRecord = {
    countAll: occupants?.length || 0,
    countActive: 0,
    countInactive: 0
  };

  result = occupants.reduce((acc, occupant: AnyRecord) => {
    // E2: keep both sides of the comparison in UTC. `currentDate` above is
    // moment.utc() and the persisted endDate/terminationDate are pure dates;
    // mixing in a local-zone moment caused day-boundary flicker around
    // midnight on Athens (UTC+2/+3) — a tenant whose endDate is "today"
    // could flip between countActive and countInactive depending on the
    // server's local-time offset.
    //
    // T2.1: also require a non-empty `properties` array and a valid end
    // date for active. Without these guards `moment.utc(undefined)`
    // resolves to "now", which made `isBefore(currentDate, 'day')` return
    // false — so every property-less tenant with no endDate (i.e. an
    // incomplete tenant record, the same setup-incomplete state T1.7's
    // amber warning surfaces) inflated countActive. Use the same
    // `terminationDate || endDate` pair the rest of the codebase reads.
    const endValue = occupant.terminationDate || occupant.endDate;
    const endMoment = endValue ? moment.utc(endValue) : null;
    const dateOk = !!endMoment && endMoment.isValid();
    const propertyOk = !!occupant.properties?.length;
    // Consistent with frontdata's terminated flag: the termination day itself
    // counts as ended (isSameOrBefore), so a tenant terminated TODAY is
    // inactive here too — not still active until tomorrow.
    if (
      dateOk &&
      propertyOk &&
      !endMoment!.isSameOrBefore(currentDate, 'day')
    ) {
      acc.countActive++;
    } else {
      acc.countInactive++;
    }
    return acc;
  }, result);

  res.json(result);
}

// The calendar month (UTC) of a stored date, as a number that orders; null when it
// holds no date. The engine bills a month inside an apartment's window at this
// granularity (businesslogic/tasks/1_base.ts, `isBetween(…, 'months', '[]')`).
function _monthOf(date: unknown): number | null {
  if (!date) return null;
  const m = moment.utc(date as moment.MomentInput);
  return m.isValid() ? m.year() * 12 + m.month() : null;
}

// An extension makes the lease longer; an apartment whose own window reached the old
// end follows it (and so do its own expenses that ran to that end). One that left
// earlier stays as the landlord set it. Returns the properties as they are to be
// billed, and the date fields to write — only those: a property object holds a
// snapshot of the apartment that nothing here may touch. The input is not changed.
function _followTheNewEnd(
  properties: any[],
  oldEnd: Date | undefined,
  newEnd: Date
): { properties: any[]; patch: AnyRecord } {
  const endMonth = _monthOf(oldEnd);
  if (!Array.isArray(properties) || endMonth === null) {
    return { properties, patch: {} };
  }
  const patch: AnyRecord = {};
  const followed = properties.map((property, i) => {
    const exitMonth = _monthOf(property.exitDate);
    if (exitMonth === null || exitMonth < endMonth) return property;
    patch[`properties.${i}.exitDate`] = newEnd;
    return {
      ...property,
      exitDate: newEnd,
      ...(Array.isArray(property.expenses)
        ? {
            expenses: property.expenses.map((expense: AnyRecord, j: number) => {
              const endsIn = _monthOf(expense.endDate);
              const beganIn = _monthOf(expense.beginDate);
              // Only a real span follows: its begin month is before its end month, or it
              // has no begin date. A charge of one month, or with its dates the wrong
              // way round, would start billing in the added months.
              const isSpan = expense.beginDate
                ? beganIn !== null && endsIn !== null && beganIn < endsIn
                : true;
              if (endsIn === null || endsIn < exitMonth || !isSpan) {
                return expense;
              }
              patch[`properties.${i}.expenses.${j}.endDate`] = newEnd;
              return { ...expense, endDate: newEnd };
            })
          }
        : {})
    };
  });
  return { properties: followed, patch };
}

// PDF-import-as-lease-extension handler. Snapshots the existing tenant's
// root-level lease window into leaseHistory[] and overwrites the root with
// the parsed PDF's new end date / declaration (the begin stays: an extension
// never moves it). Triggers the rent recompute
// pipeline for the new term so the rent ledger picks up the extended end
// date in a single round-trip.
//
// Body shape: parsed Greek lease PDF object — same shape as parseGreekLease
// returns. The route handler captures the server-side timestamp and
// classifyAgainstExisting must have already classified this row as
// kind=extension before the client opted in.
export async function extendLease(req: Req, res: Res) {
  const realm = req.realm;
  const tenantId = req.params.id;
  validateObjectId(tenantId, 'tenant id');

  const parsed: AnyRecord = req.body || {};
  const archivedAt = new Date(); // server-side timestamp captured here

  // Optimistic-lock precondition. Mirror the `update` handler's contract:
  // the client must echo back the document version it last read, so two
  // concurrent extends (or extend racing with a payment write) cannot
  // silently last-writer-win on the lease window.
  const requestedVersion = Number(parsed.__v);
  if (!Number.isFinite(requestedVersion)) {
    throw new ServiceError(
      'tenant __v is required on extend-lease (optimistic lock)',
      422
    );
  }

  const existingDoc: any = await Collections.Tenant.findOne({
    _id: tenantId,
    realmId: realm!._id
  }).lean();

  if (!existingDoc) {
    throw new ServiceError('tenant not found', 404);
  }

  const newBeginDate = _stringToDate(parsed.validityStart);
  const newEndDate = _stringToDate(parsed.validityEnd);
  if (!newBeginDate || !newEndDate) {
    throw refusal(
      'Στο PDF δεν βρέθηκαν οι ημερομηνίες έναρξης και λήξης της μίσθωσης.',
      422
    );
  }
  if (moment.utc(newEndDate).isSameOrBefore(moment.utc(newBeginDate))) {
    throw refusal(
      'Η ημερομηνία λήξης πρέπει να είναι μετά την ημερομηνία έναρξης.',
      422
    );
  }

  // An extension makes the lease longer: its end is the one thing it moves.
  if (
    existingDoc.endDate &&
    moment
      .utc(newEndDate)
      .isSameOrBefore(moment.utc(existingDoc.endDate), 'day')
  ) {
    throw refusal(
      `Η νέα λήξη (${dmy(newEndDate)}) πρέπει να είναι μετά τη σημερινή λήξη της μίσθωσης (${dmy(existingDoc.endDate)}).`,
      422
    );
  }

  // F5-tenant: refuse to extend onto a tenant whose primary taxId does
  // NOT match the parsed PDF's primary tenant. classifyAgainstExisting
  // returns kind='review' precisely because the parsed primary taxId
  // matched only as a co-tenant on the existing record — extending in
  // that case would overwrite the existing primary's lease window with
  // a PDF that belongs to one of their co-tenants. The user must pick
  // "Replace in place" or "Create new" for review-kind matches.
  const parsedPrimaryTaxId =
    parsed?.tenants?.[0]?.taxId || parsed?.taxId || null;
  if (
    typeof parsedPrimaryTaxId === 'string' &&
    parsedPrimaryTaxId &&
    typeof existingDoc.taxId === 'string' &&
    existingDoc.taxId &&
    String(parsedPrimaryTaxId).trim() !== String(existingDoc.taxId).trim()
  ) {
    throw refusal(
      'Ο κύριος ενοικιαστής του PDF έχει άλλο ΑΦΜ από αυτόν τον ενοικιαστή. Αν το PDF αφορά συνενοικιαστή, διαλέξτε «Αντικατάσταση» ή «Δημιουργία νέου ενοικιαστή».',
      422
    );
  }

  // Resolve / preserve the leaseId. If the body explicitly carries a
  // leaseId (e.g. dialog created a new Lease for this term) use it,
  // otherwise keep the existing one.
  const leaseId: string | undefined =
    typeof parsed.leaseId === 'string' && parsed.leaseId
      ? parsed.leaseId
      : (existingDoc.leaseId as string) || undefined;
  if (leaseId) {
    validateObjectId(leaseId, 'leaseId');
    const leaseExists = await Collections.Lease.exists({
      _id: leaseId,
      realmId: realm!._id
    });
    if (!leaseExists) {
      throw new ServiceError('Lease not found', 404);
    }
  }

  const historyEntry: AnyRecord = {
    beginDate: existingDoc.beginDate,
    endDate: existingDoc.endDate,
    leaseId: existingDoc.leaseId,
    declarationNumber: existingDoc.declarationNumber,
    amendsDeclaration: existingDoc.amendsDeclaration,
    originalLeaseStartDate: existingDoc.originalLeaseStartDate,
    archivedAt,
    supersededByDeclarationNumber: parsed.declarationNumber || undefined
  };

  // An extension never moves the begin; a tenant stored with none still gets the renewal's.
  const leaseBegin = existingDoc.beginDate || newBeginDate;
  const setPatch: AnyRecord = {
    beginDate: leaseBegin,
    endDate: newEndDate,
    leaseId,
    declarationNumber: parsed.declarationNumber || undefined,
    amendsDeclaration: parsed.amendsDeclaration ?? null,
    // Preserve the truly-original start date if we have one already on
    // file; otherwise fall back to the existing beginDate which is what
    // the original creation persisted.
    originalLeaseStartDate:
      existingDoc.originalLeaseStartDate || existingDoc.beginDate
  };

  // The apartments' own windows follow the new end. They are what the engine bills,
  // what the buildings are read for and what the double-occupancy guard checks; only
  // their date fields are written.
  const followed = _followTheNewEnd(
    existingDoc.properties,
    existingDoc.endDate,
    newEndDate
  );

  // Validate-then-write: run Contract.update on a clone BEFORE we touch
  // mongo. Contract.update is a pure function (deep-clones inputs in
  // contract.ts:83 and runs _checkLostPayments which throws if any paid
  // term falls outside the new window). If it throws, no write has
  // happened — the caller gets a 422 and the tenant doc is untouched.
  // The newContract.rents result is then folded into the SAME atomic
  // findOneAndUpdate that pushes leaseHistory + sets new dates.
  let computedRents: any[] | null = null;
  let propIds: string[] = [];
  if (
    existingDoc.beginDate &&
    existingDoc.endDate &&
    _propertiesHaveRentData(existingDoc.properties)
  ) {
    try {
      const termFrequency = existingDoc.frequency || 'months';
      propIds = (existingDoc.properties as AnyRecord[])
        .map((p) => p.propertyId)
        .filter(Boolean);
      const buildings = await _fetchBuildingsForProperties(
        realm!._id,
        followed.properties,
        { _id: tenantId, properties: followed.properties }
      );
      const contract = {
        begin: existingDoc.beginDate,
        end: existingDoc.endDate,
        frequency: termFrequency,
        terms: Math.ceil(
          moment
            .utc(existingDoc.endDate)
            .diff(
              moment.utc(existingDoc.beginDate),
              termFrequency as moment.unitOfTime.Diff,
              true
            )
        ),
        properties: existingDoc.properties,
        buildings,
        vatRate: existingDoc.vatRatio,
        discount: existingDoc.discount,
        rents: existingDoc.rents || []
      };
      const newContract = Contract.update(contract as any, {
        begin: existingDoc.beginDate,
        end: newEndDate,
        termination: undefined,
        properties: followed.properties,
        frequency: termFrequency
      });
      computedRents = newContract.rents;
    } catch (e) {
      throw _contractRefusal(e);
    }
  }

  // Wave-21 H9 (round-1 audit): the extend path must run the SAME
  // double-occupancy guard that add() and update() use, otherwise extending a
  // lease past a successor tenant's entry creates overlapping occupancy on a
  // shared property (corrupting equal-allocation party counts). The extend
  // clears any termination (it is a renewal), so the effective upper bound is
  // newEndDate; exclude self so the tenant's own prior window never collides.
  await _assertNoDoubleOccupancy(
    realm!._id,
    {
      properties: followed.properties,
      beginDate: leaseBegin,
      endDate: newEndDate,
      terminationDate: undefined
    },
    tenantId
  );

  // Atomic single write: __v guard + history push + new dates +
  // termination unset + (when applicable) regenerated rents. The follow-up
  // updateOne is gone — there is one mongo round-trip and one __v bump.
  const updateOps: AnyRecord = {
    $push: { leaseHistory: historyEntry },
    $set: {
      ...setPatch,
      ...followed.patch,
      ...(computedRents ? { rents: computedRents } : {})
    },
    $unset: { terminationDate: '' },
    $inc: { __v: 1 }
  };
  const updated = await Collections.Tenant.findOneAndUpdate(
    { _id: tenantId, realmId: realm!._id, __v: requestedVersion },
    updateOps,
    { new: true }
  ).lean();

  if (!updated) {
    // Either the tenant doesn't exist or __v didn't match — distinguish.
    const stillExists = await Collections.Tenant.exists({
      _id: tenantId,
      realmId: realm!._id
    });
    if (!stillExists) {
      throw new ServiceError('tenant not found', 404);
    }
    throw new ServiceError(
      'Update conflict: tenant was modified simultaneously. Please retry.',
      409
    );
  }

  // Sibling cohort (equal-allocation buildings) needs to recompute now
  // that the lease window changed. This runs AFTER the atomic write so
  // siblings see the new window. A failure here doesn't roll back the
  // primary write — the rents will just be slightly stale on cohort
  // members until the next mutation triggers a recompute.
  if (computedRents && propIds.length) {
    try {
      // Extending a lease changes which months a unit is occupied — re-route
      // repair shares BEFORE the sibling recompute so a month that flipped
      // vacant→occupied picks up its repair share on the tenant's rent.
      await _redistributeRepairsForProperties(realm!._id, propIds);
      await _recomputeSiblingTenantsInBuildings(realm!._id, propIds, tenantId);
      // Extending a lease changes which months a unit is occupied vs
      // vacant — recompute owner vacant shares for the affected buildings.
      await _recomputeVacantOwnerForProperties(realm!._id, propIds);
    } catch (e: any) {
      logger.warn(
        `extendLease: sibling-cohort recompute failed for tenant ${tenantId}: ${
          e?.message || e
        }`
      );
    }
  }

  const tenants = await _fetchTenants(realm!._id, tenantId);
  res.json(FD.toOccupantData(tenants.length ? tenants[0] : (null as any)));
}

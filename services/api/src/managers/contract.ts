import * as BL from '../businesslogic/index.js';
import type { Contract, Rent, Settlements } from '../businesslogic/index.js';
import { markedLinesOf } from '../businesslogic/carriedshares.js';
import type { LedgerFacts } from '../businesslogic/tasks/1_base.js';
import _ from 'lodash';
import moment from 'moment';
import { euro, monthYear } from '../utils/greektext.js';
import { orgNow } from '../utils/orgclock.js';
import { refusal } from '../utils/refusal.js';

export type { Contract, Rent, Settlements };

export function create(contract: Contract): Contract {
  const supportedFrequencies = ['hours', 'days', 'weeks', 'months', 'years'];

  if (
    !contract.frequency ||
    supportedFrequencies.indexOf(contract.frequency) === -1
  ) {
    throw Error(
      `unsupported frequency, should be one of these ${supportedFrequencies.join(
        ', '
      )}`
    );
  }

  if (!contract.properties || contract.properties.length === 0) {
    throw Error('properties not defined or empty');
  }

  const momentBegin = moment.utc(contract.begin);
  const momentEnd = moment.utc(contract.end);
  let momentTermination: moment.Moment | undefined;
  if (contract.termination) {
    momentTermination = moment.utc(contract.termination);
    // Tier D-B5: terminationDate must be STRICTLY AFTER beginDate. The
    // legacy inclusive bracket on the begin side ('[]') accepted
    // terminationDate === beginDate, which produced a zero-day contract
    // — rent ledger had no terms but a tenant.terminated flag — and
    // confused every downstream consumer (dashboard, accounting, PDF
    // receipt). The end side stays inclusive so a same-day end is OK.
    if (!momentTermination.isBetween(momentBegin, momentEnd, 'minutes', '(]')) {
      throw Error('termination date is out of the contract time frame');
    }
  }

  if (momentEnd.isSameOrBefore(momentBegin)) {
    throw refusal(
      'Η ημερομηνία λήξης πρέπει να είναι μετά την ημερομηνία έναρξης.',
      422
    );
  }

  const terms = Math.ceil(
    momentEnd.diff(momentBegin, contract.frequency as moment.unitOfTime.Diff, true)
  );
  contract = {
    ...contract,
    terms,
    rents: []
  };

  const current = moment.utc(momentBegin);
  let previousRent: Rent | null = null;
  // Create-time "mark past months paid" directive (tenant import). Seed each
  // term strictly before autoPayThroughTerm already fully paid so no cumulative
  // carry-in balance ever accrues. Two-pass per term: (A) compute WITHOUT a
  // settlement to learn this term's own single-month grandTotal — its carry-in
  // is 0 because the PRIOR term was itself seeded fully-paid; (B) recompute WITH
  // a payment == that grandTotal so payment == this-month bill. Then 5_balance
  // for the next term computes prev.grandTotal − prev.payment = 0. Proven
  // against the real pipeline (probe): 200/mo × 12 → every month grandTotal 200
  // / payment 200 / balance 0, Σ collected 2.400 (was 15.600 via the old
  // cumulative-grandTotal UI loop). undefined directive → identical to before.
  const autoPayThroughTerm = Number(contract.autoPayThroughTerm) || 0;
  while (
    current.isSameOrBefore(
      momentTermination || momentEnd,
      contract.frequency as moment.unitOfTime.StartOf
    )
  ) {
    const rentDate = current.format('DD/MM/YYYY HH:mm');
    let rent = BL.computeRent(contract, rentDate, previousRent);
    if (
      autoPayThroughTerm &&
      typeof rent.term === 'number' &&
      rent.term < autoPayThroughTerm &&
      rent.total.grandTotal > 0
    ) {
      // pass B — settle this term's OWN bill (its grandTotal here already
      // reflects a 0 carry-in from the fully-paid previousRent).
      rent = BL.computeRent(contract, rentDate, previousRent, {
        payments: [
          {
            amount: rent.total.grandTotal,
            type: 'transfer',
            date: current.format('DD/MM/YYYY'),
            reference: ''
          }
        ]
      });
    }
    contract.rents.push(rent);
    previousRent = rent;
    current.add(1, contract.frequency as moment.unitOfTime.DurationConstructor);
  }
  // Defensive: rents are pushed in chronological order above, but downstream
  // consumers (rent ledger UI, payTerm previousRent lookup) assume sort by
  // term ascending. If any future change introduces out-of-order pushes,
  // this guarantees the invariant holds.
  contract.rents.sort((a, b) => Number(a.term) - Number(b.term));
  return contract;
}

export function update(inputContract: Contract, modification: Partial<Contract>): Contract {
  const originalContract = _.cloneDeep(inputContract);
  const modifiedContract: Contract = {
    ...originalContract,
    ...modification
  };

  const momentBegin = moment.utc(modifiedContract.begin);
  const momentEnd = moment.utc(modifiedContract.end);
  let momentTermination: moment.Moment | undefined;
  if (modifiedContract.termination) {
    momentTermination = moment.utc(modifiedContract.termination);
  }

  _checkLostPayments(
    momentBegin,
    momentTermination || momentEnd,
    inputContract
  );

  // What the ledger says AS IT IS STORED, before anything is priced: the engine bills
  // the shares of building charges whose own month was closed for this tenant on the
  // tenant's first open month, and needs to know which months are closed and what
  // they already hold (businesslogic/tasks/1_base.ts `LedgerFacts`). Read from the
  // input, never from the ledger being rebuilt.
  const currentTerm = _currentTermFor(modifiedContract);
  modifiedContract.ledgerFacts = _ledgerFacts(inputContract.rents, currentTerm);

  const updatedContract = create(modifiedContract);

  // Freeze past terms: re-pricing already-billed past rents is wrong.
  // After Contract.create rebuilt all rents from the new property/expense
  // state, restore every past rent (paid OR unpaid) from the original
  // document so their preTaxAmounts/charges/buildingCharges/discounts/
  // vats/total stay pinned to what was billed. Tier I-1 (June 2026):
  // past-unpaid rents are now also frozen — Greek tax norm treats closed
  // months as immutable; arrears get adjusted via explicit credit/debit
  // notes (existing debts[] settlement path), not by re-pricing on later
  // edits to building expenses or property rent. Current/future rents
  // keep the recomputed base and replay settlements via payTerm so
  // expense changes still take effect going forward.
  if (inputContract.rents) {
    // Pass 1: clone every past rent from inputContract by term-match.
    // This covers both past-paid (frozen) AND past-unpaid (now frozen
    // too) so an edit to a current building expense never reaches back
    // and re-prices a closed month, even one with no recorded payments.
    inputContract.rents.forEach((pastRent) => {
      if (typeof pastRent.term !== 'number' || pastRent.term >= currentTerm) {
        return;
      }
      const idx = updatedContract.rents.findIndex(
        (r) => r.term === pastRent.term
      );
      if (idx > -1) {
        updatedContract.rents[idx] = _.cloneDeep(pastRent);
      }
    });

    // Pass 2: for rents at or after the current term that carry
    // settlements (payments/discounts/debts/description), either freeze
    // a fully-paid current term or replay via payTerm so the new
    // pricing takes effect.
    inputContract.rents
      .filter(
        (rent) =>
          typeof rent.term === 'number' &&
          rent.term >= currentTerm &&
          _isPayment(rent)
      )
      .forEach((paidRent) => {
        if (_isFrozen(paidRent, currentTerm)) {
          const idx = updatedContract.rents.findIndex(
            (r) => r.term === paidRent.term
          );
          if (idx > -1) {
            updatedContract.rents[idx] = _.cloneDeep(paidRent);
          }
          return;
        }
        payTerm(updatedContract, paidRent.term, {
          payments: paidRent.payments,
          vats: paidRent.vats.filter((vat) => vat.origin === 'settlement'),
          discounts: paidRent.discounts.filter(
            (discount) =>
              discount.origin === 'settlement' ||
              discount.origin === 'writeoff'
          ),
          debts: paidRent.debts.filter(
            (debt) => debt.amount && debt.amount > 0
          ),
          description: paidRent.description
        });
      });
  }

  // Wave-20 F2: forward carry-in sweep after freeze restoration.
  //
  // create() computed every rent.total.balance using the NEW pricing
  // chain (because the loop runs chronologically with previousRent =
  // just-built new-price rent). The freeze restoration above pinned
  // frozen past terms back to their old (billed) values — but the
  // carry-in balance baked into each non-frozen rent still references
  // the new-price prior grandTotal/payment, not the actually-billed
  // restored ones.
  //
  // Concretely: tenant paid Jan-Apr fully at €400 (old). Landlord PATCHes
  // rent to €450. May was computed in create() with previousRent = NEW
  // April (grandTotal=450, payment=0) → May.balance=450, May.grandTotal
  // becomes 450+450=900, surfacing a phantom carry-in. After freeze
  // restoration April is back to OLD (grandTotal=400, payment=400), but
  // May still carries the stale balance unless we re-derive it here.
  //
  // Walk forward and recompute total.balance + grandTotal for every
  // non-frozen rent so its balance truly reflects the restored prior.
  //
  // A FROZEN (closed) rent keeps the carry-in it was billed with unless the rent
  // before it is no longer the one it had, or no longer leaves the amount it did.
  // That only happens when this update moved the lease window over months that are
  // already over:
  //   - a closed month that did not exist before (lease extended after its end had
  //     passed, termination removed, begin moved earlier) was just built by create()
  //     as if nothing had ever been paid — left alone, its carry-in is every euro
  //     the tenant ever paid, shown as owed;
  //   - a restored month that now follows such a month, or whose former predecessor
  //     was dropped (begin moved later), still holds the old chain's carry-in.
  // Every other recompute (expenses, units, sibling tenants, repairs) adds or drops
  // no month, so it rewrites no closed month — not even one whose stored carry-in
  // does not add up.
  const restoredRents = updatedContract.rents;
  // One entry per month, even if the stored list holds a month twice: a month listed
  // twice would otherwise look as if it followed itself, and every recompute would
  // rewrite it.
  const termsBefore = Array.from(
    new Set(
      (inputContract.rents || [])
        .map((rent) => rent.term)
        .filter((term) => typeof term === 'number')
    )
  ).sort((a, b) => a - b);
  const previousTermBefore = new Map<number, number | undefined>(
    termsBefore.map((term, i) => [term, i > 0 ? termsBefore[i - 1] : undefined])
  );
  const leftUnpaidBefore = new Map<number, number>(
    (inputContract.rents || []).map((rent) => [rent.term, _leftUnpaid(rent)])
  );
  for (let i = 0; i < restoredRents.length; i++) {
    const rent = restoredRents[i];
    if (!rent || !rent.total) continue;
    const prev = i > 0 ? restoredRents[i - 1] : null;
    if (_isFrozen(rent, currentTerm)) {
      const hadSamePrevious =
        previousTermBefore.get(rent.term) === (prev ? prev.term : undefined);
      if (
        hadSamePrevious &&
        (!prev ||
          Math.abs(
            _leftUnpaid(prev) - (leftUnpaidBefore.get(prev.term) as number)
          ) < 0.005)
      ) {
        continue;
      }
    }
    // An open month always starts from what the month before it leaves: nothing, when
    // there is no month before it or that row holds no totals. payTerm and 5_balance
    // give the same answer; keeping create()'s figure here instead showed every euro
    // the tenant had ever paid as owed.
    _followPreviousRent(rent, prev);
  }

  // Pricing-time context only: it is not part of a contract.
  delete updatedContract.ledgerFacts;
  return updatedContract;
}

export function renew(contract: Contract): Contract {
  const momentEnd = moment.utc(contract.end);
  const momentNewEnd = moment.utc(momentEnd).add(
    contract.terms,
    contract.frequency as moment.unitOfTime.DurationConstructor
  );

  return {
    ...update(contract, { end: momentNewEnd.toDate() }),
    terms: contract.terms
  };
}

export function terminate(inputContract: Contract, termination: Date): Contract {
  return update(inputContract, { termination });
}

export function payTerm(
  contract: Contract,
  term: number | string,
  settlements: Settlements
): Contract {
  if (!contract.rents || !contract.rents.length) {
    throw refusal(
      "Η μίσθωση δεν έχει μήνες ενοικίου, γι' αυτό δεν δέχεται καταβολή.",
      422
    );
  }
  const current = moment.utc(term, 'YYYYMMDDHH');
  const momentBegin = moment.utc(contract.begin);
  const momentEnd = moment.utc(contract.termination || contract.end);

  if (
    !current.isBetween(
      momentBegin,
      momentEnd,
      contract.frequency as moment.unitOfTime.StartOf,
      '[]'
    )
  ) {
    throw refusal(
      `Ο ${monthYear(term)} είναι εκτός της διάρκειας της μίσθωσης, γι' αυτό δεν δέχεται καταβολή.`,
      422
    );
  }

  const previousTerm = moment.utc(current).subtract(
    1,
    contract.frequency as moment.unitOfTime.DurationConstructor
  );
  const previousRentIndex = contract.rents.findIndex(
    (rent) => rent.term === Number(previousTerm.format('YYYYMMDDHH'))
  );

  const targetTerm = Number(term);
  const currentTerm = _currentTermFor(contract);
  // What the stored ledger says about closed months (see `update`). Inside `update` the
  // facts of the ledger as it was stored are already on the contract and are the ones
  // to use; a payment recorded on its own reads them here. Either way BEFORE the
  // payment: the month being paid is still the tenant's first open month while it is
  // priced, even when this very payment closes it.
  const readsFactsHere = !contract.ledgerFacts;
  // One walk over the months, from the one being paid. `paid` are the settlements of
  // that month; every later month is priced again with its own.
  const pass = (paid: Settlements): void => {
    const current = moment.utc(term, 'YYYYMMDDHH');
    let settlements = paid;
    let previousRent: Rent | null =
      previousRentIndex > -1 ? contract.rents[previousRentIndex] : null;
    // What each rent left unpaid BEFORE this walk touches anything (same index as
    // contract.rents — the walk replaces rents in place, it never adds or drops one).
    const leftUnpaidBefore = contract.rents.map(_leftUnpaid);
    contract.rents.forEach((rent: Rent, index: number): void => {
      if (index > previousRentIndex) {
        // Freeze: a past term (paid OR unpaid) that is NOT the term being
        // paid must not be re-priced when a later term is paid. Tier I-1
        // (June 2026): past-unpaid rents are now in scope of the freeze
        // via _isFrozen — closed months stay immutable through any later
        // settlement walk. The act of paying the current term may walk the
        // loop forward; that walk must skip already-frozen rents instead
        // of overwriting their charges.
        if (rent.term !== targetTerm && _isFrozen(rent, currentTerm)) {
          // What a closed term BILLED stays frozen. What it CARRIES IN is not a price:
          // it is what the term before it left unpaid, so when a payment (or a
          // write-off / extra charge) on an older term changes that, the closed terms
          // after it must follow — otherwise the money stays owed on every later
          // month for good. Only when the term before it actually moved: a closed term
          // whose predecessor leaves what it always left is not touched.
          if (
            previousRent &&
            Math.abs(_leftUnpaid(previousRent) - leftUnpaidBefore[index - 1]) >= 0.005
          ) {
            _followPreviousRent(rent, previousRent);
          }
          previousRent = contract.rents[index];
          current.add(1, contract.frequency as moment.unitOfTime.DurationConstructor);
          return;
        }
        if (index > previousRentIndex + 1) {
          const { debts, discounts, payments, description } = rent;
          settlements = {
            debts,
            discounts: discounts.filter(
              (d) => d.origin === 'settlement' || d.origin === 'writeoff'
            ),
            payments,
            // R3 (destructive-write audit 2026-07): carry the rent-level
            // description through the forward walk. Omitting it made
            // 1_base set `rent.description = settlements.description || ''`,
            // wiping a thawed later term's note when an earlier arrear was
            // settled. Pass-2 (the other settlement replay) already carries it.
            description
          };
        }
        // Round-1 audit H4: the TARGET term is exempt from the freeze guard above
        // (so its new payment can be recorded), but if the target is itself a
        // FROZEN (past, or fully-paid current) term, BL.computeRent would re-price
        // its base charges against the LIVE contract.buildings / property rent —
        // e.g. paying a late arrears in a closed month after a building expense
        // was raised would silently inflate that month's bill. Snapshot the
        // billed charge line-items first, then (below) restore them so only the
        // new SETTLEMENT items apply, never the re-priced base charges. This
        // mirrors Contract.update's freeze (it clones past rents) but still
        // records the payment, matching the "closed months are immutable; arrears
        // adjust via settlements, not re-pricing" contract.
        const _targetIsFrozen =
          rent.term === targetTerm && _isFrozen(rent, currentTerm);
        const _billedSnapshot = _targetIsFrozen ? _.cloneDeep(rent) : null;
        contract.rents[index] = BL.computeRent(
          contract,
          current.format('DD/MM/YYYY HH:mm'),
          previousRent,
          settlements
        );
        if (_billedSnapshot) {
          contract.rents[index] = _freezeBilledCharges(
            _billedSnapshot,
            contract.rents[index]
          );
        }
        previousRent = contract.rents[index];
        current.add(1, contract.frequency as moment.unitOfTime.DurationConstructor);
      }
    });
  };
  try {
    if (readsFactsHere) {
      contract.ledgerFacts = _ledgerFacts(contract.rents, currentTerm);
    }
    const wasClosed =
      readsFactsHere &&
      targetTerm === currentTerm &&
      contract.ledgerFacts!.currentIsClosed;
    pass(settlements);
    // A payment taken off a current month that was paid in full RE-OPENS it — and a
    // share carried from an earlier month may sit on the month after it, where it went
    // because this month was closed. This month is the tenant's first open month again:
    // left as it is, the screen showed it without the share, the landlord recorded the
    // amount on the screen, and only that payment's pricing put the share on it — the
    // month was «paid» and still short by the share. (Or the other way round: the month
    // itself holds a carried share whose row has gone since, and showed too much. Or
    // the share is on no rent at all: the lease ends with this month, there was no
    // later month to put it on.) So the months are priced once more, against the
    // ledger as it stands now: every share is at once where the next recompute would
    // have put it. Only when carrying is in play for this tenant — a carried line on
    // this month or after it, or a row of the tenant's units that may be carried: a
    // month that re-opens with neither is left as it always was.
    const target = contract.rents.find((rent) => rent.term === targetTerm);
    if (
      wasClosed &&
      target &&
      !_isFrozen(target, currentTerm) &&
      (_hasMarkedRow(contract) ||
        contract.rents.some(
          (rent) =>
            typeof rent.term === 'number' &&
            rent.term >= targetTerm &&
            Array.isArray(rent.buildingCharges) &&
            rent.buildingCharges.some(
              (line) => !!line && Number.isInteger(line.forTerm)
            )
        ))
    ) {
      contract.ledgerFacts = _ledgerFacts(contract.rents, currentTerm);
      pass(settlements);
    }
  } finally {
    // pricing-time context only: it is not part of a contract
    if (readsFactsHere) delete contract.ledgerFacts;
  }

  return contract;
}

// Does a unit of the tenant's hold a row that may be billed on a later month than its
// own (`carry: true`, set by the statement save — see the building schema)?
function _hasMarkedRow(contract: Contract): boolean {
  const units = new Set(
    (contract.properties || [])
      .filter((property) => property && property.propertyId)
      .map((property) => String(property.propertyId))
  );
  return (contract.buildings || []).some((building) =>
    ((building?.units || []) as any[]).some(
      (unit) =>
        !!unit &&
        units.has(String(unit.propertyId)) &&
        ((unit.monthlyCharges || []) as any[]).some(
          (row) => !!row && row.carry === true
        )
    )
  );
}

// What a tenant's STORED ledger says before a pricing run touches it — see
// `LedgerFacts` in businesslogic/tasks/1_base.ts, which reads it to bill a share of a
// building charge on the tenant's first open month when its own month was closed.
function _ledgerFacts(
  storedRents: Rent[] | undefined,
  currentTerm: number
): LedgerFacts {
  const closed = (Array.isArray(storedRents) ? storedRents : []).filter(
    (rent) =>
      !!rent && typeof rent.term === 'number' && _isFrozen(rent, currentTerm)
  );
  const closedTerms = new Set(closed.map((rent) => rent.term));
  // L1B order 6: which of those lines carry a mark (`fromRow`, `followsShare`): those are
  // followed by key, never matched (carriedshares.ts markedLinesOf)
  const { held, marked, typeOf } = markedLinesOf(closed);
  return {
    currentTerm,
    currentIsClosed: closedTerms.has(currentTerm),
    closedTerms,
    held,
    marked,
    typeOf
  };
}

// Round-1 audit H4 helper. `billed` = the rent as it was originally billed
// (snapshot taken before the re-price). `recomputed` = BL.computeRent output
// for the target term, which now carries the NEW payments + any new
// settlement-origin debts/discounts/vats but RE-PRICED base charges. Produce a
// rent that keeps the billed BASE charges (preTaxAmounts / charges /
// buildingCharges / carry-in balance / contract-origin VAT) frozen while
// retaining the freshly-applied settlement items + payments, then re-derive the
// totals so the document stays internally consistent. This is the same
// "closed-month base is immutable; settlements still apply" rule
// Contract.update enforces — just on the term actually being paid.
function _freezeBilledCharges(billed: Rent, recomputed: Rent): Rent {
  const out: Rent = recomputed;
  // Restore billed base line-items (the things a re-price would have changed).
  out.preTaxAmounts = _.cloneDeep(billed.preTaxAmounts) || [];
  out.charges = _.cloneDeep(billed.charges) || [];
  out.buildingCharges = _.cloneDeep(billed.buildingCharges) || [];
  // Discounts: ONLY the standing CONTRACT discount (origin:'contract') is
  // re-priced (taskDiscounts reads contract.discount live). Step-7 H4: a later
  // edit that shrank the discount left total.discount at the new (smaller)
  // value while the billed discount-VAT stayed, inflating the closed month.
  // Fix: restore the BILLED contract-origin discount, keep every NON-contract
  // (settlement) discount the recompute produced — those come from settlement
  // INPUT (a promo on this payment), are not re-priced, and may legitimately
  // lack an explicit origin tag.
  const billedContractDiscounts = (billed.discounts || []).filter(
    (d) => d.origin === 'contract'
  );
  const recomputeNonContractDiscounts = (recomputed.discounts || []).filter(
    (d) => d.origin !== 'contract'
  );
  out.discounts = [
    ..._.cloneDeep(billedContractDiscounts),
    ...recomputeNonContractDiscounts
  ];
  // Debts come ONLY from settlements input (taskDebts: no contract-origin
  // debts) — they are NOT re-priced by live building/property state, so keep
  // the recompute's debts verbatim (they carry both carried-forward and the
  // new settlement debt, the latter possibly without an origin tag).
  out.debts = recomputed.debts || [];
  // VAT: contract-origin VAT lines are derived from the billed base charges AND
  // the (now-restored) contract discount, so restore them from billed. Keep
  // settlement-origin VAT the recompute produced (extracharge / settlement-
  // discount compensating VAT on this payment).
  const billedContractVats = (billed.vats || []).filter(
    (v) => v.origin !== 'settlement'
  );
  const newSettlementVats = (recomputed.vats || []).filter(
    (v) => v.origin === 'settlement'
  );
  out.vats = [..._.cloneDeep(billedContractVats), ...newSettlementVats];
  // The closed month being paid keeps the carry-in it is stored with. The recompute
  // above read the month before it as it is stored (payTerm touches no month before
  // the one being paid), so on a ledger whose carried balances add up the two are
  // the same figure. On one that does not (written before carried balances followed:
  // DEFERRED_DECISIONS D-8, «Not rebuilt») the stored figure stays. The months AFTER
  // it are the ones that follow — see the walk in payTerm.
  if (out.total && billed.total) {
    out.total.balance = Number(billed.total.balance) || 0;
  }
  // Re-derive every total from the now-frozen line-items + the new payments.
  out.total.preTaxAmount =
    Math.round(
      (out.preTaxAmounts || []).reduce((s, p) => s + (Number(p.amount) || 0), 0) *
        100
    ) / 100;
  out.total.charges =
    Math.round(
      (out.charges || []).reduce((s, c) => s + (Number(c.amount) || 0), 0) * 100
    ) / 100;
  const buildingChargesTotal =
    Math.round(
      (out.buildingCharges || []).reduce(
        (s, c) => s + (Number(c.amount) || 0),
        0
      ) * 100
    ) / 100;
  out.total.debts =
    Math.round(
      (out.debts || []).reduce((s, d) => s + (Number(d.amount) || 0), 0) * 100
    ) / 100;
  out.total.discount =
    Math.round(
      (out.discounts || []).reduce((s, d) => s + (Number(d.amount) || 0), 0) *
        100
    ) / 100;
  out.total.vat =
    Math.round(
      (out.vats || []).reduce((s, v) => s + (Number(v.amount) || 0), 0) * 100
    ) / 100;
  out.total.payment =
    Math.round(
      (out.payments || []).reduce((s, p) => s + (Number(p.amount) || 0), 0) * 100
    ) / 100;
  const grand =
    Math.round(
      (out.total.preTaxAmount +
        out.total.charges +
        buildingChargesTotal +
        out.total.debts -
        out.total.discount +
        out.total.vat +
        (out.total.balance || 0)) *
        100
    ) / 100;
  out.total.grandTotal = Number.isFinite(grand) ? grand : 0;
  return out;
}

// What a rent leaves unpaid for the term after it; negative = the tenant is in credit.
// The same arithmetic as businesslogic/tasks/5_balance.ts — on amounts that are
// figures. One that is not (see _figure) counts as nothing here: read with Number()
// it could be infinity, and a closed month following it was then written as infinity.
// The answer is always a finite amount: figures so large that the arithmetic itself
// overflows (1e307) leave nothing either.
function _leftUnpaid(rent: Rent | null | undefined): number {
  if (!rent || !rent.total) return 0;
  const left =
    Math.round(
      ((_figure(rent.total.grandTotal) ?? 0) - (_figure(rent.total.payment) ?? 0)) *
        100
    ) / 100;
  return Number.isFinite(left) ? left : 0;
}

// A stored amount is a figure when it is a finite number, or text that is nothing but a
// plain decimal number and converts to one. `rents` is a Mixed array, so a row can hold
// anything; Number() alone reads true, a blank text, an empty list or a date as amounts.
function _figure(value: unknown): number | null {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(value)
        ? Number(value)
        : NaN;
  return Number.isFinite(n) ? n : null;
}

// Point a rent's carry-in at what the previous rent left unpaid (nothing, when there is
// no previous rent) and move grandTotal by the same amount, so the rent's OWN bill
// (grandTotal − balance) is to the cent what it was. No line item is touched.
// NOT floored at zero, on purpose: a negative carry-in is tenant credit — a floor here
// would delete money the tenant paid (__tests__/expressCreditCarry.test.js).
function _followPreviousRent(rent: Rent, previousRent: Rent | null): void {
  if (!rent || !rent.total) return;
  // A row whose total holds no figure (a damaged or very old row) is left exactly as
  // stored: there is nothing to move, and inventing a total for a closed month would
  // be worse than leaving it. A figure stored as text ("800") is a figure.
  const storedTotal = _figure(rent.total.grandTotal);
  if (storedTotal === null) return;
  // Same for what it carries in — except that a row stored WITHOUT a carried balance
  // carries nothing. Anything else that is not a figure read as «nothing carried»
  // would put the amount it really carries onto the month's own bill a second time.
  const rawCarryIn: unknown = rent.total.balance;
  const storedCarryIn =
    rawCarryIn === null || rawCarryIn === undefined || rawCarryIn === ''
      ? 0
      : _figure(rawCarryIn);
  if (storedCarryIn === null) return;
  const carryIn = _leftUnpaid(previousRent);
  if (Math.abs(carryIn - storedCarryIn) < 0.005) return;
  const total = Math.round((storedTotal - storedCarryIn + carryIn) * 100) / 100;
  // Nothing is written to a month that is not a finite amount.
  if (!Number.isFinite(total)) return;
  rent.total.balance = carryIn;
  rent.total.grandTotal = total;
}

// "Frozen" = a rent that must NOT be re-priced when expenses, properties,
// or building charges change. Three regimes:
//   - Future term: never frozen — landlord may still adjust pricing.
//   - Past term: ALWAYS frozen — paid or unpaid. Greek tax norm: closed
//     months are immutable; arrears get adjusted via explicit credit/debit
//     notes (existing debts[] settlement path), not by re-pricing on later
//     edits to building expenses or property rent. Tier I-1 (June 2026)
//     replaced the prior _isPayment(rent) check, which thawed past-unpaid
//     terms and let a Feb expense edit retroactively raise an unpaid Feb
//     bill — distorting historical aging and pushing the tenant deeper
//     into arrears for an expense they were never billed.
//   - Current term (Wave-17 B2): frozen ONLY if fully paid. The previous
//     `<` check thawed the in-progress month even when the tenant had
//     already paid in full, so editing a building expense after payment
//     would re-price the bill and create a phantom debt (€505.6 paid →
//     €508.20 totalToPay → −€2.60 newBalance, status flips to
//     'partiallypaid'). Unpaid current-month rents stay thawed so a
//     mid-month expense edit takes effect before the tenant pays.
function _isFrozen(rent: Rent, currentTerm: number): boolean {
  if (!rent || typeof rent.term !== 'number') return false;
  if (rent.term > currentTerm) return false;
  if (rent.term < currentTerm) return true;
  return _isFullyPaid(rent);
}

// The one test of «closed», for readers outside this file that must agree with the
// ledger about it (managers/chargecarry.ts reads rents back after a recompute).
export function isClosedRent(rent: unknown, currentTerm: number): boolean {
  return _isFrozen(rent as Rent, currentTerm);
}

// Sum payments[].amount and compare to totalToPay/totalAmount. Tolerate a
// 1-cent rounding gap so 505.6 + 0 + 0 == 505.60001 still counts as paid.
function _isFullyPaid(rent: Rent): boolean {
  const totalDue = Number(
    (rent as any)?.total?.grandTotal ??
      (rent as any)?.totalToPay ??
      (rent as any)?.totalAmount ??
      0
  );
  if (!Number.isFinite(totalDue) || totalDue <= 0) return false;
  const paid = (rent.payments || []).reduce(
    (s, p) => s + (Number(p.amount) || 0),
    0
  );
  return paid >= totalDue - 0.01;
}

// Compute the current term (YYYYMMDDHH) using the contract's frequency.
// 'months' is the dominant case in MRE; falls back to a generic startOf
// match for other frequencies. THE one definition of «the current term»: the ledger
// (`_currentTermFor`) and the tenant import's «mark past months paid» both call it.
// Days, weeks, months and years are calendar terms: the organisation's day. An hourly
// term's hour is an hour of a UTC instant (terms are built from the stored UTC dates),
// so it is read from the UTC clock — the organisation's wall-clock hour is two or three
// ahead of it and would freeze the last hours' terms in the middle of the day.
export function currentTermOf(frequency?: string): number {
  const freq = (frequency || 'months') as moment.unitOfTime.StartOf;
  const now = freq === 'hours' ? moment.utc() : orgNow();
  return Number(now.startOf(freq).format('YYYYMMDDHH'));
}

function _currentTermFor(contract: Pick<Contract, 'frequency'>): number {
  return currentTermOf(contract?.frequency);
}

const _isPayment = (rent: Rent): boolean => {
  return (
    rent.payments.some((payment) => payment.amount && payment.amount > 0) ||
    rent.discounts.some(
      (discount) =>
        (discount.origin === 'settlement' || discount.origin === 'writeoff') &&
        discount.amount &&
        discount.amount > 0
    ) ||
    rent.debts.some((debt) => debt.amount && debt.amount > 0) ||
    !!rent.description
  );
};

const _checkLostPayments = (
  momentBegin: moment.Moment,
  momentEnd: moment.Moment,
  contract: Contract
): void => {
  if (!contract.rents || !contract.rents.length) {
    return;
  }

  const lostPayments = contract.rents
    .filter(
      (rent) =>
        !moment.utc(rent.term, 'YYYYMMDDHH').isBetween(
          momentBegin,
          momentEnd,
          contract.frequency as moment.unitOfTime.StartOf,
          '[]'
        ) && _isPayment(rent)
    )
    .map(
      (rent) =>
        `${monthYear(rent.term)} (${euro(
          rent.payments.reduce(
            (sum, payment) => sum + Number(payment.amount || 0),
            0
          )
        )})`
    );

  if (lostPayments.length > 0) {
    throw refusal(
      `Υπάρχουν καταβολές σε μήνες εκτός της νέας διάρκειας της μίσθωσης: ${lostPayments.join(
        ', '
      )}. Αλλάξτε τις ημερομηνίες ή διαγράψτε πρώτα αυτές τις καταβολές.`,
      422
    );
  }
};

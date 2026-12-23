import type { CollectionTypes } from '@microrealestate/types';
import moment from 'moment';
import { orgNow } from '../utils/orgclock.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRecord = Record<string, any>;

// A stored date that is absent reads as the organisation's today: `moment.utc(undefined)` is
// «now», and «now» is Greece's. `null` stays an invalid date, as it always was.
function _dateOrToday(value: unknown): moment.Moment {
  return moment.utc(
    (value === undefined ? orgNow() : value) as moment.MomentInput
  );
}

// Wave-17 B3: compute, for a given target term, whether the running
// cumulative balance through that term has been settled by a later
// payment. Walks rents in chronological order, accumulating
// (monthlyBill - paymentForThisRent) deltas. The target term is
// "settled-via-carryforward" iff there exists some term >= target where
// the cumulative balance is at or below the rounding tolerance.
//
// IMPORTANT: rent.total.grandTotal already includes the carried
// rent.total.balance from the prior month (see businesslogic/tasks/7_total.ts).
// Using grandTotal directly here would double-count the carry-in. The
// per-month bill is therefore (grandTotal - balance), which we feed into
// the running sum so each term contributes its OWN charges and payments
// exactly once.
export function _isSettledByCarryForward(
  targetTerm: number,
  allRents: AnyRecord[]
): boolean {
  if (!Array.isArray(allRents) || allRents.length === 0) return false;
  const sorted = [...allRents].sort(
    (a, b) => Number(a.term) - Number(b.term)
  );
  let running = 0;
  let totalCashIn = 0;
  let reachedTarget = false;
  for (const r of sorted) {
    const grandTotal = Number(r?.total?.grandTotal) || 0;
    const carryIn = Number(r?.total?.balance) || 0;
    const monthlyBill = grandTotal - carryIn;
    const paymentsSum = (r.payments || []).reduce(
      (s: number, p: AnyRecord) => s + (Number(p.amount) || 0),
      0
    );
    // cashIn is RECEIVED money only. A settlement discount is a BILL REDUCTION
    // already netted into grandTotal (7_total subtracts ALL rent.discounts), so
    // it is already reflected in monthlyBill (= grandTotal − balance). Adding it
    // to cashIn too subtracted the discount from the running deficit TWICE → an
    // underpaid month wrongly flipped to "paid" (round-1 audit H5). Payments
    // only.
    const cashIn = paymentsSum;
    running += monthlyBill - cashIn;
    totalCashIn += cashIn;
    if (Number(r.term) === Number(targetTerm)) {
      reachedTarget = true;
    }
    // Tier D-B1: settlement requires running deficit to be cleared AND
    // SOME positive cash-in observed somewhere in the chain. The legacy
    // shape returned true on (running <= 0.01) alone, which trivially
    // matched zero-bill terms ("paid" with no money ever received) — a
    // tenant with no property assigned showed every retroactive month as
    // paid. The strict positive-cashIn precondition keeps the legitimate
    // overpayment-cascade case (T4 D-8) and rejects the no-money-ever case.
    if (reachedTarget && running <= 0.01 && totalCashIn > 0.005) {
      return true;
    }
  }
  return false;
}

export function toRentData(
  inputRent: AnyRecord,
  inputOccupant?: AnyRecord,
  emailStatus?: AnyRecord,
  allRents?: AnyRecord[]
): AnyRecord {
  // _updateByTerm looks up `rent` by term and may receive undefined when
  // the requested term is outside the rent ledger (e.g. PATCH against a
  // future month the server hasn't generated yet). Guard before
  // JSON.parse(JSON.stringify(undefined)) which throws SyntaxError and
  // bubbles out as 500.
  if (!inputRent) {
    return {
      total: {
        balance: 0,
        grandTotal: 0,
        payment: 0,
        preTaxAmount: 0,
        vatAmount: 0,
        discountAmount: 0,
        charges: 0,
        vat: 0,
        discount: 0
      },
      payments: [],
      discounts: [],
      term: 0,
      status: 'notpaid'
    };
  }
  const rent: AnyRecord = JSON.parse(JSON.stringify(inputRent));

  // Wave-24 A4: legacy/seed data sometimes lacks rent.total entirely. Without
  // a defensive default, every read of rent.total.balance/grandTotal/payment
  // crashes the request with a TypeError 500 — and because rent.total is also
  // referenced by the carry-forward helper above, a single bad rent doc poisons
  // the whole tenant view. Default to a zero-shaped total so the UI shows €0
  // for that term rather than failing the whole API call.
  if (!rent.total || typeof rent.total !== 'object') {
    rent.total = {
      balance: 0,
      grandTotal: 0,
      payment: 0,
      preTaxAmount: 0,
      vatAmount: 0,
      discountAmount: 0,
      charges: 0,
      vat: 0,
      discount: 0
    };
  }
  if (!Array.isArray(rent.discounts)) rent.discounts = [];
  if (!Array.isArray(rent.debts)) rent.debts = [];
  if (!Array.isArray(rent.vats)) rent.vats = [];
  if (!Array.isArray(rent.payments)) rent.payments = [];

  const rentToReturn: AnyRecord = {
    month: rent.month,
    year: rent.year,
    term: rent.term,
    balance: rent.total.balance,
    newBalance: rent.total.payment - rent.total.grandTotal,
    hasMultiplePayments: !!(rent.payments && rent.payments.length > 1),
    payment: rent.total.payment || 0,
    payments: rent.payments,
    discount: rent.total.discount,
    totalAmount: rent.total.grandTotal,
    totalWithoutBalanceAmount: rent.total.grandTotal - rent.total.balance,
    totalToPay: rent.total.grandTotal,
    description: rent.description,
    countMonthNotPaid: 0,
    paymentStatus: [] as AnyRecord[],
    preTaxAmounts: rent.preTaxAmounts || [],
    charges: rent.charges || [],
    buildingCharges: rent.buildingCharges || [],
    discounts: rent.discounts || [],
    debts: rent.debts || []
  };

  Object.assign(
    rentToReturn,
    rent.discounts
      .filter(
        (discount: AnyRecord) =>
          discount.origin === 'settlement' || discount.origin === 'writeoff'
      )
      .reduce(
        (acc: AnyRecord, discount: AnyRecord) => {
          return {
            promo: acc.promo + discount.amount,
            notepromo: `${acc.notepromo}${discount.description}\n`
          };
        },
        { promo: 0, notepromo: '' }
      )
  );

  Object.assign(
    rentToReturn,
    rent.debts.reduce(
      (acc: AnyRecord, debt: AnyRecord) => {
        return {
          extracharge: acc.extracharge + debt.amount,
          noteextracharge: `${acc.noteextracharge}${debt.description}\n`
        };
      },
      { extracharge: 0, noteextracharge: '' }
    )
  );

  // Storage convention: promo and extracharge are stored net-of-VAT in
  // rentmanager.ts (divided by (1+vatRate)). Display convention here:
  // multiply back to gross for the UI. Both promo and extracharge are
  // symmetric: 4_vats.ts adds a compensating settlement-VAT line for
  // each (negative for promo, positive for settlement-origin debts), so
  // grandTotal moves by exactly the gross amount the landlord typed.
  // We safely read the contract VAT rate via filter+[0] to avoid
  // crashing when only settlement VAT lines exist (rent.vats[0] may
  // not be the contract one).
  const contractVat = (rent.vats || []).filter(
    (vat: AnyRecord) => vat.origin === 'contract'
  )[0];
  const vatRate = contractVat?.rate ?? 0;

  Object.assign(
    rentToReturn,
    rent.discounts
      .filter((discount: AnyRecord) => discount.origin === 'contract')
      .reduce(
        (acc: AnyRecord, discount: AnyRecord) => {
          return {
            totalWithoutVatAmount: acc.totalWithoutVatAmount - discount.amount
          };
        },
        { totalWithoutVatAmount: rent.total.preTaxAmount + rent.total.charges }
      )
  );

  Object.assign(
    rentToReturn,
    rent.vats
      .filter((vat: AnyRecord) => vat.origin === 'contract')
      .reduce(
        (acc: AnyRecord, vat: AnyRecord) => {
          return {
            vatAmount: acc.vatAmount + vat.amount
          };
        },
        { vatAmount: 0 }
      )
  );

  // Display gross-of-VAT: rentmanager stores net-of-VAT, we multiply back.
  if (vatRate) {
    if (rentToReturn.promo > 0) {
      rentToReturn.promo =
        Math.round(rentToReturn.promo * (1 + vatRate) * 100) / 100;
    }
    if (rentToReturn.extracharge > 0) {
      rentToReturn.extracharge =
        Math.round(rentToReturn.extracharge * (1 + vatRate) * 100) / 100;
    }
  }

  // payment status
  // Wave-17 B4: status was previously gated on `isSameOrBefore(now, 'month')`
  // which left every future-dated rent with status='' — even fully prepaid
  // months. Assign status for every rent regardless of position relative
  // to today.
  //
  // Wave-17 B3: when caller passes the FULL ledger as `allRents`, promote a
  // partiallypaid (or notpaid) past rent to 'paid' as soon as a later term's
  // payment has closed the running cumulative deficit.
  //
  // Wave-20 F5: previous rule `totalAmount <= 0 || newBalance >= 0` flipped
  // every future month with negative grandTotal (carry-credit covered) to
  // 'paid' even when the tenant had paid €0 in that term. That misled the
  // dashboard into showing "all paid through year-end" after a single
  // overpayment.
  //
  // New decision tree:
  //   - direct payment > 0 AND it covers grandTotal → 'paid'
  //   - direct payment > 0 but not enough → 'partiallypaid' (unless a later
  //     catch-up has retroactively closed the deficit, then 'paid')
  //   - direct payment == 0 AND grandTotal <= 0 (carry credit covers) AND a
  //     prior overpayment chain settles it (allRents available) → 'paid'
  //   - direct payment == 0 AND a later catch-up retroactively closes the
  //     deficit → 'paid' (legacy B3 chain)
  //   - everything else → 'notpaid'
  const directPaid = Number(rentToReturn.payment) || 0;
  const grandTotalDue = Number(rentToReturn.totalAmount) || 0;
  if (directPaid > 0 && rentToReturn.newBalance >= -0.005) {
    rentToReturn.status = 'paid';
  } else if (
    directPaid > 0 &&
    allRents &&
    _isSettledByCarryForward(Number(rentToReturn.term), allRents)
  ) {
    rentToReturn.status = 'paid';
  } else if (directPaid > 0) {
    rentToReturn.status = 'partiallypaid';
  } else if (
    directPaid === 0 &&
    grandTotalDue <= 0 &&
    allRents &&
    _isSettledByCarryForward(Number(rentToReturn.term), allRents)
  ) {
    // Carry-credit covers the bill AND a prior overpayment chain accounts
    // for it. Without the carry-forward check we'd flip empty-zero-bill
    // months to paid even when no money has ever been paid.
    rentToReturn.status = 'paid';
  } else if (
    directPaid === 0 &&
    allRents &&
    _isSettledByCarryForward(Number(rentToReturn.term), allRents)
  ) {
    rentToReturn.status = 'paid';
  } else {
    rentToReturn.status = 'notpaid';
  }

  if (inputOccupant) {
    if (emailStatus) {
      const computedEmailStatus: AnyRecord = {
        status: {
          rentcall: !!(emailStatus.rentcall && emailStatus.rentcall.length),
          rentcall_reminder: !!(
            emailStatus.rentcall_reminder &&
            emailStatus.rentcall_reminder.length
          ),
          rentcall_last_reminder: !!(
            emailStatus.rentcall_last_reminder &&
            emailStatus.rentcall_last_reminder.length
          ),
          invoice: !!(emailStatus.invoice && emailStatus.invoice.length)
        },
        last: {
          rentcall:
            (emailStatus.rentcall &&
              emailStatus.rentcall.length &&
              emailStatus.rentcall[0]) ||
            undefined,
          rentcall_reminder:
            (emailStatus.rentcall_reminder &&
              emailStatus.rentcall_reminder.length &&
              emailStatus.rentcall_reminder[0]) ||
            undefined,
          rentcall_last_reminder:
            (emailStatus.rentcall_last_reminder &&
              emailStatus.rentcall_last_reminder.length &&
              emailStatus.rentcall_last_reminder[0]) ||
            undefined,
          invoice:
            (emailStatus.invoice &&
              emailStatus.invoice.length &&
              emailStatus.invoice[0]) ||
            undefined
        },
        count: {
          rentcall: (emailStatus.rentcall && emailStatus.rentcall.length) || 0,
          rentcall_reminder:
            (emailStatus.rentcall_reminder &&
              emailStatus.rentcall_reminder.length) ||
            0,
          rentcall_last_reminder:
            (emailStatus.rentcall_last_reminder &&
              emailStatus.rentcall_last_reminder.length) ||
            0,
          get allRentcall() {
            return (
              this.rentcall +
              this.rentcall_reminder +
              this.rentcall_last_reminder
            );
          },
          invoice: (emailStatus.invoice && emailStatus.invoice.length) || 0
        },
        ...emailStatus
      };

      Object.assign(rentToReturn, { emailStatus: computedEmailStatus });
    }

    const occupant = toOccupantData(inputOccupant);

    Object.assign(rentToReturn, {
      _id: occupant._id,
      occupant: occupant,
      vatRatio: occupant.vatRatio,
      uid: `${occupant._id}|${rent.month}|${rent.year}`
    });

    // count number of month rent not paid
    let endCounting = false;
    inputOccupant.rents
      .reverse()
      .filter((currentRent: AnyRecord) => {
        if (
          moment.utc(String(currentRent.term), 'YYYYMMDDHH').isSameOrBefore(
            orgNow(),
            'month'
          )
        ) {
          if (endCounting) {
            return false;
          }

          const { grandTotal, payment } = currentRent.total;
          const newBalance = payment - grandTotal;

          if (grandTotal <= 0 || newBalance >= 0) {
            endCounting = true;
            return false;
          }

          if (payment > 0) {
            endCounting = true;
          }

          return true;
        }
        return false;
      })
      .reverse()
      .forEach((currentRent: AnyRecord) => {
        const payment = currentRent.total.payment;
        const term = moment.utc(String(currentRent.term), 'YYYYMMDDHH');
        rentToReturn.paymentStatus.push({
          month: term.month() + 1,
          status: payment > 0 ? 'partiallypaid' : 'notpaid'
        });
        rentToReturn.countMonthNotPaid++;
      });
  }

  // R2 (destructive-write audit 2026-07): surface the TENANT document version
  // so a payment-record client can echo it back and the server can reject a
  // stale-baseline write (which, under payments[]-REPLACE semantics, would
  // silently clobber a payment recorded from another tab). Optional — absent
  // on paths with no occupant (e.g. the undefined-rent early return).
  if (inputOccupant && inputOccupant.__v !== undefined) {
    rentToReturn._tenantVersion = inputOccupant.__v;
  }

  return rentToReturn;
}

export function toOccupantData(inputOccupant: AnyRecord): AnyRecord {
  const occupant: AnyRecord = JSON.parse(JSON.stringify(inputOccupant));
  // the bot's own record of what it wrote (rentmanager.ts recordBotRentPayment): never sent
  delete occupant.botReceipts;

  Object.assign(occupant, {
    beginDate: _dateOrToday(occupant.beginDate).format('DD/MM/YYYY'),
    endDate: _dateOrToday(occupant.endDate).format('DD/MM/YYYY'),
    frequency: occupant.frequency || 'months',
    street1: occupant.street1 || '',
    street2: occupant.street2 || '',
    zipCode: occupant.zipCode || '',
    city: occupant.city || '',
    country: occupant.country || '',
    legalForm: occupant.legalForm || '',
    siret: occupant.siret || '',
    contract: occupant.contract || '',
    reference: occupant.reference || '',
    guaranty: occupant.guaranty ? Number(occupant.guaranty) : 0,
    vatRatio: occupant.vatRatio ? Number(occupant.vatRatio) : 0,
    discount: occupant.discount ? Number(occupant.discount) : 0,
    rental: 0,
    expenses: 0,
    total: 0
  });

  if (occupant.terminationDate) {
    occupant.terminationDate = moment.utc(occupant.terminationDate).format(
      'DD/MM/YYYY'
    );
  }

  occupant.contactEmails =
    occupant.contacts && occupant.contacts.length
      ? occupant.contacts.reduce(
          (acc: string[], { email }: { email?: string }) => {
            if (email) {
              return [...acc, email.toLowerCase()];
            }
            return acc;
          },
          []
        )
      : [];

  occupant.hasContactEmails = occupant.contactEmails.length > 0;

  // SMS reachability, mirroring emailmanager._sendSms's phone sources exactly:
  // the tenant's own `phone` plus each contact's phone1/phone2. Surfaced so the
  // rents list can show how many tenants can't receive an SMS (parity with
  // hasContactEmails) without shipping raw phone numbers to the client.
  occupant.contactPhones = [
    ...(occupant.phone ? [occupant.phone] : []),
    ...((occupant.contacts || []) as { phone1?: string; phone2?: string }[]).flatMap(
      ({ phone1, phone2 }) => [phone1, phone2]
    )
  ].filter(Boolean);

  occupant.hasContactPhones = occupant.contactPhones.length > 0;

  occupant.status = 'inprogress';
  occupant.terminated = false;
  const currentDate = orgNow();
  const endMoment = moment.utc(
    occupant.terminationDate || occupant.endDate,
    'DD/MM/YYYY'
  );
  // Inclusive of the termination day itself: setting terminationDate = today
  // marks the lease ended TODAY (user intent — "end it now"). `isBefore` left
  // a lease terminated-today still showing "in force" until tomorrow.
  if (endMoment.isSameOrBefore(currentDate, 'day')) {
    occupant.terminated = true;
    occupant.status = 'stopped';
  }

  if (occupant.leaseId) {
    occupant.lease = occupant.leaseId;
    occupant.leaseId = occupant.leaseId._id;
  }

  if (occupant.properties) {
    occupant.office = {
      surface: 0,
      price: 0
    };
    occupant.parking = {
      price: 0
    };
    occupant.properties.forEach((item: AnyRecord) => {
      if (item.propertyId?._id) {
        item.property = item.property || item.propertyId;
        item.propertyId = item.propertyId._id;
      }
      if (item.property) {
        if (item.entryDate) {
          item.entryDate = moment.utc(item.entryDate).format('DD/MM/YYYY');
        }
        if (item.exitDate) {
          item.exitDate = moment.utc(item.exitDate).format('DD/MM/YYYY');
        }
        // `|| []` — a property entry lacking the expenses key (legacy /
        // mongo-seed) otherwise threw here → 500 + blank tenant page (round-2
        // audit L5). Engine + sum-loop already guard; this display path did not.
        (item.expenses || []).forEach((expense: AnyRecord) => {
          expense.beginDate = expense.beginDate
            ? moment.utc(expense.beginDate).format('DD/MM/YYYY')
            : item.entryDate;
          expense.endDate = expense.endDate
            ? moment.utc(expense.endDate).format('DD/MM/YYYY')
            : item.exitDate;
        });
        if (item.property.type === 'parking') {
          occupant.parking.price += item.property.price;
        } else {
          occupant.office.surface += item.property.surface;
          occupant.office.price += item.property.price;
        }
      }
      occupant.rental += item.rent || 0;
      // Coerce each amount with Number()||0 — a single expense missing/undefined
      // amount (legacy row; validator only checks amount when present) made the
      // reduce produce NaN, and `(length && NaN) || 0` collapsed the WHOLE
      // property's expense sum to €0 (Overview under-stated vs the ledger —
      // round-2 audit H1). Matches the engine guard at 1_base.ts.
      // Round-2 audit M1: window each expense by its [beginDate,endDate] like
      // the rent engine does (1_base.ts ~896-916). The Overview labels this
      // figure as the RECURRING monthly Total, so a one-time / sub-period
      // expense whose window excludes the current period must NOT inflate it
      // every month. beginDate/endDate were just normalized to DD/MM/YYYY above
      // (and defaulted to the property entry/exit when absent).
      occupant.expenses += (item.expenses || [])
        .filter((e: AnyRecord) => {
          if (!e?.beginDate && !e?.endDate) return true; // no window → always
          const begin = e.beginDate
            ? moment.utc(e.beginDate, 'DD/MM/YYYY')
            : null;
          const end = e.endDate ? moment.utc(e.endDate, 'DD/MM/YYYY') : null;
          if (begin && !begin.isValid()) return true; // unparseable → keep
          if (end && !end.isValid()) return true;
          // MONTH-granularity, matching the rent engine
          // (1_base.ts ~896-916: isBetween(begin, end, 'months', '[]') against
          // currentMoment = startOf the term's month). Comparing at day
          // granularity would wrongly drop an expense that starts/ends
          // mid-current-month (e.g. begin=20th when today is the 18th, or
          // end=10th when today is the 18th) even though the engine bills it
          // for the whole current month (Step-7 R2-M1, same class as H3).
          const nowMonth = currentDate.clone().startOf('month');
          if (begin && nowMonth.isBefore(begin.clone().startOf('month')))
            return false;
          if (end && nowMonth.isAfter(end.clone().startOf('month')))
            return false;
          return true;
        })
        .reduce(
          (acc: number, e: { amount: number }) => acc + (Number(e?.amount) || 0),
          0
        );
    });
    occupant.preTaxTotal =
      occupant.rental + occupant.expenses - occupant.discount;
    // Include building charges in the total so Σύνολο on the rent overview card
    // matches the rent's grandTotal (which includes them). Without this the card
    // showed rental+expenses while grandTotal was higher by the building charges.
    // Also expose buildingChargesTotal so the card can list individual charges.
    const _currentRent = Array.isArray(occupant.rents) && occupant.rents.length
      ? occupant.rents[occupant.rents.length - 1]
      : null;
    const _bcTotal = (_currentRent?.buildingCharges || []).reduce(
      (s: number, c: AnyRecord) => s + (Number(c.amount) || 0),
      0
    );
    occupant.buildingChargesTotal = Math.round(_bcTotal * 100) / 100;
    occupant.buildingCharges = (_currentRent?.buildingCharges || []).map(
      (c: AnyRecord) => ({
        description: c.description || '',
        amount: Number(c.amount) || 0,
        type: c.type || ''
      })
    );
    // preTaxTotal = the VAT base (rent + property-level expenses - discount).
    // Building charges are NOT in the VAT base (taskVATs doesn't tax them —
    // see 4_vats.ts:49-55). They're added to the total AFTER VAT.
    occupant.preTaxTotal =
      occupant.rental + occupant.expenses - occupant.discount;
    occupant.total = occupant.preTaxTotal;
    if (occupant.vatRatio) {
      occupant.vat = occupant.preTaxTotal * occupant.vatRatio;
      occupant.total = occupant.preTaxTotal + occupant.vat;
    }
    // Building charges added AFTER VAT (they're already at their final amount
    // from the rent pipeline, no additional tax applied).
    occupant.total += occupant.buildingChargesTotal;
  }

  occupant.hasPayments = occupant.rents
    ? occupant.rents.some(
        (rent: AnyRecord) =>
          (rent.payments &&
            rent.payments.some(
              (payment: AnyRecord) => payment.amount > 0
            )) ||
          rent.discounts.some(
            (discount: AnyRecord) =>
              discount.origin === 'settlement' || discount.origin === 'writeoff'
          )
      )
    : false;
  delete occupant.rents;
  return occupant;
}

export function toProperty(
  inputProperty: CollectionTypes.Property,
  inputOccupant?: AnyRecord,
  inputOccupants?: AnyRecord[]
): AnyRecord {
  const currentDate = orgNow();
  let property: AnyRecord = {
    _id: inputProperty._id,
    type: inputProperty.type,
    name: inputProperty.name,
    description: inputProperty.description,
    surface: inputProperty.surface,
    landSurface: inputProperty.landSurface,
    phone: inputProperty.phone,
    digicode: inputProperty.digicode,
    address: inputProperty.address,
    price: inputProperty.price,
    atakNumber: inputProperty.atakNumber,
    buildingId: inputProperty.buildingId || null,
    dehNumber: inputProperty.dehNumber,
    eydapNumber: inputProperty.eydapNumber,
    // Explicit projection: a field absent here never reaches the UI, so the form
    // would render empty and every save would look like it wiped the value.
    telecomNumber: inputProperty.telecomNumber,
    energyCertificate: inputProperty.energyCertificate,
    beginDate: '',
    endDate: '',
    lastBusyDay: '',
    occupantLabel: '',
    available: true,
    status: 'vacant'
  };
  if (inputOccupant) {
    property = {
      ...property,
      beginDate: _dateOrToday(inputOccupant.entryDate).format('DD/MM/YYYY'),
      endDate: _dateOrToday(inputOccupant.exitDate).format('DD/MM/YYYY'),
      lastBusyDay: _dateOrToday(
        inputOccupant.terminationDate || inputOccupant.endDate
      ).format('DD/MM/YYYY'),
      occupantLabel: inputOccupant.name
    };
    if (property.lastBusyDay) {
      property.available = moment.utc(
        property.lastBusyDay,
        'DD/MM/YYYY'
      ).isBefore(currentDate, 'day');
      if (!property.available) {
        property.status = 'occupied';
      }
    }
  }
  property.occupancyHistory = [];
  if (inputOccupants && inputOccupants.length) {
    property.occupancyHistory = inputOccupants.map((occupant: AnyRecord) => {
      return {
        id: occupant._id,
        name: occupant.name,
        beginDate: _dateOrToday(occupant.beginDate).format('DD/MM/YYYY'),
        endDate: _dateOrToday(
          occupant.terminationDate || occupant.endDate
        ).format('DD/MM/YYYY')
      };
    });
  }

  return property;
}

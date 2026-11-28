/* eslint-env node, jest */
/**
 * O4a — the places where the clock writes or refuses money take «now» from the
 * ORGANISATION's day, not from the server's (UTC).
 *
 * The api runs in UTC, the landlord lives in Greece. Between 00:00 and 02:00 (03:00 in
 * summer) the server's day is yesterday and, on the 1st, its month is last month. Measured
 * on 01/12/2026 00:05 Athens (= 30/11 22:05 UTC): an express payment for December was
 * dated 30/11 and refused; an expense saved then wrote the owners' charges of NOVEMBER;
 * November was still «open».
 *
 * Every place the work order names is driven here through its real handler, against a
 * mocked database, with the clock moved by jest's fake timers (Date only) — never by the
 * process's own zone — so the file holds under TZ=UTC and under TZ=Europe/Athens alike.
 *
 * TWO ORGANISATIONS, ONE SET OF ANSWERS. Each test runs for an organisation in Athens
 * (the case of the order: 22:05 UTC on 30/11) AND for one in Tokyo (15:05 UTC on 30/11 is
 * 00:05 there). The second is not decoration: the unit-test run of the gate uses the
 * machine's own zone, which here is Athens, so for a place that used to read the process's
 * LOCAL clock (`moment()`, `new Date().getMonth()`) the old code and the new one agree in
 * the Athens case — only an organisation in another zone tells them apart. Both zones are
 * far from UTC, so the old UTC reads fail in both.
 */
import { jest } from '@jest/globals';

const SCENARIOS = [
  {
    label: 'organisation in Athens',
    zone: 'Europe/Athens',
    // 01/12/2026 00:05 there; then 10:00 the same day
    now: '2026-11-30T22:05:00Z',
    later: '2026-12-01T08:00:00Z',
    // 01/01/2027 00:05 there; then 10:00
    jan: '2026-12-31T22:05:00Z',
    janLater: '2027-01-01T08:00:00Z',
    // Sunday 06/12/2026 00:05 there (the week turns); then 10:00
    week: '2026-12-05T22:05:00Z',
    weekLater: '2026-12-06T08:00:00Z',
    // the HOUR of the UTC instant, as a term: hourly terms are hours of UTC instants
    nowHourTerm: 2026113022,
    laterHourTerm: 2026120108
  },
  {
    label: 'organisation in Tokyo',
    zone: 'Asia/Tokyo',
    now: '2026-11-30T15:05:00Z',
    later: '2026-12-01T01:00:00Z',
    jan: '2026-12-31T15:05:00Z',
    janLater: '2027-01-01T01:00:00Z',
    week: '2026-12-05T15:05:00Z',
    weekLater: '2026-12-06T01:00:00Z',
    nowHourTerm: 2026113015,
    laterHourTerm: 2026120101
  }
];

// Only `Date` moves: promises, timers and next-ticks of the managers keep running.
const ALL_BUT_DATE = [
  'hrtime',
  'nextTick',
  'performance',
  'queueMicrotask',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'requestIdleCallback',
  'cancelIdleCallback',
  'setImmediate',
  'clearImmediate',
  'setInterval',
  'clearInterval',
  'setTimeout',
  'clearTimeout'
];
const setClock = (iso) =>
  jest.useFakeTimers({ now: new Date(iso), doNotFake: ALL_BUT_DATE });

// ids as the database writes them
const REALM = { _id: 'aaaaaaaaaaaaaaaaaaaa0001', locale: 'el' };
const TID = 'aaaaaaaaaaaaaaaaaaaa0011';
const PID = 'aaaaaaaaaaaaaaaaaaaa0021';
const BID = 'aaaaaaaaaaaaaaaaaaaa0031';
const UID = 'aaaaaaaaaaaaaaaaaaaa0041';
const EID = 'aaaaaaaaaaaaaaaaaaaa0051';

const NOV = 2026110100;
const DEC = 2026120100;

const query = (v) => {
  const p = Promise.resolve(v);
  p.lean = async () => v;
  p.select = () => query(v);
  p.sort = () => query(v);
  p.limit = () => query(v);
  return p;
};

function makeRes() {
  const res = { json: jest.fn(), status: jest.fn(), sendStatus: jest.fn() };
  res.status.mockReturnValue(res);
  return res;
}

// What each test sets; the mocked collections answer from it.
let db;
const freshDb = () => ({
  tenants: [],
  buildings: [],
  properties: [],
  tenantUpdates: [],
  tenantCreated: [],
  notices: [],
  billUpdates: [],
  shareOutcomesInputs: [],
  placeSharesInputs: []
});

// Mongoose-DocumentArray-like: `.id()` and `.pull()` on a plain array.
const docArray = (items = []) => {
  const arr = [...items];
  arr.id = (id) => arr.find((x) => String(x._id) === String(id)) || null;
  arr.pull = (id) => {
    const i = arr.findIndex((x) => String(x._id) === String(id));
    if (i >= 0) arr.splice(i, 1);
  };
  return arr;
};

// One building, one managed unit (vacant unless a test says otherwise), one owner, and an
// electricity expense the owner bears while the unit stands empty.
function makeBuilding({ unit = {}, expenses, ownerRows = [] } = {}) {
  const building = {
    _id: BID,
    realmId: REALM._id,
    name: 'ΟΔΟΣ ΑΛΦΑ 1',
    address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1' },
    atakPrefix: '011172',
    expenses: docArray(
      expenses ?? [
        {
          _id: EID,
          name: 'Ρεύμα',
          type: 'electricity_common',
          amount: 120,
          allocationMethod: 'equal',
          isRecurring: true,
          startTerm: 2026010100,
          chargeOwnerWhenVacant: true,
          set(body) {
            Object.assign(this, body);
          }
        }
      ]
    ),
    repairs: docArray([]),
    contractors: docArray([]),
    units: docArray([
      {
        _id: UID,
        propertyId: PID,
        name: 'Α1',
        atakNumber: '01234567890',
        isManaged: true,
        occupancyType: 'vacant',
        generalThousandths: 1000,
        heatingThousandths: 0,
        elevatorThousandths: 0,
        surface: 50,
        owners: [{ name: 'ΔΟΚΙΜΗ ΒΗΤΑ', taxId: '999000031', percentage: 100 }],
        monthlyCharges: docArray([]),
        set(body) {
          Object.assign(this, body);
        },
        ...unit
      }
    ]),
    ownerMonthlyExpenses: docArray(ownerRows),
    uncollectedPayments: [],
    toObject() {
      return JSON.parse(JSON.stringify(this));
    },
    save: async () => building
  };
  return building;
}

const M = {}; // the managers, loaded for the organisation of the scenario

async function loadManagers(zone) {
  process.env.ORG_TIMEZONE = zone;
  jest.resetModules();
  const real = await import('@microrealestate/common');
  const collections = {
    ...(real.Collections || {}),
    Tenant: {
      find: () => query(db.tenants),
      findOne: () => query(db.tenants[0] ?? null),
      findById: () => query(db.tenants[0] ?? null),
      findOneAndUpdate: (_q, upd) => {
        db.tenantUpdates.push(upd);
        const doc = {
          ...db.tenants[0],
          rents: upd?.$set?.rents || db.tenants[0]?.rents
        };
        return query(doc);
      },
      updateOne: async (filter, upd) => {
        db.tenantUpdates.push(upd);
        return {};
      },
      create: async (doc) => {
        db.tenantCreated.push(doc);
        return { ...doc, _id: TID, properties: [] };
      },
      aggregate: async () => [
        { _id: TID, name: 'ΔΟΚΙΜΗ ΑΛΦΑ', properties: [], rents: [] }
      ],
      exists: async (f) => (db.tenantExists ? db.tenantExists(f) : null),
      deleteMany: async () => ({ deletedCount: db.tenants.length }),
      populate: async () => undefined,
      countDocuments: async () => 0
    },
    Building: {
      find: () => query(db.buildings),
      findOne: () => query(db.buildings[0] ?? null),
      findById: (id) => {
        db.buildingFetches = (db.buildingFetches || 0) + 1;
        return query(db.buildings.find((b) => String(b._id) === String(id)));
      }
    },
    Property: {
      find: () => query(db.properties),
      findOne: () => query(db.properties[0] ?? null),
      findOneAndUpdate: () => query(null),
      updateOne: () => query(null),
      bulkWrite: async () => ({})
    },
    Bill: {
      find: () => query([]),
      countDocuments: async () => 0,
      deleteMany: async () => ({})
    },
    Lease: { exists: async () => true },
    Document: { find: () => query([]), deleteMany: async () => ({}) },
    ObjectId: class {
      constructor(v) {
        this.v = v;
      }
    }
  };
  jest.unstable_mockModule('@microrealestate/common', () => ({
    ...real,
    Collections: collections,
    Service: {
      getInstance: () => ({ envConfig: { getValues: () => ({}) } })
    }
  }));
  // The two readers of «which months are closed» take the current term as an argument:
  // wrap them to see what they were given.
  const realCharges = await import('../managers/chargecarry.js');
  jest.unstable_mockModule('../managers/chargecarry.js', () => ({
    ...realCharges,
    shareOutcomes: (input) => {
      db.shareOutcomesInputs.push(input);
      return realCharges.shareOutcomes(input);
    },
    placeTenantShares: (input) => {
      db.placeSharesInputs.push(input);
      return realCharges.placeTenantShares(input);
    }
  }));
  jest.unstable_mockModule('../jobs/noticeHelpers.js', () => ({
    notifyTelegram: async () => ({}),
    createNotice: async () => ({ created: true }),
    pushNotice: async (notice) => {
      db.notices.push(notice);
      return { created: true };
    }
  }));
  M.contract = await import('../managers/contract.js');
  M.rent = await import('../managers/rentmanager.js');
  M.building = await import('../managers/buildingmanager.js');
  M.occupant = await import('../managers/occupantmanager.js');
  M.owner = await import('../managers/ownermanager.js');
  M.bill = await import('../managers/billmanager.js');
}

afterAll(() => {
  jest.useRealTimers();
  delete process.env.ORG_TIMEZONE;
});

describe.each(SCENARIOS)('$label', (scenario) => {
  const { zone, now, later, jan, janLater, week, weekLater } = scenario;
  beforeAll(async () => {
    await loadManagers(zone);
  });

  // The same day at two hours: every answer is the same, because the day is the same.
  describe.each([
    {
      hour: 'at 00:05 on the 1st',
      at: now,
      janAt: jan,
      weekAt: week,
      hourTerm: scenario.nowHourTerm
    },
    {
      hour: 'at 10:00 the same day',
      at: later,
      janAt: janLater,
      weekAt: weekLater,
      hourTerm: scenario.laterHourTerm
    }
  ])('$hour', ({ at, janAt, weekAt, hourTerm }) => {
    beforeEach(() => {
      db = freshDb();
      setClock(at);
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    // ────────────────────────────────────────────────────────────────────────────────
    // M03 · contract.ts `_currentTermFor` — which months are closed
    // ────────────────────────────────────────────────────────────────────────────────
    describe('the current term of a monthly contract', () => {
      const property = (rent) => ({
        propertyId: 'prop1',
        rent,
        expenses: [],
        entryDate: new Date('2026-01-01T00:00:00Z'),
        exitDate: new Date('2026-12-31T00:00:00Z'),
        property: { name: 'ΟΔΟΣ ΑΛΦΑ 1', price: rent }
      });
      const lease = (rent) =>
        M.contract.create({
          begin: Date.parse('2026-01-01T00:00:00Z'),
          end: Date.parse('2026-12-31T23:59:59Z'),
          frequency: 'months',
          properties: [property(rent)]
        });
      const rentOf = (contract, term) =>
        contract.rents.find((r) => r.term === term);

      it('is December: an UNPAID November rent is frozen, December is open', () => {
        const stored = lease(400);
        expect(rentOf(stored, NOV).preTaxAmounts[0].amount).toBe(400);
        expect(rentOf(stored, DEC).preTaxAmounts[0].amount).toBe(400);
        // the landlord raises the rent: what November BILLED stays, December follows
        const updated = M.contract.update(stored, {
          properties: [property(500)]
        });
        expect(rentOf(updated, NOV).preTaxAmounts[0].amount).toBe(400);
        expect(rentOf(updated, DEC).preTaxAmounts[0].amount).toBe(500);
      });

      it('a payment on the unpaid November records the money and keeps what November billed', () => {
        const stored = lease(400);
        // what November billed differs from what the engine would price it at now (a
        // charge changed since), so a re-pricing would show
        rentOf(stored, NOV).preTaxAmounts[0].amount = 333;
        M.contract.payTerm(stored, String(NOV), {
          payments: [{ amount: 100 }]
        });
        expect(rentOf(stored, NOV).preTaxAmounts[0].amount).toBe(333);
        expect(rentOf(stored, NOV).payments.map((p) => p.amount)).toEqual([
          100
        ]);
      });
    });

    // ────────────────────────────────────────────────────────────────────────────────
    // M03 (second part) · the current term depends on the FREQUENCY of the contract: the
    // terms of days, weeks, months and years are calendar terms — the organisation's day —
    // but the term of an HOURLY contract is an hour of a UTC instant (its terms are built
    // from the stored UTC dates), so its «now» stays the UTC clock.
    // ────────────────────────────────────────────────────────────────────────────────
    describe('the current term follows the frequency of the contract', () => {
      const rentOfTerms = (frequency, begin, end) => {
        const property = (rent) => ({
          propertyId: 'prop1',
          rent,
          expenses: [],
          entryDate: new Date(begin),
          exitDate: new Date(end),
          property: { name: 'ΟΔΟΣ ΑΛΦΑ 1', price: rent }
        });
        const stored = M.contract.create({
          begin: Date.parse(begin),
          end: Date.parse(end),
          frequency,
          properties: [property(400)]
        });
        // the landlord raises the rent: closed terms stay as billed, open ones follow
        const updated = M.contract.update(stored, {
          properties: [property(500)]
        });
        return Object.fromEntries(
          updated.rents.map((r) => [r.term, r.preTaxAmounts[0].amount])
        );
      };

      it('hours: the hour is the UTC hour — the terms of the hours to come take the new rent', () => {
        const hourStart = Date.parse(`${at.slice(0, 13)}:00:00Z`);
        const hour = 3600 * 1000;
        const amounts = rentOfTerms(
          'hours',
          new Date(hourStart - 4 * hour).toISOString(),
          new Date(hourStart + 5 * hour).toISOString()
        );
        const terms = Object.keys(amounts).map(Number);
        expect(terms.some((t) => t < hourTerm)).toBe(true);
        expect(terms.some((t) => t > hourTerm)).toBe(true);
        expect(amounts[hourTerm]).toBe(500);
        expect(amounts[hourTerm - 1]).toBe(400);
        for (const t of terms)
          expect(amounts[t]).toBe(t < hourTerm ? 400 : 500);
      });

      it('days: the day is the organisation’s — 30/11 is closed, 01/12 is open', () => {
        const amounts = rentOfTerms(
          'days',
          '2026-11-28T00:00:00Z',
          '2026-12-04T00:00:00Z'
        );
        expect(amounts[2026113000]).toBe(400);
        expect(amounts[2026120100]).toBe(500);
      });

      it('weeks: the week turns at midnight on Sunday in the organisation', () => {
        jest.setSystemTime(new Date(weekAt));
        // weeks begin on Sunday 22/11: 22/11, 29/11, 06/12, 13/12, 20/12
        const amounts = rentOfTerms(
          'weeks',
          '2026-11-22T00:00:00Z',
          '2026-12-27T00:00:00Z'
        );
        expect(amounts[2026112900]).toBe(400);
        expect(amounts[2026120600]).toBe(500);
      });

      it('months: November is closed, December is open', () => {
        const amounts = rentOfTerms(
          'months',
          '2026-10-01T00:00:00Z',
          '2027-02-28T00:00:00Z'
        );
        expect(amounts[2026110100]).toBe(400);
        expect(amounts[2026120100]).toBe(500);
      });

      it('years: the year turns with the organisation’s 1st of January', () => {
        jest.setSystemTime(new Date(janAt));
        const amounts = rentOfTerms(
          'years',
          '2025-01-01T00:00:00Z',
          '2028-12-31T00:00:00Z'
        );
        expect(amounts[2026010100]).toBe(400);
        expect(amounts[2027010100]).toBe(500);
      });

      it('currentTermOf: one answer per frequency', () => {
        expect(M.contract.currentTermOf('hours')).toBe(hourTerm);
        expect(M.contract.currentTermOf('days')).toBe(2026120100);
        expect(M.contract.currentTermOf('weeks')).toBe(2026112900); // Sunday 29/11
        expect(M.contract.currentTermOf('months')).toBe(DEC);
        expect(M.contract.currentTermOf('years')).toBe(2026010100);
        expect(M.contract.currentTermOf()).toBe(DEC); // no frequency: months
        jest.setSystemTime(new Date(weekAt));
        expect(M.contract.currentTermOf('weeks')).toBe(2026120600);
        jest.setSystemTime(new Date(janAt));
        expect(M.contract.currentTermOf('years')).toBe(2027010100);
        expect(M.contract.currentTermOf('months')).toBe(2027010100);
      });
    });

    // ────────────────────────────────────────────────────────────────────────────────
    // M04 · rentmanager `bulkExpressPayment` — the date of an express payment
    // ────────────────────────────────────────────────────────────────────────────────
    describe('an express payment for December', () => {
      const rentOfTerm = (term, month) => ({
        term,
        month,
        year: 2026,
        total: { grandTotal: 200, balance: 0, payment: 0, discount: 0 },
        payments: [],
        discounts: [],
        debts: [],
        vats: [],
        preTaxAmounts: [{ description: 'Rent', amount: 200 }],
        charges: [],
        buildingCharges: []
      });
      const tenant = () => ({
        _id: TID,
        __v: 0,
        name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        frequency: 'months',
        beginDate: new Date('2026-01-01T00:00:00Z'),
        endDate: new Date('2027-12-31T00:00:00Z'),
        discount: 0,
        properties: [{ propertyId: 'prop1', rent: 200, expenses: [] }],
        rents: [rentOfTerm(NOV, 11), rentOfTerm(DEC, 12)],
        contacts: [{ email: 'dokimi@example.com' }]
      });

      it('is dated 01/12/2026 and accepted (not «date is before this rent month»)', async () => {
        db.tenants = [tenant()];
        const res = makeRes();
        await M.rent.bulkExpressPayment(
          {
            realm: REALM,
            headers: {},
            body: {
              items: [{ tenantId: TID, term: String(DEC), monthly: true }]
            }
          },
          res
        );
        const result = res.json.mock.calls[0][0].results[0];
        expect(result.error).toBeUndefined();
        expect(result.failed).toBeFalsy();
        expect(result.amount).toBeCloseTo(200, 2);
        const stored = db.tenantUpdates
          .at(-1)
          .$set.rents.find((r) => r.term === DEC);
        expect(stored.payments.map((p) => p.date)).toEqual(['01/12/2026']);
      });
    });

    // ────────────────────────────────────────────────────────────────────────────────
    // B02 · buildingmanager `_currentTerm()` — which month's owner charges a saved
    // expense writes
    // ────────────────────────────────────────────────────────────────────────────────
    describe('an expense saved at 00:05 on the 1st', () => {
      const termsOf = (building) => [
        ...new Set(building.ownerMonthlyExpenses.map((r) => r.term))
      ];

      it('addExpense writes the owner charges of DECEMBER', async () => {
        const building = makeBuilding({ expenses: [] });
        db.buildings = [building];
        await M.building.addExpense(
          {
            realm: REALM,
            params: { id: BID },
            body: {
              name: 'Ρεύμα',
              type: 'electricity_common',
              amount: 120,
              allocationMethod: 'equal',
              isRecurring: true,
              startTerm: 2026010100,
              chargeOwnerWhenVacant: true
            }
          },
          makeRes()
        );
        expect(building.ownerMonthlyExpenses.length).toBeGreaterThan(0);
        expect(termsOf(building)).toEqual([DEC]);
      });

      it('updateExpense writes the owner charges of DECEMBER', async () => {
        const building = makeBuilding();
        db.buildings = [building];
        await M.building.updateExpense(
          {
            realm: REALM,
            params: { id: BID, expenseId: EID },
            body: { amount: 130 }
          },
          makeRes()
        );
        expect(building.ownerMonthlyExpenses.length).toBeGreaterThan(0);
        expect(termsOf(building)).toEqual([DEC]);
      });
    });

    // ────────────────────────────────────────────────────────────────────────────────
    // B27 · `removeExpense` (soft) — «from this month» is ended from LAST month's term
    // ────────────────────────────────────────────────────────────────────────────────
    describe('an expense ended «from this month»', () => {
      it('gets endTerm 2026110100: the month before December', async () => {
        const building = makeBuilding();
        db.buildings = [building];
        await M.building.removeExpense(
          {
            realm: REALM,
            params: { id: BID, expenseId: EID },
            query: { mode: 'soft' }
          },
          makeRes()
        );
        expect(building.expenses.id(EID).endTerm).toBe(NOV);
      });

      it('on the 1st of January the month before is December of the year before', async () => {
        // 01/01/2027 in the organisation
        jest.setSystemTime(new Date(janAt));
        const building = makeBuilding();
        db.buildings = [building];
        await M.building.removeExpense(
          {
            realm: REALM,
            params: { id: BID, expenseId: EID },
            query: { mode: 'soft' }
          },
          makeRes()
        );
        expect(building.expenses.id(EID).endTerm).toBe(2026120100);
      });
    });

    // ────────────────────────────────────────────────────────────────────────────────
    // B37 · `recomputeVacantOwnerForProperties` — the window of months it rewrites
    // ────────────────────────────────────────────────────────────────────────────────
    describe('the window of owner charges rewritten after a tenancy change', () => {
      it('runs from January 2026 to December 2027: 11 months back, 12 forward from December', async () => {
        const building = makeBuilding({
          expenses: [
            {
              _id: EID,
              name: 'Ρεύμα',
              type: 'electricity_common',
              amount: 120,
              allocationMethod: 'equal',
              isRecurring: true,
              startTerm: 2025010100,
              chargeOwnerWhenVacant: true
            }
          ]
        });
        db.buildings = [building];
        await M.building.recomputeVacantOwnerForProperties(REALM._id, [PID]);
        const terms = [
          ...new Set(building.ownerMonthlyExpenses.map((r) => r.term))
        ].sort();
        expect(terms).toHaveLength(24);
        expect(terms[0]).toBe(2026010100);
        expect(terms.at(-1)).toBe(2027120100);
      });
    });

    // ────────────────────────────────────────────────────────────────────────────────
    // B40 · `_assertChargeTermNotFrozen` — a repair charged to a closed month
    // B39 · `_frozenPropertyIdsForTerm` — re-routing the share of a repair
    // ────────────────────────────────────────────────────────────────────────────────
    describe('a repair charged to November, which closed at midnight', () => {
      const repairBody = (over = {}) => ({
        title: 'Επισκευή ΑΛΦΑ',
        category: 'plumbing',
        estimatedCost: 100,
        actualCost: 100,
        chargeableTo: 'tenants',
        chargeTerm: NOV,
        status: 'completed',
        allocationMethod: 'equal',
        ...over
      });

      it('addRepair is refused when the tenant paid November: «Charge month is in the past»', async () => {
        db.buildings = [makeBuilding()];
        // the tenant of the unit paid November
        db.tenantExists = (filter) =>
          filter?.rents?.$elemMatch?.term === NOV ? { _id: TID } : null;
        await expect(
          M.building.addRepair(
            { realm: REALM, params: { id: BID }, body: repairBody() },
            makeRes()
          )
        ).rejects.toMatchObject({
          statusCode: 422,
          message: expect.stringContaining('Charge month is in the past')
        });
      });

      it('addRepair for DECEMBER is not refused by that rule', async () => {
        db.buildings = [makeBuilding()];
        db.tenantExists = () => ({ _id: TID });
        let error = null;
        try {
          await M.building.addRepair(
            {
              realm: REALM,
              params: { id: BID },
              body: repairBody({ chargeTerm: DEC })
            },
            makeRes()
          );
        } catch (e) {
          error = e;
        }
        expect(String(error?.message || '')).not.toContain(
          'Charge month is in the past'
        );
      });

      it('a tenancy change does not re-route the share of an UNPAID closed month (nothing is re-distributed)', async () => {
        const building = makeBuilding();
        building.repairs.push({
          _id: 'aaaaaaaaaaaaaaaaaaaa0061',
          title: 'Επισκευή ΑΛΦΑ',
          category: 'plumbing',
          estimatedCost: 100,
          actualCost: 100,
          chargeableTo: 'tenants',
          chargeTerm: NOV,
          status: 'completed',
          allocationMethod: 'equal'
        });
        db.buildings = [building];
        // the unit's tenant has an UNPAID November
        db.tenants = [
          {
            _id: TID,
            properties: [{ propertyId: PID }],
            rents: [
              {
                term: NOV,
                total: { grandTotal: 400 },
                payments: []
              }
            ]
          }
        ];
        await M.building.redistributeRepairsForProperties(REALM._id, [PID]);
        // a repair of a CLOSED month is frozen: it is never fetched again to be re-written
        expect(db.buildingFetches || 0).toBe(0);
      });
    });

    // ────────────────────────────────────────────────────────────────────────────────
    // B09 · `addUnit` / B11 · `updateUnit` — «a tenant rents the unit this month»
    // ────────────────────────────────────────────────────────────────────────────────
    describe('a unit made owner-occupied when the tenant left on 30/11', () => {
      const P2 = 'aaaaaaaaaaaaaaaaaaaa0022';
      const leftOn30Nov = (propertyId) => [
        {
          _id: TID,
          beginDate: new Date('2025-01-01T00:00:00Z'),
          endDate: new Date('2030-01-01T00:00:00Z'),
          terminationDate: new Date('2026-11-30T00:00:00Z'),
          properties: [{ propertyId }]
        }
      ];
      const unitBody = (propertyId) => ({
        atakNumber: 'AT2',
        propertyId,
        occupancyType: 'owner_occupied',
        generalThousandths: 0,
        heatingThousandths: 0,
        elevatorThousandths: 0,
        surface: 50,
        floor: 1
      });

      it('addUnit is allowed: in December nobody rents it', async () => {
        const building = makeBuilding();
        db.buildings = [building];
        db.properties = [{ _id: P2, realmId: REALM._id, buildingId: BID }];
        db.tenants = leftOn30Nov(P2);
        const res = makeRes();
        await M.building.addUnit(
          { realm: REALM, params: { id: BID }, body: unitBody(P2) },
          res
        );
        expect(res.json).toHaveBeenCalled();
        expect(building.units.at(-1).occupancyType).toBe('owner_occupied');
      });

      it('updateUnit is allowed: in December nobody rents it', async () => {
        const building = makeBuilding();
        db.buildings = [building];
        db.properties = [{ _id: PID, realmId: REALM._id, buildingId: BID }];
        db.tenants = leftOn30Nov(PID);
        const res = makeRes();
        await M.building.updateUnit(
          {
            realm: REALM,
            params: { id: BID, unitId: UID },
            body: unitBody(PID)
          },
          res
        );
        expect(res.json).toHaveBeenCalled();
        expect(building.units.id(UID).occupancyType).toBe('owner_occupied');
      });

      it('a tenant who is there until 31/12 still blocks it (422)', async () => {
        const building = makeBuilding();
        db.buildings = [building];
        db.properties = [{ _id: PID, realmId: REALM._id, buildingId: BID }];
        db.tenants = [
          {
            ...leftOn30Nov(PID)[0],
            terminationDate: new Date('2026-12-31T00:00:00Z')
          }
        ];
        await expect(
          M.building.updateUnit(
            {
              realm: REALM,
              params: { id: BID, unitId: UID },
              body: unitBody(PID)
            },
            makeRes()
          )
        ).rejects.toMatchObject({ statusCode: 422 });
      });
    });

    // ────────────────────────────────────────────────────────────────────────────────
    // B19 · `_statementOutcome` and B20 · `_placeTenantShares` — what is a closed month
    // ────────────────────────────────────────────────────────────────────────────────
    describe('the statement of a month, read against the month that is current', () => {
      const unpaidNovember = () => [
        {
          _id: TID,
          name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
          frequency: 'months',
          beginDate: new Date('2026-01-01T00:00:00Z'),
          endDate: new Date('2027-12-31T00:00:00Z'),
          properties: [{ propertyId: PID }],
          rents: [{ term: NOV, total: { grandTotal: 400 }, payments: [] }]
        }
      ];

      it('saveMonthlyStatement reads the closed months against DECEMBER', async () => {
        const building = makeBuilding({ unit: { occupancyType: 'rented' } });
        db.buildings = [building];
        db.tenants = unpaidNovember();
        await M.building.saveMonthlyStatement(
          {
            realm: REALM,
            params: { id: BID },
            body: { term: NOV, expenses: [{ expenseId: EID, amount: 40 }] }
          },
          makeRes()
        );
        expect(db.shareOutcomesInputs.length).toBeGreaterThan(0);
        expect(db.shareOutcomesInputs.map((i) => i.currentTerm)).toEqual(
          db.shareOutcomesInputs.map(() => DEC)
        );
      });

      it('getExpenseBreakdown places the shares of the month against DECEMBER', async () => {
        const building = makeBuilding({ unit: { occupancyType: 'rented' } });
        db.buildings = [building];
        db.tenants = unpaidNovember();
        await M.building.getExpenseBreakdown(
          { realm: REALM, params: { id: BID }, query: { term: String(NOV) } },
          makeRes()
        );
        expect(db.placeSharesInputs.length).toBeGreaterThan(0);
        expect(db.placeSharesInputs.map((i) => i.currentTerm)).toEqual(
          db.placeSharesInputs.map(() => DEC)
        );
      });
    });

    // ────────────────────────────────────────────────────────────────────────────────
    // B23 · `addUncollectedPayment` — the date of a payment sent with none
    // ────────────────────────────────────────────────────────────────────────────────
    describe('an uncollected payment sent without a date', () => {
      it('is stored as 01/12/2026, UTC midnight — no time of day', async () => {
        const building = makeBuilding();
        db.buildings = [building];
        await M.building.addUncollectedPayment(
          {
            realm: REALM,
            params: { id: BID },
            body: { term: DEC, amount: 50 }
          },
          makeRes()
        );
        expect(building.uncollectedPayments).toHaveLength(1);
        expect(building.uncollectedPayments[0].date.toISOString()).toBe(
          '2026-12-01T00:00:00.000Z'
        );
      });

      it('a date the landlord typed is stored as typed', async () => {
        const building = makeBuilding();
        db.buildings = [building];
        await M.building.addUncollectedPayment(
          {
            realm: REALM,
            params: { id: BID },
            body: { term: DEC, amount: 50, date: '15/11/2026' }
          },
          makeRes()
        );
        expect(building.uncollectedPayments[0].date.toISOString()).toBe(
          '2026-11-15T00:00:00.000Z'
        );
      });
    });

    // ────────────────────────────────────────────────────────────────────────────────
    // B32 · `todayDDMMYYYYForRepair` — the date given to a repair payment that has none
    // ────────────────────────────────────────────────────────────────────────────────
    describe('a repair paid by the owner with a payment that carries no date', () => {
      it('the payment the rebuild writes for it is dated 01/12/2026', async () => {
        const RID = 'aaaaaaaaaaaaaaaaaaaa0061';
        const repair = {
          _id: RID,
          title: 'Επισκευή ΑΛΦΑ',
          category: 'plumbing',
          estimatedCost: 100,
          actualCost: 100,
          chargeableTo: 'owners',
          chargeTerm: NOV,
          status: 'completed',
          allocationMethod: 'general_thousandths'
        };
        const building = makeBuilding({
          ownerRows: [
            {
              _id: 'aaaaaaaaaaaaaaaaaaaa0071',
              expenseId: RID,
              term: NOV,
              amount: 100,
              propertyId: PID,
              source: 'repair',
              paid: true,
              paidDate: null,
              payments: [{ amount: 100, type: 'cash' }]
            }
          ]
        });
        building.repairs.push(repair);
        db.buildings = [building];
        await M.building._distributeRepairCharge(building, repair, REALM._id);
        const rows = building.ownerMonthlyExpenses.filter(
          (r) => String(r.expenseId) === RID
        );
        const dates = rows.flatMap((r) =>
          (r.payments || []).map((p) => p.date)
        );
        expect(dates.length).toBeGreaterThan(0);
        expect(new Set(dates)).toEqual(new Set(['01/12/2026']));
      });
    });

    // ────────────────────────────────────────────────────────────────────────────────
    // M27 · billmanager `findExpenseMatch` — «is this expense live»
    // ────────────────────────────────────────────────────────────────────────────────
    describe('an incoming bill and an expense that ended with November', () => {
      const expenseEndingIn = (endTerm) => ({
        _id: EID,
        name: 'Ρεύμα',
        billingId: '999935585',
        ...(endTerm ? { endTerm } : {})
      });

      it('is not matched: the expense is retired in December', async () => {
        db.buildings = [makeBuilding({ expenses: [expenseEndingIn(NOV)] })];
        await expect(
          M.bill.findExpenseMatch(REALM._id, '999935585')
        ).resolves.toEqual({ status: 'none', hit: null });
      });

      it('is matched when the expense runs through December', async () => {
        db.buildings = [makeBuilding({ expenses: [expenseEndingIn(DEC)] })];
        const { status, hit } = await M.bill.findExpenseMatch(
          REALM._id,
          '999935585'
        );
        expect(status).toBe('match');
        expect(String(hit.expense._id)).toBe(EID);
      });

      it('is matched when the expense has no end', async () => {
        db.buildings = [makeBuilding({ expenses: [expenseEndingIn(null)] })];
        const { status } = await M.bill.findExpenseMatch(
          REALM._id,
          '999935585'
        );
        expect(status).toBe('match');
      });
    });

    // ────────────────────────────────────────────────────────────────────────────────
    // M13 · `_notifyUnitVacant` and M18 · `remove` (force) — occupantmanager
    // ────────────────────────────────────────────────────────────────────────────────
    describe('a tenant removed from a unit whose building has an owner-borne expense', () => {
      const removeReq = (extra = {}) => ({
        realm: REALM,
        params: { ids: TID },
        query: {},
        headers: {},
        ...extra
      });
      const tenantOfUnit = () => ({
        _id: TID,
        name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        properties: [{ propertyId: PID }],
        rents: []
      });
      const ownerBorne = (endTerm) => ({
        _id: EID,
        name: 'Ρεύμα',
        type: 'electricity_common',
        amount: 120,
        allocationMethod: 'equal',
        isRecurring: true,
        startTerm: 2026010100,
        chargeOwnerWhenVacant: true,
        ...(endTerm ? { endTerm } : {})
      });

      it('no «unit vacant» notice counts an expense that ended with November', async () => {
        db.tenants = [tenantOfUnit()];
        db.buildings = [
          makeBuilding({
            unit: { occupancyType: 'rented' },
            expenses: [ownerBorne(NOV)]
          })
        ];
        await M.occupant.remove(removeReq(), makeRes());
        expect(db.buildings[0].units.id(UID).occupancyType).toBe('vacant');
        expect(db.notices).toEqual([]);
      });

      it('the notice IS sent for an expense that runs through December', async () => {
        db.tenants = [tenantOfUnit()];
        db.buildings = [
          makeBuilding({
            unit: { occupancyType: 'rented' },
            expenses: [ownerBorne(DEC)]
          })
        ];
        await M.occupant.remove(removeReq(), makeRes());
        expect(db.notices.map((n) => n.code)).toEqual(['unit-vacant']);
      });

      it('a forced archive of a tenant whose paid rents carry no term stores the termination date 01/12/2026', async () => {
        db.tenants = [
          {
            _id: TID,
            name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
            properties: [],
            rents: [{ payments: [{ amount: 50 }] }]
          }
        ];
        await M.occupant.remove(
          removeReq({ query: { force: 'true' } }),
          makeRes()
        );
        const set = db.tenantUpdates.at(-1).$set;
        expect(set.archived).toBe(true);
        expect(set.terminationDate.toISOString()).toBe(
          '2026-12-01T00:00:00.000Z'
        );
      });
    });

    // ────────────────────────────────────────────────────────────────────────────────
    // M17 · `add` with «mark past months paid»
    // ────────────────────────────────────────────────────────────────────────────────
    describe('a tenant imported with «mark past months paid»', () => {
      const body = () => ({
        name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        firstName: 'ΔΟΚΙΜΗ',
        lastName: 'ΑΛΦΑ',
        taxId: '999000006',
        beginDate: '01/09/2026',
        endDate: '28/02/2027',
        frequency: 'months',
        markPastPaid: true,
        properties: [
          {
            propertyId: PID,
            rent: 400,
            entryDate: '01/09/2026',
            exitDate: '28/02/2027'
          }
        ]
      });
      const paidOf = (rent) =>
        (rent.payments || []).reduce(
          (sum, p) => sum + (Number(p.amount) || 0),
          0
        );

      it('has November seeded as paid; December, the current month, is not', async () => {
        db.properties = [
          {
            _id: PID,
            realmId: REALM._id,
            name: 'ΟΔΟΣ ΑΛΦΑ 1',
            price: 400,
            type: 'apartment'
          }
        ];
        await M.occupant.add(
          { realm: REALM, headers: {}, body: body() },
          makeRes()
        );
        expect(db.tenantCreated).toHaveLength(1);
        const rents = db.tenantCreated[0].rents;
        const oct = rents.find((r) => r.term === 2026100100);
        const nov = rents.find((r) => r.term === NOV);
        const dec = rents.find((r) => r.term === DEC);
        expect(paidOf(oct)).toBeCloseTo(oct.total.grandTotal, 2);
        expect(nov.total.grandTotal).toBeGreaterThan(0);
        expect(paidOf(nov)).toBeCloseTo(nov.total.grandTotal, 2);
        expect(paidOf(dec)).toBe(0);
      });

      it('an HOURLY tenant is paid up to the UTC hour, not the organisation’s', async () => {
        db.properties = [
          {
            _id: PID,
            realmId: REALM._id,
            name: 'ΟΔΟΣ ΑΛΦΑ 1',
            price: 400,
            type: 'apartment'
          }
        ];
        // two days from the UTC day of this moment
        const [y, m, d] = at.slice(0, 10).split('-');
        const next = new Date(Date.UTC(+y, +m - 1, +d + 1));
        const dmy = (x) =>
          `${String(x.getUTCDate()).padStart(2, '0')}/${String(x.getUTCMonth() + 1).padStart(2, '0')}/${x.getUTCFullYear()}`;
        const hourly = body();
        hourly.frequency = 'hours';
        hourly.beginDate = `${d}/${m}/${y}`;
        hourly.endDate = dmy(next);
        hourly.properties[0].entryDate = hourly.beginDate;
        hourly.properties[0].exitDate = hourly.endDate;
        await M.occupant.add(
          { realm: REALM, headers: {}, body: hourly },
          makeRes()
        );
        const rents = db.tenantCreated[0].rents;
        const before = rents.find((r) => r.term === hourTerm - 1);
        const current = rents.find((r) => r.term === hourTerm);
        const after = rents.find((r) => r.term === hourTerm + 1);
        expect(paidOf(before)).toBeCloseTo(before.total.grandTotal, 2);
        expect(paidOf(current)).toBe(0);
        expect(paidOf(after)).toBe(0);
      });
    });

    // ────────────────────────────────────────────────────────────────────────────────
    // M41 · ownermanager `pay` — the date of an owner payment sent with none
    // ────────────────────────────────────────────────────────────────────────────────
    describe('an owner payment sent without a date', () => {
      it('is stored as 01/12/2026, UTC midnight — no time of day', async () => {
        const ROW = 'aaaaaaaaaaaaaaaaaaaa0081';
        const building = makeBuilding({
          ownerRows: [
            {
              _id: ROW,
              expenseId: EID,
              term: NOV,
              amount: 100,
              propertyId: PID,
              source: 'expense',
              description: 'Ρεύμα',
              paid: false,
              payments: []
            }
          ]
        });
        db.buildings = [building];
        const ownerKey = M.owner.ownerKeyOf({
          name: 'ΔΟΚΙΜΗ ΒΗΤΑ',
          taxId: '999000031'
        });
        await M.owner.pay(
          {
            realm: REALM,
            params: { ownerKey },
            body: { payment: { amount: 100, type: 'cash' } }
          },
          makeRes()
        );
        const row = building.ownerMonthlyExpenses.id(ROW);
        expect(row.payments).toHaveLength(1);
        expect(row.payments[0].date.toISOString()).toBe(
          '2026-12-01T00:00:00.000Z'
        );
      });
    });
  });
});

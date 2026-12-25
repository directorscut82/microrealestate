/**
 * THE OWNER'S SIDE OF A BUILDING'S EXPENSES (order OWNERSIDE, 25/12/2026).
 *   B5     a 60 € bill on the fixed 100 € expense: the tenants 20 / 20, and the owner of the
 *          empty flat 20 too: his row, his page and the breakdown (it was 33,34 on the first two)
 *   B5     a fixed 100 € switched to «Κυμαινόμενο», 120 € typed, switched back to fixed 100 €: the
 *          month's rows of 40 stay the tenants' 40 and the owner's 40 (it was 33,34)
 *
 * Set-up: one building, flats of 400 / 350 / 250‰, the third empty (its owner pays). Every
 * fixture is named TB-112-…, synthetic (9990000xx tax numbers, ΟΔΟΣ ΑΛΦΑ / ΒΗΤΑ), removed
 * before and after the run.
 */
import { APIRequestContext, expect, request, test } from '@playwright/test';
import { ensureSeedLease, LeaseSeed, makeValidGreekAFM } from './lib/api';
import {
  createLedgerTenant,
  LedgerTenant,
  monthRef,
  removeLedgerFixtures,
  serverAndBrowserAgreeOnTheMonth
} from './lib/ledger';
import { mongoExec } from './lib/mongoExec';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const mongo = (js: string) => String(mongoExec(js) ?? '');
const CURRENT = monthRef(0);
const LAST = monthRef(-1);
const NEXT = monthRef(1);

const NAME = {
  building: 'TB-112-ΟΔΟΣ ΓΑΜΑ 4',
  tenantA: 'TB-112-Ενοικιαστής-Α',
  tenantB: 'TB-112-Ενοικιαστής-Β',
  owner: 'TB-112-Ιδιοκτήτης',
  flats: ['TB-112-Δ1', 'TB-112-Δ2', 'TB-112-Δ3']
};
const OWNER_TAX_ID = makeValidGreekAFM('99900032');
const EXPENSES = {
  fixed: {
    name: 'TB-112-Καθαριότητα',
    type: 'cleaning',
    amount: 100,
    isVariable: false
  },
  switched: {
    name: 'TB-112-Κήπος',
    type: 'garden',
    amount: 100,
    isVariable: false
  }
} as const;
type Kind = keyof typeof EXPENSES;
test.describe.configure({ mode: 'serial', timeout: 8 * 60_000 });
test.use({ viewport: { width: 1440, height: 900 } });

let seed: LeaseSeed;
let tenants: { a: LedgerTenant; b: LedgerTenant };
let vacantId = '';
let buildingId = '';
const expenseOf: Record<Kind, string> = { fixed: '', switched: '' };

const auth = () => ({
  Authorization: `Bearer ${seed.token}`,
  'Content-Type': 'application/json',
  organizationid: seed.realmId
});
const ownerKey = () => `n:${NAME.owner.toLowerCase()}|${OWNER_TAX_ID}`;

/** A month's rows of an expense on the three flats, and the owner's row of the empty one. */
function rowsOf(
  kind: Kind,
  term = CURRENT.term
): {
  a: number | null;
  b: number | null;
  vacant: number | null;
  owner: number | null;
} {
  const out = mongo(`
    var b = db.buildings.findOne({_id: ObjectId('${buildingId}')});
    var at = function (pid) {
      var u = (b.units || []).filter(function (x) { return String(x.propertyId) === pid; })[0];
      var s = null;
      ((u && u.monthlyCharges) || []).forEach(function (c) {
        if (Number(c.term) === ${term} && String(c.expenseId) === '${expenseOf[kind]}') s = (s || 0) + c.amount;
      });
      return s;
    };
    var o = null;
    (b.ownerMonthlyExpenses || []).forEach(function (c) {
      if (Number(c.term) === ${term} && String(c.expenseId) === '${expenseOf[kind]}') o = (o || 0) + c.amount;
    });
    print(JSON.stringify({ a: at('${tenants.a.propertyId}'), b: at('${tenants.b.propertyId}'), vacant: at('${vacantId}'), owner: o }));
  `);
  return JSON.parse(out.trim().split('\n').pop() || '{}');
}
/** What a tenant's rent of `term` holds for an expense and the month `forMonth` (its lines summed), or null. */
function rentHolds(
  tenant: LedgerTenant,
  kind: Kind,
  term = CURRENT.term,
  forMonth = term
): number | null {
  const out = mongo(`
    var t = db.occupants.findOne({_id: ObjectId('${tenant.tenantId}')});
    var r = (t.rents || []).filter(function (r) { return Number(r.term) === ${term}; })[0];
    var sum = null;
    ((r && r.buildingCharges) || []).forEach(function (c) {
      if (String(c.expenseId) === '${expenseOf[kind]}' && Number(c.forTerm || r.term) === ${forMonth}) sum = Math.round(((sum || 0) + c.amount) * 100) / 100;
    });
    print(JSON.stringify(sum));
  `);
  return JSON.parse(out.trim().split('\n').pop() || 'null');
}
/** The breakdown of the month for the empty flat's owner: the engine's line and the owner block. */
async function breakdownOwner(
  api: APIRequestContext,
  kind: Kind,
  term = CURRENT.term
) {
  const r = await api.get(
    `${GATEWAY}/api/v2/buildings/${buildingId}/expense-breakdown?term=${term}`,
    { headers: auth() }
  );
  expect(r.status()).toBe(200);
  const j = await r.json();
  const sum = (list: Array<{ amount: number }>) =>
    list.length
      ? Math.round(list.reduce((s, x) => s + x.amount, 0) * 100) / 100
      : null;
  return {
    line: sum(
      (j.rows || []).filter(
        (x: any) =>
          x.recipient === 'owner' &&
          x.expenseId === expenseOf[kind] &&
          x.propertyId === vacantId
      )
    ),
    block: sum(
      (j.ownerDirect || []).filter(
        (x: any) => x.expenseId === expenseOf[kind] && x.propertyId === vacantId
      )
    )
  };
}
/** What the owner's page charges him for an expense and month. */
async function ownerPage(
  api: APIRequestContext,
  kind: Kind,
  term = CURRENT.term
): Promise<number | null> {
  const r = await api.get(
    `${GATEWAY}/api/v2/owners/${encodeURIComponent(ownerKey())}`,
    { headers: auth() }
  );
  expect(r.status(), 'the owner’s page').toBe(200);
  const charges = ((await r.json()).charges || []) as Array<{
    expenseId: string;
    term: number;
    amount: number;
  }>;
  const mine = charges.filter(
    (c) => c.expenseId === expenseOf[kind] && Number(c.term) === term
  );
  return mine.length
    ? Math.round(mine.reduce((s, c) => s + c.amount, 0) * 100) / 100
    : null;
}

async function typeMonth(
  api: APIRequestContext,
  kind: Kind,
  term: number,
  amount: number
) {
  const r = await api.post(
    `${GATEWAY}/api/v2/buildings/${buildingId}/monthly-statement`,
    {
      headers: auth(),
      data: { term, expenses: [{ expenseId: expenseOf[kind], amount }] }
    }
  );
  expect(r.status(), await r.text()).toBe(200);
}
async function billOf(
  api: APIRequestContext,
  kind: Kind,
  amount: number,
  supply: string
) {
  const iso = (ddmmyyyy: string) => {
    const [d, m, y] = ddmmyyyy.split('/').map(Number);
    return new Date(Date.UTC(y, m - 1, d)).toISOString();
  };
  const r = await api.post(`${GATEWAY}/api/v2/bills/confirm`, {
    headers: auth(),
    data: {
      bills: [
        {
          buildingId,
          expenseId: expenseOf[kind],
          expenseName: EXPENSES[kind].name,
          provider: 'deh',
          billingId: supply,
          totalAmount: amount,
          periodStart: iso(LAST.day(2)),
          periodEnd: iso(LAST.day(20)),
          issueDate: iso(CURRENT.day(1)),
          dueDate: iso(NEXT.day(16)),
          term: CURRENT.term,
          chargeThisMonth: true
        }
      ]
    }
  });
  expect(r.status(), await r.text()).toBe(200);
  const row = ((await r.json()) as Array<Record<string, any>>)[0];
  expect(row.saveFailed, JSON.stringify(row)).toBeUndefined();
  return row;
}
async function removeFixtures(api: APIRequestContext) {
  mongo(
    `print(db.bills.remove({ realmId: '${seed.realmId}', expenseName: /^TB-112-/ }).nRemoved)`
  );
  await removeLedgerFixtures(api, seed, {
    tenants: [NAME.tenantA, NAME.tenantB],
    buildings: [NAME.building],
    properties: NAME.flats
  });
}

test.beforeAll(async () => {
  test.setTimeout(6 * 60_000);
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: server and browser disagree.'
  );
  const api = await request.newContext();
  seed = await ensureSeedLease(api);
  await removeFixtures(api);
  const tenant = (tenantName: string, propertyName: string, afm: string) =>
    createLedgerTenant(api, seed, {
      tenantName,
      propertyName,
      afmFirst8: afm,
      rent: 300,
      monthsBack: 1
    });
  tenants = {
    a: await tenant(NAME.tenantA, NAME.flats[0], '99900030'),
    b: await tenant(NAME.tenantB, NAME.flats[1], '99900031')
  };
  const vacant = await api.post(`${GATEWAY}/api/v2/properties`, {
    headers: auth(),
    data: {
      name: NAME.flats[2],
      type: 'apartment',
      price: 300,
      surface: 50,
      address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
    }
  });
  expect([200, 201]).toContain(vacant.status());
  vacantId = (await vacant.json())._id;
  const b = await api.post(`${GATEWAY}/api/v2/buildings`, {
    headers: auth(),
    data: {
      name: NAME.building,
      atakPrefix: '999112',
      address: { street1: 'ΟΔΟΣ ΒΗΤΑ 4', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
    }
  });
  expect([200, 201], await b.text()).toContain(b.status());
  buildingId = (await b.json())._id;
  const flats: Array<[string, number]> = [
    [tenants.a.propertyId, 400],
    [tenants.b.propertyId, 350],
    [vacantId, 250]
  ];
  for (const [i, [propertyId, th]] of flats.entries()) {
    const u = await api.post(
      `${GATEWAY}/api/v2/buildings/${buildingId}/units`,
      {
        headers: auth(),
        data: {
          atakNumber: `99911200${i + 1}`,
          isManaged: true,
          occupancyType: 'rented',
          propertyId,
          generalThousandths: th,
          heatingThousandths: th,
          elevatorThousandths: th,
          surface: 50,
          floor: i + 1,
          owners: [
            {
              type: 'external',
              name: NAME.owner,
              percentage: 100,
              taxId: OWNER_TAX_ID
            }
          ]
        }
      }
    );
    expect([200, 201], await u.text()).toContain(u.status());
  }
  for (const kind of Object.keys(EXPENSES) as Kind[]) {
    const x = EXPENSES[kind];
    const e = await api.post(
      `${GATEWAY}/api/v2/buildings/${buildingId}/expenses`,
      {
        headers: auth(),
        data: {
          name: x.name,
          type: x.type,
          amount: x.amount,
          isVariable: x.isVariable,
          allocationMethod: 'equal',
          isRecurring: true,
          startTerm: LAST.term,
          chargeOwnerWhenVacant: true
        }
      }
    );
    expect([200, 201], await e.text()).toContain(e.status());
    expenseOf[kind] = (
      (await e.json()).expenses as Array<{ _id: string; name: string }>
    ).find((y) => y.name === x.name)!._id;
  }
  await api.dispose();
});

test.afterAll(async () => {
  if (seed) {
    const api = await request.newContext();
    await removeFixtures(api);
    await api.dispose();
  }
});

// ─────────────────────────────────────────────────────────────── B5 (must-hold 1)
test('a 60 € bill on the fixed 100 €: the owner of the empty flat 20, as the tenants, on his row, his page and the breakdown', async () => {
  const api = await request.newContext();
  expect(rowsOf('fixed'), 'no row: the fixed amount').toEqual({
    a: null,
    b: null,
    vacant: null,
    owner: 33.34
  });
  expect(await ownerPage(api, 'fixed')).toBe(33.34);
  await billOf(api, 'fixed', 60, '9 99911201-016');
  expect(rowsOf('fixed')).toEqual({ a: 20, b: 20, vacant: 20, owner: 20 });
  expect([
    rentHolds(tenants.a, 'fixed'),
    rentHolds(tenants.b, 'fixed')
  ]).toEqual([20, 20]);
  expect(await breakdownOwner(api, 'fixed')).toEqual({ line: 20, block: 20 });
  expect(await ownerPage(api, 'fixed'), 'the owner’s page').toBe(20);
  await api.dispose();
});

// ─────────────────────────────────────────────────────────────── B5 (must-hold 1)
test('fixed 100 € switched to «Κυμαινόμενο», 120 € typed, back to fixed 100 €: the owner 40, as the tenants', async () => {
  const api = await request.newContext();
  const patch = async (data: Record<string, unknown>) => {
    const r = await api.patch(
      `${GATEWAY}/api/v2/buildings/${buildingId}/expenses/${expenseOf.switched}`,
      { headers: auth(), data }
    );
    expect(r.status(), await r.text()).toBe(200);
  };
  await patch({ isVariable: true, amount: 0 });
  await typeMonth(api, 'switched', CURRENT.term, 120);
  await patch({ isVariable: false, amount: 100 });
  expect(rowsOf('switched')).toEqual({ a: 40, b: 40, vacant: 40, owner: 40 });
  expect([
    rentHolds(tenants.a, 'switched'),
    rentHolds(tenants.b, 'switched')
  ]).toEqual([40, 40]);
  expect(await breakdownOwner(api, 'switched')).toEqual({
    line: 40,
    block: 40
  });
  expect(await ownerPage(api, 'switched'), 'the owner’s page').toBe(40);
  await api.dispose();
});

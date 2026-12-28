/* eslint-env node, jest */
/**
 * The settings-card view of voiceCommand samples (_voiceSampleView) — the pure
 * mapper behind GET /inbox/voicesamples. What matters:
 *   · transcript BODIES and decodes never reach the browser payload (whatever
 *     the landlord said to the bot is not UI data), only the first message's
 *     modality for the 🎤/⌨️ icon;
 *   · a rejected row with no slots still renders (nulls, not crashes);
 *   · corrections defaults to 0 for rows written before the field existed.
 * The mongo query + stats counting are exercised end-to-end by the Playwright
 * spec against the live NAS (seeded via direct insert).
 */
import { jest } from '@jest/globals';

let view;
let inbox;

// BUTTONS C5: the routes over a small store that answers like mongo (a filter is matched whole).
const rows = [];
const at = (doc, p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), doc);
const OPS = {
  $in: (v, x) => x.includes(v),
  $ne: (v, x) => v !== x,
  $nin: (v, x) => !x.includes(v),
  $lte: (v, x) => v <= x
};
const holds = (v, c) =>
  c && typeof c === 'object' && !(c instanceof Date)
    ? Object.entries(c).every(([op, x]) => {
        if (!OPS[op]) throw new Error(`fake store: ${op} is not modelled`);
        return OPS[op](v, x);
      })
    : String(v) === String(c);
const matches = (doc, q) => Object.entries(q).every(([k, c]) => holds(at(doc, k), c));
class Query {
  constructor(found) {
    this.found = found;
  }
  sort() {
    return this;
  }
  limit(n) {
    this.found = this.found.slice(0, n);
    return this;
  }
  select() {
    return this;
  }
  async lean() {
    return structuredClone(this.found);
  }
}

beforeAll(async () => {
  for (const m of ['billmanager', 'buildingmanager', 'pdfimportmanager', 'billidentity', 'billstorage']) {
    await jest.unstable_mockModule(`../managers/${m}.js`, () => ({
      confirmBills: () => {
        throw new Error('a voiceCommand row reached the bill pipeline');
      },
      // BILLUNDO: inboxmanager imports it too
      takeChargeBack: async () => null,
      buildE9Preview: () => {},
      classifyAgainstExisting: () => {},
      findDuplicateBillByIdentity: async () => null,
      // BILLCOPY: inboxmanager imports these too (the same rule: every export it names)
      storedCopyOf: () => undefined,
      sameBillDocument: () => false,
      // AMOUNT-G-2 (R1): billparser/amounttotype.ts imports it too
      storedIdentityOf: () => '',
      // TWOBILLS: inboxmanager imports it too (a mock must name every export the module under
      // test imports); an empty key means «no identity»
      billIdentityKey: () => ''
    }));
  }
  await jest.unstable_mockModule('@microrealestate/common', () => {
    class ServiceError extends Error {
      constructor(message, statusCode) {
        super(message);
        this.statusCode = statusCode;
      }
    }
    return {
      ServiceError,
      Crypto: {},
      Collections: {
        InboxItem: {
          find: (q) => new Query(rows.filter((r) => matches(r, q))),
          findOne: (q) => ({ lean: async () => structuredClone(rows.find((r) => matches(r, q)) ?? null) }),
          exists: async (q) => (rows.some((r) => matches(r, q)) ? { _id: 'x' } : null),
          countDocuments: async (q) => rows.filter((r) => matches(r, q)).length,
          updateOne: async (q, u) => {
            const r = rows.find((x) => matches(x, q));
            if (r) Object.assign(r, u.$set);
            return { matchedCount: r ? 1 : 0 };
          }
        }
      }
    };
  });
  inbox = await import('../managers/inboxmanager.js');
  ({ _voiceSampleView: view } = inbox);
});

const FULL_ROW = {
  _id: 'i1',
  createdDate: new Date('2026-08-16T14:32:00Z'),
  voiceCommand: {
    intent: 'rentPayment',
    personId: 't1',
    personName: 'ΒΗΤΑΣ ΚΩΝΣΤΑΝΤΙΝΟΣ',
    personConfidence: 0.98,
    amount: 350,
    amountSource: 'text',
    month: 8,
    transcript: [
      { text: 'ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΒΗΤΑΣ', source: 'voice' },
      { text: '350', source: 'text' },
      { text: 'ναι', source: 'text' }
    ],
    telegramFileIds: ['f1'],
    decodes: [
      { mode: 'command', p: 0.9, lr: -20, nFrames: 142, accept: true }
    ],
    corrections: 0,
    outcome: 'validated'
  }
};

it('maps the full row: slots + outcome + FIRST-message modality, nothing more', () => {
  const [v] = view([FULL_ROW]);
  expect(v).toEqual({
    _id: 'i1',
    createdDate: FULL_ROW.createdDate,
    intent: 'rentPayment',
    personName: 'ΒΗΤΑΣ ΚΩΝΣΤΑΝΤΙΝΟΣ',
    amount: 350,
    month: 8,
    corrections: 0,
    outcome: 'validated',
    firstSource: 'voice'
  });
  // The privacy property, stated as an assertion: no transcript text, no
  // decodes, no confidence/ids leak through whatever the row grows next.
  expect(JSON.stringify(v)).not.toContain('ΠΛΗΡΩΜΗ');
  expect(v.transcript).toBeUndefined();
  expect(v.decodes).toBeUndefined();
  expect(v.personId).toBeUndefined();
});

it('a rejected row with NO slots maps to nulls, not a crash', () => {
  const [v] = view([
    {
      _id: 'i2',
      createdDate: new Date(),
      voiceCommand: {
        transcript: [{ text: 'καλημέρα τι κάνεις', source: 'text' }],
        corrections: 0,
        outcome: 'rejected'
      }
    }
  ]);
  expect(v.intent).toBeNull();
  expect(v.personName).toBeNull();
  expect(v.amount).toBeNull();
  expect(v.month).toBeNull();
  expect(v.outcome).toBe('rejected');
  expect(v.firstSource).toBe('text');
});

it('tolerates a degenerate row: missing voiceCommand, missing corrections, empty transcript', () => {
  const [a, b] = view([
    { _id: 'i3', createdDate: new Date() },
    {
      _id: 'i4',
      createdDate: new Date(),
      voiceCommand: { intent: 'ownerPayment', transcript: [], outcome: 'abandoned' }
    }
  ]);
  expect(a.outcome).toBeNull();
  expect(a.corrections).toBe(0);
  expect(b.firstSource).toBeNull();
  expect(b.corrections).toBe(0);
});

// (EXEC-1b-B1b, H) a command executed in EXECUTE mode: its execution's state, nothing else of it
it('an executed command adds `executionState` and nothing else of the execution or the quote', () => {
  const executed = {
    ...FULL_ROW,
    _id: 'i5',
    voiceCommand: {
      ...FULL_ROW.voiceCommand,
      mode: 'execute',
      method: 'transfer',
      quote: { tenantId: 't1', label: 'ΒΗΤΑΣ ΚΩΝΣΤΑΝΤΙΝΟΣ · Δ1', amountCents: 35000, seal: 'x'.repeat(64) },
      execution: { state: 'recorded', actId: 'q1', attempt: 'a', figures: { amountCents: 35000, afterCents: 0 }, told: 'yes' }
    }
  };
  for (const state of ['recorded', 'already', 'refused', 'unknown']) {
    const [v] = view([{ ...executed, voiceCommand: { ...executed.voiceCommand, execution: { ...executed.voiceCommand.execution, state } } }]);
    expect(v).toEqual({ ...view([FULL_ROW])[0], _id: 'i5', executionState: state });
    expect(JSON.stringify(v)).not.toMatch(/seal|actId|attempt|figures|35000|Δ1/);
  }
  // a rehearsal row (no execution): the answer of today, no key at all
  expect(Object.keys(view([FULL_ROW])[0])).not.toContain('executionState');
});

describe('BUTTONS C5: a pending command (awaiting_confirmation) is not a sample', () => {
  const REALM = 'org-v';
  const ID = '0000000000000000000000a1';
  // the record the scanner writes when the confirmation is sent (voiceButtons.test.js)
  const pending = () => ({
    _id: ID,
    realmId: REALM,
    source: 'telegram',
    kind: 'voiceCommand',
    status: 'awaiting_confirmation',
    createdDate: new Date('2026-12-22T10:00:00Z'),
    voiceCommand: {
      intent: 'rentPayment',
      personName: 'ΘΗΤΑ ΩΜΕΓΑΣ',
      amount: 300,
      month: 8,
      year: 2026,
      transcript: [{ text: 'ενοίκιο Θήτα 300 Αύγουστος', source: 'text' }],
      corrections: 0,
      dialogueId: 'd-1',
      nonce: 'AbCdEfGhIjKl',
      asked: 'confirm'
    }
  });
  const sample = (outcome, status, n) => ({
    _id: `00000000000000000000000${n}`,
    realmId: REALM,
    kind: 'voiceCommand',
    status,
    createdDate: new Date('2026-12-01T10:00:00Z'),
    voiceCommand: { personName: 'ΖΗΤΑ ΔΟΚΙΜΟΣ', amount: 100, month: 11, corrections: 0, outcome, transcript: [] }
  });
  const call = async (fn, params = {}) => {
    const res = { body: null, json(b) { this.body = b; } };
    await fn({ realm: { _id: REALM }, params, body: {} }, res);
    return res.body;
  };
  beforeEach(() => {
    rows.length = 0;
    rows.push(sample('validated', 'validated', 1), sample('abandoned', 'abandoned', 2));
  });

  it('the samples card: the counts and the list do not change while a record waits', async () => {
    const before = await call(inbox.listVoiceSamples);
    rows.push(pending());
    const during = await call(inbox.listVoiceSamples);
    expect(during).toEqual(before);
    expect(during.stats).toEqual({ total: 2, validated: 1, rejected: 0, abandoned: 1, validatedLe1: 1 });
    expect(during.items.map((i) => i.outcome)).toEqual(['validated', 'abandoned']);
  });

  it('once the record is validated it counts, as a sample', async () => {
    rows.push({ ...pending(), status: 'validated', voiceCommand: { ...pending().voiceCommand, outcome: 'validated' } });
    expect((await call(inbox.listVoiceSamples)).stats.validated).toBe(2);
  });

  it('confirm and dismiss refuse the pending row with their existing refusal, and change nothing', async () => {
    rows.push(pending());
    await expect(call(inbox.confirm, { id: ID })).rejects.toMatchObject({
      message: 'Η ειδοποίηση δεν υπάρχει πια. Φορτώστε ξανά τη σελίδα.',
      statusCode: 404
    });
    await expect(call(inbox.dismiss, { id: ID })).rejects.toMatchObject({
      message: 'Η ειδοποίηση δεν υπάρχει πια. Φορτώστε ξανά τη σελίδα.',
      statusCode: 404
    });
    expect(rows.find((r) => r._id === ID).status).toBe('awaiting_confirmation');
  });

  it('V16: confirm and dismiss refuse EVERY voiceCommand row, whatever its status', async () => {
    rows.push({ ...pending(), status: 'pending' });
    await expect(call(inbox.confirm, { id: ID })).rejects.toMatchObject({ statusCode: 404 });
    await expect(call(inbox.dismiss, { id: ID })).rejects.toMatchObject({ statusCode: 404 });
    expect(rows.find((r) => r._id === ID).status).toBe('pending');
  });
});

/* eslint-env node, jest */
/**
 * (REREAD) A bill whose reading a restart cut is read again, ONCE, at start-up.
 *
 * Every deploy restarts the api, and the parse queue lives in memory: a bill the bot was
 * reading when the process died was left 'processing', and the start-up sweep turned it into
 * a dead card («Η ανάγνωση διακόπηκε (επανεκκίνηση υπηρεσίας)…») although the row still holds
 * its Telegram file id, which does not expire. Now the START-UP sweep (never the periodic one:
 * a reader may still be working there) reads such a bill again on the SAME row, once: the
 * counter `readAttempts` is stored first, and a row that has it gets today's sentence —
 * what cuts a reading is often the reading itself running the container out of memory, and
 * reading it again without end would restart the app in a loop.
 *
 * The real sweep, the real queue and the real finishing write, against a collection stand-in
 * that honours the whole filter (null matches an absent field, as mongo does); Telegram, the
 * reader and the archive are stand-ins that count their calls.
 */
import { jest } from '@jest/globals';

const FIXED_NOW = new Date('2026-08-15T09:00:00.000Z');
const REALM = {
  realmId: 'realm-1',
  realmName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
  botToken: 'tok',
  adminChatId: '55'
};
const TODAY_BILL =
  'Η ανάγνωση διακόπηκε (επανεκκίνηση υπηρεσίας). Θα το βρείτε στις ειδοποιήσεις. Καταχωρήστε τον λογαριασμό χειροκίνητα ή στείλτε τον ξανά.';
const TODAY_BILL_ROW =
  'Η ανάγνωση διακόπηκε (επανεκκίνηση υπηρεσίας). Καταχωρήστε τον λογαριασμό χειροκίνητα ή στείλτε τον ξανά.';
// The owner's sentence (W2, 26/12/2026), verbatim.
const REREAD_SENTENCE = 'Η ανάγνωση διακόπηκε από επανεκκίνηση. Τη διαβάζω ξανά…';

let mod;
let inboxDocs;
let events;
/** Set by a test: throws for the write it names (the database refusing it). */
let refuseWrite = null;
/** Set by a test: runs once between the sweep's find and its first write. */
let afterFind = null;

function matches(doc, filter) {
  return Object.entries(filter).every(([k, v]) => {
    if (k === '_id') return String(doc._id) === String(v);
    if (v === null) return doc[k] == null; // mongo: null matches null AND an absent field
    if (v && typeof v === 'object' && '$in' in v) return v.$in.includes(doc[k]);
    return doc[k] === v;
  });
}

async function loadScanner() {
  return import('../jobs/telegramInboxScanner.js');
}

beforeAll(async () => {
  inboxDocs = [];
  await jest.unstable_mockModule('@microrealestate/common', () => {
    class ServiceError extends Error {
      constructor(message, statusCode) {
        super(message);
        this.statusCode = statusCode;
      }
    }
    return {
      Collections: {
        InboxItem: {
          find: (q) => ({
            limit: () => ({
              lean: async () => {
                const res = inboxDocs
                  .filter(
                    (d) =>
                      d.status === q.status &&
                      (!q.updatedDate || d.updatedDate < q.updatedDate.$lt)
                  )
                  .map((d) => ({ ...d }));
                if (afterFind) {
                  const h = afterFind;
                  afterFind = null;
                  h();
                }
                return res;
              }
            })
          }),
          updateOne: async (filter, update) => {
            const set = update.$set || {};
            const which = 'readAttempts' in set ? 'counter' : `set:${set.status}`;
            if (refuseWrite && refuseWrite(which)) {
              events.push(`refused:${which}`);
              throw new Error('write refused');
            }
            const row = inboxDocs.find((d) => matches(d, filter));
            if (row) {
              Object.assign(row, set);
              events.push(`write:${which}`);
            }
            return { matchedCount: row ? 1 : 0 };
          },
          create: async (doc) => ({ ...doc, _id: 'created-1' }),
          exists: async () => null,
          findOne: () => ({ lean: async () => null })
        },
        Realm: { find: () => ({ lean: async () => [] }), findOne: () => ({ lean: async () => null }) },
        Building: {
          find: () => ({ lean: async () => [] }),
          findOne: () => ({ lean: async () => null })
        },
        TelegramOffset: {},
        Property: { find: () => ({ lean: async () => [] }) },
        Tenant: { find: () => ({ lean: async () => [] }) },
        Bill: { find: () => ({ lean: async () => [] }) }
      },
      logger: { info() {}, warn() {}, error() {}, debug() {} },
      ServiceError,
      Crypto: { encrypt: (v) => v, decrypt: (v) => v },
      Service: {
        getInstance: () => ({
          envConfig: { getValues: () => ({}) },
          createServiceToken: async () => 't'
        })
      },
      Middlewares: {},
      OwnerStatement: { LOIPOI_LABEL: 'ΛΟΙΠΟΙ' },
      BuildingProjection: {},
      ShareBasis: {},
      BillTerm: {
        billTermFitsExpense: () => ({ fits: true }),
        // without it the successful read below would take the failure branch (see
        // telegramAckProtocol.test.js: the whole module is replaced)
        computeChargeTerm: (bill) => {
          const dt = new Date(String(bill?.issueDate || bill?.periodEnd));
          return Number(
            `${dt.getUTCFullYear()}${String(dt.getUTCMonth() + 1).padStart(2, '0')}0100`
          );
        }
      }
    };
  });
  mod = await loadScanner();
});

beforeEach(() => {
  inboxDocs = [];
  events = [];
  refuseWrite = null;
  afterFind = null;
});

/** A row as the tick writes it (`_handleUpdate`) and a dead process leaves it. */
function interrupted(over = {}) {
  const n = over.telegramMessageId ?? 1001;
  return {
    _id: `row-${n}`,
    realmId: 'realm-1',
    source: 'telegram',
    status: 'processing',
    kind: 'bill',
    parsed: {},
    sourceFileName: 'bill.pdf',
    sourceMimeType: 'application/pdf',
    telegramMessageId: n,
    telegramFileId: `file-${n}`,
    ackMessageId: 9000 + (n % 1000),
    ackChatId: '55',
    createdDate: new Date(FIXED_NOW.getTime() - 60 * 1000),
    updatedDate: new Date(FIXED_NOW.getTime() - 60 * 1000),
    ...over
  };
}

const READ_OK = {
  success: true,
  bill: {
    provider: 'deh',
    billingId: '999000001',
    billingIdNormalized: '999000001',
    totalAmount: 100,
    periodEnd: new Date('2026-07-09T00:00:00Z'),
    issueDate: new Date('2026-07-12T00:00:00Z')
  },
  rawText: 'x'
};

/** Telegram, the reader and the archive, each counting its calls. */
function makeWorld({ realms = [REALM], download, parse, copy } = {}) {
  const calls = { realmLooks: 0, downloads: [], parses: 0, edits: [], sends: [], creates: 0, offsets: 0 };
  const deps = {
    now: () => FIXED_NOW,
    findTelegramRealms: async () => {
      calls.realmLooks++;
      return realms;
    },
    downloadFile: async (token, fileId) => {
      events.push(`download:${fileId}`);
      calls.downloads.push({ token, fileId });
      return download ? download(fileId) : { buffer: Buffer.from('x'), fileName: 'f' };
    },
    parseBill: async () => {
      events.push('parse');
      calls.parses++;
      return parse ? parse() : READ_OK;
    },
    findMatch: async () => null,
    findRecordedCopy: async () => copy || null,
    archiveSource: async () => null,
    sendReply: async (_t, _c, text) => {
      calls.sends.push(text);
      return 7777;
    },
    // a second row, were anything to make one: it lands in the collection as the real one
    createInboxItem: async (doc) => {
      calls.creates++;
      inboxDocs.push({ _id: `extra-${calls.creates}`, ...doc });
      return `extra-${calls.creates}`;
    },
    setOffset: async () => {
      calls.offsets++;
    },
    hasInboxItem: async () => true
  };
  const editReply = async (_t, chatId, messageId, text) => {
    events.push(`edit:${text}`);
    calls.edits.push({ chatId, messageId, text });
  };
  const hooks = { editReply, botTokenFor: async () => (realms.length ? 'tok' : null), deps };
  return { calls, hooks };
}

const atStartup = (hooks, m = mod) => m.sweepStalledProcessing(FIXED_NOW, 0, hooks);

describe('R1: at start-up an interrupted bill is read again, on the same row', () => {
  it('stores the counter FIRST, says the owner’s sentence, downloads again, ends as a reading ends', async () => {
    inboxDocs = [interrupted()];
    const { calls, hooks } = makeWorld();
    const released = await atStartup(hooks);
    // still being read: not released, the row stays «processing» with its counter stored
    expect({ released, status: inboxDocs[0].status, readAttempts: inboxDocs[0].readAttempts }).toEqual({
      released: 0,
      status: 'processing',
      readAttempts: 1
    });
    await mod._awaitParseQueue();
    // the order of what happened: counter → the message → the download → the reading
    expect(events.slice(0, 4)).toEqual([
      'write:counter',
      `edit:${REREAD_SENTENCE}`,
      'download:file-1001',
      'parse'
    ]);
    expect(calls.downloads).toEqual([{ token: 'tok', fileId: 'file-1001' }]);
    // the SAME message: first the owner's sentence, then the ordinary outcome
    expect(calls.edits.map((e) => [String(e.chatId), e.messageId])).toEqual([
      ['55', 9001],
      ['55', 9001]
    ]);
    expect(calls.edits[1].text).toMatch(
      /^Ελήφθη ο λογαριασμός \(100,00\s€\) — εκκρεμεί επιβεβαίωση στις ειδοποιήσεις της εφαρμογής\.$/
    );
    // ONE row, an ordinary bill card; no new message, no second row, the offset untouched
    expect(inboxDocs).toHaveLength(1);
    expect(inboxDocs[0]).toMatchObject({ _id: 'row-1001', status: 'pending', readAttempts: 1 });
    expect(inboxDocs[0].parseError).toBeUndefined();
    expect(inboxDocs[0].parsed.totalAmount).toBe(100);
    expect({ sends: calls.sends, creates: calls.creates, offsets: calls.offsets }).toEqual({
      sends: [],
      creates: 0,
      offsets: 0
    });
  });

  it.each([
    ['absent (a row of the code before this change)', undefined],
    ['null', null],
    ['0', 0]
  ])('a counter %s is a row not read again yet', async (_label, value) => {
    const row = interrupted();
    if (value === undefined) delete row.readAttempts;
    else row.readAttempts = value;
    inboxDocs = [row];
    const { calls, hooks } = makeWorld();
    await atStartup(hooks);
    await mod._awaitParseQueue();
    expect({ downloads: calls.downloads.length, status: inboxDocs[0].status, readAttempts: inboxDocs[0].readAttempts }).toEqual({
      downloads: 1,
      status: 'pending',
      readAttempts: 1
    });
    expect(inboxDocs[0].parseError).toBeUndefined();
  });

  it('a photo is read again as a photo, a PDF as a document', async () => {
    // the outcome of an unread photo carries the hint about Telegram's compression; a PDF's never
    inboxDocs = [
      interrupted({ telegramMessageId: 1001, sourceFileName: 'photo-1001.jpg', sourceMimeType: 'image/jpeg' }),
      interrupted({ telegramMessageId: 1002 })
    ];
    const { calls, hooks } = makeWorld({ parse: () => ({ success: false, error: 'x' }) });
    await atStartup(hooks);
    await mod._awaitParseQueue();
    const outcome = (id) => calls.edits.filter((e) => e.messageId === id).pop().text;
    expect(outcome(9001)).toMatch(/συμπιέζει τις φωτογραφίες/);
    expect(outcome(9002)).not.toMatch(/συμπιέζει/);
    expect(calls.downloads.map((d) => d.fileId)).toEqual(['file-1001', 'file-1002']);
  });

  it('a copy stays a copy: the second reading of a recorded bill says «έχει ήδη καταχωρηθεί»', async () => {
    inboxDocs = [interrupted()];
    const { calls, hooks } = makeWorld({ copy: { totalAmount: 100, term: 2026070100 } });
    // the copy is looked for where the bill is matched (as on a first reading)
    hooks.deps.findMatch = async () => ({ buildingId: 'b-1', expenseId: 'e-1', buildingName: 'ΟΔΟΣ ΑΛΦΑ 1', expenseName: 'Ρεύμα' });
    await atStartup(hooks);
    await mod._awaitParseQueue();
    expect(calls.edits[1].text).toMatch(/^Ελήφθη\. Ο λογαριασμός αυτός έχει ήδη καταχωρηθεί \(100,00\s€, /);
    expect(inboxDocs).toHaveLength(1);
  });

  it('three interrupted bills are read again once each, in the order they arrived', async () => {
    const at = (min) => new Date(FIXED_NOW.getTime() - min * 60 * 1000);
    // stored out of order: the sweep's find promises no order
    inboxDocs = [
      interrupted({ telegramMessageId: 1003, createdDate: at(1), updatedDate: at(1) }),
      interrupted({ telegramMessageId: 1001, createdDate: at(3), updatedDate: at(3) }),
      interrupted({ telegramMessageId: 1002, createdDate: at(2), updatedDate: at(2) })
    ];
    const { calls, hooks } = makeWorld();
    await atStartup(hooks);
    await mod._awaitParseQueue();
    expect(calls.downloads.map((d) => d.fileId)).toEqual(['file-1001', 'file-1002', 'file-1003']);
    expect(calls.parses).toBe(3);
    expect(inboxDocs.map((d) => [d._id, d.status, d.readAttempts, d.parsed.totalAmount])).toEqual([
      ['row-1003', 'pending', 1, 100],
      ['row-1001', 'pending', 1, 100],
      ['row-1002', 'pending', 1, 100]
    ]);
    // three outcomes, one on each message
    const outcomes = calls.edits.filter((e) => /εκκρεμεί επιβεβαίωση/.test(e.text));
    expect(outcomes.map((e) => e.messageId).sort()).toEqual([9001, 9002, 9003]);
  });
});

/** Today's sentence and card, exactly: the row released, the message edited (if it can be). */
function expectToday(row, calls, { edited = true } = {}) {
  expect({ status: row.status, parseError: row.parseError }).toEqual({
    status: 'pending',
    parseError: TODAY_BILL_ROW
  });
  expect(calls.downloads).toEqual([]);
  expect(calls.parses).toBe(0);
  expect(calls.edits.map((e) => e.text)).toEqual(edited ? [TODAY_BILL] : []);
}

describe('R2: ONCE — everything else gets today’s sentence and card', () => {
  it('a row already read again (counter 1) is not read a third time', async () => {
    inboxDocs = [interrupted({ readAttempts: 1 })];
    const { calls, hooks } = makeWorld();
    expect(await atStartup(hooks)).toBe(1);
    expectToday(inboxDocs[0], calls);
    expect(inboxDocs[0].readAttempts).toBe(1);
    expect(events).not.toContain('write:counter');
  });

  it.each([
    ['2', 2],
    ['"1" as text', '1'],
    ['"0" as text', '0'],
    ['empty text', '']
  ])('a counter %s: today’s sentence (only a row never read again is read again)', async (_l, value) => {
    inboxDocs = [interrupted({ readAttempts: value })];
    const { calls, hooks } = makeWorld();
    expect(await atStartup(hooks)).toBe(1);
    expectToday(inboxDocs[0], calls);
  });

  it.each([
    ['absent', undefined],
    ['null', null],
    ['empty', '']
  ])('no file id (%s): today’s sentence', async (_l, value) => {
    const row = interrupted({ telegramFileId: value });
    if (value === undefined) delete row.telegramFileId;
    inboxDocs = [row];
    const { calls, hooks } = makeWorld();
    expect(await atStartup(hooks)).toBe(1);
    expectToday(inboxDocs[0], calls);
  });

  it.each([
    ['refuses the file (null)', () => null],
    [
      'answers an error',
      () => {
        throw new Error('400 Bad Request: invalid file_id');
      }
    ]
  ])('Telegram %s: the owner’s sentence, then today’s; the counter stays 1', async (_l, download) => {
    inboxDocs = [interrupted()];
    const { calls, hooks } = makeWorld({ download });
    expect(await atStartup(hooks)).toBe(1);
    await mod._awaitParseQueue();
    expect(inboxDocs[0]).toMatchObject({ status: 'pending', parseError: TODAY_BILL_ROW, readAttempts: 1 });
    expect(calls.downloads).toHaveLength(1);
    expect(calls.parses).toBe(0);
    expect(calls.edits.map((e) => e.text)).toEqual([REREAD_SENTENCE, TODAY_BILL]);
  });

  it('the bot switched off (or the organisation deleted) between the kill and the start: today’s', async () => {
    inboxDocs = [interrupted()];
    const { calls, hooks } = makeWorld({ realms: [] });
    expect(await atStartup(hooks)).toBe(1);
    // no token: no message can be edited, as today
    expectToday(inboxDocs[0], calls, { edited: false });
    expect(inboxDocs[0].readAttempts).toBeUndefined();
  });

  it('a row of another organisation than the bots that are on: today’s', async () => {
    inboxDocs = [interrupted({ realmId: 'realm-other' })];
    const { calls, hooks } = makeWorld();
    expect(await atStartup(hooks)).toBe(1);
    expectToday(inboxDocs[0], calls);
  });

  it('a row with no stored chat or message number cannot be rebuilt: today’s', async () => {
    const a = interrupted({ telegramMessageId: 1001 });
    delete a.ackChatId;
    const b = interrupted({ telegramMessageId: 1002 });
    delete b.telegramMessageId;
    inboxDocs = [a, b];
    const { calls, hooks } = makeWorld();
    expect(await atStartup(hooks)).toBe(2);
    expect(calls.downloads).toEqual([]);
    expect(inboxDocs.map((d) => d.parseError)).toEqual([TODAY_BILL_ROW, TODAY_BILL_ROW]);
  });

  it('the database refusing the counter’s write: NO reading again, today’s sentence', async () => {
    inboxDocs = [interrupted()];
    refuseWrite = (which) => which === 'counter';
    const { calls, hooks } = makeWorld();
    expect(await atStartup(hooks)).toBe(1);
    expect(events[0]).toBe('refused:counter');
    expectToday(inboxDocs[0], calls);
  });

  it('a row that finished between the find and the counter’s write is left as it is', async () => {
    inboxDocs = [interrupted()];
    afterFind = () => {
      inboxDocs[0].status = 'pending';
      inboxDocs[0].parsed = { totalAmount: 100 };
    };
    const { calls, hooks } = makeWorld();
    expect(await atStartup(hooks)).toBe(0);
    expect(calls.downloads).toEqual([]);
    expect(calls.edits).toEqual([]);
    expect(inboxDocs[0]).toMatchObject({ status: 'pending', parsed: { totalAmount: 100 } });
    expect(inboxDocs[0].parseError).toBeUndefined();
  });

  it('a row dismissed in the bell between the kill and the start is not touched', async () => {
    inboxDocs = [interrupted({ status: 'dismissed' })];
    const { calls, hooks } = makeWorld();
    expect(await atStartup(hooks)).toBe(0);
    expect({ downloads: calls.downloads, edits: calls.edits, status: inboxDocs[0].status }).toEqual({
      downloads: [],
      edits: [],
      status: 'dismissed'
    });
  });

  it('dismissed WHILE it is read again: the reading is thrown away, the dismiss wins', async () => {
    inboxDocs = [interrupted()];
    const { calls, hooks } = makeWorld({
      parse: () => {
        inboxDocs[0].status = 'dismissed';
        return READ_OK;
      }
    });
    await atStartup(hooks);
    await mod._awaitParseQueue();
    expect(inboxDocs[0].status).toBe('dismissed');
    expect(calls.edits.pop().text).toMatch(/ακυρώθηκε στο μεταξύ/);
  });
});

describe('R1/R4: only at start-up, only a bill', () => {
  it('the periodic sweep keeps today’s sentence for an interrupted bill', async () => {
    inboxDocs = [interrupted({ updatedDate: new Date(FIXED_NOW.getTime() - 20 * 60 * 1000) })];
    const { calls, hooks } = makeWorld();
    expect(await mod.sweepStalledProcessing(FIXED_NOW, undefined, hooks)).toBe(1);
    expectToday(inboxDocs[0], calls);
    expect(calls.realmLooks).toBe(0);
  });

  it.each([
    ['leaseImport', 'Εισαγάγετε το μισθωτήριο από τους Ενοικιαστές, με «Εισαγωγή μισθωτηρίου από TAXIS», ή στείλτε το ξανά.'],
    ['e9Import', 'Εισαγάγετε το Ε9 από τα Κτίρια, με «Εισαγωγή από Ε9», ή στείλτε το ξανά.'],
    ['notice', 'Καταχωρήστε τον λογαριασμό χειροκίνητα ή στείλτε τον ξανά.'],
    ['voiceCommand', 'Καταχωρήστε τον λογαριασμό χειροκίνητα ή στείλτε τον ξανά.'],
    ['', 'Καταχωρήστε τον λογαριασμό χειροκίνητα ή στείλτε τον ξανά.']
  ])('a row of kind «%s» keeps exactly today’s', async (kind, remedy) => {
    inboxDocs = [interrupted({ kind })];
    const { calls, hooks } = makeWorld();
    expect(await atStartup(hooks)).toBe(1);
    expect(calls.downloads).toEqual([]);
    expect(inboxDocs[0]).toMatchObject({
      status: 'pending',
      parseError: `Η ανάγνωση διακόπηκε (επανεκκίνηση υπηρεσίας). ${remedy}`
    });
    expect(inboxDocs[0].readAttempts).toBeUndefined();
    expect(calls.edits.map((e) => e.text)).toEqual([
      `Η ανάγνωση διακόπηκε (επανεκκίνηση υπηρεσίας). Θα το βρείτε στις ειδοποιήσεις. ${remedy}`
    ]);
  });

  it('a row of the time before kinds (no kind: a bill by the schema’s default) is read again', async () => {
    const row = interrupted();
    delete row.kind;
    inboxDocs = [row];
    const { calls, hooks } = makeWorld();
    await atStartup(hooks);
    await mod._awaitParseQueue();
    expect(calls.downloads).toHaveLength(1);
    expect(inboxDocs[0].status).toBe('pending');
    expect(inboxDocs[0].parseError).toBeUndefined();
  });

  it('a start-up with no interrupted row calls nothing for this', async () => {
    inboxDocs = [interrupted({ status: 'pending' })];
    const { calls, hooks } = makeWorld();
    expect(await atStartup(hooks)).toBe(0);
    expect({ realmLooks: calls.realmLooks, downloads: calls.downloads.length, edits: calls.edits.length, sends: calls.sends.length }).toEqual({
      realmLooks: 0,
      downloads: 0,
      edits: 0,
      sends: 0
    });
  });
});

describe('two sweeps on one row: a sweep releases a row only as it saw it', () => {
  const gate = () => {
    let open;
    const p = new Promise((r) => (open = r));
    return { p, open };
  };
  const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

  it('A: two start-up sweeps at once (two api processes): the row is read once, as a reading ends', async () => {
    inboxDocs = [interrupted({ telegramMessageId: 1301 })];
    const a = makeWorld();
    const b = makeWorld();
    jest.resetModules();
    const mod2 = await loadScanner();
    expect(mod2).not.toBe(mod);
    await Promise.all([atStartup(a.hooks), atStartup(b.hooks, mod2)]);
    await mod._awaitParseQueue();
    await mod2._awaitParseQueue();
    const chat = [...a.calls.edits, ...b.calls.edits].map((e) => e.text);
    expect(inboxDocs).toHaveLength(1);
    expect(inboxDocs[0]).toMatchObject({ status: 'pending', readAttempts: 1, parsed: { totalAmount: 100 } });
    expect(inboxDocs[0].parseError).toBeUndefined();
    expect(a.calls.downloads.length + b.calls.downloads.length).toBe(1);
    // one outcome, and nothing untrue: the loser of the counter says nothing at all
    expect(chat.filter((t) => /εκκρεμεί επιβεβαίωση/.test(t))).toHaveLength(1);
    expect(chat.filter((t) => /διακόπηκε \(επανεκκίνηση|ακυρώθηκε/.test(t))).toEqual([]);
  });

  it('B: a periodic sweep whose find came before the counter leaves the row being read again', async () => {
    const old = new Date(FIXED_NOW.getTime() - 20 * 60 * 1000);
    inboxDocs = [
      interrupted({ telegramMessageId: 1401, createdDate: old, updatedDate: old }),
      interrupted({ telegramMessageId: 1402, createdDate: old, updatedDate: old })
    ];
    const realmsGate = gate();
    const editGate = gate();
    const parseGate = gate();
    const s = makeWorld({
      parse: async () => {
        await parseGate.p;
        return READ_OK;
      }
    });
    const realFind = s.hooks.deps.findTelegramRealms;
    s.hooks.deps.findTelegramRealms = async () => {
      await realmsGate.p;
      return realFind();
    };
    // the start-up sweep has found both rows and waits before its first claim
    const startup = atStartup(s.hooks);
    await tick();
    // the minute's sweep finds both too (neither is owned or claimed yet), releases the first
    // and stops in that row's message
    const p = makeWorld();
    const periodicEdit = p.hooks.editReply;
    let first = true;
    p.hooks.editReply = async (...args) => {
      if (first) {
        first = false;
        await editGate.p;
      }
      return periodicEdit(...args);
    };
    const periodic = mod.sweepStalledProcessing(new Date(FIXED_NOW.getTime() + 60 * 1000), undefined, p.hooks);
    await tick();
    realmsGate.open(); // the start-up sweep goes on: the first row is gone, the second it claims
    await startup;
    await tick();
    editGate.open(); // the minute's sweep goes on to the second row, which it saw unclaimed
    await periodic;
    parseGate.open();
    await mod._awaitParseQueue();
    const [r1, r2] = inboxDocs;
    // the first: released by the minute's sweep before any claim, today's card
    expect({ status: r1.status, parseError: r1.parseError }).toEqual({ status: 'pending', parseError: TODAY_BILL_ROW });
    // the second: read again, as a reading ends
    expect(r2).toMatchObject({ status: 'pending', readAttempts: 1, parsed: { totalAmount: 100 } });
    expect(r2.parseError).toBeUndefined();
    expect(s.calls.edits.filter((e) => e.messageId === 9402).map((e) => e.text)).toEqual([
      REREAD_SENTENCE,
      expect.stringMatching(/εκκρεμεί επιβεβαίωση/)
    ]);
    expect(p.calls.edits.map((e) => [e.messageId, e.text])).toEqual([[9401, TODAY_BILL]]);
  });
});

describe('a kill and a slow Telegram in the middle of the second reading', () => {
  it('a download longer than the next sweep: the periodic sweep leaves the row to its reader', async () => {
    inboxDocs = [interrupted()];
    let release;
    const gate = new Promise((r) => (release = r));
    const { calls, hooks } = makeWorld({
      download: async () => {
        await gate;
        return { buffer: Buffer.from('x'), fileName: 'f' };
      }
    });
    const sweeping = atStartup(hooks);
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.downloads).toHaveLength(1); // the download is running
    // the next sweeps (every minute), long after the counter's write: nothing released
    const later = new Date(Date.now() + 60 * 60 * 1000);
    expect(await mod.sweepStalledProcessing(later, undefined, hooks)).toBe(0);
    release();
    await sweeping;
    await mod._awaitParseQueue();
    expect(inboxDocs[0]).toMatchObject({ status: 'pending', readAttempts: 1 });
    expect(inboxDocs[0].parseError).toBeUndefined();
    expect(calls.downloads).toHaveLength(1);
  });

  it.each([
    ['between the counter’s write and the download', 'download', 1101],
    ['during the second reading', 'parse', 1201]
  ])('killed %s: at the next start today’s sentence, the counter 1, no third reading', async (_l, where, n) => {
    // its own row: the dead first process keeps owning it, as a dead process would
    inboxDocs = [interrupted({ telegramMessageId: n })];
    // the first process: its download or its reading never returns (the process died there)
    const dead = new Promise(() => {});
    const first = makeWorld(where === 'download' ? { download: () => dead } : { parse: () => dead });
    void atStartup(first.hooks);
    await new Promise((r) => setTimeout(r, 30));
    expect(inboxDocs[0]).toMatchObject({ status: 'processing', readAttempts: 1 });
    // the next process: a fresh module (its queue and the rows it owns are gone with the old one)
    jest.resetModules();
    const next = await loadScanner();
    expect(next).not.toBe(mod);
    const second = makeWorld();
    // its start is later than the counter's write (which stamped the row with the clock)
    expect(await next.sweepStalledProcessing(new Date(Date.now() + 1000), 0, second.hooks)).toBe(1);
    expect(inboxDocs).toHaveLength(1);
    expectToday(inboxDocs[0], second.calls);
    expect(inboxDocs[0].readAttempts).toBe(1);
    // and across both processes: one download (the first's), never a third reading
    expect(first.calls.downloads.length + second.calls.downloads.length).toBe(1);
  });
});

describe('the counter is a declared path of the real schema', () => {
  it('mongoose keeps readAttempts (an undeclared path is dropped without a word)', async () => {
    // the built library, not the stand-in above: a deep path the mock does not replace
    const { default: InboxItem } = await import(
      '@microrealestate/common/dist/collections/inboxItem.js'
    );
    expect(InboxItem.schema.path('readAttempts')?.instance).toBe('Number');
    const row = new InboxItem({ realmId: 'r', source: 'telegram', readAttempts: 1 });
    expect(row.toObject().readAttempts).toBe(1);
  });
});

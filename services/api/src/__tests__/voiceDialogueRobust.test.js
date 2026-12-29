/* eslint-env node, jest */
/**
 * The payment dialogue keeps what it has and understands what is said — proven through the
 * REAL scanner → router → dialogue, the way the dialogue census probed it (fake Telegram
 * updates, in-memory Telegram, people and sample store, a controllable clock).
 *
 *   A1 a failed save of the finished dialogue, then Telegram's retry
 *   A2 the offset after every update; a re-delivered message is swallowed
 *   A3 a voice note that cannot be downloaded or recognised, as the first message
 *   A4 a retried voice turn adds ONE decode
 *   A5 the time limit on the messages' own times; the sweep after the scan, never mid-turn
 *   B1-B7 what is understood (year rule at the edges, spoken turns, forms, ties, new command)
 *   B8 the container's refusal of two speech spans (source pin; the self-test runs it)
 *   B9 no money manager is reachable: every one is replaced by a module that throws
 *
 * THE DIALOGUE RECORDS NO MONEY. Every money manager below is a module whose every export
 * throws and is recorded; afterEach asserts none was called, in every test of this file.
 *
 * Names are invented.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { jest } from '@jest/globals';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const MONEY_MANAGERS = [
  'rentmanager',
  'billmanager',
  'ownermanager',
  'buildingmanager',
  'inboxmanager',
  'accountingmanager'
];
const moneyCalls = [];
// (EXEC-1b-B1b) the scanner hands the dialogue the look at the ledger and the execution engine:
// stand-ins that record their calls (every other money export still throws). In a rehearsal the
// dialogue makes no look, no claim and no run.
const ENGINE_DOORS = { rentmanager: ['previewBotRentPayment'] };
const engineCalls = [];
// The real voice wiring of the scanner runs against these (B9).
const db = { tenants: [], items: [], commitThenThrow: 0 };
const posts = [];

/** Every runtime export a manager's source declares — the mock must provide them all. */
function exportNames(src) {
  const names = new Set();
  for (const m of src.matchAll(/^export\s+(?:async\s+)?function\s*\*?\s*(\w+)/gm)) names.add(m[1]);
  for (const m of src.matchAll(/^export\s+(?:const|let|var|class)\s+(\w+)/gm)) names.add(m[1]);
  for (const m of src.matchAll(/^export\s*\{([^}]*)\}/gm)) {
    for (const part of m[1].split(',')) {
      const n = part.trim().split(/\s+as\s+/).pop();
      if (n) names.add(n);
    }
  }
  return names;
}

// The unique keys of the schema, as mongo has them: {realmId, telegramMessageId} (numbers
// only) and {realmId, voiceCommand.dialogueId} (strings only).
function duplicateKey(doc, except) {
  return db.items.some(
    (d) =>
      d !== except &&
      d.realmId === doc.realmId &&
      ((typeof doc.telegramMessageId === 'number' && d.telegramMessageId === doc.telegramMessageId) ||
        (typeof doc.voiceCommand?.dialogueId === 'string' && d.voiceCommand?.dialogueId === doc.voiceCommand.dialogueId))
  );
}

// a write that commits and still answers with an error (Z3)
function lostAnswer() {
  if (db.commitThenThrow > 0) {
    db.commitThenThrow--;
    throw new Error('the answer was lost after the write');
  }
}

function itemMatches(doc, q) {
  return Object.entries(q).every(([k, v]) => {
    if (k === '$or') return v.some((alt) => itemMatches(doc, alt));
    const got = k.split('.').reduce((o, p) => (o == null ? o : o[p]), doc);
    return Array.isArray(got) ? got.includes(v) : got === v;
  });
}

let scanTelegramInbox;
let runInboxPollOnce;
let _clearRetries;
let handleVoiceCommand;
let VS;

beforeAll(async () => {
  for (const m of MONEY_MANAGERS) {
    const names = exportNames(fs.readFileSync(path.join(HERE, `../managers/${m}.ts`), 'utf8'));
    await jest.unstable_mockModule(`../managers/${m}.js`, () => {
      const mod = {};
      for (const n of names) {
        if ((ENGINE_DOORS[m] || []).includes(n)) {
          mod[n] = async () => {
            engineCalls.push(`${m}.${n}`);
            return { refused: { code: 'ledger', text: 'stand-in' } };
          };
          continue;
        }
        mod[n] = () => {
          moneyCalls.push(`${m}.${n}`);
          throw new Error(`the dialogue reached a money manager: ${m}.${n}`);
        };
      }
      return mod;
    });
  }
  await jest.unstable_mockModule('../managers/botexecution.js', () => ({
    claim: async () => (engineCalls.push('botexecution.claim'), { state: 'gone' }),
    run: async () => (engineCalls.push('botexecution.run'), { state: 'lost' }),
    resume: async () => (engineCalls.push('botexecution.resume'), { taken: 0, settled: 0, retry: 0, lost: 0, found: 0 }),
    tell: async () => (engineCalls.push('botexecution.tell'), { told: 0, failed: 0, undeliverable: 0, noticed: 0 })
  }));
  await jest.unstable_mockModule('axios', () => {
    const fail = async () => {
      throw new Error('no network in this suite');
    };
    const ax = {
      // Telegram's file API for a voice note of the real wiring (B9); nothing else answers.
      get: async (url) => {
        if (/\/getFile$/.test(url)) return { data: { result: { file_path: 'voice/n.oga', file_size: 10 } } };
        if (/\/file\/bot/.test(url)) return { data: Buffer.from('ogg') };
        return fail();
      },
      post: async (url, body) => {
        posts.push({ url, body });
        return { data: { result: { message_id: 7000 + posts.length } } };
      }
    };
    return { default: ax, ...ax };
  });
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
          exists: async (q) => (db.items.some((d) => itemMatches(d, q)) ? { _id: 'x' } : null),
          create: async (doc) => {
            if (duplicateKey(doc)) throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
            db.items.push(doc);
            lostAnswer();
            return { ...doc, _id: `item-${db.items.length}` };
          },
          // the pending command's record (BUTTONS): read, and written in place
          find: (q) => {
            const found = () => db.items.filter((d) => itemMatches(d, q));
            return { limit: () => ({ lean: async () => found() }), lean: async () => found() };
          },
          findOne: (q) => {
            const first = async () => db.items.find((d) => itemMatches(d, q)) ?? null;
            return { lean: first, sort: () => ({ lean: first }) };
          },
          updateOne: async (q, update, opts = {}) => {
            if (opts.upsert) throw new Error('an upsert is not modelled here');
            const at = db.items.findIndex((d) => itemMatches(d, q));
            if (at < 0) return { matchedCount: 0 };
            const next = structuredClone(db.items[at]);
            for (const [k, v] of Object.entries(update.$set || {})) {
              const keys = k.split('.');
              let o = next;
              for (const key of keys.slice(0, -1)) o = o[key] ??= {};
              o[keys.at(-1)] = v;
            }
            if (duplicateKey(next, db.items[at])) throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
            // the new row in before the old one out: a throw in between writes nothing
            db.items.push(next);
            db.items.splice(at, 1);
            lostAnswer();
            return { matchedCount: 1 };
          }
        },
        Tenant: {
          find: (q) => ({
            select: () => ({
              lean: async () => db.tenants.filter((t) => t.realmId === q.realmId)
            })
          })
        },
        Realm: { find: () => ({ lean: async () => [] }), findOne: () => ({ lean: async () => null }) },
        Building: { find: () => ({ lean: async () => [] }), findOne: () => ({ lean: async () => null }) },
        TelegramOffset: {},
        Property: { find: () => ({ lean: async () => [] }) },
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
        computeChargeTerm: () => 2026120100
      }
    };
  });
  ({ scanTelegramInbox, runInboxPollOnce, _clearRetries } = await import(
    '../jobs/telegramInboxScanner.js'
  ));
  ({ handleVoiceCommand } = await import('../jobs/voicecommandhandler.js'));
  VS = await import('../managers/voicesession.js');
});

beforeEach(() => {
  VS._clearAll();
  _clearRetries();
  moneyCalls.length = 0;
  engineCalls.length = 0;
  posts.length = 0;
  db.tenants = [];
  db.items = [];
  db.commitThenThrow = 0;
});

afterEach(() => {
  expect(moneyCalls).toEqual([]);
  // (EXEC-1b-B1b) no look at the ledger and no engine in a rehearsal (no command was ever in
  // EXECUTE mode: the poller's pass does not load the engine either)
  expect(engineCalls).toEqual([]);
});

// 22/12/2026 12:00 Athens.
const T0 = Date.parse('2026-12-22T10:00:00.000Z');
const MIN = 60 * 1000;
const REALM = { realmId: 'org-t', realmName: 'ΔΟΚΙΜΗ', botToken: 'tok', adminChatId: '777' };
const PEOPLE = [
  { id: 'p1', name: 'ΚΑΠΠΑ ΓΕΩΡΓΙΟΣ' },
  { id: 'p2', name: 'ΚΑΠΠΑ ΜΑΡΙΑ' },
  { id: 'p3', name: 'ΛΑΜΔΑ ΙΟΥΛΙΑ' },
  { id: 'p4', name: 'ΔΟΚΙΜΗ ΣΙΓΜΑ' },
  { id: 'p5', name: 'ΖΗΤΑ ΜΑΡΤΙΝΟΣ' },
  { id: 'p6', name: 'ΘΗΤΑ ΩΜΕΓΑΣ' }
];

const NB = '\u00a0';
const RENT = 'καταβολή ενοικίου';
const D1 = (name, amount, month, act = RENT) =>
  `Επιβεβαιώστε: ${act} — ${name}, ${amount}${NB}€, ${month}. Πατήστε «Ναι» ή «Όχι», ή απαντήστε γραπτά ή φωνητικά. ` +
  'Δοκιμαστική λειτουργία: δεν θα καταχωρηθεί τίποτα αυτόματα.';
const D2 = 'Ποιον αφορά; Πείτε ή γράψτε το όνομα.';
const D3 =
  'Ποιο είναι το ποσό; Πείτε σκέτο το ποσό (π.χ. «τριακόσια πενήντα») ή γράψτε το με ψηφία (π.χ. 350 ή 80,50).';
const D4 = 'Για ποιον μήνα;';
const D5 =
  'Καταγράφηκε ως δείγμα επικύρωσης. (Δοκιμαστική λειτουργία — καμία καταβολή δεν καταχωρήθηκε στην εφαρμογή.)';
const D8 =
  'Δεν αναγνώρισα εντολή καταβολής. Υποστηρίζω: καταβολή ενοικίου, πληρωμή κοινοχρήστων, καταβολή ιδιοκτήτη.';
const D9 = 'Δεν μπόρεσα να κατεβάσω το ηχητικό. Δοκιμάστε ξανά ή γράψτε το.';
const D10 =
  'Η φωνητική αναγνώριση δεν είναι διαθέσιμη αυτή τη στιγμή. Γράψτε την εντολή ή δοκιμάστε αργότερα.';
const B1 =
  'Έλαβα το μήνυμα, αλλά δεν αναγνώρισα εντολή. Για καταβολή ενοικίου γράψτε ή πείτε π.χ. «ενοίκιο Βήτας 350 Αύγουστος». ' +
  'Για λογαριασμό, στείλτε τον ως ΑΡΧΕΙΟ ή φωτογραφία.';
const dlg = (t) => ['dialogue', t];

/** What the recogniser answers, by mode. */
const heard = (mode, transcript, value = null, accept = true) => ({
  ok: true,
  mode,
  transcript,
  value,
  p: accept ? 0.97 : 0.4,
  lr: accept ? -10 : -300,
  accept,
  reason: accept ? (mode === 'command' ? 'transcript' : 'rank') : 'low_lr',
  nFrames: 120,
  ms: 300
});

/** One organisation's Telegram chat, the bills lane and the sample store, in memory. */
function chat({ people = PEOPLE } = {}) {
  const st = {
    clock: T0,
    pageSize: 100,
    replies: [],
    samples: [],
    abandoned: [],
    updates: [],
    offset: 0,
    setOffsetCalls: [],
    nextId: 101,
    recognize: () => null,
    recogModes: [],
    failDownload: false,
    failSave: 0,
    failSend: false,
    failPeople: 0,
    failSetOffset: false,
    loseOffset: false,
    blockPeople: null,
    peopleWaiting: false,
    items: [],
    edits: []
  };
  const snap = (s, terminal) => ({
    outcome: s.outcome,
    terminal,
    intent: s.slots.intent,
    person: s.slots.person?.name,
    amount: s.slots.amount?.value,
    month: s.slots.month,
    year: s.slots.year,
    messageIds: [...(s.messageIds || [])],
    decodes: s.decodes.map((d) => d.mode)
  });
  const voiceDeps = {
    now: () => new Date(st.clock),
    newId: () => `s-${st.nextId}`,
    downloadFileById: async () => (st.failDownload ? null : Buffer.from('ogg')),
    recognize: async (_a, mode) => {
      st.recogModes.push(mode);
      return st.recognize(mode);
    },
    peopleForRealm: async () => {
      if (st.failPeople > 0) {
        st.failPeople--;
        throw new Error('mongo blip');
      }
      if (st.blockPeople) {
        st.peopleWaiting = true;
        await st.blockPeople;
      }
      return people;
    },
    sendReply: async (_t, _c, text) => {
      st.replies.push(['dialogue', text]);
      // Telegram refused the message: the real _sendReply answers null
      // Telegram numbers the bot's message after every message it had received; the fixtures'
      // own numbers are fixed, so the fake's number sits between them (BUTTONS R1)
      return st.failSend ? null : st.nextId - 0.5;
    },
    saveSample: async (s, terminal) => {
      if (st.failSave > 0) {
        st.failSave--;
        throw new Error('mongo down');
      }
      st.samples.push(snap(s, terminal));
    },
    sampleExists: async (_r, id) =>
      st.samples.some((x) => x.terminal === id || x.messageIds.includes(id))
  };
  const deps = {
    now: () => new Date(st.clock),
    findTelegramRealms: async () => [REALM],
    getOffset: async () => st.offset,
    setOffset: async (_r, id) => {
      st.setOffsetCalls.push(id);
      if (st.failSetOffset) throw new Error('offset write failed');
      if (!st.loseOffset) st.offset = id;
    },
    // a page holds at most pageSize updates, as Telegram's does (100)
    getUpdates: async (_t, from) => st.updates.filter((u) => u.update_id >= from).slice(0, st.pageSize),
    sendReply: async (_t, _c, text) => {
      st.replies.push(['bills', text]);
      return 8000 + st.replies.length;
    },
    editReply: async (_t, _c, messageId, text) => {
      st.edits.push({ messageId, text });
    },
    hasInboxItem: async () => false,
    createInboxItem: async (doc) => {
      st.items.push(doc);
      return `item-${st.items.length}`;
    },
    updateInboxItem: async () => true,
    downloadFile: async () => ({ buffer: Buffer.from('jpg'), fileName: 'photo.jpg' }),
    parseBill: async () => ({
      success: true,
      bill: { provider: 'deh', billingId: '999000001', billingIdNormalized: '999000001', totalAmount: 120 }
    }),
    findMatch: async () => null,
    tryRecapture: async () => false,
    archiveSource: async () => null,
    extractPdfText: async () => '',
    handleVoiceCommand: (realm, msg) => handleVoiceCommand(realm, msg, voiceDeps),
    saveVoiceSample: async (s) => {
      st.abandoned.push(snap(s));
    }
  };
  const push = (fields, at = st.clock) => {
    const id = st.nextId++;
    st.updates.push({
      update_id: id,
      message: { message_id: id, date: Math.floor(at / 1000), chat: { id: 777 }, from: { id: 1 }, ...fields }
    });
    return id;
  };
  const tick = async () => {
    const before = st.replies.length;
    const r = await scanTelegramInbox(deps);
    return { r, replies: st.replies.slice(before) };
  };
  return {
    st,
    deps,
    voiceDeps,
    text: (t, at) => push({ text: t }, at),
    voice: (at) => push({ voice: { file_id: `v-${st.nextId}` } }, at),
    photo: () => push({ photo: [{ file_id: `ph-${st.nextId}`, file_size: 10 }] }),
    tick,
    async say(t, at) {
      push({ text: t }, at);
      const { r, replies } = await tick();
      expect(r.errors).toBe(0);
      return replies;
    },
    async speak(at) {
      push({ voice: { file_id: `v-${st.nextId}` } }, at);
      const { r, replies } = await tick();
      expect(r.errors).toBe(0);
      return replies;
    }
  };
}

const slots = (s) => s.map(({ outcome, person, amount, month, year }) => ({ outcome, person, amount, month, year }));

// ── A. nothing is lost or doubled ───────────────────────────────────────────

describe('A1 (V1): the save of the finished dialogue fails, Telegram delivers «ναι» again', () => {
  it('typed: the retry is still at the confirmation and stores ONE validated sample', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    c.st.failSave = 1;
    c.text('ναι');
    const first = await c.tick();
    expect(first.r.errors).toBe(1); // the scanner holds the offset and retries
    expect(first.replies).toEqual([]);
    const retry = await c.tick();
    expect(retry.r.errors).toBe(0);
    expect(retry.replies).toEqual([dlg(D5)]);
    expect(slots(c.st.samples)).toEqual([
      { outcome: 'validated', person: 'ΘΗΤΑ ΩΜΕΓΑΣ', amount: 300, month: 8, year: 2026 }
    ]);
  });

  it('spoken: the retry decodes «ναι» as a yes again, ONE validated sample, one decode', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    c.st.recognize = (mode) => (mode === 'yesno' ? heard('yesno', 'ΝΑΙ', 'yes') : heard(mode, 'ΝΑΙ'));
    c.st.failSave = 1;
    c.voice();
    expect((await c.tick()).r.errors).toBe(1);
    const retry = await c.tick();
    expect(retry.replies).toEqual([dlg(D5)]);
    expect(c.st.recogModes).toEqual(['yesno', 'yesno']);
    expect(c.st.samples.map((s) => [s.outcome, s.decodes])).toEqual([['validated', ['yesno']]]);
  });
});

describe('A2 (V11): the offset after every update; a re-delivered message is swallowed', () => {
  it('stores the offset after EVERY handled update, in order', async () => {
    const c = chat();
    c.text('γεια σου');
    c.text('καλησπέρα');
    c.text('τι κάνεις');
    await c.tick();
    expect(c.st.setOffsetCalls).toEqual([101, 102, 103]);
  });

  it('a failed offset write stops the batch: the next tick repeats only the one update in flight', async () => {
    const c = chat();
    c.text('ενοίκιο Θήτα 300 Αύγουστος');
    c.text('ναι');
    c.st.failSetOffset = true;
    const t1 = await c.tick();
    expect(t1.r.errors).toBe(1);
    expect(t1.replies).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Αύγουστος 2026'))]);
    c.st.failSetOffset = false;
    const t2 = await c.tick(); // Telegram re-delivers both
    // the «ναι» was written before the confirmation (BUTTONS R1): shown again, nothing taken
    expect(t2.replies).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Αύγουστος 2026'))]);
    expect(c.st.samples).toEqual([]);
  });

  it('the census probe: both handled, the offset lost, the whole batch re-delivered → nothing again', async () => {
    const c = chat();
    c.text('ενοίκιο Θήτα 300 Αύγουστος');
    c.text('ναι');
    c.st.loseOffset = true;
    const t1 = await c.tick();
    expect(t1.replies.map((r) => r[1])).toEqual([
      D1('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Αύγουστος 2026'),
      D1('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Αύγουστος 2026') // the «ναι» came before it (BUTTONS R1)
    ]);
    c.st.loseOffset = false;
    const t2 = await c.tick();
    expect(t2.replies).toEqual([]); // no ghost confirmation, no second «Καταγράφηκε»
    expect(c.st.samples).toHaveLength(0);
  });

  it('a validated «ναι» of a later batch, its batch delivered again with the offset lost → one row, no second «Καταγράφηκε»', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος'); // fetch 1
    c.st.loseOffset = true;
    const yes = c.text('ναι'); // fetch 2, written after the confirmation
    expect((await c.tick()).replies).toEqual([dlg(D5)]);
    c.st.loseOffset = false;
    c.st.offset = yes - 1;
    const again = await c.tick(); // fetch 2 delivered again
    expect(again.replies).toEqual([]);
    expect(c.st.samples.map((s) => s.outcome)).toEqual(['validated']);
    expect(c.st.offset).toBe(yes);
  });

  it('a re-delivered MIDDLE answer of an open dialogue is swallowed, not answered again', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300');
    c.st.loseOffset = true;
    c.text('Αύγουστος');
    expect((await c.tick()).replies).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Αύγουστος 2026'))]);
    c.st.loseOffset = false;
    expect((await c.tick()).replies).toEqual([]); // «Αύγουστος» again: no second prompt
    expect(await c.say('ναι')).toEqual([dlg(D5)]);
    expect(c.st.samples.map((s) => s.messageIds)).toEqual([[101, 102, 103]]);
  });

  it('a message no dialogue consumed is answered as today when it comes again', async () => {
    const c = chat();
    c.st.loseOffset = true;
    c.text('γεια σου');
    expect((await c.tick()).replies).toEqual([['bills', B1]]);
    expect((await c.tick()).replies).toEqual([['bills', B1]]);
  });
});

describe('A3 (V12): a voice note that fails as the FIRST message leaves no dialogue', () => {
  it('download failure: no empty dialogue; the next «γεια» goes to the bills lane, no sample', async () => {
    const c = chat();
    c.st.failDownload = true;
    expect(await c.speak()).toEqual([dlg(D9)]);
    expect(VS.activeSession(REALM.realmId, T0)).toBeNull();
    expect(await c.say('γεια')).toEqual([['bills', B1]]);
    expect(c.st.samples).toEqual([]);
  });

  it('recogniser down: same', async () => {
    const c = chat();
    c.st.recognize = () => null;
    expect(await c.speak()).toEqual([dlg(D10)]);
    expect(VS.activeSession(REALM.realmId, T0)).toBeNull();
    expect(await c.say('γεια')).toEqual([['bills', B1]]);
    expect(c.st.samples).toEqual([]);
  });

  it('a failure INSIDE an open dialogue keeps the dialogue as it was', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα Αύγουστος');
    c.st.recognize = () => null;
    expect(await c.speak()).toEqual([dlg(D10)]);
    expect(await c.say('300')).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Αύγουστος 2026'))]);
  });
});

describe('A4 (V14): a retried voice turn adds ONE decode', () => {
  it('voice amount, the people lookup fails once, the retry → one «amount» decode in the sample', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα Αύγουστος'); // asks the amount
    c.st.recognize = (mode) => heard(mode, 'ΤΡΙΑΚΟΣΙΑ', 300);
    c.st.failPeople = 1;
    c.voice();
    expect((await c.tick()).r.errors).toBe(1);
    expect((await c.tick()).replies).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Αύγουστος 2026'))]);
    await c.say('ναι');
    expect(c.st.samples.map((s) => s.decodes)).toEqual([['amount']]);
  });
});

describe('A5 (V19): the time limit is measured on the messages, the sweep never splits a turn', () => {
  it('an answer written at 9:40 and processed at 10:05 is still an answer', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    c.st.clock = T0 + 10 * MIN + 5000;
    expect(await c.say('ναι', T0 + 9 * MIN + 40000)).toEqual([dlg(D5)]);
    expect(c.st.samples.map((s) => s.outcome)).toEqual(['validated']);
  });

  it('a message written after the limit finds no dialogue (a dead dialogue is discarded)', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα Αύγουστος'); // asks the amount
    c.st.clock = T0 + 11 * MIN;
    expect(await c.say('300', T0 + 11 * MIN)).toEqual([['bills', B1]]);
  });

  it('runInboxPollOnce sweeps an expired dialogue AFTER the scan, as abandoned', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300');
    c.st.clock = T0 + 13 * MIN;
    await runInboxPollOnce(c.deps);
    expect(slots(c.st.abandoned)).toEqual([
      { outcome: 'abandoned', person: 'ΘΗΤΑ ΩΜΕΓΑΣ', amount: 300, month: undefined, year: undefined }
    ]);
    expect(VS.activeSession(REALM.realmId, T0)).toBeNull();
  });

  it('an answer written in time and delivered at the tick after the limit is handled before the sweep', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    c.text('ναι', T0 + 9 * MIN + 50000);
    c.st.clock = T0 + 10 * MIN + 30000;
    await runInboxPollOnce(c.deps);
    expect(c.st.replies.at(-1)).toEqual(dlg(D5));
    expect(c.st.samples.map((s) => s.outcome)).toEqual(['validated']);
    expect(c.st.abandoned).toEqual([]);
  });

  it('a tick whose scan had errors does not sweep', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300');
    c.st.clock = T0 + 13 * MIN;
    c.deps.getUpdates = async () => {
      throw new Error('network');
    };
    await runInboxPollOnce(c.deps);
    expect(c.st.abandoned).toEqual([]);
  });

  it('a tick that fires in the middle of a turn neither polls nor sweeps', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    let release;
    c.st.blockPeople = new Promise((r) => {
      release = r;
    });
    c.text('ναι');
    const first = runInboxPollOnce(c.deps);
    while (!c.st.peopleWaiting) await new Promise((r) => setImmediate(r));
    c.st.clock = T0 + 30 * MIN; // the dialogue would be long expired for a sweep
    expect(await runInboxPollOnce(c.deps)).toBeNull();
    expect(c.st.abandoned).toEqual([]);
    release();
    await first;
    expect(c.st.samples.map((s) => s.outcome)).toEqual(['validated']);
    expect(c.st.abandoned).toEqual([]);
  });
});

// ── B. what is understood ───────────────────────────────────────────────────

const VS_MONTH_LIST = [
  '',
  'Ιανουάριος',
  'Φεβρουάριος',
  'Μάρτιος',
  'Απρίλιος',
  'Μάιος',
  'Ιούνιος',
  'Ιούλιος',
  'Αύγουστος',
  'Σεπτέμβριος',
  'Οκτώβριος',
  'Νοέμβριος',
  'Δεκέμβριος'
];

describe('B2 (N3, V6, amendment 1): the year of a month said without one', () => {
  // RULE: the organisation's current month or one of the TWO after it → that coming
  // occurrence; any other month → its most recent PAST occurrence; a said year wins.
  // [what, said, organisation clock (a FIXED UTC instant), month, year]
  const DEC = T0; // 22/12/2026 12:00 Athens
  const JAN = Date.parse('2027-01-15T10:00:00.000Z'); // 15/01/2027 12:00 Athens
  const NOV = Date.parse('2026-11-15T10:00:00.000Z'); // 15/11/2026 12:00 Athens
  // 01/01/2027 00:30 in Athens = 31/12/2026 22:30 UTC: the server's month is still December.
  const NEW_YEAR = Date.parse('2026-12-31T22:30:00.000Z');
  const FROM_DEC = [2027, 2027, 2026, 2026, 2026, 2026, 2026, 2026, 2026, 2026, 2026, 2026];
  const FROM_JAN = [2027, 2027, 2027, 2026, 2026, 2026, 2026, 2026, 2026, 2026, 2026, 2026];
  const FROM_NOV = [2027, 2026, 2026, 2026, 2026, 2026, 2026, 2026, 2026, 2026, 2026, 2026];
  const every = (clock, name, years) =>
    years.map((y, i) => [`${name}: «${VS_MONTH_LIST[i + 1]}»`, VS_MONTH_LIST[i + 1], clock, i + 1, y]);
  const CASES = [
    ...every(DEC, 'December 2026', FROM_DEC),
    ...every(JAN, 'January 2027', FROM_JAN),
    ...every(NOV, 'November 2026 (two ahead across the year turn)', FROM_NOV),
    ['01/01 00:30 Athens: «Δεκέμβριος» is the month just past', 'Δεκέμβριος', NEW_YEAR, 12, 2026],
    // the organisation's month is January: March is two ahead (on the server's UTC December
    // it would be three ahead, a past March)
    ['01/01 00:30 Athens: «Μάρτιος» is two ahead on the organisation clock', 'Μάρτιος', NEW_YEAR, 3, 2027],
    ['01/01 00:30 Athens: «Απρίλιος» is three ahead, so the past one', 'Απρίλιος', NEW_YEAR, 4, 2026],
    ['a said year wins: «Αύγουστος 2025»', 'Αύγουστος 2025', DEC, 8, 2025],
    ['a said year wins: «2026 Αύγουστος»', '2026 Αύγουστος', DEC, 8, 2026],
    ['a said year wins: «Μάιος 2027»', 'Μάιος 2027', DEC, 5, 2027],
    ['a said year wins: «Αυγούστου του 2027»', 'Αυγούστου του 2027', DEC, 8, 2027],
    ['a said year wins: «2025 για τον Ιανουάριο»', '2025 για τον Ιανουάριο', DEC, 1, 2025]
  ];
  it.each(CASES)('%s', async (_what, said, at, month, year) => {
    const c = chat();
    c.st.clock = at;
    await c.say('ενοίκιο Θήτα 300', at); // asks the month
    const label = VS_MONTH[month];
    expect(await c.say(said, at)).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', `${label} ${year}`))]);
  });

  it('a year beside the month is never the amount; with a typed amount both hold', async () => {
    const c = chat();
    expect(await c.say('ενοίκιο Θήτα 300 Αύγουστος 2025')).toEqual([
      dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Αύγουστος 2025'))
    ]);
    await c.say('ναι');
    expect(slots(c.st.samples)).toEqual([
      { outcome: 'validated', person: 'ΘΗΤΑ ΩΜΕΓΑΣ', amount: 300, month: 8, year: 2025 }
    ]);
  });

  it('«300 2026» with no month: 300 is the amount, 2026 is not, the month is asked', async () => {
    const c = chat();
    expect(await c.say('ενοίκιο Θήτα 300 2026')).toEqual([dlg(D4)]);
    expect(await c.say('Αύγουστος')).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Αύγουστος 2026'))]);
  });

  it('a corrected month gets its own year', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    await c.say('όχι');
    expect(await c.say('Μάιος')).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Μάιος 2026'))]);
  });
});

const VS_MONTH = [
  '',
  'Ιανουάριος',
  'Φεβρουάριος',
  'Μάρτιος',
  'Απρίλιος',
  'Μάιος',
  'Ιούνιος',
  'Ιούλιος',
  'Αύγουστος',
  'Σεπτέμβριος',
  'Οκτώβριος',
  'Νοέμβριος',
  'Δεκέμβριος'
];

describe('B1 (V4): whole words, and one word changes one thing', () => {
  it('in a correction «Μάρτιος» changes the month and keeps ΘΗΤΑ, although ΖΗΤΑ ΜΑΡΤΙΝΟΣ is one letter away', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    await c.say('όχι');
    expect(await c.say('Μάρτιος')).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Μάρτιος 2026'))]);
  });

  it('a month inside a longer word is no month: the month is asked', async () => {
    const c = chat();
    expect(await c.say('ενοίκιο Θήτα 300 με μαρτυρία')).toEqual([dlg(D4)]);
  });

  it('the surname «Μαρτίνος» is the person, not March', async () => {
    const c = chat();
    expect(await c.say('ενοίκιο Μαρτίνος 300')).toEqual([dlg(D4)]);
  });
});

describe('B4 (V8): a new command while a piece is missing starts a new dialogue', () => {
  it('the same intent with ANOTHER person: new dialogue, the old one abandoned', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300');
    expect(await c.say('ενοίκιο Ζήτα 40 Μάιος')).toEqual([
      dlg(D1('ΖΗΤΑ ΜΑΡΤΙΝΟΣ', '40,00', 'Μάιος 2026'))
    ]);
    await c.say('ναι');
    expect(slots(c.st.samples)).toEqual([
      { outcome: 'abandoned', person: 'ΘΗΤΑ ΩΜΕΓΑΣ', amount: 300, month: undefined, year: undefined },
      { outcome: 'validated', person: 'ΖΗΤΑ ΜΑΡΤΙΝΟΣ', amount: 40, month: 5, year: 2026 }
    ]);
  });

  it('the same command repeated with the missing piece fills it (not a new dialogue)', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300');
    expect(await c.say('ενοίκιο Θήτα Αύγουστος')).toEqual([
      dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Αύγουστος 2026'))
    ]);
    expect(c.st.samples).toEqual([]);
  });
});

describe('B5 (V18): the everyday forms, and what is not a command', () => {
  it.each([
    ['«/ενοίκιο …»', '/ενοίκιο Θήτα 300 Μάιος'],
    ['«ο Χ πλήρωσε 300 …» with a month', 'ο Θήτα πλήρωσε 300 τον Μάιο'],
    ['greeklish «noiki …»', 'noiki Thita 300 Maios']
  ])('%s is a rent command', async (_what, said) => {
    const c = chat();
    expect(await c.say(said)).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Μάιος 2026'))]);
  });

  it.each([
    ['a name and a number among other words', 'ο Θήτα έχει 2 γάτες'],
    ['a name, a number and a month among other words', 'η Θήτα θα έρθει στις 5 τον Μάιο'],
    ['a person and a month but no amount', 'Θήτα Αύγουστος'],
    ['a number alone', '300']
  ])('%s is not a command (the bills lane answers, no sample)', async (_what, said) => {
    const c = chat();
    expect(await c.say(said)).toEqual([['bills', B1]]);
    expect(c.st.samples).toEqual([]);
  });

  it('«νοίκι» is matched as a word: the given name «Νίκη» with a number is not a command', async () => {
    const c = chat();
    expect(await c.say('η Νίκη είπε 300')).toEqual([['bills', B1]]);
  });
});

describe('B5 with number words (lead: the person never from number or month words)', () => {
  const WITH_LAMBDA = [...PEOPLE, { id: 'p7', name: 'ΛΙΑΚΟΣ ΑΛΦΑ' }];
  it('a recording of number words alone never becomes a command with a tenant', async () => {
    const c = chat({ people: WITH_LAMBDA });
    for (const transcript of ['ΔΙΑΚΟΣΙΑ ΠΕΝΗΝΤΑ', 'ΔΙΑΚΟΣ ΠΕΝΗΝΤΑ']) {
      c.st.recognize = (mode) => heard(mode, transcript);
      expect(await c.speak()).toEqual([dlg(D8)]);
    }
    expect(c.st.samples.map((s) => [s.outcome, s.person])).toEqual([
      ['rejected', undefined],
      ['rejected', undefined]
    ]);
  });

  it('typed number words alone are not a command either', async () => {
    const c = chat({ people: WITH_LAMBDA });
    expect(await c.say('διακόσια πενήντα')).toEqual([['bills', B1]]);
  });

  it('with a payment word the same surname resolves', async () => {
    const c = chat({ people: WITH_LAMBDA });
    expect(await c.say('ενοίκιο Λιάκος 300')).toEqual([dlg(D4)]);
  });

  it('typed bare form with the amount in words: a command, the amount is asked', async () => {
    const c = chat();
    expect(await c.say('Θήτα τριακόσια Αύγουστος')).toEqual([dlg(D3)]);
  });
});

// (BOTV V3) the order BOTV replaces lead ruling 3 for a voice note: a spoken payment word with nothing
// else heard is a command, and the bot asks who (no sample until the dialogue ends)
describe('B6 (N1): typed text only — a spoken lone «ενοίκιο» asks who (BOTV V3)', () => {
  it('voice «ΕΝΟΙΚΙΟ» alone: D2, nothing stored yet', async () => {
    const c = chat();
    c.st.recognize = (mode) => heard(mode, 'ΕΝΟΙΚΙΟ');
    expect(await c.speak()).toEqual([dlg(D2)]);
    expect(c.st.samples).toEqual([]);
  });
});

describe('B7 (V7): full names, and the numbered question when names still tie', () => {
  const TIE = `${D2}\n1. ΚΑΠΠΑ ΓΕΩΡΓΙΟΣ\n2. ΚΑΠΠΑ ΜΑΡΙΑ`;
  it.each([
    ['«1»', '1', 'ΚΑΠΠΑ ΓΕΩΡΓΙΟΣ'],
    ['«2»', '2', 'ΚΑΠΠΑ ΜΑΡΙΑ'],
    ['the full name', 'Κάππα Γεώργιος', 'ΚΑΠΠΑ ΓΕΩΡΓΙΟΣ'],
    ['a given name', 'Μαρία', 'ΚΑΠΠΑ ΜΑΡΙΑ']
  ])('the answer %s picks one', async (_what, answer, name) => {
    const c = chat();
    expect(await c.say('ενοίκιο Κάππα 300 Μάιος')).toEqual([dlg(TIE)]);
    expect(await c.say(answer)).toEqual([dlg(D1(name, '300,00', 'Μάιος 2026'))]);
  });

  it('a number beyond the list asks again with the list, and is not taken as the amount', async () => {
    const c = chat();
    await c.say('ενοίκιο Κάππα Μάιος');
    expect(await c.say('3')).toEqual([dlg(TIE)]);
  });

  it('«Κάππα Μαρία» resolves at once although ΚΑΠΠΑ ΓΕΩΡΓΙΟΣ shares the surname', async () => {
    const c = chat();
    expect(await c.say('ενοίκιο Κάππα Μαρία 300 Μάιος')).toEqual([
      dlg(D1('ΚΑΠΠΑ ΜΑΡΙΑ', '300,00', 'Μάιος 2026'))
    ]);
  });
});

describe('must-hold 4: a spoken turn', () => {
  it('an accepted spoken amount and month fill the dialogue exactly as before', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα'); // asks the amount
    c.st.recognize = (mode) => heard(mode, 'ΤΡΙΑΚΟΣΙΑ', 300);
    expect(await c.speak()).toEqual([dlg(D4)]);
    c.st.recognize = (mode) => heard(mode, 'ΑΥΓΟΥΣΤΟΣ', 8);
    expect(await c.speak()).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Αύγουστος 2026'))]);
    expect(c.st.recogModes).toEqual(['amount', 'month']);
  });

  it('a refused recording never fills a slot', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα'); // asks the amount
    c.st.recognize = (mode) => heard(mode, 'ΤΡΙΑΚΟΣΙΑ', 300, false);
    expect(await c.speak()).toEqual([dlg(`${D3} Δεν ακούστηκε καθαρά.`)]);
    await c.say('300'); // asks the month
    c.st.recognize = (mode) => heard(mode, 'ΑΥΓΟΥΣΤΟΣ', 8, false);
    expect(await c.speak()).toEqual([dlg(D4)]);
    c.st.recognize = (mode) => heard(mode, 'ΑΥΓΟΥΣΤΟΣ', 8, true);
    await c.speak();
    c.st.recognize = (mode) => heard(mode, 'ΝΑΙ', 'yes', false);
    expect((await c.speak())[0][1]).not.toBe(D5);
  });

  it.each([
    ['«νοίκι» (B5)', 'ΝΟΙΚΙ ΘΗΤΑ ΤΡΙΑΚΟΣΙΑ ΜΑΙΟΣ', 'Μάιος 2026'],
    ['«πλήρωσε» (B5)', 'Ο ΘΗΤΑ ΠΛΗΡΩΣΕ ΤΡΙΑΚΟΣΙΑ ΤΟΝ ΜΑΙΟ', 'Μάιος 2026'],
    ['the bare form (B5)', 'ΘΗΤΑ ΤΡΙΑΚΟΣΙΑ ΑΥΓΟΥΣΤΟΣ', 'Αύγουστος 2026'],
    ['a spoken year in words is not read, never the amount (B2)', 'ΕΝΟΙΚΙΟ ΘΗΤΑ ΑΥΓΟΥΣΤΟΣ ΔΥΟ ΧΙΛΙΑΔΕΣ ΕΙΚΟΣΙ ΠΕΝΤΕ', 'Αύγουστος 2026']
  ])('a full spoken command: %s', async (_what, transcript, monthYear) => {
    const c = chat();
    c.st.recognize = (mode) => heard(mode, transcript);
    expect(await c.speak()).toEqual([dlg(D3)]); // the amount comes only from its own question
    c.st.recognize = (mode) => heard(mode, 'ΤΡΙΑΚΟΣΙΑ', 300);
    // (EARS-B) the month read out of the spoken command is asked again before the confirmation
    expect(await c.speak()).toEqual([dlg(D4)]);
    expect(await c.say(monthYear.split(' ')[0])).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', monthYear))]);
  });

  it('a spoken given name is the person, not a month (B1 on the transcript)', async () => {
    const c = chat();
    c.st.recognize = (mode) => heard(mode, 'ΕΝΟΙΚΙΟ ΜΑΡΙΑ');
    expect(await c.speak()).toEqual([dlg(D3)]);
    c.st.recognize = (mode) => heard(mode, 'ΤΡΙΑΚΟΣΙΑ', 300);
    expect(await c.speak()).toEqual([dlg(D4)]); // March was not invented
  });
});

describe('must-hold 5: the bills lane is untouched', () => {
  it('a photo with a dialogue open goes to the bills lane; the dialogue stays open', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300');
    c.photo();
    const { replies } = await c.tick();
    expect(replies).toEqual([['bills', 'Ελήφθη η φωτογραφία — τη διαβάζω τώρα…']]);
    expect(c.st.items).toHaveLength(1);
    expect(await c.say('Αύγουστος')).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Αύγουστος 2026'))]);
  });
});

// ── B8 and B9 ───────────────────────────────────────────────────────────────

describe('B8 (V5): the container refuses two speech spans in every single-answer mode', () => {
  it('pipeline.py refuses multiple_utterances for amount, yesno AND month (the self-test runs it)', () => {
    const src = fs.readFileSync(path.join(HERE, '../../../voiceasr/src/pipeline.py'), 'utf8');
    const refusal = src.match(/if len\(spans\) > 1 and ([^:]+):\s*\n\s*return _res\([^\n]*"multiple_utterances"/);
    expect(refusal).not.toBeNull();
    const cond = refusal[1];
    for (const mode of ['amount', 'yesno', 'month']) expect(cond).toContain(`"${mode}"`);
    expect(cond).not.toMatch(/==/);
  });
});

describe('B9 (V9): a validated dialogue through the scanner\'s REAL voice wiring reaches no money manager', () => {
  it('every money manager throws; the dialogue still completes and stores one sample', async () => {
    db.tenants = [{ _id: 'p6', name: 'ΘΗΤΑ ΩΜΕΓΑΣ', realmId: REALM.realmId }];
    const now = Date.now();
    const updates = [
      { update_id: 1, message: { message_id: 11, date: Math.floor(now / 1000), chat: { id: 777 }, from: { id: 1 }, text: 'ενοίκιο Θήτα 300 Αύγουστος' } }
    ];
    let offset = 0;
    const scan = () =>
      scanTelegramInbox({
        findTelegramRealms: async () => [REALM],
        getOffset: async () => offset,
        setOffset: async (_r, id) => {
          offset = id;
        },
        getUpdates: async (_t, from) => updates.filter((u) => u.update_id >= from)
        // handleVoiceCommand NOT overridden: the scanner's own wiring runs.
      });
    await scan();
    // the «ναι» is written after the confirmation (7001 here), so a later fetch brings it (BUTTONS R1)
    updates.push({ update_id: 2, message: { message_id: 7002, date: Math.floor(now / 1000), chat: { id: 777 }, from: { id: 1 }, text: 'ναι' } });
    const r = await scan();
    expect(r.errors).toBe(0);
    expect(offset).toBe(2);
    expect(db.items.map((d) => [d.kind, d.status, d.voiceCommand.amount, d.voiceCommand.month])).toEqual([
      ['voiceCommand', 'validated', 300, 8]
    ]);
    expect(db.items[0].voiceCommand.telegramMessageIds).toEqual([11, 7002]);
    expect(posts.filter((p) => /sendMessage$/.test(p.url)).map((p) => p.body.text.slice(0, 13))).toEqual(['Επιβεβαιώστε:', D5.slice(0, 13)]);
    expect(moneyCalls).toEqual([]);
  });
});

// ── AMENDMENT 2 (after the review) ──────────────────────────────────────────

describe('T1: an answer sent in time is never lost to the sweep (3 minutes of grace)', () => {
  it('a full page of 100 updates, then the 9:59 «ναι» on the next poll: it validates', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    for (let i = 0; i < 100; i++) c.st.updates.push({ update_id: 1000 + i, message: { message_id: 1000 + i, date: Math.floor(T0 / 1000), chat: { id: 999 }, text: 'x' } });
    // the other chat's messages are numbered in THAT chat: in this one the «ναι» is the next (BUTTONS F1)
    c.st.updates.push({ update_id: 1100, message: { message_id: 102, date: Math.floor((T0 + 9 * MIN + 59000) / 1000), chat: { id: 777 }, from: { id: 1 }, text: 'ναι' } });
    c.st.clock = T0 + 10 * MIN + 30000;
    await runInboxPollOnce(c.deps); // the page of 100, then the sweep
    expect(c.st.abandoned).toEqual([]);
    c.st.clock = T0 + 11 * MIN;
    await runInboxPollOnce(c.deps);
    expect(c.st.replies.at(-1)).toEqual(dlg(D5));
    expect(c.st.samples.map((s) => s.outcome)).toEqual(['validated']);
  });

  it('a 9:59 reply that arrives just after the poll\'s snapshot: it validates', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    c.st.clock = T0 + 10 * MIN + 20000;
    await runInboxPollOnce(c.deps); // nothing fetched yet; the sweep runs
    c.text('ναι', T0 + 9 * MIN + 59000);
    c.st.clock = T0 + 11 * MIN + 20000;
    await runInboxPollOnce(c.deps);
    expect(c.st.replies.at(-1)).toEqual(dlg(D5));
    expect(c.st.abandoned).toEqual([]);
  });

  it('a reply written at 10:01 is not an answer', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    c.st.clock = T0 + 10 * MIN + 20000;
    expect(await c.say('ναι', T0 + 10 * MIN + 1000)).toEqual([['bills', B1]]);
    expect(c.st.samples).toEqual([]);
  });

  it('a dialogue with no answer is stored abandoned by the sweep at 13 minutes, not before', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300');
    c.st.clock = T0 + 12 * MIN + 59000;
    await runInboxPollOnce(c.deps);
    expect(c.st.abandoned).toEqual([]);
    c.st.clock = T0 + 13 * MIN;
    await runInboxPollOnce(c.deps);
    expect(c.st.abandoned.map((s) => s.outcome)).toEqual(['abandoned']);
  });
});

describe('T2: the everyday forms do not take ordinary sentences', () => {
  it.each([
    'Ο Θήτα δεν πλήρωσε 317 τον Αύγουστο',
    'Πλήρωσε ο Θήτα 317 τον Αύγουστο;',
    'ο Θήτα πλήρωσε 317 για το ρεύμα τον Αύγουστο',
    'Πληρωμή λογαριασμού ΔΕΗ 317 ευρώ',
    'η πληρωμή θα γίνει τον Αύγουστο',
    'Θήτα 317 Αύγουστος;',
    'Θήτα δεν 317 Αύγουστος'
  ])('«%s» is not a command: the bills lane answers, no sample', async (said) => {
    const c = chat();
    expect(await c.say(said)).toEqual([['bills', B1]]);
    expect(c.st.samples).toEqual([]);
  });

  it('«ο Θήτα πλήρωσε 300» stays a command (it asks the month)', async () => {
    const c = chat();
    expect(await c.say('ο Θήτα πλήρωσε 300')).toEqual([dlg(D4)]);
  });

  it('with «ενοίκιο» in it a question is not a command either (W3)', async () => {
    const c = chat();
    expect(await c.say('ενοίκιο Θήτα 300 Αύγουστος;')).toEqual([['bills', B1]]);
  });
});

describe('T3: a new command in the middle is recognised whatever the open dialogue lacks', () => {
  const TIE = `${D2}\n1. ΚΑΠΠΑ ΓΕΩΡΓΙΟΣ\n2. ΚΑΠΠΑ ΜΑΡΙΑ`;
  it('waiting for the person (two Κάππα), «ενοίκιο Θήτα 419 Μάιος» starts fresh', async () => {
    const c = chat();
    expect(await c.say('ενοίκιο Κάππα 317 Αύγουστος')).toEqual([dlg(TIE)]);
    expect(await c.say('ενοίκιο Θήτα 419 Μάιος')).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '419,00', 'Μάιος 2026'))]);
    expect(slots(c.st.samples)).toEqual([
      { outcome: 'abandoned', person: undefined, amount: 317, month: 8, year: 2026 }
    ]);
  });

  it('waiting for the month of Θήτα 317, «ενοίκιο Κάππα 419 Μάιος» starts fresh and asks which Κάππα', async () => {
    const c = chat();
    expect(await c.say('ενοίκιο Θήτα 317')).toEqual([dlg(D4)]);
    expect(await c.say('ενοίκιο Κάππα 419 Μάιος')).toEqual([dlg(TIE)]);
    expect(await c.say('2')).toEqual([dlg(D1('ΚΑΠΠΑ ΜΑΡΙΑ', '419,00', 'Μάιος 2026'))]);
    expect(slots(c.st.samples)).toEqual([
      { outcome: 'abandoned', person: 'ΘΗΤΑ ΩΜΕΓΑΣ', amount: 317, month: undefined, year: undefined }
    ]);
  });

  it('waiting on the tie, a person who is not one of the candidates starts fresh', async () => {
    const c = chat();
    await c.say('ενοίκιο Κάππα 300 Μάιος');
    expect(await c.say('ενοίκιο Ζήτα 300 Μάιος')).toEqual([dlg(D1('ΖΗΤΑ ΜΑΡΤΙΝΟΣ', '300,00', 'Μάιος 2026'))]);
    expect(c.st.samples.map((s) => s.outcome)).toEqual(['abandoned']);
  });

  it('waiting on the tie, the same command naming one of the candidates continues it', async () => {
    const c = chat();
    await c.say('ενοίκιο Κάππα 300 Μάιος');
    expect(await c.say('ενοίκιο Κάππα Μαρία 300 Μάιος')).toEqual([dlg(D1('ΚΑΠΠΑ ΜΑΡΙΑ', '300,00', 'Μάιος 2026'))]);
    expect(c.st.samples).toEqual([]);
  });
});

describe('T4: a full name wins exactly, short words included', () => {
  const XENOS = [...PEOPLE, { id: 'x1', name: 'ΞΕΝΟΣ ΡΩΗ' }, { id: 'x2', name: 'ΞΕΝΟΣ ΡΩΗΣ' }, { id: 'x3', name: 'ΑΝΝΑ ΛΗΣ' }];
  it.each([
    ['«Ξένος Ρωή»', 'ενοίκιο Ξένος Ρωή 317 Αύγουστος', 'ΞΕΝΟΣ ΡΩΗ'],
    ['«Ξένος Ρωής»', 'ενοίκιο Ξένος Ρωής 317 Αύγουστος', 'ΞΕΝΟΣ ΡΩΗΣ'],
    ['a whole name of short words', 'ενοίκιο Άννα Λης 317 Αύγουστος', 'ΑΝΝΑ ΛΗΣ']
  ])('%s names that tenant', async (_what, said, name) => {
    const c = chat({ people: XENOS });
    expect(await c.say(said)).toEqual([dlg(D1(name, '317,00', 'Αύγουστος 2026'))]);
  });

  it('«Ξένος» alone asks with both, numbered', async () => {
    const c = chat({ people: XENOS });
    expect(await c.say('ενοίκιο Ξένος 317 Αύγουστος')).toEqual([dlg(`${D2}\n1. ΞΕΝΟΣ ΡΩΗ\n2. ΞΕΝΟΣ ΡΩΗΣ`)]);
  });
});

describe('T5: a number with a currency mark is the amount; a day is not an amount', () => {
  it.each([
    ['«€2041»', 'ενοίκιο Θήτα €2041 Αύγουστος', '2.041,00', 'Αύγουστος 2026'],
    ['«2041 €»', 'ενοίκιο Θήτα 2041 € Αύγουστος', '2.041,00', 'Αύγουστος 2026'],
    ['«15 Αύγουστος 2041€»: 15 is a day', 'ενοίκιο Θήτα 15 Αύγουστος 2041€', '2.041,00', 'Αύγουστος 2026'],
    ['«2100€ Αύγουστος 2026»', 'ενοίκιο Θήτα 2100€ Αύγουστος 2026', '2.100,00', 'Αύγουστος 2026'],
    ['«2041 ευρώ»', 'ενοίκιο Θήτα 2041 ευρώ Αύγουστος 2025', '2.041,00', 'Αύγουστος 2025'],
    // inside the year window (2016..2028 on this clock) the mark alone decides
    ['«€2026» is the amount, not the year', 'ενοίκιο Θήτα €2026 Αύγουστος', '2.026,00', 'Αύγουστος 2026'],
    ['«2025€» after the month is the amount, not the year', 'ενοίκιο Θήτα Αύγουστος 2025€', '2.025,00', 'Αύγουστος 2026'],
    ['a lone number before the month is the amount (the owner\'s «30 Αύγουστος»)', 'ενοίκιο Θήτα 15 Αύγουστος', '15,00', 'Αύγουστος 2026']
  ])('%s', async (_what, said, amount, month) => {
    const c = chat();
    expect(await c.say(said)).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', amount, month))]);
  });

  it('«Αύγουστος 2025, 2026»: the bot asks the amount and keeps 2025', async () => {
    const c = chat();
    expect(await c.say('ενοίκιο Θήτα Αύγουστος 2025, 2026')).toEqual([dlg(D3)]);
    expect(await c.say('300')).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Αύγουστος 2025'))]);
  });

  it('two years beside the month: the one after it is the year, the amount is asked', async () => {
    const c = chat();
    expect(await c.say('ενοίκιο Θήτα 2025 Αύγουστος 2026')).toEqual([dlg(D3)]);
    expect(await c.say('300')).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Αύγουστος 2026'))]);
  });

  it('another word between the number and the month is no year', async () => {
    const c = chat();
    expect(await c.say('ενοίκιο Θήτα Αύγουστος μέχρι 2025')).toEqual([
      dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '2.025,00', 'Αύγουστος 2026'))
    ]);
  });

  it('«ενοίκιο Θήτα 2026» with no month: 2.026,00 €, the month is asked', async () => {
    const c = chat();
    expect(await c.say('ενοίκιο Θήτα 2026')).toEqual([dlg(D4)]);
    expect(await c.say('Αύγουστος')).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '2.026,00', 'Αύγουστος 2026'))]);
  });
});

describe('T6: the bare form knows a name that only looks like a month', () => {
  const WITH = [...PEOPLE, { id: 'p8', name: 'ΔΕΛΤΑ ΑΥΓΟΥΣΤΙΝΟΣ' }];
  it.each([
    ['ΙΟΥΛΙΑ 317 Αύγουστο', 'ΛΑΜΔΑ ΙΟΥΛΙΑ', 'Αύγουστος 2026'],
    ['ΑΥΓΟΥΣΤΙΝΟΣ 317 Μάιο', 'ΔΕΛΤΑ ΑΥΓΟΥΣΤΙΝΟΣ', 'Μάιος 2026'],
    ['ΜΑΡΤΙΝΟΣ 317 Αύγουστο', 'ΖΗΤΑ ΜΑΡΤΙΝΟΣ', 'Αύγουστος 2026']
  ])('typed «%s» is a command for that tenant', async (said, name, month) => {
    const c = chat({ people: WITH });
    expect(await c.say(said)).toEqual([dlg(D1(name, '317,00', month))]);
  });

  it.each([
    ['ΙΟΥΛΙΑ ΤΡΙΑΚΟΣΙΑ ΑΥΓΟΥΣΤΟ', 'ΛΑΜΔΑ ΙΟΥΛΙΑ', 'Αύγουστος 2026'],
    ['ΑΥΓΟΥΣΤΙΝΟΣ ΤΡΙΑΚΟΣΙΑ ΜΑΙΟ', 'ΔΕΛΤΑ ΑΥΓΟΥΣΤΙΝΟΣ', 'Μάιος 2026'],
    ['ΜΑΡΤΙΝΟΣ ΤΡΙΑΚΟΣΙΑ ΑΥΓΟΥΣΤΟ', 'ΖΗΤΑ ΜΑΡΤΙΝΟΣ', 'Αύγουστος 2026']
  ])('spoken «%s» is a command for that tenant', async (transcript, name, month) => {
    const c = chat({ people: WITH });
    c.st.recognize = (mode) => heard(mode, transcript);
    expect(await c.speak()).toEqual([dlg(D3)]);
    c.st.recognize = (mode) => heard(mode, 'ΤΡΙΑΚΟΣΙΑ', 300);
    // (EARS-B) the month read out of the spoken command is asked again before the confirmation
    expect(await c.speak()).toEqual([dlg(D4)]);
    expect(await c.say(month.split(' ')[0])).toEqual([dlg(D1(name, '300,00', month))]);
  });

  it('spoken, a typing-style near miss of a name does not name the tenant in the bare form', async () => {
    const c = chat({ people: [...WITH, { id: 'p9', name: 'ΛΙΑΚΟΣ ΑΛΦΑ' }] });
    c.st.recognize = (mode) => heard(mode, 'ΔΙΑΚΟΣ ΠΕΝΗΝΤΑ');
    expect(await c.speak()).toEqual([dlg(D8)]);
    // typed, a typing error is allowed: «Λιάκο» is ΛΙΑΚΟΣ
    expect(await c.say('Λιάκο 300 Μάιο')).toEqual([dlg(D1('ΛΙΑΚΟΣ ΑΛΦΑ', '300,00', 'Μάιος 2026'))]);
  });
});

describe('T7: a number answers the numbered question, and nothing else', () => {
  const GIVEN = ['ΑΛΦΑ', 'ΒΗΤΑ', 'ΓΑΜΑ', 'ΔΕΛΤΑ', 'ΕΨΙΛΟΝ', 'ΖΗΤΑ', 'ΗΤΑ', 'ΘΗΤΑ', 'ΙΩΤΑ', 'ΛΑΜΔΑ'];
  const TEN = GIVEN.map((g, i) => ({ id: `k${i}`, name: `ΚΑΠΠΑ ${g}` }));
  const LIST = `${D2}${GIVEN.map((g, i) => `\n${i + 1}. ΚΑΠΠΑ ${g}`).join('')}`;
  it('«100» re-asks and fills nothing; «1» then asks the amount', async () => {
    const c = chat({ people: TEN });
    expect(await c.say('ενοίκιο Κάππα Μάιος')).toEqual([dlg(LIST)]);
    expect(await c.say('100')).toEqual([dlg(LIST)]);
    expect(await c.say('1')).toEqual([dlg(D3)]);
  });

  it.each([
    ['1', 'ΚΑΠΠΑ ΑΛΦΑ'],
    ['10', 'ΚΑΠΠΑ ΛΑΜΔΑ']
  ])('«%s» picks', async (answer, name) => {
    const c = chat({ people: TEN });
    await c.say('ενοίκιο Κάππα 300 Μάιος');
    expect(await c.say(answer)).toEqual([dlg(D1(name, '300,00', 'Μάιος 2026'))]);
  });

  it.each(['0', '11'])('«%s» asks again', async (answer) => {
    const c = chat({ people: TEN });
    await c.say('ενοίκιο Κάππα Μάιος');
    expect(await c.say(answer)).toEqual([dlg(LIST)]);
  });
});

describe('T9: the stored-sample lookup on its real query, and a renamed money import', () => {
  it('a validated, a dismissed and an abandoned sample swallow their messages; another organisation\'s does not', async () => {
    db.tenants = [{ _id: 'p6', name: 'ΘΗΤΑ ΩΜΕΓΑΣ', realmId: REALM.realmId }];
    db.items = [
      { realmId: REALM.realmId, kind: 'voiceCommand', status: 'validated', telegramMessageId: 30, voiceCommand: { telegramMessageIds: [20, 21, 30] } },
      { realmId: REALM.realmId, kind: 'voiceCommand', status: 'dismissed', telegramMessageId: 31, voiceCommand: { telegramMessageIds: [22, 31] } },
      { realmId: REALM.realmId, kind: 'voiceCommand', status: 'abandoned', voiceCommand: { telegramMessageIds: [23] } },
      { realmId: 'org-other', kind: 'voiceCommand', status: 'validated', telegramMessageId: 24, voiceCommand: { telegramMessageIds: [24] } }
    ];
    const at = Math.floor(Date.now() / 1000);
    const msg = (id, text) => ({ update_id: id, message: { message_id: id, date: at, chat: { id: 777 }, text } });
    const updates = [msg(21, 'ναι'), msg(22, '350'), msg(23, 'ενοίκιο Θήτα 300'), msg(24, 'ενοίκιο Θήτα 300')];
    let offset = 0;
    const r = await scanTelegramInbox({
      findTelegramRealms: async () => [REALM],
      getOffset: async () => offset,
      setOffset: async (_r, id) => {
        offset = id;
      },
      getUpdates: async (_t, from) => updates.filter((u) => u.update_id >= from)
    });
    expect(r.errors).toBe(0);
    // only message 24 is handled (the month is asked); 21, 22, 23 are silent
    expect(posts.map((p) => p.body.text)).toEqual([D4]);
  });

  it('a spoken turn runs the scanner\'s REAL recogniser wiring and reaches no money manager', async () => {
    db.tenants = [{ _id: 'p6', name: 'ΘΗΤΑ ΩΜΕΓΑΣ', realmId: REALM.realmId }];
    const updates = [
      { update_id: 1, message: { message_id: 41, date: Math.floor(Date.now() / 1000), chat: { id: 777 }, voice: { file_id: 'v41' } } }
    ];
    let offset = 0;
    await scanTelegramInbox({
      findTelegramRealms: async () => [REALM],
      getOffset: async () => offset,
      setOffset: async (_r, id) => {
        offset = id;
      },
      getUpdates: async (_t, from) => updates.filter((u) => u.update_id >= from)
    });
    // no recogniser is configured here: the honest «not available» reply
    expect(posts.map((p) => p.body.text)).toEqual([D10]);
    expect(moneyCalls).toEqual([]);
  });
});

describe('T5 with the year window (lead): a year candidate is the org year −10 to +2', () => {
  // clock 22/12/2026: candidates 2016..2028
  it.each([
    ['«300 2026» with no month', 'ενοίκιο Θήτα 300 2026', [D4], 'Αύγουστος', D1('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Αύγουστος 2026')],
    ['«2100 Αύγουστος»', 'ενοίκιο Θήτα 2100 Αύγουστος', [D1('ΘΗΤΑ ΩΜΕΓΑΣ', '2.100,00', 'Αύγουστος 2026')], null, null],
    ['«2050 Αύγουστος 2026»', 'ενοίκιο Θήτα 2050 Αύγουστος 2026', [D1('ΘΗΤΑ ΩΜΕΓΑΣ', '2.050,00', 'Αύγουστος 2026')], null, null],
    ['«Αύγουστος 2041»', 'ενοίκιο Θήτα Αύγουστος 2041', [D1('ΘΗΤΑ ΩΜΕΓΑΣ', '2.041,00', 'Αύγουστος 2026')], null, null],
    ['«2026 Αύγουστος»: no amount', 'ενοίκιο Θήτα 2026 Αύγουστος', [D3], '300', D1('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Αύγουστος 2026')],
    ['«Αύγουστος 2015» is outside the window', 'ενοίκιο Θήτα Αύγουστος 2015', [D1('ΘΗΤΑ ΩΜΕΓΑΣ', '2.015,00', 'Αύγουστος 2026')], null, null]
  ])('%s', async (_what, said, first, next, then) => {
    const c = chat();
    expect(await c.say(said)).toEqual(first.map(dlg));
    if (next) expect(await c.say(next)).toEqual([dlg(then)]);
  });

  it('a day before the month is set apart when another number is the amount', async () => {
    const c = chat();
    expect(await c.say('ενοίκιο Θήτα 300 στις 15 Αυγούστου')).toEqual([
      dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Αύγουστος 2026'))
    ]);
  });
});

describe('T3 and B7, the remaining edges', () => {
  it('waiting for the month of Θήτα 317, «ενοίκιο Θήτα 419 Μάιος» (another amount) starts fresh', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 317');
    expect(await c.say('ενοίκιο Θήτα 419 Μάιος')).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '419,00', 'Μάιος 2026'))]);
    expect(c.st.samples.map((s) => [s.outcome, s.amount])).toEqual([['abandoned', 317]]);
  });

  it('without the full name, the tenant whose name words are more wins («Κάππα Μαρίας»)', async () => {
    const c = chat();
    expect(await c.say('ενοίκιο Κάππα Μαρίας 300 Μάιος')).toEqual([dlg(D1('ΚΑΠΠΑ ΜΑΡΙΑ', '300,00', 'Μάιος 2026'))]);
  });
});

// ── AMENDMENT 3 (after the second pass): every word understood ──────────────

const D7 = 'Δεν το κατάλαβα. Γράψτε ή πείτε το σωστό όνομα, ποσό ή μήνα.';
const KAPPA_TIE = `${D2}\n1. ΚΑΠΠΑ ΓΕΩΡΓΙΟΣ\n2. ΚΑΠΠΑ ΜΑΡΙΑ`;

describe('W1: a typed everyday message is a command only when every word of it is understood', () => {
  it.each([
    'ο Θήτα είπε ότι θα πληρώσει 317 τον Μάιο',
    'ο Θήτα πλήρωσε 317 για τη βρύση τον Μάιο',
    'η πληρωμή του Θήτα 317 αναβλήθηκε για τον Μάιο',
    'ο Θήτα πλήρωσε 317 gia revma',
    'ο Θήτα πλήρωσε 317 για τα νερά',
    'ο Θήτα μπορεί να πληρώσει 317 τον Μάιο'
  ])('«%s» → the bills lane, no sample', async (said) => {
    const c = chat();
    expect(await c.say(said)).toEqual([['bills', B1]]);
    expect(c.st.samples).toEqual([]);
  });
});

describe('W2: a typed long phrase is found on its words', () => {
  it.each(['Ο Θήτα δεν πλήρωσε 317 τον Μάιο', 'Ο Θήτα πλήρωσε 317 τον Μάιο?', 'ο Θήτα ρωτάει αν πλήρωσε 317 τον Μάιο'])(
    '«%s» is no phrase and no command',
    async (said) => {
      const c = chat();
      expect(await c.say(said)).toEqual([['bills', B1]]);
    }
  );
  it.each([
    ['καταβολή ενοικίου Θήτα 317 Μάιος', D1('ΘΗΤΑ ΩΜΕΓΑΣ', '317,00', 'Μάιος 2026')],
    ['katavoli enoikiou Thita 317 Maios', D1('ΘΗΤΑ ΩΜΕΓΑΣ', '317,00', 'Μάιος 2026')],
    ['πληρωμή κοινοχρήστων Θήτα 40 Μάιος', D1('ΘΗΤΑ ΩΜΕΓΑΣ', '40,00', 'Μάιος 2026', 'πληρωμή κοινοχρήστων')],
    ['καταβολή ιδιοκτήτη Θήτα 500 Μάιος', D1('ΘΗΤΑ ΩΜΕΓΑΣ', '500,00', 'Μάιος 2026', 'καταβολή ιδιοκτήτη')]
  ])('«%s» as today', async (said, reply) => {
    const c = chat();
    expect(await c.say(said)).toEqual([dlg(reply)]);
  });
});

describe('W3: a typed question or negated sentence is never a command', () => {
  it.each(['Ο Θήτα δεν πλήρωσε το ενοίκιο 317 τον Μάιο', 'τιμή ενοικίου για τον Αύγουστο;', 'ενοίκιο Θήτα 317 Μάιος;'])(
    '«%s» → the bills lane',
    async (said) => {
      const c = chat();
      expect(await c.say(said)).toEqual([['bills', B1]]);
    }
  );
});

// The six states of an open dialogue: [name, opening messages, the sentence it repeats]
const STATES = [
  ['person, no list', ['ενοίκιο 317 Αύγουστος'], D2],
  ['person, the numbered list', ['ενοίκιο Κάππα 317 Αύγουστος'], KAPPA_TIE],
  ['amount', ['ενοίκιο Θήτα Αύγουστος'], D3],
  ['month', ['ενοίκιο Θήτα 317'], D4],
  ['confirmation', ['ενοίκιο Θήτα 317 Αύγουστος'], D1('ΘΗΤΑ ΩΜΕΓΑΣ', '317,00', 'Αύγουστος 2026')],
  ['after «όχι»', ['ενοίκιο Θήτα 317 Αύγουστος', 'όχι'], D7]
];

describe('W4: a message with a payment word that is not a command changes nothing', () => {
  it.each(STATES)('%s: «Πληρωμή λογαριασμού Θήτα 419 ευρώ Μάιος» changes no piece', async (_s, open, again) => {
    const c = chat();
    for (const m of open) await c.say(m);
    const before = JSON.stringify(VS.activeSession(REALM.realmId, T0).slots);
    expect(await c.say('Πληρωμή λογαριασμού Θήτα 419 ευρώ Μάιος')).toEqual([dlg(again)]);
    expect(JSON.stringify(VS.activeSession(REALM.realmId, T0).slots)).toBe(before);
    expect(c.st.samples).toEqual([]);
  });
});

describe('W5: a new command starts over in every state; only a message with a payment word is one', () => {
  it.each([
    ['the confirmation', ['ενοίκιο Θήτα 317 Αύγουστος']],
    ['after «όχι»', ['ενοίκιο Θήτα 317 Αύγουστος', 'όχι']]
  ])('%s: «ενοίκιο Ζήτα 419» → abandoned, the month asked for Ζήτα with 419', async (_s, open) => {
    const c = chat();
    for (const m of open) await c.say(m);
    expect(await c.say('ενοίκιο Ζήτα 419')).toEqual([dlg(D4)]);
    expect(await c.say('Μάιος')).toEqual([dlg(D1('ΖΗΤΑ ΜΑΡΤΙΝΟΣ', '419,00', 'Μάιος 2026'))]);
    expect(c.st.samples.map((s) => [s.outcome, s.person, s.amount, s.month])).toEqual([
      ['abandoned', 'ΘΗΤΑ ΩΜΕΓΑΣ', 317, 8]
    ]);
  });

  it('the confirmation: «ενοίκιο Κάππα 419 Μάιος» → abandoned, the numbered question, 419 and May kept', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 317 Αύγουστος');
    expect(await c.say('ενοίκιο Κάππα 419 Μάιος')).toEqual([dlg(KAPPA_TIE)]);
    expect(await c.say('2')).toEqual([dlg(D1('ΚΑΠΠΑ ΜΑΡΙΑ', '419,00', 'Μάιος 2026'))]);
    expect(c.st.samples.map((s) => s.outcome)).toEqual(['abandoned']);
  });

  it('the confirmation: a full command for another tenant → abandoned and its own confirmation', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 317 Αύγουστος');
    expect(await c.say('ενοίκιο Ζήτα 419 Μάιος')).toEqual([dlg(D1('ΖΗΤΑ ΜΑΡΤΙΝΟΣ', '419,00', 'Μάιος 2026'))]);
    expect(c.st.samples.map((s) => s.outcome)).toEqual(['abandoned']);
  });

  it('«Μαρία 419» to the numbered question → ΚΑΠΠΑ ΜΑΡΙΑ, the amount held stays, nothing abandoned', async () => {
    const c = chat();
    await c.say('ενοίκιο Κάππα 317 Αύγουστος');
    expect(await c.say('Μαρία 419')).toEqual([dlg(D1('ΚΑΠΠΑ ΜΑΡΙΑ', '317,00', 'Αύγουστος 2026'))]);
    expect(c.st.samples).toEqual([]);
  });

  it('«Θήτα 419 Μάιος» while the month is asked → the month filled, nothing abandoned', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 317');
    expect(await c.say('Θήτα 419 Μάιος')).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '317,00', 'Μάιος 2026'))]);
    expect(c.st.samples).toEqual([]);
  });
});

describe('W6: during the numbered question a number is a choice or nothing', () => {
  it.each(['1,00', '1.0', '1 €', '100', '2 ευρώ'])('«%s» → the question again, the amount still missing', async (said) => {
    const c = chat();
    await c.say('ενοίκιο Κάππα Αύγουστος');
    expect(await c.say(said)).toEqual([dlg(KAPPA_TIE)]);
    expect(await c.say('2.')).toEqual([dlg(D3)]);
  });
});

describe('W7: a day before a genitive month is never the amount', () => {
  it('«ενοίκιο Θήτα 15 Μαΐου 2025» → the amount asked, May 2025', async () => {
    const c = chat();
    expect(await c.say('ενοίκιο Θήτα 15 Μαΐου 2025')).toEqual([dlg(D3)]);
    expect(await c.say('300')).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Μάιος 2025'))]);
  });
  it.each([
    ['ενοίκιο Θήτα 15 του Αυγούστου 317', '317,00'],
    ['ενοίκιο Θήτα 30 Αύγουστος', '30,00']
  ])('«%s»', async (said, amount) => {
    const c = chat();
    expect(await c.say(said)).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', amount, 'Αύγουστος 2026'))]);
  });
  it('«ο Θήτα πλήρωσε 15 Μαΐου 2025» has no amount: the bills lane (lead ruling)', async () => {
    const c = chat();
    expect(await c.say('ο Θήτα πλήρωσε 15 Μαΐου 2025')).toEqual([['bills', B1]]);
  });
});

describe('W8: «€» marks the number it stands with', () => {
  it.each([
    ['ενοίκιο Θήτα Αύγουστος 2025, € 317', 'Αύγουστος 2025'],
    ['ενοίκιο Θήτα 317 € Αύγουστος', 'Αύγουστος 2026'],
    ['ενοίκιο Θήτα € 317 Αύγουστος', 'Αύγουστος 2026']
  ])('«%s» → 317,00 €', async (said, month) => {
    const c = chat();
    expect(await c.say(said)).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '317,00', month))]);
  });
});

describe('W9: a month or a number word is a month or a number first', () => {
  const MAIOS = [...PEOPLE, { id: 'm1', name: 'ΜΑΙΟΣ' }];
  const SARANTA = [...PEOPLE, { id: 's1', name: 'ΣΑΡΑΝΤΑ' }];
  it('«ενοίκιο Θήτα 317 Μάιος» → Θήτα, May; the correction «Αύγουστος» changes the month only', async () => {
    const c = chat({ people: MAIOS });
    expect(await c.say('ενοίκιο Θήτα 317 Μάιος')).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '317,00', 'Μάιος 2026'))]);
    await c.say('όχι');
    expect(await c.say('Αύγουστος')).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '317,00', 'Αύγουστος 2026'))]);
  });
  it('the one-word correction «Μάιος» changes the month, the tenant stays', async () => {
    const c = chat({ people: MAIOS });
    await c.say('ενοίκιο Θήτα 317 Αύγουστος');
    await c.say('όχι');
    expect(await c.say('Μάιος')).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '317,00', 'Μάιος 2026'))]);
  });
  it('«ενοίκιο Θήτα 317 Σαράντα Μάιος» → Θήτα', async () => {
    const c = chat({ people: SARANTA });
    expect(await c.say('ενοίκιο Θήτα 317 Σαράντα Μάιος')).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '317,00', 'Μάιος 2026'))]);
  });
  it('spoken «ΕΝΟΙΚΙΟ ΘΗΤΑ ΣΑΡΑΝΤΑ ΑΥΓΟΥΣΤΟΣ», then 40 → Θήτα', async () => {
    const c = chat({ people: SARANTA });
    c.st.recognize = (mode) => heard(mode, 'ΕΝΟΙΚΙΟ ΘΗΤΑ ΣΑΡΑΝΤΑ ΑΥΓΟΥΣΤΟΣ');
    expect(await c.speak()).toEqual([dlg(D3)]);
    c.st.recognize = (mode) => heard(mode, 'ΣΑΡΑΝΤΑ', 40);
    // (EARS-B) the month read out of the spoken command is asked again before the confirmation
    expect(await c.speak()).toEqual([dlg(D4)]);
    expect(await c.say('Αύγουστος')).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '40,00', 'Αύγουστος 2026'))]);
  });
  it('only such a word names a tenant: «ενοίκιο Μάιος 317 Αύγουστο» → ΜΑΙΟΣ, August; «ενοίκιο Μάιος 317» → ΜΑΙΟΣ, the month asked', async () => {
    const c = chat({ people: MAIOS });
    expect(await c.say('ενοίκιο Μάιος 317 Αύγουστο')).toEqual([dlg(D1('ΜΑΙΟΣ', '317,00', 'Αύγουστος 2026'))]);
    const d = chat({ people: MAIOS });
    VS._clearAll();
    expect(await d.say('ενοίκιο Μάιος 317')).toEqual([dlg(D4)]);
    expect(await d.say('Αύγουστο')).toEqual([dlg(D1('ΜΑΙΟΣ', '317,00', 'Αύγουστος 2026'))]);
  });
  it('to «Ποιον αφορά;» such a word may be the answer', async () => {
    const c = chat({ people: SARANTA });
    await c.say('ενοίκιο 317 Αύγουστος');
    expect(await c.say('Σαράντα')).toEqual([dlg(D1('ΣΑΡΑΝΤΑ', '317,00', 'Αύγουστος 2026'))]);
  });
});

describe('W10: in the spoken bare form the exact word belongs to the tenant who wins', () => {
  const XEN = [...PEOPLE, { id: 'x1', name: 'ΞΕΝΟΣ ΛΗ' }, { id: 'x2', name: 'ΞΕΝΟΦ ΔΟΚΙΜΗ' }];
  it('«ΞΕΝΟΣ ΔΟΚΙΜ ΤΡΙΑΚΟΣΙΑ ΜΑΙΟΣ» → no command', async () => {
    const c = chat({ people: XEN });
    c.st.recognize = (mode) => heard(mode, 'ΞΕΝΟΣ ΔΟΚΙΜ ΤΡΙΑΚΟΣΙΑ ΜΑΙΟΣ');
    expect(await c.speak()).toEqual([dlg(D8)]);
  });
  it('«ΞΕΝΟΦ ΔΟΚΙΜ ΤΡΙΑΚΟΣΙΑ ΜΑΙΟΣ» → ΞΕΝΟΦ ΔΟΚΙΜΗ', async () => {
    const c = chat({ people: XEN });
    c.st.recognize = (mode) => heard(mode, 'ΞΕΝΟΦ ΔΟΚΙΜ ΤΡΙΑΚΟΣΙΑ ΜΑΙΟΣ');
    expect(await c.speak()).toEqual([dlg(D3)]);
    c.st.recognize = (mode) => heard(mode, 'ΤΡΙΑΚΟΣΙΑ', 300);
    // (EARS-B) the month read out of the spoken command is asked again before the confirmation
    expect(await c.speak()).toEqual([dlg(D4)]);
    expect(await c.say('Μάιος')).toEqual([dlg(D1('ΞΕΝΟΦ ΔΟΚΙΜΗ', '300,00', 'Μάιος 2026'))]);
  });
});

describe('T2 on a recogniser\'s text: its lists still decide there', () => {
  it.each(['Ο ΘΗΤΑ ΔΕΝ ΠΛΗΡΩΣΕ ΤΡΙΑΚΟΣΙΑ ΤΟΝ ΜΑΙΟ', 'Ο ΘΗΤΑ ΠΛΗΡΩΣΕ ΤΡΙΑΚΟΣΙΑ ΤΟ ΡΕΥΜΑ ΤΟΝ ΜΑΙΟ'])(
    'spoken «%s» is not a command',
    async (transcript) => {
      const c = chat();
      c.st.recognize = (mode) => heard(mode, transcript);
      expect(await c.speak()).toEqual([dlg(D8)]);
    }
  );
});

// ── AMENDMENT 4 (after the closing check) ───────────────────────────────────

const unchangedInEveryState = (said) =>
  it.each(STATES)(`%s: «${said}» changes no piece`, async (_s, open, again) => {
    const c = chat();
    for (const m of open) await c.say(m);
    const before = JSON.stringify(VS.activeSession(REALM.realmId, T0).slots);
    expect(await c.say(said)).toEqual([dlg(again)]);
    expect(JSON.stringify(VS.activeSession(REALM.realmId, T0).slots)).toBe(before);
    expect(c.st.samples).toEqual([]);
  });

describe('Z1: a word that mixes digits and letters is not a number', () => {
  it('«Ο Ζήτα πλήρωσε 427wifi Μάιος» → the bills lane', async () => {
    const c = chat();
    expect(await c.say('Ο Ζήτα πλήρωσε 427wifi Μάιος')).toEqual([['bills', B1]]);
  });
  unchangedInEveryState('Ο Ζήτα πλήρωσε 427wifi Μάιος');
  it.each([
    ['317€', '317,00'],
    ['€317', '317,00'],
    ['1.200,50', '1.200,50'],
    ['317,00€', '317,00']
  ])('«%s» stays an amount', async (amount, printed) => {
    const c = chat();
    expect(await c.say(`ενοίκιο Θήτα ${amount} Μάιος`)).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', printed, 'Μάιος 2026'))]);
  });
});

describe('Z2: the checks see the words that punctuation glues together', () => {
  const FIVE = [
    'δεν,πλήρωσε το ενοίκιο Ζήτα 427 Μάιος',
    'μην—βάλεις ενοίκιο Ζήτα 427 Μάιος',
    'δε/θα πληρώσει ενοίκιο Ζήτα 427 Μάιος',
    'ενοίκιο Ζήτα 427 — μη/ναι Μάιος',
    'enoikio Zita 427 Maios min to peraseis'
  ];
  it.each(FIVE)('«%s» → the bills lane', async (said) => {
    const c = chat();
    expect(await c.say(said)).toEqual([['bills', B1]]);
  });
  for (const said of FIVE) unchangedInEveryState(said);
  it('a name with a dash and an amount with separators read as before', async () => {
    const c = chat({ people: [...PEOPLE, { id: 'd1', name: 'ΑΛΦΑ-ΒΗΤΑ ΓΑΜΑ' }] });
    expect(await c.say('ενοίκιο Άλφα-Βήτα Γάμα 1.200,50 Μάιος')).toEqual([
      dlg(D1('ΑΛΦΑ-ΒΗΤΑ ΓΑΜΑ', '1.200,50', 'Μάιος 2026'))
    ]);
  });
});

describe('Z3: the abandoned sample of W5 is stored once', () => {
  const runWiring = async (updates) => {
    let offset = 0;
    const results = [];
    for (let tick = 0; tick < 3; tick++) {
      // eslint-disable-next-line no-await-in-loop
      results.push(
        await scanTelegramInbox({
          findTelegramRealms: async () => [REALM],
          getOffset: async () => offset,
          setOffset: async (_r, id) => {
            offset = id;
          },
          getUpdates: async (_t, from) => updates.filter((u) => u.update_id >= from)
        })
      );
    }
    return results;
  };
  const at = () => Math.floor(Date.now() / 1000);
  const msg = (id, text) => ({ update_id: id, message: { message_id: id, date: at(), chat: { id: 777 }, text } });
  it('the write commits and answers with an error: the retry leaves ONE abandoned row', async () => {
    db.tenants = [
      { _id: 'p4', name: 'ΔΟΚΙΜΗ ΣΙΓΜΑ', realmId: REALM.realmId },
      { _id: 'p5', name: 'ΖΗΤΑ ΜΑΡΤΙΝΟΣ', realmId: REALM.realmId }
    ];
    await runWiring([msg(1, 'ενοίκιο Σίγμα 343 Αύγουστος')]);
    db.commitThenThrow = 1;
    const r = await runWiring([msg(1, 'ενοίκιο Σίγμα 343 Αύγουστος'), msg(2, 'ενοίκιο Ζήτα 427 Μάιος')]);
    expect(r[0].errors).toBe(1); // the first try failed, the retry went through
    expect(db.items.filter((d) => d.status === 'abandoned').map((d) => d.voiceCommand.telegramMessageIds)).toEqual([[1]]);
  });
  it('a throw before the insert still recovers', async () => {
    db.tenants = [
      { _id: 'p4', name: 'ΔΟΚΙΜΗ ΣΙΓΜΑ', realmId: REALM.realmId },
      { _id: 'p5', name: 'ΖΗΤΑ ΜΑΡΤΙΝΟΣ', realmId: REALM.realmId }
    ];
    await runWiring([msg(1, 'ενοίκιο Σίγμα 343 Αύγουστος')]);
    let failOnce = true;
    const real = db.items.push.bind(db.items);
    db.items.push = (...d) => {
      if (failOnce && d[0].status === 'abandoned') {
        failOnce = false;
        throw new Error('mongo down');
      }
      return real(...d);
    };
    await runWiring([msg(1, 'ενοίκιο Σίγμα 343 Αύγουστος'), msg(2, 'ενοίκιο Ζήτα 427 Μάιος')]);
    expect(db.items.filter((d) => d.status === 'abandoned')).toHaveLength(1);
  });
});

describe('Z4: a «ναι» validates only a confirmation Telegram accepted', () => {
  it('the replacement\'s confirmation was refused: «ναι» re-sends it and stores nothing; once delivered, «ναι» validates', async () => {
    const c = chat();
    expect(await c.say('ενοίκιο Σίγμα 343 Αύγουστος 2026')).toEqual([dlg(D1('ΔΟΚΙΜΗ ΣΙΓΜΑ', '343,00', 'Αύγουστος 2026'))]);
    c.st.failSend = true;
    const ZETA = D1('ΖΗΤΑ ΜΑΡΤΙΝΟΣ', '427,00', 'Μάιος 2025');
    const ZETA_PLAIN = ZETA.replace('Πατήστε «Ναι» ή «Όχι», ή απαντήστε γραπτά ή φωνητικά.', 'Απαντήστε «ναι» ή «όχι» (γραπτά ή φωνητικά).');
    expect(await c.say('ενοίκιο Ζήτα 427 Μαΐου 2025')).toEqual([dlg(ZETA), dlg(ZETA_PLAIN)]); // refused by Telegram
    c.st.failSend = false;
    expect(await c.say('ναι')).toEqual([dlg(ZETA)]); // sent again, nothing validated
    expect(c.st.samples.map((s) => s.outcome)).toEqual(['abandoned']);
    expect(await c.say('ναι')).toEqual([dlg(D5)]);
    expect(slots(c.st.samples)).toEqual([
      { outcome: 'abandoned', person: 'ΔΟΚΙΜΗ ΣΙΓΜΑ', amount: 343, month: 8, year: 2026 },
      { outcome: 'validated', person: 'ΖΗΤΑ ΜΑΡΤΙΝΟΣ', amount: 427, month: 5, year: 2025 }
    ]);
  });
  it('a spoken «ναι» to a refused confirmation validates nothing either', async () => {
    const c = chat();
    c.st.failSend = true;
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    c.st.failSend = false;
    c.st.recognize = (mode) => (mode === 'yesno' ? heard('yesno', 'ΝΑΙ', 'yes') : heard(mode, 'ΝΑΙ'));
    expect(await c.speak()).toEqual([dlg(D1('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Αύγουστος 2026'))]);
    expect(c.st.samples).toEqual([]);
  });
});

describe('Z5: W4 looks at the payment words', () => {
  unchangedInEveryState('ενοίκιο κοινόχρηστα Σίγμα 555 Μάιος;');
  unchangedInEveryState('πλήρωσε τα κοινόχρηστα και το ενοίκιο Σίγμα 555 Μάιος;');
});

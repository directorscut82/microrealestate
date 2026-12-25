/* eslint-env node, jest */
/**
 * EXEC-1b-B2b: the bot's switch takes effect with the next message. The scanner's REAL wiring
 * answers the dialogue's «is the switch on?» (`executeMode`) from the organisation as it is
 * STORED at the moment it is asked, read through the REAL Realm model: a switch saved while a
 * pass is held in its long poll counts for the very next message or press, and the bot and the
 * Settings screen (`GET /realms`, the same model) say the same for every stored value.
 *
 * The database layer is a stand-in UNDER the real model (the driver's `findOne` / `find` of the
 * realms collection, so mongoose casts what it returns as it casts a real answer). The pass is
 * the REAL `scanTelegramInbox`, with the REAL `_findTelegramRealms` and the REAL `_defaultDeps`
 * wiring. The dialogue is a recorder that asks as the real one does (at every message and every
 * press, `executeMode(realm.realmId)`); what the dialogue does with the answer (Y1: an answer
 * that changed ends the dialogue, a throw is not EXECUTE) is voiceDialogueExecute's and
 * voiceDialogueAct's. Synthetic organisation only.
 */
import { jest } from '@jest/globals';

const ORG = '64b0000000000000000b2b01';
const ME = 'dokimi.alfa@example.invalid';
const PATH = 'thirdParties.telegram.recordRentPayments';
// the organisation as the database holds it (its Telegram settings), the reads it served
const db = { telegram: {}, gone: false, failReads: 0, reads: [] };
// each time the dialogue asked: [what it was handling, the answer or 'threw']
const asked = [];
const hook = { afterAsk: null };
let ObjectId;
let Realm;
let scanTelegramInbox;
let checkOrganization;
let realmManager;

/** What PATCH /realms/:id stores — or, for a value no request accepts, a write straight into the database. */
function store(value) {
  db.telegram = { selected: true, botToken: 'tok', adminChatId: '777' };
  if (value !== undefined) db.telegram.recordRentPayments = value;
}
const raw = () => ({
  _id: new ObjectId(ORG),
  name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
  members: [{ name: 'ΔΟΚΙΜΗ ΑΛΦΑ', email: ME, role: 'administrator' }],
  thirdParties: { telegram: structuredClone(db.telegram) }
});

beforeAll(async () => {
  const real = await import('@microrealestate/common');
  ObjectId = (await import('mongoose')).default.Types.ObjectId;
  Realm = real.Collections.Realm;
  // the driver under the real model
  Realm.collection.findOne = (filter, options, cb) => {
    db.reads.push({ filter, options });
    if (db.failReads > 0) {
      db.failReads--;
      return cb(new Error('mongo down'));
    }
    cb(null, !db.gone && String(filter._id) === ORG ? raw() : null);
  };
  Realm.collection.find = (filter, options, cb) => cb(null, { toArray: (done) => done(null, db.gone ? [] : [raw()]) });
  jest.unstable_mockModule('../jobs/voicecommandhandler.js', () => ({
    handleVoiceCommand: async (realm, msg, deps) => {
      const what = 'press' in msg ? 'press' : 'expire' in msg ? 'expire' : msg.text;
      let answer;
      try {
        answer = await deps.executeMode(realm.realmId);
      } catch {
        answer = 'threw';
      }
      asked.push([what, answer]);
      await hook.afterAsk?.(what);
      return true;
    }
  }));
  // the stored bot token is not ciphered in this test; everything else of the package is real
  jest.unstable_mockModule('@microrealestate/common', () => ({ ...real, Crypto: { encrypt: (v) => v, decrypt: (v) => v } }));
  ({ scanTelegramInbox } = await import('../jobs/telegramInboxScanner.js'));
  ({ checkOrganization } = (await import('@microrealestate/common')).Middlewares);
  realmManager = await import('../managers/realmmanager.js');
});

let offset;
let nextId;
beforeEach(() => {
  Object.assign(db, { gone: false, failReads: 0, reads: [] });
  store(undefined);
  asked.length = 0;
  hook.afterAsk = null;
  offset = 0;
  nextId = 1;
});

const text = (t) => ({ update_id: nextId++, message: { message_id: 500 + nextId, date: 0, chat: { id: 777 }, from: { id: 1 }, text: t } });
const press = () => ({
  update_id: nextId++,
  callback_query: { id: `q${nextId}`, from: { id: 1 }, message: { message_id: 400, chat: { id: 777 } }, data: 'vc:AbCdEfGhIjKl:y' }
});
/** One pass of the poller: it loads its list, then its long poll is held (`during`), then the updates are handled. */
async function pass(updates, during) {
  const r = await scanTelegramInbox({
    now: () => new Date(),
    getOffset: async () => offset,
    setOffset: async (_r, id) => {
      offset = id;
    },
    getUpdates: async () => {
      await during?.();
      return updates;
    },
    hasInboxItem: async () => false,
    createInboxItem: async () => 'x'
  });
  expect(r).toMatchObject({ realms: 1, updates: updates.length, errors: 0 });
}

/** The value of the switch exactly as GET /realms answers it for the organisation (the Settings screen's). */
async function screenSays() {
  const req = { headers: { authorization: 'Bearer t' }, cookies: {}, user: { type: 'user', email: ME }, path: '/realms' };
  let passed = false;
  await checkOrganization()(req, {}, () => {
    passed = true;
  });
  expect(passed).toBe(true);
  const res = {};
  res.json = (b) => (res.body = b);
  realmManager.all(req, res);
  return res.body.find((r) => r._id === ORG)?.thirdParties?.telegram?.recordRentPayments;
}

describe('must-holds 1 to 4: the switch as STORED when the dialogue asks, not as the pass loaded it', () => {
  it('1: stored ON during the long poll of a pass that loaded it OFF: the next command is asked in EXECUTE', async () => {
    store(false);
    await pass([text('ενοίκιο Θήτα 100 Δεκέμβριος μεταφορά')], () => store(true));
    expect(asked).toEqual([['ενοίκιο Θήτα 100 Δεκέμβριος μεταφορά', true]]);
  });

  it('2: stored OFF during the long poll of a pass that loaded it ON: the next command is a rehearsal', async () => {
    store(true);
    await pass([text('ενοίκιο Θήτα 100 Δεκέμβριος μεταφορά')], () => store(false));
    expect(asked).toEqual([['ενοίκιο Θήτα 100 Δεκέμβριος μεταφορά', false]]);
  });

  it('3: OFF between an EXECUTE confirmation and its yes (pressed, and typed): both are asked OFF', async () => {
    store(true);
    await pass([text('ενοίκιο Θήτα 100 Δεκέμβριος μεταφορά')]);
    await pass([press(), text('ναι')], () => store(false));
    expect(asked).toEqual([
      ['ενοίκιο Θήτα 100 Δεκέμβριος μεταφορά', true],
      ['press', false],
      ['ναι', false]
    ]);
  });

  it('3: OFF saved between two updates of ONE batch, no new pass: the press after it is asked OFF', async () => {
    store(true);
    hook.afterAsk = (what) => {
      if (what !== 'press') store(false);
    };
    await pass([text('ενοίκιο Θήτα 100 Δεκέμβριος μεταφορά'), press(), text('ναι')]);
    expect(asked).toEqual([
      ['ενοίκιο Θήτα 100 Δεκέμβριος μεταφορά', true],
      ['press', false],
      ['ναι', false]
    ]);
  });

  it('4: ON between a rehearsal confirmation and its yes: the yes is asked ON (the dialogue\'s Y1 ends the rehearsal)', async () => {
    store(false);
    await pass([text('ενοίκιο Θήτα 100 Δεκέμβριος μεταφορά')]);
    await pass([text('ναι')], () => store(true));
    expect(asked).toEqual([
      ['ενοίκιο Θήτα 100 Δεκέμβριος μεταφορά', false],
      ['ναι', true]
    ]);
  });

  it('every ask is ONE read of the organisation by its _id, of the switch only', async () => {
    store(true);
    await pass([text('ενοίκιο Θήτα 100 Δεκέμβριος'), press(), text('ναι')]);
    expect(db.reads).toHaveLength(3);
    for (const { filter, options } of db.reads) {
      expect(Object.keys(filter)).toEqual(['_id']);
      expect(String(filter._id)).toBe(ORG);
      expect(options.projection).toEqual({ [PATH]: 1 });
    }
  });
});

describe('must-hold 5: the bot and the screen agree for every stored value', () => {
  it.each([
    ['absent', undefined, false],
    ['false', false, false],
    ['null', null, false],
    ['true', true, true],
    // no request can store these (both refuse a non-boolean); written straight into the database
    ['the text «true»', 'true', true],
    ['the number 1', 1, true],
    ['the text «false»', 'false', false],
    ['the number 0', 0, false]
  ])('%s: what GET /realms answers, and EXECUTE exactly when that is true', async (_n, value, on) => {
    store(value);
    const screen = await screenSays();
    expect(screen === true).toBe(on);
    await pass([text('ενοίκιο Θήτα 100 Δεκέμβριος')]);
    expect(asked).toEqual([['ενοίκιο Θήτα 100 Δεκέμβριος', screen === true]]);
  });

  it('the read fails: the ask throws (never EXECUTE); the next message, the read working again, is asked normally', async () => {
    store(true);
    db.failReads = 1;
    await pass([text('ενοίκιο Θήτα 100 Δεκέμβριος'), press(), text('ναι')]);
    expect(asked).toEqual([
      ['ενοίκιο Θήτα 100 Δεκέμβριος', 'threw'],
      ['press', true],
      ['ναι', true]
    ]);
  });

  it('the read fails at the yes of an EXECUTE confirmation: that ask throws', async () => {
    store(true);
    await pass([text('ενοίκιο Θήτα 100 Δεκέμβριος')]);
    await pass([press()], () => {
      db.failReads = 1;
    });
    expect(asked).toEqual([
      ['ενοίκιο Θήτα 100 Δεκέμβριος', true],
      ['press', 'threw']
    ]);
  });

  it('the organisation is not found at the ask: not EXECUTE', async () => {
    store(true);
    await pass([text('ενοίκιο Θήτα 100 Δεκέμβριος')], () => {
      db.gone = true;
    });
    expect(asked).toEqual([['ενοίκιο Θήτα 100 Δεκέμβριος', false]]);
  });
});

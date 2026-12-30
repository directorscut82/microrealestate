/* eslint-env node, jest */
/**
 * EARS-C: a tenant named by a word that sounds like a number is asked again BEFORE the bot confirms.
 *
 * The recogniser writes «διακόσια» as «ΔΙΑΚΟΣ ΓΙΑ»; «ΔΙΑΚΟΣ» is only a near number word, and with a
 * tenant ΔΙΑΚΟΣ ΖΗΤΑ it names him and beats the real name said beside it («ΣΑΡΑΝΤΗ»).
 *   · every message is read exactly as before, the name included;
 *   · ONE mark, stored with the dialogue: «the tenant now held was named by a word of a spoken
 *     free-text message that sounds like a number» (split: the word joined with a short next word
 *     reads as a number word; rival: the word is a near number word and another word of the
 *     message names a tenant too). Set when such a name is taken, cleared whenever the tenant is
 *     given again or replaced; never set by typed text nor by the answer to the gate's own question;
 *   · THE GATE: where the confirmation (switch on: the quote «Ναι» records) would be shown, a marked
 *     dialogue is asked «Ποιον αφορά;» and is put where «Όχι» → «Όνομα» puts it; it comes before the
 *     cut amount's gate (EARS-A2) and the heard month's (EARS-B).
 * The parity table below holds the gate against the tree's own «Όχι» → «Όνομα».
 *
 * Clock: 22/12/2026 12:00 Athens. Names and figures are invented, the speech synthetic.
 */
import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

let VS;
let G;
let handleVoiceCommand;
let RealInboxItem;
/** The scanner's REAL `_saveVoiceSample`, cut out of its source and run against a stand-in collection. */
let scannerWriter;

beforeAll(async () => {
  VS = await import('../managers/voicesession.js');
  G = await import('../utils/greekmatch.js');
  ({ handleVoiceCommand } = await import('../jobs/voicecommandhandler.js'));
  RealInboxItem = (await import('@microrealestate/common')).Collections.InboxItem;
  const scanner = fs.readFileSync(path.join(HERE, '../jobs/telegramInboxScanner.ts'), 'utf8');
  const start = scanner.indexOf('async function _saveVoiceSample(');
  const ts = scanner.slice(start, scanner.indexOf('\n}\n', start) + 2);
  const js = createRequire(import.meta.url)('esbuild').transformSync(ts, { loader: 'ts', format: 'esm', target: 'node20' }).code;
  scannerWriter = (written) =>
    // eslint-disable-next-line no-new-func
    new Function('Collections', `${js}\nreturn _saveVoiceSample;`)({
      InboxItem: {
        create: async (doc) => written(doc),
        updateOne: async (_filter, update) => {
          written(update.$set);
          return { matchedCount: 1 };
        }
      }
    });
});

beforeEach(() => VS._clearAll());

const NOW = Date.parse('2026-12-22T10:00:00.000Z');
const PEOPLE = [
  { id: 't1', name: 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ' },
  { id: 't2', name: 'ΔΙΑΚΟΣ ΖΗΤΑ' },
  { id: 't3', name: 'ΘΗΤΑ ΩΜΕΓΑΣ' }
];
const NAMES = { t1: 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ', t2: 'ΔΙΑΚΟΣ ΖΗΤΑ', t3: 'ΘΗΤΑ ΩΜΕΓΑΣ', t4: 'ΛΑΜΔΑ ΑΛΦΑ', t5: 'ΛΑΜΔΑ ΒΗΤΑ' };
const TIED = [...PEOPLE, { id: 't4', name: 'ΛΑΜΔΑ ΑΛΦΑ' }, { id: 't5', name: 'ΛΑΜΔΑ ΒΗΤΑ' }];
const REALM = { realmId: 'org-n', botToken: 'tok' };
const NAME_Q = 'Ποιον αφορά; Πείτε ή γράψτε το όνομα.';
const AMOUNT_Q = 'Ποιο είναι το ποσό; Πείτε σκέτο το ποσό (π.χ. «τριακόσια πενήντα») ή γράψτε το με ψηφία (π.χ. 350 ή 80,50).';
const CUT_GATE = AMOUNT_Q + ' Η ηχογράφηση κόπηκε — πείτε το ξανά.';
const MONTH_Q = 'Για ποιον μήνα;';
const METHOD_Q = 'Μέθοδος πληρωμής:';
const CONFIRM = (amount, name = 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ', month = 'Δεκέμβριος 2026') =>
  `Επιβεβαιώστε: καταβολή ενοικίου — ${name}, ${amount}\u00a0€, ${month}. Πατήστε «Ναι» ή «Όχι», ή απαντήστε γραπτά ή φωνητικά. Δοκιμαστική λειτουργία: δεν θα καταχωρηθεί τίποτα αυτόματα.`;
const QUOTE = (amount, name = 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ', month = 'Δεκέμβριος 2026', method = 'μεταφορά') =>
  new RegExp(`^Επιβεβαιώστε την καταβολή ενοικίου:\\n${name}\\n${amount}\u00a0€ · ${month} · ${method}`);

const voiceCmd = (transcript) => ({ ok: true, mode: 'command', transcript, value: null, p: 0, lr: null, accept: false, reason: 'transcript', nFrames: 90, ms: 300 });
const amountNote = (value, transcript, extra) => ({ ok: true, mode: 'amount', transcript, value, p: 0.99, lr: -3, accept: true, reason: 'rank', nFrames: 31, truncMargin: null, truncAlt: null, ms: 300, ...extra });
const monthNote = (value, transcript, extra) => ({ ok: true, mode: 'month', transcript, value, p: 0.99, lr: -2, accept: true, reason: 'rank', nFrames: 40, ms: 300, ...extra });
const yesNo = (value, transcript, accept = true) => ({ ok: true, mode: 'yesno', transcript, value, p: 0.99, lr: -2, accept, reason: 'rank', nFrames: 20, ms: 300 });
const spoken = (transcript) => ({ r: voiceCmd(transcript) });
/** «… Σαράντη διακόσια πενήντα (Δεκέμβριος)», «διακόσια» heard «ΔΙΑΚΟΣ ΓΙΑ»: ΔΙΑΚΟΣ ΖΗΤΑ named (split and rival) */
const OPEN_SPLIT = spoken('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΣΑΡΑΝΤΗ ΔΙΑΚΟΣ ΓΙΑ ΠΕΝΗΝΤΑ');
const OPEN_SPLIT_DEC = spoken('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΣΑΡΑΝΤΗ ΔΙΑΚΟΣ ΓΙΑ ΠΕΝΗΝΤΑ ΔΕΚΕΜΒΡΙΟΣ');
/** the split alone (no other name in the message) */
const OPEN_SPLIT_ONLY = spoken('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΔΙΑΚΟΣ ΓΙΑ ΠΕΝΗΝΤΑ');
/** the rival alone (the near number word beside the real name, no short word after it) */
const OPEN_RIVAL_ONLY = spoken('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΣΑΡΑΝΤΗ ΔΙΑΚΟΣ ΠΕΝΗΝΤΑ');
/** a near number word that is the only name: not marked */
const OPEN_LONE = spoken('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΔΙΑΚΟΣ');
/** an ordinary name (with a short word after it): not marked */
const OPEN_ORDINARY = spoken('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΘΗΤΑ ΓΙΑ');
/** a spoken opener with no tenant: today's code asks who */
const OPEN_NOBODY = spoken('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ');
const SPOKEN_250 = { r: amountNote(250, 'ΔΙΑΚΟΣΙΑ ΠΕΝΗΝΤΑ') };
const DEC = { r: monthNote(12, 'ΔΕΚΕΜΒΡΙΟΣ') };
/** the cut amount of EARS-A2: «ογδόντα [επτά]» cut after «ογδόντα» */
const CUT_80 = { r: amountNote(80, 'ΟΓΔΟΝΤΑ', { truncMargin: -1.2, truncAlt: 87 }) };

/**
 * The pending command's record as the scanner writes it (`_saveVoiceSample`,
 * jobs/telegramInboxScanner.ts; the anchor test below holds the two together), cast through the
 * REAL InboxItem schema: a path it does not declare is dropped, as mongoose strict mode drops it.
 */
function recordOf(s) {
  const doc = new RealInboxItem({
    realmId: s.realmId,
    source: 'telegram',
    kind: 'voiceCommand',
    status: 'awaiting_confirmation',
    voiceCommand: {
      intent: s.slots.intent,
      personId: s.slots.person?.id,
      personName: s.slots.person?.name,
      personConfidence: s.slots.person?.confidence,
      amount: s.slots.amount?.value,
      amountSource: s.slots.amount?.source,
      month: s.slots.month,
      year: s.slots.year,
      transcript: s.transcript,
      telegramFileIds: s.fileIds,
      telegramMessageIds: s.messageIds,
      decodes: s.decodes,
      corrections: s.corrections,
      outcome: s.outcome,
      dialogueId: s.id,
      asked: s.asked,
      nonce: s.nonce,
      confirmationMessageId: s.confirmationMessageId,
      senderId: s.senderId,
      expiresAt: new Date(s.expiresAt),
      confirmationDelivered: s.confirmationDelivered,
      chatId: s.chatId,
      ...(s.cutAmount ? { cutAmount: true } : {}),
      ...(s.heardMonth ? { heardMonth: true } : {}),
      ...(s.monthGateAsked && !s.outcome && s.asked === 'month' ? { monthGateAsked: true } : {}),
      ...(s.numberName ? { numberName: true } : {}),
      ...(s.nameGateAsked && !s.outcome && s.asked === 'person' ? { nameGateAsked: true } : {}),
      ...(s.executeOrg ? { executeOrg: true, spoken: s.spoken } : {}),
      ...(s.mode === 'execute'
        ? { mode: s.mode, method: s.slots.method, candidates: s.candidates, buttonsDelivered: s.buttonsDelivered, quote: s.quote }
        : {})
    },
    createdDate: new Date(NOW),
    updatedDate: new Date(NOW)
  });
  return JSON.parse(JSON.stringify(doc.toObject()));
}

async function writtenByScanner(s) {
  let doc;
  await scannerWriter((d) => (doc = d))(s);
  const cast = new RealInboxItem({ realmId: s.realmId, source: 'telegram', kind: 'voiceCommand', status: doc.status, voiceCommand: doc.voiceCommand, createdDate: new Date(NOW), updatedDate: new Date(NOW) });
  return JSON.parse(JSON.stringify(cast.toObject()));
}

/**
 * Messages and presses through the real handler. Telegram numbers the chat's messages, the bot's
 * among them, in one rising sequence: so does `n` here. `execute`: the organisation's switch is
 * on (the quote is the look's input as it is, so the confirmation shows what «Ναι» would record).
 * `writer`: the record as the scanner's own writer makes it.
 */
function harness({ execute = false, lag = 0, pressTick = 1000, people = PEOPLE, writer = false } = {}) {
  let n = 100;
  let clock = NOW;
  let skew = lag;
  const said = [];
  const saved = [];
  const queue = [];
  const looks = [];
  const store = { record: null, rows: new Map() };
  const deps = {
    now: () => new Date(clock + skew),
    newId: () => `s-${n}`,
    downloadFileById: async () => Buffer.from('ogg'),
    recognize: async () => queue.shift(),
    peopleForRealm: async () => people,
    sendReply: async (_t, _c, text, buttons) => {
      n++;
      said.push({ id: n, text, buttons: buttons || null });
      return n;
    },
    removeButtons: async (_t, _c, id) => {
      const m = said.find((x) => x.id === id);
      if (m) m.buttons = null;
    },
    answerPress: async (_t, _id, text) => {
      if (text) said.push({ id: null, text, buttons: null });
    },
    saveSample: async (s) => {
      const row = writer ? await writtenByScanner(s) : recordOf(s);
      store.rows.set(s.id, row);
      if (!s.outcome) store.record = row;
      else {
        store.record = null;
        saved.push(structuredClone(s));
      }
      return true;
    },
    sampleExists: async () => false,
    pendingSession: async (_r, nonce) =>
      store.record && (!nonce || store.record.voiceCommand.nonce === nonce) ? VS.sessionFromRecord(store.record) : null,
    ...(execute
      ? {
          executeMode: async () => true,
          previewPayment: async (_r, input) => {
            looks.push(input);
            return { quote: { ...input, label: NAMES[input.tenantId], date: '22/12/2026', beforeCents: 0, afterCents: 0, attribution: [] } };
          }
        }
      : {})
  };
  const last = () => said[said.length - 1]?.text;
  return {
    said,
    saved,
    store,
    looks,
    deps,
    session: () => VS.activeSession(REALM.realmId, clock),
    /** The api starts again: the dialogues in memory are gone, the records stay. */
    restart: () => VS._clearAll(),
    tick: (ms) => {
      clock += ms;
    },
    lag: (ms) => {
      skew = ms;
    },
    clock: () => clock,
    processed: () => clock + skew,
    async send(m) {
      n++;
      clock += 1000;
      const msg = { message_id: n, date: Math.floor(clock / 1000), chat: { id: 777 }, from: { id: 1 } };
      if (m && typeof m === 'object' && 'r' in m) {
        queue.push(m.r);
        msg.voice = { file_id: `v${n}` };
      } else msg.text = m;
      const from = said.length;
      await handleVoiceCommand(REALM, msg, deps);
      return said.length > from ? last() : null;
    },
    /** A press on the last message that shows a button of that label. */
    async press(label) {
      clock += pressTick;
      const m = [...said].reverse().find((x) => x.buttons?.some((b) => b.text === label));
      if (!m) throw new Error(`no button «${label}» is shown`);
      const data = m.buttons.find((b) => b.text === label).data;
      const from = said.length;
      await handleVoiceCommand(REALM, { press: { id: `cq${n}`, from: { id: 1 }, message: { message_id: m.id, chat: { id: 777 } }, data } }, deps);
      return said.length > from ? last() : null;
    },
    expire: () => handleVoiceCommand(REALM, { expire: true }, deps)
  };
}
/** What the dialogue holds, as the confirmation would print it. */
const held = (h) => {
  const s = h.session();
  return s && { asked: s.asked, person: s.slots.person?.id, amount: s.slots.amount?.value, month: s.slots.month, year: s.slots.year, method: s.slots.method };
};
/** The split opener, its amount and month typed (and the method): the gate's question. */
const toGate = async (h, { execute = false, opener = OPEN_SPLIT, amount = '250' } = {}) => {
  expect(await h.send(opener)).toBe(AMOUNT_Q);
  let r = await h.send(amount);
  if (r === MONTH_Q) r = await h.send('Δεκέμβριος');
  if (execute) {
    expect(r).toBe(METHOD_Q);
    r = await h.press('Μεταφορά');
  }
  expect(r).toBe(NAME_Q);
  return h;
};

describe('the reading is today\'s: the word that sounds like a number names the tenant as before', () => {
  it.each([
    ['the split command', 'ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΣΑΡΑΝΤΗ ΔΙΑΚΟΣ ΓΙΑ ΠΕΝΗΝΤΑ ΔΕΚΕΜΒΡΙΟΣ', { person: 't2', month: 12, command: true }],
    ['the split alone', 'ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΔΙΑΚΟΣ ΓΙΑ ΠΕΝΗΝΤΑ', { person: 't2', month: undefined, command: true }],
    ['the rival alone', 'ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΣΑΡΑΝΤΗ ΔΙΑΚΟΣ ΠΕΝΗΝΤΑ', { person: 't2', month: undefined, command: true }],
    ['a correction «ΣΑΡΑΝΤΗ ΔΙΑΚΟΣ ΓΙΑ»', 'ΣΑΡΑΝΤΗ ΔΙΑΚΟΣ ΓΙΑ', { person: 't2', month: undefined, command: false }],
    ['a sentence «ΠΛΗΡΩΣΕ Ο ΣΑΡΑΝΤΗΣ ΤΡΑΚΟ ΙΑ ΔΕΚΕΜΒΡΙΟΣ»', 'ΠΛΗΡΩΣΕ Ο ΣΑΡΑΝΤΗΣ ΤΡΑΚΟ ΙΑ ΔΕΚΕΜΒΡΙΟΣ', { person: 't1', month: 12, command: false }]
  ])('%s: the tenant, the month and whether it is a command are today\'s', (_n, text, want) => {
    const r = VS.extractSlots({ text, source: 'voice' }, PEOPLE, NOW);
    expect({ person: r.person?.id, month: r.month, command: VS.isCommand(r) }).toEqual(want);
    expect(r.amount).toBeUndefined();
  });
  it('the split command\'s tenant is held at the gate, not dropped nor replaced', async () => {
    const h = harness();
    expect(await h.send(OPEN_SPLIT_DEC)).toBe(AMOUNT_Q);
    expect(held(h)).toEqual({ asked: 'amount', person: 't2', amount: undefined, month: 12, year: 2026, method: undefined });
    expect(await h.send('250')).toBe(NAME_Q);
    expect(held(h)).toEqual({ asked: 'person', person: 't2', amount: 250, month: 12, year: 2026, method: undefined });
  });
});

describe('the recognisers (they read, they change no reading)', () => {
  const w = (t) => G.words(t);
  it.each([
    ['ΔΙΑΚΟΣ', 'ΓΙΑ', true],
    ['ΤΡΙΑΚΟΣ', 'ΘΑ', true],
    ['ΕΞΑΚΟΣ', 'ΙΑ', true],
    ['ΔΙΑΚΟΣ', 'ΠΕΝΗΝΤΑ', false],
    ['ΘΗΤΑ', 'ΓΙΑ', false],
    ['ΣΑΡΑΝΤΗ', 'ΔΙΑΚΟΣ', false]
  ])('split: «%s %s» → %s', (a, b, want) => {
    expect(G.splitNumberWord(w(a)[0], w(b)[0])).toBe(want);
  });
  it('split: no word after it, or a word of more than four letters: not a split', () => {
    expect(G.splitNumberWord(w('ΔΙΑΚΟΣ')[0], undefined)).toBe(false);
    expect(G.splitNumberWord(w('ΔΙΑΚΟΣ')[0], w('ΓΙΑΑΑ')[0])).toBe(false);
  });
});

describe('the mark is set by a tenant named by a word that sounds like a number in a spoken message, and only so', () => {
  it('set by a spoken command (both rules)', async () => {
    const h = harness();
    await h.send(OPEN_SPLIT);
    expect(h.session().numberName).toBe(true);
  });
  it('set by a spoken command, the split alone', async () => {
    const h = harness();
    await h.send(OPEN_SPLIT_ONLY);
    expect(h.session().numberName).toBe(true);
  });
  it('set by a spoken command, the rival alone', async () => {
    const h = harness();
    await h.send(OPEN_RIVAL_ONLY);
    expect(h.session().numberName).toBe(true);
  });
  it('set by a spoken correction at «Τι να διορθώσω;»', async () => {
    const h = harness();
    expect(await h.send('ενοίκιο Θήτα 250 Δεκέμβριος')).toBe(CONFIRM('250,00', 'ΘΗΤΑ ΩΜΕΓΑΣ'));
    await h.press('Όχι');
    expect(await h.send(spoken('ΣΑΡΑΝΤΗ ΔΙΑΚΟΣ ΓΙΑ'))).toBe(NAME_Q);
    expect(held(h)).toMatchObject({ asked: 'person', person: 't2' });
    expect(h.session().numberName).toBe(true);
  });
  it('set by a spoken correction at the confirmation (its yes/no not accepted, the name read as today)', async () => {
    const h = harness();
    await h.send('ενοίκιο Θήτα 250 Δεκέμβριος');
    expect(await h.send({ r: yesNo(null, 'ΟΧΙ ΣΑΡΑΝΤΗ ΔΙΑΚΟΣ ΓΙΑ', false) })).toBe(NAME_Q);
    expect(held(h)).toMatchObject({ asked: 'person', person: 't2' });
    expect(h.session().numberName).toBe(true);
  });
  it('set by a spoken answer to today\'s own «Ποιον αφορά;»: one gate', async () => {
    const h = harness();
    expect(await h.send(OPEN_NOBODY)).toBe(NAME_Q);
    expect(h.session().nameGateAsked).toBeUndefined();
    expect(await h.send(spoken('ΣΑΡΑΝΤΗ ΔΙΑΚΟΣ ΓΙΑ'))).toBe(AMOUNT_Q);
    expect(h.session().numberName).toBe(true);
    await h.send('250');
    expect(await h.send('Δεκέμβριος')).toBe(NAME_Q);
    expect(await h.send('Σαράντης')).toBe(CONFIRM('250,00'));
    expect(h.said.filter((x) => x.text === NAME_Q)).toHaveLength(2);
  });
  it('not set by typed text', async () => {
    const h = harness();
    expect(await h.send('ενοίκιο Σαράντη Διάκος για 250 Δεκέμβριος')).toBe(CONFIRM('250,00', 'ΔΙΑΚΟΣ ΖΗΤΑ'));
    expect(h.session().numberName).toBeUndefined();
  });
  it('not set by a typed answer naming the tenant so', async () => {
    const h = harness();
    expect(await h.send('ενοίκιο 250 Δεκέμβριος')).toBe(NAME_Q);
    expect(await h.send('Σαράντη Διάκος για')).toBe(CONFIRM('250,00', 'ΔΙΑΚΟΣ ΖΗΤΑ'));
    expect(h.session().numberName).toBeUndefined();
  });
  it('not set by an ordinary name (a short word after it)', async () => {
    const h = harness();
    await h.send(OPEN_ORDINARY);
    expect(held(h)).toMatchObject({ person: 't3' });
    expect(h.session().numberName).toBeUndefined();
    await h.send('250');
    expect(await h.send('Δεκέμβριος')).toBe(CONFIRM('250,00', 'ΘΗΤΑ ΩΜΕΓΑΣ'));
  });
  it('not set by a near number word that is the only name', async () => {
    const h = harness();
    await h.send(OPEN_LONE);
    expect(held(h)).toMatchObject({ person: 't2' });
    expect(h.session().numberName).toBeUndefined();
    await h.send('250');
    expect(await h.send('Δεκέμβριος')).toBe(CONFIRM('250,00', 'ΔΙΑΚΟΣ ΖΗΤΑ'));
  });
  it('not set by a near number word that is the only name, with a month after it', async () => {
    const h = harness();
    await h.send(spoken('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΔΙΑΚΟΣ ΔΕΚΕΜΒΡΙΟΣ'));
    expect(h.session().numberName).toBeUndefined();
  });
  // (R1, R2: the lead's rulings) the word after the near number word is no split when the reading
  // consumed it for the tenant taken; a word that only resembles the tenant's name still splits
  it('a tenant said in full whose short second word joins into a number word («ΔΙΑΚΟΣ ΖΗΤΑ»): said in full: no mark, no gate', async () => {
    expect(G.splitNumberWord(G.words('ΔΙΑΚΟΣ')[0], G.words('ΖΗΤΑ')[0])).toBe(true);
    const h = harness();
    expect(await h.send(spoken('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΔΙΑΚΟΣ ΖΗΤΑ'))).toBe(AMOUNT_Q);
    expect(held(h)).toMatchObject({ person: 't2' });
    expect(h.session().numberName).toBeUndefined();
    await h.send('250');
    expect(await h.send('Δεκέμβριος')).toBe(CONFIRM('250,00', 'ΔΙΑΚΟΣ ΖΗΤΑ'));
  });
  it('said in full as the answer to today\'s own «Ποιον αφορά;»: no mark, no gate', async () => {
    const h = harness();
    expect(await h.send('ενοίκιο 250 Δεκέμβριος')).toBe(NAME_Q);
    expect(await h.send(spoken('ΔΙΑΚΟΣ ΖΗΤΑ'))).toBe(CONFIRM('250,00', 'ΔΙΑΚΟΣ ΖΗΤΑ'));
  });
  it('another tenant said in full with a short second word («ΤΡΙΑΚΟΣ ΗΤΑ»): no mark', async () => {
    const h = harness({ people: [...PEOPLE, { id: 't6', name: 'ΤΡΙΑΚΟΣ ΗΤΑ' }] });
    await h.send(spoken('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΤΡΙΑΚΟΣ ΗΤΑ'));
    expect(held(h)).toMatchObject({ person: 't6' });
    expect(h.session().numberName).toBeUndefined();
  });
  it.each([
    ['a one-word stored name «ΔΙΑΚΟΣ»', [{ id: 'd1', name: 'ΔΙΑΚΟΣ' }, { id: 't1', name: 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ' }], 'd1'],
    ['a two-word stored name «ΔΙΑΚΟΣ ΖΗΤΑ»', PEOPLE, 't2']
  ])('«ΔΙΑΚΟΣ ΓΙΑ» with %s: marked (ΓΙΑ names nobody)', async (_n, people, id) => {
    const h = harness({ people });
    expect(await h.send(spoken('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΔΙΑΚΟΣ ΓΙΑ ΠΕΝΗΝΤΑ'))).toBe(AMOUNT_Q);
    expect(held(h)).toMatchObject({ person: id });
    expect(h.session().numberName).toBe(true);
    await h.send('250');
    expect(await h.send('Δεκέμβριος')).toBe(NAME_Q);
  });
  // (R2) the reviewer's case: «ΓΙΑ» is a filler the reading did not consume, though it resembles «ΓΙΑΣ»
  for (const execute of [false, true])
    for (const restart of [false, true])
      it(`R2, ${execute ? 'switch on' : 'rehearsal'}, ${restart ? 'a restart at the gate' : 'no restart'}: «… ΔΙΑΚΟΣ ΓΙΑ» beside a tenant ΔΙΑΚΟΣ ΓΙΑΣ: marked, the gate asks`, async () => {
        const people = [{ id: 't1', name: 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ' }, { id: 't7', name: 'ΔΙΑΚΟΣ ΓΙΑΣ' }];
        const h = harness({ execute, people });
        expect(await h.send(spoken('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΣΑΡΑΝΤΥΧΙΛΙΑ ΔΙΑΚΟΣ ΓΙΑ'))).toBe(AMOUNT_Q);
        expect(held(h)).toMatchObject({ person: 't7' });
        expect(h.session().numberName).toBe(true);
        expect(await h.send('275')).toBe(MONTH_Q);
        let r = await h.send('Δεκέμβριος');
        if (execute) {
          expect(r).toBe(METHOD_Q);
          r = await h.send('μεταφορά');
        }
        expect(r).toBe(NAME_Q);
        expect(h.said.some((x) => /Επιβεβαιώστε/.test(x.text))).toBe(false);
        if (restart) h.restart();
        r = await h.send('Σαράντης');
        if (execute) expect(r).toMatch(QUOTE('275,00'));
        else expect(r).toBe(CONFIRM('275,00'));
      });
  // (R3) the rival names ANOTHER tenant: the same name heard twice is no rival
  it('R3: «ΔΙΑΚΟΣ ΔΙΑΚΟΣ» with a sole tenant ΔΙΑΚΟΣ ΖΗΤΑ: no mark, no gate', async () => {
    const h = harness({ people: [{ id: 't2', name: 'ΔΙΑΚΟΣ ΖΗΤΑ' }] });
    expect(await h.send(spoken('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΔΙΑΚΟΣ ΔΙΑΚΟΣ'))).toBe(AMOUNT_Q);
    expect(held(h)).toMatchObject({ person: 't2' });
    expect(h.session().numberName).toBeUndefined();
    await h.send('250');
    expect(await h.send('Δεκέμβριος')).toBe(CONFIRM('250,00', 'ΔΙΑΚΟΣ ΖΗΤΑ'));
  });
  it('R3: «ΔΙΑΚΟΣ ΔΙΑΚΟΣ» with two tenants, the second word fitting the other one (ΛΙΑΚΟΣ): marked, the gate asks', async () => {
    const h = harness({ people: [{ id: 't2', name: 'ΔΙΑΚΟΣ ΖΗΤΑ' }, { id: 't8', name: 'ΛΙΑΚΟΣ ΛΑΜΔΑ' }] });
    expect(await h.send(spoken('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΔΙΑΚΟΣ ΔΙΑΚΟΣ'))).toBe(AMOUNT_Q);
    expect(held(h)).toMatchObject({ person: 't2' });
    expect(h.session().numberName).toBe(true);
    await h.send('250');
    expect(await h.send('Δεκέμβριος')).toBe(NAME_Q);
  });
  // the rival in the pass of the -ου forms fits the other tenant by his exact genitive, as that pass reads
  it('the rival in the genitive pass: «ΤΡΙΑΚΟΥ ΣΑΡΑΝΤΟΥ ΛΙΑΚΟΥ» (ΣΑΡΑΝΤΟΣ ΛΙΑΚΟΣ held, ΤΡΙΑΚΟΥ another tenant\'s genitive): marked, the gate asks', async () => {
    const people = [{ id: 't9', name: 'ΣΑΡΑΝΤΟΣ ΛΙΑΚΟΣ' }, { id: 't6', name: 'ΤΡΙΑΚΟΣ ΗΤΑ' }];
    const h = harness({ people });
    expect(await h.send(spoken('ΕΝΟΙΚΙΟ ΤΡΙΑΚΟΥ ΣΑΡΑΝΤΟΥ ΛΙΑΚΟΥ'))).toBe(AMOUNT_Q);
    expect(held(h)).toMatchObject({ person: 't9' });
    expect(h.session().numberName).toBe(true);
    await h.send('250');
    expect(await h.send('Δεκέμβριος')).toBe(NAME_Q);
  });
  // the rival is a word the reading took as a name: a real number word that resembles a tenant is not
  it('the rival is a word read as a name: «ΔΙΑΚΟΣ ΤΡΙΑΚΟΣΙΑ» (a real number word, a tenant ΤΡΙΑΚΟΣ in the roster): no mark, no gate', async () => {
    const people = [{ id: 't2', name: 'ΔΙΑΚΟΣ ΖΗΤΑ' }, { id: 't6', name: 'ΤΡΙΑΚΟΣ ΗΤΑ' }];
    const h = harness({ people });
    expect(await h.send(spoken('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΔΙΑΚΟΣ ΤΡΙΑΚΟΣΙΑ'))).toBe(AMOUNT_Q);
    expect(held(h)).toMatchObject({ person: 't2' });
    expect(h.session().numberName).toBeUndefined();
    await h.send('300');
    expect(await h.send('Δεκέμβριος')).toBe(CONFIRM('300,00', 'ΔΙΑΚΟΣ ΖΗΤΑ'));
  });
  // (R4) the split joins only words heard next to each other: not across a method word taken out
  it.each([false, true])('R4 (switch on: %s): «ΔΙΑΚΟΣ ΜΕΤΑΦΟΡΑ ΓΙΑ»: no split across the method word, no mark', async (execute) => {
    const h = harness({ execute, people: [{ id: 't2', name: 'ΔΙΑΚΟΣ ΖΗΤΑ' }] });
    expect(await h.send(spoken('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΔΙΑΚΟΣ ΜΕΤΑΦΟΡΑ ΓΙΑ'))).toBe(AMOUNT_Q);
    expect(held(h)).toMatchObject({ person: 't2' });
    expect(h.session().numberName).toBeUndefined();
  });
  it('R4, switch on: «ΔΙΑΚΟΣ ΓΙΑ ΜΕΤΑΦΟΡΑ» (heard next to each other): marked, the gate at the quote', async () => {
    const h = harness({ execute: true, people: [{ id: 't2', name: 'ΔΙΑΚΟΣ ΖΗΤΑ' }, { id: 't1', name: 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ' }] });
    expect(await h.send(spoken('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΔΙΑΚΟΣ ΓΙΑ ΜΕΤΑΦΟΡΑ'))).toBe(AMOUNT_Q);
    expect(h.session()).toMatchObject({ numberName: true });
    expect(held(h)).toMatchObject({ person: 't2', method: 'transfer' });
    await h.send('250');
    expect(await h.send('Δεκέμβριος')).toBe(NAME_Q);
    expect(await h.send('Σαράντης')).toMatch(QUOTE('250,00'));
  });
  it('not set by the gate\'s own answer: «Διάκος ... για» spoken there means him (no loop)', async () => {
    const h = await toGate(harness());
    expect(await h.send(spoken('ΣΑΡΑΝΤΗ ΔΙΑΚΟΣ ΓΙΑ'))).toBe(CONFIRM('250,00', 'ΔΙΑΚΟΣ ΖΗΤΑ'));
    expect(h.session().numberName).toBeUndefined();
    expect(h.said.filter((x) => x.text === NAME_Q)).toHaveLength(1);
  });
  it('the same tenant named again at the gate, spoken: confirmed, no second gate', async () => {
    const h = await toGate(harness());
    expect(await h.send(spoken('ΔΙΑΚΟΣ'))).toBe(CONFIRM('250,00', 'ΔΙΑΚΟΣ ΖΗΤΑ'));
  });
});

describe('the mark is cleared whenever the tenant is given again or replaced', () => {
  it('by a typed name at the gate', async () => {
    const h = await toGate(harness());
    expect(await h.send('Σαράντης')).toBe(CONFIRM('250,00'));
    expect(h.session().numberName).toBeUndefined();
  });
  it('by the same tenant typed at the gate', async () => {
    const h = await toGate(harness());
    expect(await h.send('Διάκος')).toBe(CONFIRM('250,00', 'ΔΙΑΚΟΣ ΖΗΤΑ'));
    expect(h.session().numberName).toBeUndefined();
  });
  it('by a spoken name that does not sound like a number', async () => {
    const h = await toGate(harness());
    expect(await h.send(spoken('ΣΑΡΑΝΤΗ'))).toBe(CONFIRM('250,00'));
    expect(h.session().numberName).toBeUndefined();
  });
  it('by a typed correction (the tenant replaced at «Τι να διορθώσω;»)', async () => {
    const h = harness();
    await h.send(OPEN_SPLIT);
    const s = h.session();
    expect(s.numberName).toBe(true);
    s.asked = 'whatToFix';
    VS.advance(s, { text: 'όχι Θήτα', source: 'text' }, PEOPLE, NOW);
    expect(s.slots.person.id).toBe('t3');
    expect(s.numberName).toBeUndefined();
  });
  it('by a spoken correction with an ordinary name', async () => {
    const h = harness();
    await h.send(OPEN_SPLIT);
    const s = h.session();
    s.asked = 'whatToFix';
    VS.advance(s, { text: 'ΘΗΤΑ', source: 'voice' }, PEOPLE, NOW);
    expect(s.slots.person.id).toBe('t3');
    expect(s.numberName).toBeUndefined();
  });
  it('by a typed new command that replaces the dialogue (its own tenant, unmarked)', async () => {
    const h = await toGate(harness());
    expect(await h.send('ενοίκιο Θήτα 300 Σεπτέμβριος')).toBe(CONFIRM('300,00', 'ΘΗΤΑ ΩΜΕΓΑΣ', 'Σεπτέμβριος 2026'));
    expect(h.session().numberName).toBeUndefined();
    expect(h.saved.map((x) => x.outcome)).toEqual(['abandoned']);
  });
  it('by a pick from a numbered list', () => {
    const s = VS.startSession(REALM.realmId, 'd-pick', NOW);
    s.slots = { intent: 'rentPayment', amount: { value: 250, source: 'text' }, month: 12, year: 2026 };
    s.numberName = true;
    s.candidates = [{ id: 't4', name: 'ΛΑΜΔΑ ΑΛΦΑ' }, { id: 't5', name: 'ΛΑΜΔΑ ΒΗΤΑ' }];
    s.asked = 'person';
    VS.advance(s, { text: '2', source: 'text' }, TIED, NOW);
    expect(s.slots.person.id).toBe('t5');
    expect(s.numberName).toBeUndefined();
  });
  it('not by a message that gives no tenant (the name asked again, as after «Όνομα»)', async () => {
    const h = await toGate(harness());
    expect(await h.send('300')).toBe(NAME_Q);
    expect(h.session().numberName).toBe(true);
    expect(await h.send('ναι')).toBe(NAME_Q);
    expect(h.session().numberName).toBe(true);
    expect(held(h)).toEqual({ asked: 'person', person: 't2', amount: 250, month: 12, year: 2026, method: undefined });
  });
});

describe('THE GATE, in both modes, where the confirmation would be shown', () => {
  it('rehearsal: the amount and the month asked as before, then «Ποιον αφορά;» instead of the confirmation', async () => {
    const h = harness();
    expect(await h.send(OPEN_SPLIT)).toBe(AMOUNT_Q);
    expect(await h.send('250')).toBe(MONTH_Q);
    expect(await h.send('Δεκέμβριος')).toBe(NAME_Q);
    expect(h.said.some((x) => /Επιβεβαιώστε/.test(x.text))).toBe(false);
    // the state of «Όχι» → «Όνομα»: every piece held, the name being asked
    expect(held(h)).toEqual({ asked: 'person', person: 't2', amount: 250, month: 12, year: 2026, method: undefined });
    expect(h.session().phase).toBe('collecting');
    expect(h.session().corrections).toBe(0);
    expect(await h.send('Σαράντης')).toBe(CONFIRM('250,00'));
    await h.send('ναι');
    expect(h.saved).toHaveLength(1);
    expect(h.saved[0].slots.person.id).toBe('t1');
    expect(h.saved[0].outcome).toBe('validated');
  });
  it('switch on: the method asked as before, the ledger looked at, and the gate instead of the quote', async () => {
    const h = harness({ execute: true });
    await h.send(OPEN_SPLIT);
    await h.send('250');
    expect(await h.send('Δεκέμβριος')).toBe(METHOD_Q);
    expect(await h.press('Μεταφορά')).toBe(NAME_Q);
    expect(h.looks).toEqual([{ tenantId: 't2', term: 2026120100, amountCents: 25000, type: 'transfer' }]);
    expect(h.said.some((x) => /Επιβεβαιώστε/.test(x.text))).toBe(false);
    expect(held(h)).toEqual({ asked: 'person', person: 't2', amount: 250, month: 12, year: 2026, method: 'transfer' });
    expect(h.session().quote).toBeUndefined();
    expect(h.said.some((x) => x.buttons)).toBe(false);
    expect(await h.send('Σαράντης')).toMatch(QUOTE('250,00'));
    expect(h.looks.at(-1)).toEqual({ tenantId: 't1', term: 2026120100, amountCents: 25000, type: 'transfer' });
  });
  it('switch on: the method typed, the gate at the quote, the answer spoken', async () => {
    const h = harness({ execute: true });
    await h.send(OPEN_SPLIT);
    await h.send(SPOKEN_250);
    await h.send(DEC);
    expect(await h.send('μεταφορά')).toBe(NAME_Q);
    expect(await h.send(spoken('ΣΑΡΑΝΤΗ'))).toMatch(QUOTE('250,00'));
  });
  it('switch on: a stale «Ναι» typed at the gate records nothing and asks the name again', async () => {
    const h = await toGate(harness({ execute: true }), { execute: true });
    const looks = h.looks.length;
    expect(await h.send('ναι')).toBe(NAME_Q);
    expect(h.looks).toHaveLength(looks);
    expect(h.session().phase).toBe('collecting');
  });
  it('a stale button at the gate: the earlier confirmation\'s «Ναι» validates nothing and the gate stands', async () => {
    const h = harness();
    await h.send('ενοίκιο Θήτα 250 Δεκέμβριος');
    const shown = [...h.said].reverse().find((x) => x.buttons?.some((b) => b.text === 'Ναι'));
    const yes = shown.buttons.find((b) => b.text === 'Ναι').data;
    await h.press('Όχι');
    expect(await h.send(spoken('ΣΑΡΑΝΤΗ ΔΙΑΚΟΣ ΓΙΑ'))).toBe(NAME_Q);
    await handleVoiceCommand(REALM, { press: { id: 'cq-old', from: { id: 1 }, message: { message_id: shown.id, chat: { id: 777 } }, data: yes } }, h.deps);
    expect(h.said.at(-1).text).toBe(VS.PRESS_REFUSED);
    expect(h.saved).toHaveLength(0);
    expect(held(h)).toMatchObject({ asked: 'person', person: 't2' });
    expect(await h.send('Σαράντης')).toBe(CONFIRM('250,00'));
  });
  it('a dialogue opened by a TYPED command: no gate', async () => {
    const h = harness();
    expect(await h.send('ενοίκιο Διάκος 250 Δεκέμβριος')).toBe(CONFIRM('250,00', 'ΔΙΑΚΟΣ ΖΗΤΑ'));
  });
  it('a tie of today\'s reading: today\'s numbered list, unchanged; the pick confirmed with no gate', async () => {
    const h = harness({ people: TIED });
    expect(await h.send(spoken('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΛΑΜΔΑ'))).toBe(`${NAME_Q}\n1. ΛΑΜΔΑ ΑΛΦΑ\n2. ΛΑΜΔΑ ΒΗΤΑ`);
    expect(await h.send('2')).toBe(AMOUNT_Q);
    await h.send('250');
    expect(await h.send('Δεκέμβριος')).toBe(CONFIRM('250,00', 'ΛΑΜΔΑ ΒΗΤΑ'));
  });
});

describe('with the other two gates: the name\'s first, then the amount\'s, then the month\'s; one question a reply', () => {
  it('rehearsal: a split name and a heard month', async () => {
    const h = harness();
    await h.send(OPEN_SPLIT_DEC);
    expect(await h.send('250')).toBe(NAME_Q);
    expect(h.session()).toMatchObject({ numberName: true, heardMonth: true });
    expect(await h.send('Σαράντης')).toBe(MONTH_Q);
    expect(await h.send('Δεκέμβριος')).toBe(CONFIRM('250,00'));
  });
  it('rehearsal: a split name, a cut amount and a heard month: all three gates in one dialogue', async () => {
    const h = harness();
    await h.send(OPEN_SPLIT_DEC);
    expect(await h.send(CUT_80)).toBe(NAME_Q);
    expect(h.session()).toMatchObject({ numberName: true, cutAmount: true, heardMonth: true });
    expect(await h.send('Σαράντης')).toBe(CUT_GATE);
    expect(await h.send('87')).toBe(MONTH_Q);
    expect(await h.send('Δεκέμβριος')).toBe(CONFIRM('87,00'));
    expect(h.said.map((x) => x.text).filter((t) => t === NAME_Q || t === CUT_GATE || t === MONTH_Q)).toEqual([NAME_Q, CUT_GATE, MONTH_Q]);
  });
  it('switch on: a split name, a cut amount and a heard month', async () => {
    const h = harness({ execute: true });
    await h.send(OPEN_SPLIT_DEC);
    expect(await h.send(CUT_80)).toBe(METHOD_Q);
    expect(await h.press('Μεταφορά')).toBe(NAME_Q);
    expect(await h.send('Σαράντης')).toBe(CUT_GATE);
    expect(await h.send('87')).toBe(MONTH_Q);
    expect(await h.send(DEC)).toMatch(QUOTE('87,00'));
  });
  it('switch on: a split name and a heard month', async () => {
    const h = harness({ execute: true });
    await h.send(OPEN_SPLIT_DEC);
    await h.send('250');
    expect(await h.press('Μεταφορά')).toBe(NAME_Q);
    expect(await h.send('Σαράντης')).toBe(MONTH_Q);
    expect(await h.send(DEC)).toMatch(QUOTE('250,00'));
  });
});

describe('the mark is stored with the dialogue and rebuilt after a restart', () => {
  it('rehearsal: the gate stores the dialogue (where the confirmation would have), a restart, the typed name is taken', async () => {
    const h = harness();
    await h.send(OPEN_SPLIT);
    await h.send('250');
    expect(h.store.record).toBeNull();
    expect(await h.send('Δεκέμβριος')).toBe(NAME_Q);
    expect(h.store.record.voiceCommand).toMatchObject({ asked: 'person', personId: 't2', amount: 250, month: 12, numberName: true, nameGateAsked: true });
    h.restart();
    expect(h.session()).toBeNull();
    expect(await h.send('Σαράντης')).toBe(CONFIRM('250,00'));
  });
  it('switch on: the mark is in the record from the spoken command on, and a restart before the method keeps the gate', async () => {
    const h = harness({ execute: true });
    await h.send(OPEN_SPLIT);
    expect(h.store.record.voiceCommand.numberName).toBe(true);
    h.restart();
    expect(await h.send('250')).toBe(MONTH_Q);
    h.restart();
    expect(await h.send('Δεκέμβριος')).toBe(METHOD_Q);
    h.restart();
    expect(await h.press('Μεταφορά')).toBe(NAME_Q);
    h.restart();
    expect(await h.send('Σαράντης')).toMatch(QUOTE('250,00'));
  });
  it('the mark leaves the record when the tenant is given again', async () => {
    const h = await toGate(harness({ execute: true }), { execute: true });
    await h.send('Σαράντης');
    expect('numberName' in h.store.record.voiceCommand).toBe(false);
  });
  it.each([
    ['true', true, true],
    ['absent (a record made before this change)', undefined, false],
    ['null', null, false],
    ["''", '', false],
    ['0', 0, false],
    ['false', false, false],
    ["'true' as text", 'true', false],
    ['1', 1, false]
  ])('a stored mark %s, read back raw', (_n, raw, marked) => {
    const vc = { dialogueId: 'd1', asked: 'amount', personId: 't2', personName: 'ΔΙΑΚΟΣ ΖΗΤΑ', month: 12, year: 2026, expiresAt: new Date(NOW + 60_000), transcript: [], decodes: [] };
    if (raw !== undefined) vc.numberName = raw;
    const s = VS.sessionFromRecord({ realmId: 'org-n', createdDate: new Date(NOW), voiceCommand: vc });
    expect(!!s.numberName).toBe(marked);
    if (!marked) expect('numberName' in s).toBe(false);
  });
  it.each([false, true])('the mark is rebuilt in both modes (switch on: %s)', (execute) => {
    const vc = { dialogueId: 'd1', asked: 'amount', personId: 't2', numberName: true, expiresAt: new Date(NOW + 60_000), transcript: [], decodes: [], ...(execute ? { mode: 'execute', executeOrg: true } : {}) };
    expect(VS.sessionFromRecord({ realmId: 'org-n', createdDate: new Date(NOW), voiceCommand: vc }).numberName).toBe(true);
  });
  it('a pending record made before this change (the split name, switch on), a restart, the method: the quote, as before', async () => {
    const h = harness({ execute: true });
    await h.send(OPEN_SPLIT);
    await h.send('250');
    await h.send('Δεκέμβριος');
    // the record as the code before this change wrote it: no mark
    delete h.store.record.voiceCommand.numberName;
    h.restart();
    expect(await h.press('Μεταφορά')).toMatch(QUOTE('250,00', 'ΔΙΑΚΟΣ ΖΗΤΑ'));
  });
  it('the dialogue timing out at the gate is abandoned by the sweep of the records', async () => {
    const h = await toGate(harness());
    h.restart();
    h.tick(14 * 60 * 1000);
    await h.expire();
    expect(h.store.record).toBeNull();
    expect(h.saved.map((x) => [x.outcome, x.slots.person.id])).toEqual([['abandoned', 't2']]);
    expect(await h.send('Σαράντης')).toBeNull();
  });
  it('the scanner writes the mark and the schema declares it (both modes)', () => {
    const scanner = fs.readFileSync(path.join(HERE, '../jobs/telegramInboxScanner.ts'), 'utf8');
    const at = scanner.indexOf('async function _saveVoiceSample');
    const body = scanner.slice(at, scanner.indexOf('\n}', at));
    const written = body.slice(body.indexOf('const voiceCommand = {'), body.indexOf('...(session.executeOrg'));
    expect(written).toContain('...(session.numberName ? { numberName: true } : {})');
    const kept = new RealInboxItem({ realmId: 'r', kind: 'voiceCommand', voiceCommand: { dialogueId: 'd', numberName: true } });
    expect(kept.toObject().voiceCommand.numberName).toBe(true);
  });
});

/**
 * The gate's promise: from the gate on, the dialogue is where today's code is after «Όχι» →
 * «Όνομα». Each row runs twice in this tree: A, the split name (no month in the opener) and the
 * gate; B, the same tenant named by a near number word that is the only name (not marked), the
 * confirmation, «Όχι», «Όνομα». Then the same messages: every answer and every piece held must
 * be the same (with a restart before them, too).
 */
describe('parity: the gate is «Όχι» → «Όνομα»', () => {
  const ROWS = [
    ['a typed name, the right one', ['Σαράντης']],
    ['a typed name, another', ['Θήτα']],
    ['a typed name, the same tenant', ['Διάκος']],
    ['a typed full name', ['Σαράντης Κάππα']],
    ['a spoken name, the right one', [spoken('ΣΑΡΑΝΤΗ')]],
    ['a spoken name, another', [spoken('ΘΗΤΑ')]],
    ['a spoken name, the same tenant', [spoken('ΔΙΑΚΟΣ')]],
    ['a number, then a name', ['300', 'Σαράντης']],
    ['«ναι», then a name', ['ναι', 'Σαράντης']],
    ['«όχι», then a name', ['όχι', 'Σαράντης']],
    ['«όχι, Σαράντης»', ['όχι, Σαράντης']],
    ['a month, then a name', ['Νοέμβριος', 'Σαράντης']],
    ['an amount with a name', ['Σαράντης 300']],
    ['a name with a month', ['Σαράντης Νοέμβριος']],
    ['a spoken «ναι»', [{ r: voiceCmd('ΝΑΙ') }, 'Σαράντης']],
    ['a payment sentence that is not a command (W4), then a name', ['Πληρωμή λογαριασμού Θήτα 419 ευρώ Μάιος', 'Σαράντης']],
    ['the same command typed for the right tenant', ['ενοίκιο Σαράντη 250 Δεκέμβριος']],
    ['the same command typed for the same tenant', ['ενοίκιο Διάκος 250 Δεκέμβριος']],
    ['a command typed for the same tenant, another amount', ['ενοίκιο Διάκος 300 Δεκέμβριος']],
    ['a command typed for another tenant', ['ενοίκιο Θήτα 300 Σεπτέμβριος']],
    ['a command spoken for another tenant', [spoken('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΘΗΤΑ ΣΕΠΤΕΜΒΡΙΟΣ'), '300', 'Σεπτέμβριος']],
    ['a command spoken for the right tenant', [spoken('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΣΑΡΑΝΤΗ ΔΕΚΕΜΒΡΙΟΣ')]],
    ['a typed name, then a correction of the amount', ['Σαράντης', 'όχι', '300']],
    ['a typed tie («Λάμδα»), then a name', ['Λάμδα', 'Σαράντης']]
  ];
  const EXEC_ROWS = [
    ['a typed name with a method', ['Σαράντης μετρητά']],
    ['a name, then «Όχι» and a method', ['Σαράντης', { press: 'Όχι' }, 'επιταγή']],
    ['a name, then «Ναι» typed', ['Σαράντης', 'ναι']]
  ];
  const run = async (gate, execute, amount, restart, steps) => {
    VS._clearAll();
    const h = harness({ execute, people: TIED });
    let r;
    await h.send(gate ? OPEN_SPLIT : OPEN_LONE);
    r = await h.send(amount);
    expect(r).toBe(MONTH_Q);
    r = await h.send('Δεκέμβριος');
    if (r === METHOD_Q) r = await h.press('Μεταφορά');
    if (gate) expect(r).toBe(NAME_Q);
    else {
      expect(r).toMatch(/^Επιβεβαιώστε/);
      await h.press('Όχι');
      expect(await h.press('Όνομα')).toBe(NAME_Q);
    }
    if (restart) h.restart();
    const out = [];
    for (const st of steps) {
      const said = st?.press ? await h.press(st.press) : await h.send(st);
      out.push([said, held(h)]);
    }
    return out;
  };
  for (const execute of [false, true])
    for (const restart of [false, true])
      for (const [amount, which] of [
        ['250', 'a typed amount'],
        [SPOKEN_250, 'a spoken amount']
      ])
        it.each([...ROWS, ...(execute ? EXEC_ROWS : [])])(
          `${execute ? 'switch on' : 'rehearsal'}, ${restart ? 'a restart at the gate' : 'no restart'}, ${which}: %s`,
          async (_n, steps) => {
            const a = await run(true, execute, amount, restart, steps);
            const b = await run(false, execute, amount, restart, steps);
            expect(a).toEqual(b);
          }
        );
  // the two places the gate is not «Όνομα», by the order: (1) its own answer is never marked, where
  // after a press of «Όνομα» a split name spoken is marked and the gate asks; (2) while the mark is
  // held the gate stands again where the confirmation would next be shown (a method alone, switch on)
  const NOT_MARKED = [
    ['the same tenant named again by a split, spoken', spoken('ΣΑΡΑΝΤΗ ΔΙΑΚΟΣ ΓΙΑ')],
    ['the whole command spoken again, the same reading (the limit)', OPEN_SPLIT_DEC]
  ];
  for (const execute of [false, true])
    for (const restart of [false, true])
      it.each(NOT_MARKED)(`${execute ? 'switch on' : 'rehearsal'}, ${restart ? 'a restart at the gate' : 'no restart'}: the exception, %s: the gate's answer confirmed, after «Όνομα» the gate asks`, async (_n, msg) => {
        const a = await run(true, execute, '250', restart, [msg, 'Διάκος']);
        const b = await run(false, execute, '250', restart, [msg, 'Διάκος']);
        const shown = execute ? QUOTE('250,00', 'ΔΙΑΚΟΣ ΖΗΤΑ', 'Δεκέμβριος 2026', 'μεταφορά') : new RegExp(`^${CONFIRM('250,00', 'ΔΙΑΚΟΣ ΖΗΤΑ').slice(0, 60)}`);
        expect(a[0][0]).toMatch(shown);
        expect(b[0][0]).toBe(NAME_Q);
        expect(b[1][0]).toMatch(shown);
        // the pieces held are the same at every step
        expect(a.map(([, x]) => ({ ...x, asked: undefined }))).toEqual(b.map(([, x]) => ({ ...x, asked: undefined })));
      });
  for (const restart of [false, true])
    it(`switch on, ${restart ? 'a restart at the gate' : 'no restart'}: the exception, a method alone at the gate: taken, and the gate stands again (the mark still held)`, async () => {
      const a = await run(true, true, '250', restart, ['επιταγή', 'Σαράντης']);
      const b = await run(false, true, '250', restart, ['επιταγή', 'Σαράντης']);
      expect(a[0]).toEqual([NAME_Q, { asked: 'person', person: 't2', amount: 250, month: 12, year: 2026, method: 'cheque' }]);
      expect(b[0][0]).toMatch(QUOTE('250,00', 'ΔΙΑΚΟΣ ΖΗΤΑ', 'Δεκέμβριος 2026', 'επιταγή'));
      expect(a[1]).toEqual(b[1]);
      expect(a[1][0]).toMatch(QUOTE('250,00', 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ', 'Δεκέμβριος 2026', 'επιταγή'));
    });
});

/**
 * THE LIMIT: a message at the gate that is more than a name is read as after «Όχι» → «Όνομα»,
 * and its name is not marked (the gate's own answer): the whole command spoken again, misheard the
 * same way, confirms the tenant it names.
 */
describe('the limit', () => {
  it.each([false, true])('the whole split command spoken again at the gate (switch on: %s): the same tenant, confirmed', async (execute) => {
    const h = await toGate(harness({ execute }), { execute });
    const r = await h.send(OPEN_SPLIT_DEC);
    if (execute) expect(r).toMatch(QUOTE('250,00', 'ΔΙΑΚΟΣ ΖΗΤΑ'));
    else expect(r).toBe(CONFIRM('250,00', 'ΔΙΑΚΟΣ ΖΗΤΑ'));
  });
});

/**
 * The gate's own question is marked (`nameGateAsked`, stored with the dialogue in both modes): set
 * when the gate asks, gone once that question is answered or left, or the dialogue replaced; only
 * its answer is never marked.
 */
describe('the gate\'s question is marked; its answer alone is never marked', () => {
  const quoteOf = (input) => ({ quote: { ...input, label: NAMES[input.tenantId], date: '22/12/2026', beforeCents: 0, afterCents: 0, attribution: [] } });
  const refuseLook = (h, nth) => {
    let k = 0;
    h.deps.previewPayment = async (_r, input) => {
      h.looks.push(input);
      return ++k === nth ? { refused: { code: 'x', text: 'Όχι από το bot.' } } : quoteOf(input);
    };
  };
  it.each([false, true])('set by the gate and stored; rebuilt after a restart; gone once the question is answered (switch on: %s)', async (execute) => {
    const h = await toGate(harness({ execute }), { execute });
    expect(h.session().nameGateAsked).toBe(true);
    expect(h.store.record.voiceCommand).toMatchObject({ asked: 'person', numberName: true, nameGateAsked: true });
    h.restart();
    expect(VS.sessionFromRecord(h.store.record).nameGateAsked).toBe(true);
    const r = await h.send(spoken('ΣΑΡΑΝΤΗ ΔΙΑΚΟΣ ΓΙΑ'));
    if (execute) expect(r).toMatch(QUOTE('250,00', 'ΔΙΑΚΟΣ ΖΗΤΑ'));
    else expect(r).toBe(CONFIRM('250,00', 'ΔΙΑΚΟΣ ΖΗΤΑ'));
    expect('nameGateAsked' in h.session()).toBe(false);
    expect('nameGateAsked' in h.store.record.voiceCommand).toBe(false);
  });
  it('kept while the gate\'s question is asked again, across a restart; its answer then never marked', async () => {
    const h = await toGate(harness());
    expect(await h.send('300')).toBe(NAME_Q);
    expect(h.store.record.voiceCommand.nameGateAsked).toBe(true);
    h.restart();
    expect(await h.send('ναι')).toBe(NAME_Q);
    h.restart();
    expect(await h.send(spoken('ΣΑΡΑΝΤΗ ΔΙΑΚΟΣ ΓΙΑ'))).toBe(CONFIRM('250,00', 'ΔΙΑΚΟΣ ΖΗΤΑ'));
  });
  it('gone with a dialogue replaced by a new command at the gate', async () => {
    const h = await toGate(harness());
    expect(await h.send('ενοίκιο Θήτα 300')).toBe(MONTH_Q);
    expect(h.session().slots.person.id).toBe('t3');
    expect('nameGateAsked' in h.session()).toBe(false);
  });
  it('a spoken command at the gate that replaces the dialogue is a new dialogue: its name marked by its own reading', async () => {
    const h = await toGate(harness({ people: [...PEOPLE, { id: 't6', name: 'ΤΡΙΑΚΟΣ ΗΤΑ' }] }));
    expect(await h.send(spoken('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΤΡΙΑΚΟΣ ΘΑ ΣΕΠΤΕΜΒΡΙΟΣ'))).toBe(AMOUNT_Q);
    expect(h.session().slots.person.id).toBe('t6');
    expect(h.session()).toMatchObject({ numberName: true });
    expect('nameGateAsked' in h.session()).toBe(false);
  });
  it('not set by a manual «Όνομα», nor stored with it; a split name spoken there is marked', async () => {
    const h = harness();
    await h.send('ενοίκιο Θήτα 250 Δεκέμβριος');
    await h.press('Όχι');
    expect(await h.press('Όνομα')).toBe(NAME_Q);
    expect('nameGateAsked' in h.session()).toBe(false);
    expect('nameGateAsked' in h.store.record.voiceCommand).toBe(false);
    expect(await h.send(spoken('ΣΑΡΑΝΤΗ ΔΙΑΚΟΣ ΓΙΑ'))).toBe(NAME_Q);
    expect(h.session()).toMatchObject({ numberName: true, nameGateAsked: true });
    expect(await h.send('Σαράντης')).toBe(CONFIRM('250,00'));
  });
  it.each([
    ['true', true, true],
    ['absent (a record made before this change)', undefined, false],
    ['null', null, false],
    ["''", '', false],
    ['0', 0, false],
    ['false', false, false],
    ["'true' as text", 'true', false],
    ['1', 1, false]
  ])('the gate\'s question stored %s, read back raw', (_n, raw, marked) => {
    const vc = { dialogueId: 'd1', asked: 'person', personId: 't2', amount: 250, month: 12, year: 2026, numberName: true, expiresAt: new Date(NOW + 60_000), transcript: [], decodes: [] };
    if (raw !== undefined) vc.nameGateAsked = raw;
    const s = VS.sessionFromRecord({ realmId: 'org-n', createdDate: new Date(NOW), voiceCommand: vc });
    expect(!!s.nameGateAsked).toBe(marked);
    if (!marked) expect('nameGateAsked' in s).toBe(false);
  });
  it.each([false, true])('the gate\'s question is rebuilt in both modes (switch on: %s)', (execute) => {
    const vc = { dialogueId: 'd1', asked: 'person', personId: 't2', numberName: true, nameGateAsked: true, expiresAt: new Date(NOW + 60_000), transcript: [], decodes: [], ...(execute ? { mode: 'execute', executeOrg: true, method: 'transfer' } : {}) };
    expect(VS.sessionFromRecord({ realmId: 'org-n', createdDate: new Date(NOW), voiceCommand: vc }).nameGateAsked).toBe(true);
  });
  it.each([false, true])('a record at the gate without the field (switch on: %s), a restart, a split name spoken: marked, the gate again (asked at worst twice, never skipped)', async (execute) => {
    const h = await toGate(harness({ execute }), { execute });
    delete h.store.record.voiceCommand.nameGateAsked;
    h.restart();
    expect(await h.send(spoken('ΣΑΡΑΝΤΗ ΔΙΑΚΟΣ ΓΙΑ'))).toBe(NAME_Q);
    const r = await h.send('Σαράντης');
    if (execute) expect(r).toMatch(QUOTE('250,00'));
    else expect(r).toBe(CONFIRM('250,00'));
  });
  it('the scanner writes the gate\'s question and the schema declares it', () => {
    const scanner = fs.readFileSync(path.join(HERE, '../jobs/telegramInboxScanner.ts'), 'utf8');
    const at = scanner.indexOf('async function _saveVoiceSample');
    const body = scanner.slice(at, scanner.indexOf('\n}', at));
    const written = body.slice(body.indexOf('const voiceCommand = {'), body.indexOf('...(session.executeOrg'));
    expect(written).toContain("...(session.nameGateAsked && !session.outcome && session.asked === 'person' ? { nameGateAsked: true } : {})");
    const kept = new RealInboxItem({ realmId: 'r', kind: 'voiceCommand', voiceCommand: { dialogueId: 'd', nameGateAsked: true } });
    expect(kept.toObject().voiceCommand.nameGateAsked).toBe(true);
  });

  // the record, written by the scanner's own writer, holds the gate's question only while its
  // dialogue is open at it: the row of a dialogue that ended or left it holds none
  const ENDINGS = [
    ['replaced by a new command', false, async (h) => expect(await h.send('ενοίκιο Θήτα 300')).toBe(MONTH_Q), 'abandoned'],
    ['a message after its time limit', false, async (h) => {
      h.tick(11 * 60 * 1000);
      expect(await h.send('Σαράντης')).toBeNull();
    }, 'abandoned'],
    ['swept after its time limit', false, async (h) => {
      h.tick(14 * 60 * 1000);
      await h.expire();
    }, 'abandoned'],
    ['the organisation\'s switch turned off', true, async (h) => {
      h.deps.executeMode = async () => false;
      await h.send('Σαράντης');
    }, 'abandoned'],
    ['answered, then «Ναι»', false, async (h) => {
      expect(await h.send('Σαράντης')).toBe(CONFIRM('250,00'));
      await h.press('Ναι');
    }, 'validated'],
    ['answered, then «Όχι»', false, async (h) => {
      await h.send('Σαράντης');
      expect(await h.press('Όχι')).toMatch(/^Τι να διορθώσω/);
    }, undefined],
    ['switch on, a name given at the gate, the ledger refuses', true, async (h) => {
      refuseLook(h, 1);
      expect(await h.send('Σαράντης')).toBe('Όχι από το bot.');
    }, undefined]
  ];
  for (const restart of [false, true])
    it.each([...ENDINGS, ...ENDINGS.filter(([n, e]) => !e && !/Ναι/.test(n)).map(([n, , end, o]) => [`${n}, switch on`, true, end, o])])(`${restart ? 'a restart at the gate' : 'no restart'}: the stored row of a dialogue %s holds no gate's question`, async (_n, execute, end, outcome) => {
      const h = harness({ execute, writer: true });
      await toGate(h, { execute });
      const id = h.session().id;
      expect(h.store.rows.get(id).voiceCommand.nameGateAsked).toBe(true);
      if (restart) h.restart();
      await end(h);
      const row = h.store.rows.get(id).voiceCommand;
      expect(row.outcome).toBe(outcome);
      expect('nameGateAsked' in row).toBe(false);
    });
  it.each([false, true])('the stored row of a dialogue still open at the gate holds the gate\'s question, across a restart and a question asked again (switch on: %s)', async (execute) => {
    const h = harness({ execute, writer: true });
    await toGate(h, { execute });
    const id = h.session().id;
    h.restart();
    expect(await h.send('300')).toBe(NAME_Q);
    expect(h.store.rows.get(id).voiceCommand).toMatchObject({ asked: 'person', numberName: true, nameGateAsked: true });
    h.restart();
    const r = await h.send(spoken('ΣΑΡΑΝΤΗ ΔΙΑΚΟΣ ΓΙΑ'));
    if (execute) expect(r).toMatch(QUOTE('250,00', 'ΔΙΑΚΟΣ ΖΗΤΑ'));
    else expect(r).toBe(CONFIRM('250,00', 'ΔΙΑΚΟΣ ΖΗΤΑ'));
    expect('nameGateAsked' in h.store.rows.get(id).voiceCommand).toBe(false);
  });
  it('switch on: the gate\'s question left when the ledger refuses after it; a split name spoken at «Τι να διορθώσω;» is marked and gated', async () => {
    const h = await toGate(harness({ execute: true }), { execute: true });
    refuseLook(h, 1);
    expect(await h.send('Σαράντης')).toBe('Όχι από το bot.');
    expect('nameGateAsked' in h.session()).toBe(false);
    expect(await h.send(spoken('ΣΑΡΑΝΤΗ ΔΙΑΚΟΣ ΓΙΑ'))).toBe(NAME_Q);
    expect(h.session()).toMatchObject({ numberName: true, nameGateAsked: true });
  });
  // a restart between any two turns of a dialogue that meets the gate: asked at worst twice, never skipped
  for (const execute of [false, true]) {
    const steps = execute ? ['open', '250', 'month', 'press', 'answer'] : ['open', '250', 'month', 'answer'];
    // a rehearsal has no record before the gate (as today a restart there loses the dialogue)
    const restarts = steps.map((s, i) => [s, i]).filter(([s]) => execute || (s !== '250' && s !== 'month'));
    it.each(restarts)(`${execute ? 'switch on' : 'rehearsal'}: a restart before «%s»: the gate asked, its answer confirmed`, async (_s, k) => {
      const h = harness({ execute });
      const said = [];
      for (const [i, st] of steps.entries()) {
        if (i === k) h.restart();
        if (st === 'open') said.push(await h.send(OPEN_SPLIT));
        else if (st === '250') said.push(await h.send('250'));
        else if (st === 'month') said.push(await h.send('Δεκέμβριος'));
        else if (st === 'press') said.push(await h.press('Μεταφορά'));
        else said.push(await h.send('Σαράντης'));
      }
      expect(said.at(-2)).toBe(NAME_Q);
      if (execute) expect(said.at(-1)).toMatch(QUOTE('250,00'));
      else expect(said.at(-1)).toBe(CONFIRM('250,00'));
    });
  }
});

/**
 * Two clocks. A message's date (Telegram's) times the dialogue; a press has none and is timed by
 * the api's own clock (deps.now), so «Όχι» → «Όνομα» renews the time limit from the moment the
 * name is asked. The gate asks the same question and must renew it the same way.
 */
describe('two clocks: the gate renews the time limit as «Όνομα» does', () => {
  const MIN = 60 * 1000;
  const TTL = 10 * MIN;
  const run = async (gate, { execute, lag, restart, typed }) => {
    VS._clearAll();
    const h = harness({ execute, lag: 0, pressTick: 0 });
    let r;
    await h.send(gate ? OPEN_SPLIT : OPEN_LONE);
    await h.send('250');
    h.lag(lag);
    r = await h.send('Δεκέμβριος');
    if (r === METHOD_Q) r = typed ? await h.send('μεταφορά') : await h.press('Μεταφορά');
    const asked = h.processed();
    if (gate) expect(r).toBe(NAME_Q);
    else {
      expect(r).toMatch(/^Επιβεβαιώστε/);
      await h.press('Όχι');
      expect(await h.press('Όνομα')).toBe(NAME_Q);
    }
    const expiresAt = Date.parse(h.store.record.voiceCommand.expiresAt);
    if (restart) h.restart();
    h.tick(asked + 2 * MIN - 1000 - h.clock());
    const answer = await h.send('Σαράντης');
    return { limit: expiresAt - asked, answer, outcomes: h.saved.map((s) => s.outcome) };
  };
  const LAGS = [-9, -1, 1, 9].map((m) => [`${Math.abs(m)} min ${m < 0 ? 'behind' : 'ahead of'}`, m * MIN]);
  for (const [execute, typed] of [[false, false], [true, false], [true, true]])
    for (const restart of [false, true])
      it.each(LAGS)(
        `${execute ? `switch on, the method ${typed ? 'typed' : 'pressed'}` : 'rehearsal'}, ${restart ? 'a restart at the gate' : 'no restart'}: the api's clock %s the messages': the gate's time limit is «Όνομα»'s`,
        async (_n, lag) => {
          const a = await run(true, { execute, lag, restart, typed });
          const b = await run(false, { execute, lag, restart, typed });
          expect(b.limit).toBe(TTL);
          expect(b.answer).toMatch(execute ? QUOTE('250,00') : /^Επιβεβαιώστε: καταβολή ενοικίου — ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ, 250,00/);
          expect(b.outcomes).toEqual([]);
          expect(a).toEqual(b);
        }
      );
  it('the gate reached 9 minutes late, a restart, the name typed 2 minutes after the question: confirmed', async () => {
    const h = harness({ pressTick: 0 });
    await h.send(OPEN_SPLIT);
    await h.send('250');
    h.lag(9 * MIN);
    expect(await h.send('Δεκέμβριος')).toBe(NAME_Q);
    expect(Date.parse(h.store.record.voiceCommand.expiresAt)).toBe(h.processed() + TTL);
    h.restart();
    h.lag(0);
    h.tick(11 * MIN - 1000);
    expect(await h.send('Σαράντης')).toBe(CONFIRM('250,00'));
  });
});

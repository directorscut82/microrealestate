/* eslint-env node, jest */
/**
 * EARS-B: a month heard in a spoken message is asked again BEFORE the bot confirms.
 *
 * A whole spoken command is recognised as free text, and its month is a loose word match on that
 * text: «Δεκέμβριος» heard «ΚΙ ΕΜΒΡΙΟΣ» became «Νοέμβριος 2026» and was confirmed. A month said
 * ALONE in answer to «Για ποιον μήνα;» is read by the month grammar instead.
 *   · every message is read exactly as before, the heard month included;
 *   · ONE mark, stored with the dialogue: «the month now held was read out of a spoken message
 *     that was not an answer recognised by the month grammar». Set when such a month is taken,
 *     cleared whenever the month is given again or replaced; a record without it has none;
 *   · THE GATE: where the confirmation (switch on: the quote «Ναι» records) would be shown, a
 *     marked dialogue is asked «Για ποιον μήνα;» and is put where «Όχι» → «Μήνας» puts it; the
 *     cut amount's gate (EARS-A2) comes first when both are due;
 *   · one exception: an answer at the gate naming the month held, with no year, keeps the year held.
 * The parity table below holds the gate against the tree's own «Όχι» → «Μήνας».
 *
 * Clock: 22/12/2026 12:00 Athens. Names and figures are invented, the speech synthetic.
 */
import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

let VS;
let handleVoiceCommand;
let RealInboxItem;
/** The scanner's REAL `_saveVoiceSample`, cut out of its source and run against a stand-in collection. */
let scannerWriter;

beforeAll(async () => {
  VS = await import('../managers/voicesession.js');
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
  { id: 't2', name: 'ΘΗΤΑ ΩΜΕΓΑΣ' }
];
const REALM = { realmId: 'org-m', botToken: 'tok' };
const AMOUNT_Q = 'Ποιο είναι το ποσό; Πείτε σκέτο το ποσό (π.χ. «τριακόσια πενήντα») ή γράψτε το με ψηφία (π.χ. 350 ή 80,50).';
const CUT_GATE = AMOUNT_Q + ' Η ηχογράφηση κόπηκε — πείτε το ξανά.';
const MONTH_Q = 'Για ποιον μήνα;';
const METHOD_Q = 'Μέθοδος πληρωμής:';
const CONFIRM = (amount, month = 'Δεκέμβριος 2026', name = 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ') =>
  `Επιβεβαιώστε: καταβολή ενοικίου — ${name}, ${amount}\u00a0€, ${month}. Πατήστε «Ναι» ή «Όχι», ή απαντήστε γραπτά ή φωνητικά. Δοκιμαστική λειτουργία: δεν θα καταχωρηθεί τίποτα αυτόματα.`;
const QUOTE = (amount, month, method = 'μεταφορά') =>
  new RegExp(`^Επιβεβαιώστε την καταβολή ενοικίου:\\nΣΑΡΑΝΤΗΣ ΚΑΠΠΑ\\n${amount}\u00a0€ · ${month} · ${method}`);

const voiceCmd = (transcript) => ({ ok: true, mode: 'command', transcript, value: null, p: 0, lr: null, accept: false, reason: 'transcript', nFrames: 90, ms: 300 });
const amountNote = (value, transcript, extra) => ({ ok: true, mode: 'amount', transcript, value, p: 0.99, lr: -3, accept: true, reason: 'rank', nFrames: 31, truncMargin: null, truncAlt: null, ms: 300, ...extra });
const monthNote = (value, transcript, extra) => ({ ok: true, mode: 'month', transcript, value, p: 0.99, lr: -2, accept: true, reason: 'rank', nFrames: 40, ms: 300, ...extra });
const yesNo = (value, transcript, accept = true) => ({ ok: true, mode: 'yesno', transcript, value, p: 0.99, lr: -2, accept, reason: 'rank', nFrames: 20, ms: 300 });
/** «… διακόσια πενήντα Δεκέμβριος» with «Δεκέμβριος» heard «ΚΙ ΕΜΒΡΙΟΣ»: November, a month that was not said */
const OPEN_HEARD = { r: voiceCmd('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΣΑΡΑΝΤΗ ΔΙΑΚΟΣΙΑ ΠΕΝΗΝΤΑ ΚΙ ΕΜΒΡΙΟΣ') };
const OPEN_2025 = { r: voiceCmd('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΣΑΡΑΝΤΗ ΝΟΕΜΒΡΙΟΣ 2025') };
const OPEN_2027 = { r: voiceCmd('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΣΑΡΑΝΤΗ ΝΟΕΜΒΡΙΟΣ 2027') };
const OPEN_NO_MONTH = { r: voiceCmd('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΣΑΡΑΝΤΗ') };
const SPOKEN_250 = { r: amountNote(250, 'ΔΙΑΚΟΣΙΑ ΠΕΝΗΝΤΑ') };
const DEC = { r: monthNote(12, 'ΔΕΚΕΜΒΡΙΟΣ') };
const NOV = { r: monthNote(11, 'ΝΟΕΜΒΡΙΟΣ') };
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

/**
 * Messages and presses through the real handler. Telegram numbers the chat's messages, the bot's
 * among them, in one rising sequence: so does `n` here. `execute`: the organisation's switch is
 * on (the quote is the look's input as it is, so the confirmation shows what «Ναι» would record).
 */
function harness({ execute = false, lag = 0, pressTick = 1000, people = PEOPLE, writer = false } = {}) {
  let n = 100;
  // `clock` is Telegram's (a message's date); the api processes at `clock + skew` (deps.now)
  let clock = NOW;
  let skew = lag;
  const said = [];
  const saved = [];
  const queue = [];
  const looks = [];
  // `rows`: every record as it was last written, by dialogue (an ended one's too)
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
      // `writer`: the record as the scanner's own writer makes it, cast through the real schema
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
            return { quote: { ...input, label: input.tenantId === 't2' ? 'ΘΗΤΑ ΩΜΕΓΑΣ' : 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ', date: '22/12/2026', beforeCents: 0, afterCents: 0, attribution: [] } };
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
    /** The processing clock runs `ms` ahead of the messages' (behind: negative). */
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

async function writtenByScanner(s) {
  let doc;
  await scannerWriter((d) => (doc = d))(s);
  const cast = new RealInboxItem({ realmId: s.realmId, source: 'telegram', kind: 'voiceCommand', status: doc.status, voiceCommand: doc.voiceCommand, createdDate: new Date(NOW), updatedDate: new Date(NOW) });
  return JSON.parse(JSON.stringify(cast.toObject()));
}
/** What the dialogue holds, as the confirmation would print it. */
const held = (h) => {
  const s = h.session();
  return s && { asked: s.asked, person: s.slots.person?.id, amount: s.slots.amount?.value, month: s.slots.month, year: s.slots.year, method: s.slots.method };
};

describe('the heard month is taken as before; the bot asks it again where it would confirm', () => {
  it('rehearsal: the heard November is held, the amount asked as before, then the gate instead of the confirmation', async () => {
    const h = harness();
    expect(await h.send(OPEN_HEARD)).toBe(AMOUNT_Q);
    // the month is taken as it is heard, not dropped
    expect(held(h)).toEqual({ asked: 'amount', person: 't1', amount: undefined, month: 11, year: 2026, method: undefined });
    expect(h.session().heardMonth).toBe(true);
    expect(await h.send('250')).toBe(MONTH_Q);
    expect(h.said.some((x) => /Επιβεβαιώστε/.test(x.text))).toBe(false);
    // the state of «Όχι» → «Μήνας»: every piece held, the month being asked
    expect(held(h)).toEqual({ asked: 'month', person: 't1', amount: 250, month: 11, year: 2026, method: undefined });
    expect(h.session().phase).toBe('collecting');
    expect(await h.send('Δεκέμβριος')).toBe(CONFIRM('250,00'));
    expect(h.session().heardMonth).toBeUndefined();
    await h.send('ναι');
    expect(h.saved).toHaveLength(1);
    expect(h.saved[0].slots).toMatchObject({ month: 12, year: 2026, amount: { value: 250, source: 'text' } });
    expect(h.saved[0].outcome).toBe('validated');
  });

  it('rehearsal: the heard month asked again after a spoken amount too, the answer spoken in the month grammar', async () => {
    const h = harness();
    await h.send(OPEN_HEARD);
    expect(await h.send(SPOKEN_250)).toBe(MONTH_Q);
    expect(await h.send(DEC)).toBe(CONFIRM('250,00'));
  });

  it('switch on: the method asked as before, the ledger looked at, and the gate instead of the quote', async () => {
    const h = harness({ execute: true });
    await h.send(OPEN_HEARD);
    expect(await h.send('250')).toBe(METHOD_Q);
    expect(await h.press('Μεταφορά')).toBe(MONTH_Q);
    expect(h.looks).toEqual([{ tenantId: 't1', term: 2026110100, amountCents: 25000, type: 'transfer' }]);
    expect(h.said.some((x) => /Επιβεβαιώστε/.test(x.text))).toBe(false);
    expect(held(h)).toEqual({ asked: 'month', person: 't1', amount: 250, month: 11, year: 2026, method: 'transfer' });
    expect(h.session().quote).toBeUndefined();
    // the method's buttons are gone with the question they answered
    expect(h.said.some((x) => x.buttons)).toBe(false);
    expect(await h.send('Δεκέμβριος')).toMatch(QUOTE('250,00', 'Δεκέμβριος 2026'));
    expect(h.looks.at(-1)).toEqual({ tenantId: 't1', term: 2026120100, amountCents: 25000, type: 'transfer' });
  });

  it('switch on: the method typed, the gate at the quote', async () => {
    const h = harness({ execute: true });
    await h.send(OPEN_HEARD);
    await h.send('250');
    expect(await h.send('μεταφορά')).toBe(MONTH_Q);
    expect(await h.send(DEC)).toMatch(QUOTE('250,00', 'Δεκέμβριος 2026'));
  });

  it('a spoken opener with no month: the month asked by today\'s code, answered in the month grammar, confirmed with no second question', async () => {
    const h = harness();
    await h.send(OPEN_NO_MONTH);
    expect(await h.send('250')).toBe(MONTH_Q);
    expect(await h.send(DEC)).toBe(CONFIRM('250,00'));
    expect(h.said.filter((x) => x.text === MONTH_Q)).toHaveLength(1);
  });

  it('a typed command: no mark, no gate', async () => {
    const h = harness();
    expect(await h.send('ενοίκιο Σαράντη 250 Νοέμβριος')).toBe(CONFIRM('250,00', 'Νοέμβριος 2026'));
    expect(h.session().heardMonth).toBeUndefined();
  });
});

describe('the mark is set by a month read out of a spoken message, and only by one', () => {
  it('set by a spoken command', async () => {
    const h = harness();
    await h.send(OPEN_HEARD);
    expect(h.session().heardMonth).toBe(true);
  });
  it('set by a month word inside a spoken amount note (taken as today, into the empty month)', async () => {
    const h = harness();
    await h.send(OPEN_NO_MONTH);
    expect(await h.send({ r: amountNote(87, 'ΟΓΔΟΝΤΑ ΕΦΤΑ ΔΕΚΕΜΒΡΙΟΣ') })).toBe(MONTH_Q);
    expect(held(h)).toMatchObject({ asked: 'month', amount: 87, month: 12, year: 2026 });
    expect(await h.send('Δεκέμβριος')).toBe(CONFIRM('87,00'));
  });
  it('set by a spoken correction at «Τι να διορθώσω;»', async () => {
    const h = harness();
    expect(await h.send('ενοίκιο Σαράντη 250 Νοέμβριος')).toBe(CONFIRM('250,00', 'Νοέμβριος 2026'));
    await h.press('Όχι');
    expect(await h.send({ r: voiceCmd('ΔΕΚΕΜΒΡΙΟΣ') })).toBe(MONTH_Q);
    expect(held(h)).toMatchObject({ asked: 'month', month: 12 });
    expect(h.session().heardMonth).toBe(true);
    expect(await h.send(DEC)).toBe(CONFIRM('250,00'));
  });
  it('set by a spoken correction at the confirmation (its yes/no not accepted, the month read as today)', async () => {
    const h = harness();
    await h.send('ενοίκιο Σαράντη 250 Νοέμβριος');
    expect(await h.send({ r: yesNo(null, 'ΟΧΙ ΔΕΚΕΜΒΡΙΟΣ', false) })).toBe(MONTH_Q);
    expect(held(h)).toMatchObject({ asked: 'month', month: 12 });
    expect(h.session().heardMonth).toBe(true);
  });
  it('not set by a typed month', async () => {
    const h = harness();
    await h.send('ενοίκιο Σαράντη 250');
    expect(await h.send('Δεκέμβριος')).toBe(CONFIRM('250,00'));
    expect(h.session().heardMonth).toBeUndefined();
  });
  it('not set by a typed correction', async () => {
    const h = harness();
    await h.send('ενοίκιο Σαράντη 250 Νοέμβριος');
    await h.press('Όχι');
    expect(await h.send('Δεκέμβριος')).toBe(CONFIRM('250,00'));
    expect(h.session().heardMonth).toBeUndefined();
  });
  it('not set by a month answer read by the month grammar', async () => {
    const h = harness();
    await h.send('ενοίκιο Σαράντη 250');
    expect(await h.send(DEC)).toBe(CONFIRM('250,00'));
    expect(h.session().heardMonth).toBeUndefined();
  });
  it('not set by a month answer whose month grammar refused it (nothing taken)', async () => {
    const h = harness();
    await h.send('ενοίκιο Σαράντη 250');
    expect(await h.send({ r: monthNote(null, 'ΔΕΚΕΜΒΡΙΟΣ', { accept: false, value: 12 }) })).toBe(MONTH_Q);
    expect(h.session().heardMonth).toBeUndefined();
  });
});

describe('the mark is cleared whenever the month is given again or replaced', () => {
  const gated = async (opts) => {
    const h = harness(opts);
    await h.send(OPEN_HEARD);
    if (opts?.execute) {
      expect(await h.send('250')).toBe(METHOD_Q);
      expect(await h.press('Μεταφορά')).toBe(MONTH_Q);
    } else expect(await h.send('250')).toBe(MONTH_Q);
    expect(h.session().heardMonth).toBe(true);
    return h;
  };
  it('by a typed month', async () => {
    const h = await gated();
    expect(await h.send('Δεκέμβριος')).toBe(CONFIRM('250,00'));
    expect(h.session().heardMonth).toBeUndefined();
  });
  it('by the same month typed (it is given again)', async () => {
    const h = await gated();
    expect(await h.send('Νοέμβριος')).toBe(CONFIRM('250,00', 'Νοέμβριος 2026'));
    expect(h.session().heardMonth).toBeUndefined();
  });
  it('by a month spoken in the month grammar', async () => {
    const h = await gated();
    expect(await h.send(DEC)).toBe(CONFIRM('250,00'));
    expect(h.session().heardMonth).toBeUndefined();
  });
  it('by a typed month with a year', async () => {
    const h = await gated();
    expect(await h.send('Δεκέμβριος 2025')).toBe(CONFIRM('250,00', 'Δεκέμβριος 2025'));
  });
  it('not by a message that gives no month (the month asked again, as after «Μήνας»)', async () => {
    const h = await gated();
    expect(await h.send('250')).toBe(MONTH_Q);
    expect(h.session().heardMonth).toBe(true);
    expect(await h.send({ r: monthNote(null, 'ΕΜΒΡΙΟΣ', { accept: false, value: 11 }) })).toBe(MONTH_Q);
    expect(h.session().heardMonth).toBe(true);
    expect(await h.send('ναι')).toBe(MONTH_Q);
    expect(h.session().heardMonth).toBe(true);
  });
  it('switch on: by a typed month with a method, the method taken as today', async () => {
    const h = await gated({ execute: true });
    expect(await h.send('Δεκέμβριος μετρητά')).toMatch(QUOTE('250,00', 'Δεκέμβριος 2026', 'μετρητά'));
    expect(h.session().heardMonth).toBeUndefined();
  });
  it('by a typed new command that replaces the dialogue (its own month, unmarked)', async () => {
    const h = await gated();
    expect(await h.send('ενοίκιο Θήτα 300 Σεπτέμβριος')).toBe(CONFIRM('300,00', 'Σεπτέμβριος 2026', 'ΘΗΤΑ ΩΜΕΓΑΣ'));
    expect(h.session().heardMonth).toBeUndefined();
    expect(h.saved.map((s) => s.outcome)).toEqual(['abandoned']);
  });
  it('by a typed correction (the month replaced)', async () => {
    const h = harness();
    await h.send(OPEN_HEARD);
    const s = h.session();
    expect(s.heardMonth).toBe(true);
    // a correction replaces the month: the reading of a correction fills it
    s.asked = 'whatToFix';
    VS.advance(s, { text: 'όχι Δεκέμβριος', source: 'text' }, PEOPLE, NOW);
    expect(s.heardMonth).toBeUndefined();
    expect(s.slots.month).toBe(12);
  });
  it('switch on: a refusal of the ledger keeps the mark; a typed month at «Τι να διορθώσω;» clears it', async () => {
    const h = harness({ execute: true });
    h.deps.previewPayment = async () => ({ refused: { code: 'x', text: 'Όχι από το bot.' } });
    await h.send(OPEN_HEARD);
    await h.send('250');
    expect(await h.press('Μεταφορά')).toBe('Όχι από το bot.');
    expect(h.session().heardMonth).toBe(true);
    h.deps.previewPayment = async (_r, input) => ({ quote: { ...input, label: 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ', date: '22/12/2026', beforeCents: 0, afterCents: 0, attribution: [] } });
    expect(await h.send('Δεκέμβριος')).toMatch(QUOTE('250,00', 'Δεκέμβριος 2026'));
    expect(h.session().heardMonth).toBeUndefined();
  });
});

describe('the year held is kept by an answer at the gate naming the same month', () => {
  const gated2025 = async () => {
    const h = harness();
    expect(await h.send(OPEN_2025)).toBe(AMOUNT_Q);
    expect(held(h)).toMatchObject({ month: 11, year: 2025 });
    expect(await h.send('250')).toBe(MONTH_Q);
    return h;
  };
  it('heard «… ΝΟΕΜΒΡΙΟΣ 2025», the gate, typed «Νοέμβριος»: November 2025', async () => {
    const h = await gated2025();
    expect(await h.send('Νοέμβριος')).toBe(CONFIRM('250,00', 'Νοέμβριος 2025'));
  });
  it('heard «… ΝΟΕΜΒΡΙΟΣ 2025», the gate, «Νοέμβριος» spoken: November 2025', async () => {
    const h = await gated2025();
    expect(await h.send(NOV)).toBe(CONFIRM('250,00', 'Νοέμβριος 2025'));
  });
  it('heard «… ΝΟΕΜΒΡΙΟΣ 2025», the gate, «Δεκέμβριος»: December as a correction to it gives (2026)', async () => {
    const h = await gated2025();
    expect(await h.send('Δεκέμβριος')).toBe(CONFIRM('250,00', 'Δεκέμβριος 2026'));
  });
  it('heard «… ΝΟΕΜΒΡΙΟΣ 2025», the gate, «Νοέμβριος 2026» typed: the year said', async () => {
    const h = await gated2025();
    expect(await h.send('Νοέμβριος 2026')).toBe(CONFIRM('250,00', 'Νοέμβριος 2026'));
  });
  it('the year kept after a restart at the gate too', async () => {
    const h = await gated2025();
    h.restart();
    expect(await h.send('Νοέμβριος')).toBe(CONFIRM('250,00', 'Νοέμβριος 2025'));
  });
});

describe('with the cut amount of EARS-A2: the amount\'s gate first, then the month\'s, one question a reply', () => {
  it('rehearsal: a heard month and a cut amount', async () => {
    const h = harness();
    await h.send(OPEN_HEARD);
    expect(await h.send(CUT_80)).toBe(CUT_GATE);
    expect(held(h)).toMatchObject({ asked: 'amount', amount: 80, month: 11 });
    expect(h.session()).toMatchObject({ cutAmount: true, heardMonth: true });
    expect(await h.send('87')).toBe(MONTH_Q);
    expect(await h.send('Δεκέμβριος')).toBe(CONFIRM('87,00'));
  });
  it('switch on: a heard month and a cut amount', async () => {
    const h = harness({ execute: true });
    await h.send(OPEN_HEARD);
    expect(await h.send(CUT_80)).toBe(METHOD_Q);
    expect(await h.press('Μεταφορά')).toBe(CUT_GATE);
    expect(await h.send('87')).toBe(MONTH_Q);
    expect(await h.send(DEC)).toMatch(QUOTE('87,00', 'Δεκέμβριος 2026'));
  });
  it('a cut note again at the amount\'s gate: the amount\'s gate again, the month\'s only once the amount is whole', async () => {
    const h = harness();
    await h.send(OPEN_HEARD);
    expect(await h.send(CUT_80)).toBe(CUT_GATE);
    expect(await h.send(CUT_80)).toBe(CUT_GATE);
    expect(await h.send('87')).toBe(MONTH_Q);
    expect(h.said.filter((x) => x.text === MONTH_Q || x.text === CUT_GATE).map((x) => x.text)).toEqual([CUT_GATE, CUT_GATE, MONTH_Q]);
    expect(await h.send(DEC)).toBe(CONFIRM('87,00'));
  });
});

describe('the mark is stored with the dialogue and rebuilt after a restart', () => {
  it('rehearsal: the gate stores the dialogue (where the confirmation would have), a restart, typed December is taken', async () => {
    const h = harness();
    await h.send(OPEN_HEARD);
    expect(h.store.record).toBeNull();
    expect(await h.send('250')).toBe(MONTH_Q);
    expect(h.store.record.voiceCommand).toMatchObject({ asked: 'month', amount: 250, month: 11, heardMonth: true });
    h.restart();
    expect(h.session()).toBeNull();
    expect(await h.send('Δεκέμβριος')).toBe(CONFIRM('250,00'));
  });
  it('rehearsal: no record before the gate, as before', async () => {
    const h = harness();
    await h.send(OPEN_HEARD);
    expect(h.store.record).toBeNull();
  });
  it('switch on: the mark is in the record from the spoken command on, and a restart before the method keeps the gate', async () => {
    const h = harness({ execute: true });
    await h.send(OPEN_HEARD);
    expect(h.store.record.voiceCommand.heardMonth).toBe(true);
    h.restart();
    expect(await h.send('250')).toBe(METHOD_Q);
    h.restart();
    expect(await h.press('Μεταφορά')).toBe(MONTH_Q);
    h.restart();
    expect(await h.send('Δεκέμβριος')).toMatch(QUOTE('250,00', 'Δεκέμβριος 2026'));
  });
  it('the mark leaves the record when the month is given again', async () => {
    const h = harness({ execute: true });
    await h.send(OPEN_HEARD);
    await h.send('250');
    await h.press('Μεταφορά');
    await h.send('Δεκέμβριος');
    expect(h.store.record.voiceCommand.heardMonth).toBeUndefined();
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
    const vc = { dialogueId: 'd1', asked: 'month', amount: 250, month: 11, year: 2026, expiresAt: new Date(NOW + 60_000), transcript: [], decodes: [] };
    if (raw !== undefined) vc.heardMonth = raw;
    const s = VS.sessionFromRecord({ realmId: 'org-m', createdDate: new Date(NOW), voiceCommand: vc });
    expect(!!s.heardMonth).toBe(marked);
    if (!marked) expect('heardMonth' in s).toBe(false);
  });
  it.each([false, true])('the mark is rebuilt in both modes (switch on: %s)', (execute) => {
    const vc = { dialogueId: 'd1', asked: 'amount', month: 11, year: 2026, heardMonth: true, expiresAt: new Date(NOW + 60_000), transcript: [], decodes: [], ...(execute ? { mode: 'execute', executeOrg: true } : {}) };
    expect(VS.sessionFromRecord({ realmId: 'org-m', createdDate: new Date(NOW), voiceCommand: vc }).heardMonth).toBe(true);
  });
  it('a pending record made before this change (the heard month, switch on), a restart, the method: the quote, as before', async () => {
    const h = harness({ execute: true });
    await h.send(OPEN_HEARD);
    await h.send('250');
    // the record as the code before this change wrote it: no mark
    delete h.store.record.voiceCommand.heardMonth;
    h.restart();
    expect(await h.press('Μεταφορά')).toMatch(QUOTE('250,00', 'Νοέμβριος 2026'));
  });
  it('the dialogue timing out at the gate is abandoned by the sweep of the records', async () => {
    const h = harness();
    await h.send(OPEN_HEARD);
    await h.send('250');
    h.restart();
    h.tick(14 * 60 * 1000);
    await h.expire();
    expect(h.store.record).toBeNull();
    expect(h.saved.map((s) => [s.outcome, s.slots.month])).toEqual([['abandoned', 11]]);
    expect(await h.send('Δεκέμβριος')).toBeNull();
  });
  it('the scanner writes the mark and the schema declares it (both modes)', () => {
    const scanner = fs.readFileSync(path.join(HERE, '../jobs/telegramInboxScanner.ts'), 'utf8');
    const at = scanner.indexOf('async function _saveVoiceSample');
    const body = scanner.slice(at, scanner.indexOf('\n}', at));
    const written = body.slice(body.indexOf('const voiceCommand = {'), body.indexOf('...(session.executeOrg'));
    expect(written).toContain('...(session.heardMonth ? { heardMonth: true } : {})');
    const kept = new RealInboxItem({ realmId: 'r', kind: 'voiceCommand', voiceCommand: { dialogueId: 'd', heardMonth: true } });
    expect(kept.toObject().voiceCommand.heardMonth).toBe(true);
  });
});

/**
 * The gate's promise: from the gate on, the dialogue is where today's code is after «Όχι» →
 * «Μήνας». Each row runs twice in this tree: A, the heard November and the gate; B, the same
 * November from the month grammar (a spoken opener without a month, so the same pieces are spoken),
 * the confirmation, «Όχι», «Μήνας». Then the same messages: every answer and every piece held must
 * be the same (with a restart before them, too).
 */
describe('parity: the gate is «Όχι» → «Μήνας»', () => {
  // (R2) every message at the gate, typed or spoken, a command included, is read as after «Μήνας»
  const ROWS = [
    ['a typed month', ['Δεκέμβριος']],
    ['the same month typed', ['Νοέμβριος']],
    ['a typed month with a year', ['Δεκέμβριος 2025']],
    ['a typed month with an amount (the stray amount ignored)', ['Δεκέμβριος 300']],
    ['a typed month with an amount, the month first in words', ['Ιούλιος 350']],
    ['a typed month with a name (the stray name ignored)', ['Θήτα Δεκέμβριος']],
    ['an amount alone, then the month', ['450', 'Δεκέμβριος']],
    ['a name alone, then the month', ['Θήτα', 'Δεκέμβριος']],
    ['a number of a year, then the month', ['2026', 'Δεκέμβριος']],
    ['«ναι αλλά 300», then the month', ['ναι αλλά 300', 'Δεκέμβριος']],
    ['a spoken month, right', [DEC]],
    ['a spoken month, another', [{ r: monthNote(9, 'ΣΕΠΤΕΜΒΡΙΟΣ') }]],
    ['a spoken month refused, then typed', [{ r: monthNote(null, 'ΕΜΒΡΙΟΣ', { accept: false }) }, 'Δεκέμβριος']],
    ['«ναι», then the month', ['ναι', 'Δεκέμβριος']],
    ['«όχι», then the month', ['όχι', 'Δεκέμβριος']],
    ['«όχι, Δεκέμβριος»', ['όχι, Δεκέμβριος']],
    ['a payment sentence that is not a command (W4), then the month', ['Πληρωμή λογαριασμού Θήτα 419 ευρώ Μάιος', 'Δεκέμβριος']],
    ['the same command typed with another month', ['ενοίκιο Σαράντη 250 Δεκέμβριος']],
    ['the same command typed with another amount and month', ['ενοίκιο Σαράντη 300 Δεκέμβριος']],
    ['the same command typed, the same month', ['ενοίκιο Σαράντη 250 Νοέμβριος']],
    ['a command for another tenant typed', ['ενοίκιο Θήτα 300 Σεπτέμβριος']],
    ['a command for another tenant typed, no month', ['ενοίκιο Θήτα 300']],
    ['a spoken command for another tenant (read in the month grammar)', [{ r: monthNote(9, 'ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΘΗΤΑ ΣΕΠΤΕΜΒΡΙΟΣ') }]],
    ['a spoken command refused by the month grammar', [{ r: monthNote(null, 'ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΘΗΤΑ ΣΕΠΤΕΜΒΡΙΟΣ', { accept: false }) }, 'Δεκέμβριος']],
    ['a spoken command for the same tenant (read in the month grammar)', [{ r: monthNote(7, 'ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΣΑΡΑΝΤΗ ΤΕΤΡΑΚΟΣΙΑ ΙΟΥΛΙΟΣ') }]],
    ['«ενοίκιο Ιούλιος 450» typed (the month taken, the amount kept)', ['ενοίκιο Ιούλιος 450']],
    ['«πληρωμή ενοικίου Ιούλιος 450» typed', ['πληρωμή ενοικίου Ιούλιος 450']],
    ['«ενοίκιο 450» typed, then the month', ['ενοίκιο 450', 'Δεκέμβριος']],
    ['«ενοίκιο Θήτα 300 Μάιος» typed (another tenant)', ['ενοίκιο Θήτα 300 Μάιος']],
    ['«ενοίκιο Σαράντη 300» typed (the same tenant, another amount), then the month', ['ενοίκιο Σαράντη 300', 'Δεκέμβριος']],
    ['«όχι, ενοίκιο Ιούλιος 480», then «Ιούλιος 480»', ['όχι, ενοίκιο Ιούλιος 480', 'Ιούλιος 480']],
    ['«όχι ενοίκιο 480», then the month', ['όχι ενοίκιο 480', 'Δεκέμβριος']],
    ['the month, then a correction of the amount', ['Δεκέμβριος', 'όχι', '300']]
  ];
  const EXEC_ROWS = [
    ['a typed month with a method', ['Δεκέμβριος μετρητά']],
    ['a typed month with two methods', ['Δεκέμβριος μετρητά επιταγή']],
    ['the month, then «Όχι» and a method', ['Δεκέμβριος', { press: 'Όχι' }, 'επιταγή']],
    ['the month, then «Ναι» typed', ['Δεκέμβριος', 'ναι']],
    ['«ενοίκιο Ιούλιος 450 μετρητά» typed', ['ενοίκιο Ιούλιος 450 μετρητά']],
    ['«όχι, ενοίκιο Ιούλιος 480 επιταγή» typed', ['όχι, ενοίκιο Ιούλιος 480 επιταγή']]
  ];
  const run = async (gate, execute, amount, restart, steps, people) => {
    // the two runs share the dialogues' memory: each starts with none
    VS._clearAll();
    const h = harness({ execute, people });
    let r;
    if (gate) {
      await h.send(OPEN_HEARD);
      r = await h.send(amount);
    } else {
      await h.send(OPEN_NO_MONTH);
      expect(await h.send(amount)).toBe(MONTH_Q);
      r = await h.send(NOV);
    }
    if (r === METHOD_Q) r = await h.press('Μεταφορά');
    if (gate) expect(r).toBe(MONTH_Q);
    else {
      expect(r).toMatch(/^Επιβεβαιώστε/);
      await h.press('Όχι');
      expect(await h.press('Μήνας')).toBe(MONTH_Q);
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
  // a typed command whose name ties two tenants (at a confirmation «Δεν το κατάλαβα»; at a month
  // question the month asked again, as there)
  const TIED = [...PEOPLE, { id: 't3', name: 'ΛΑΜΔΑ ΑΛΦΑ' }, { id: 't4', name: 'ΛΑΜΔΑ ΒΗΤΑ' }];
  for (const execute of [false, true])
    for (const restart of [false, true])
      it(`${execute ? 'switch on' : 'rehearsal'}, ${restart ? 'a restart at the gate' : 'no restart'}: a typed command naming two tenants («ενοίκιο Λάμδα»), then the month`, async () => {
        const r = VS.extractSlots({ text: 'ενοίκιο Λάμδα', source: 'text' }, TIED, NOW);
        expect(r.candidates).toHaveLength(2);
        expect(VS.isCommand(r)).toBe(true);
        const a = await run(true, execute, '250', restart, ['ενοίκιο Λάμδα', 'Δεκέμβριος'], TIED);
        const b = await run(false, execute, '250', restart, ['ενοίκιο Λάμδα', 'Δεκέμβριος'], TIED);
        expect(a[0][0]).toBe(MONTH_Q);
        expect(a).toEqual(b);
      });
});

/**
 * R2 (the lead's ruling, replacing R1'): at the gate every message, typed or spoken, is read as after
 * «Όχι» → «Μήνας» (the parity table above holds the typed commands). What stays as built: while the heard
 * month is held the gate stands again wherever the confirmation would next be shown. THE LIMIT: a
 * message at the gate that is more than a month is read as at a month question.
 */
describe('R2: at the gate every message is read as after «Μήνας»; the limit', () => {
  const toGate = async (h) => {
    await h.send(OPEN_HEARD);
    let r = await h.send('250');
    if (r === METHOD_Q) r = await h.press('Μεταφορά');
    expect(r).toBe(MONTH_Q);
  };
  it.each([false, true])('the limit (switch on: %s): «ενοίκιο Ιούλιος 450» typed at the gate gives July and keeps the amount', async (execute) => {
    const h = harness({ execute });
    await toGate(h);
    const r = await h.send('ενοίκιο Ιούλιος 450');
    if (execute) expect(r).toMatch(QUOTE('250,00', 'Ιούλιος 2026'));
    else expect(r).toBe(CONFIRM('250,00', 'Ιούλιος 2026'));
  });
  it('«όχι, ενοίκιο Ιούλιος 480» at the gate: July, the amount kept; then «Ιούλιος 480» at the confirmation: 480', async () => {
    const h = harness();
    await toGate(h);
    expect(await h.send('όχι, ενοίκιο Ιούλιος 480')).toBe(CONFIRM('250,00', 'Ιούλιος 2026'));
    expect(await h.send('Ιούλιος 480')).toBe(CONFIRM('480,00', 'Ιούλιος 2026'));
  });
  it('«ενοίκιο Θήτα 300 Μάιος» typed at the gate: a new command, the dialogue replaced, no gate', async () => {
    const h = harness();
    await toGate(h);
    expect(await h.send('ενοίκιο Θήτα 300 Μάιος')).toBe(CONFIRM('300,00', 'Μάιος 2026', 'ΘΗΤΑ ΩΜΕΓΑΣ'));
    expect(h.saved.map((s) => s.outcome)).toEqual(['abandoned']);
  });
  it('a bare typed amount at the gate: the month asked again, the amount kept', async () => {
    const h = harness();
    await toGate(h);
    expect(await h.send('ενοίκιο 450')).toBe(MONTH_Q);
    expect(await h.send('450')).toBe(MONTH_Q);
    expect(held(h)).toEqual({ asked: 'month', person: 't1', amount: 250, month: 11, year: 2026, method: undefined });
    expect(await h.send('Δεκέμβριος')).toBe(CONFIRM('250,00'));
  });
  it('a bare typed name at the gate: the month asked again, the tenant kept', async () => {
    const h = harness();
    await toGate(h);
    expect(await h.send('Θήτα')).toBe(MONTH_Q);
    expect(held(h)).toMatchObject({ asked: 'month', person: 't1', amount: 250, month: 11 });
  });
  it('switch on, «ναι» typed at the gate: the month asked again, no look at the ledger', async () => {
    const h = harness({ execute: true });
    await toGate(h);
    const looks = h.looks.length;
    expect(await h.send('ναι')).toBe(MONTH_Q);
    expect(h.looks).toHaveLength(looks);
    expect(held(h)).toMatchObject({ asked: 'month', amount: 250, month: 11 });
    expect(h.session().phase).toBe('collecting');
  });
  it('switch on, a typed method alone at the gate: taken, and the gate stands again (the heard month still held)', async () => {
    const h = harness({ execute: true });
    await toGate(h);
    expect(await h.send('επιταγή')).toBe(MONTH_Q);
    expect(held(h)).toEqual({ asked: 'month', person: 't1', amount: 250, month: 11, year: 2026, method: 'cheque' });
    expect(h.session()).toMatchObject({ heardMonth: true, monthGateAsked: true });
    expect(await h.send('Δεκέμβριος')).toMatch(QUOTE('250,00', 'Δεκέμβριος 2026', 'επιταγή'));
  });
  it('a SPOKEN message at the gate is read by the month grammar (the limit)', async () => {
    const h = harness();
    await toGate(h);
    expect(await h.send({ r: monthNote(null, 'ΕΝΟΙΚΙΟ ΙΟΥΛΙΟΣ ΤΕΤΡΑΚΟΣΙΑ ΠΕΝΗΝΤΑ', { accept: false }) })).toBe(MONTH_Q);
    expect(held(h)).toMatchObject({ asked: 'month', amount: 250, month: 11 });
  });
});

/**
 * R2 b, c: the gate's own month question is marked (`monthGateAsked`, stored with the dialogue in
 * both modes): set when the gate asks, gone once that question is answered or left, or the dialogue
 * replaced. The year exception reads it alone: after a MANUAL «Μήνας» (the correction's button,
 * after «Όχι» or after the ledger refused) the month is read as today, the heard month held or not.
 */
describe('the gate\'s question is marked; the year held is kept only there', () => {
  const quoteOf = (input) => ({ quote: { ...input, label: 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ', date: '22/12/2026', beforeCents: 0, afterCents: 0, attribution: [] } });
  /** The look at the ledger refuses the `nth` time it is asked (1: the first), and quotes otherwise. */
  const refuseLook = (h, nth) => {
    let k = 0;
    h.deps.previewPayment = async (_r, input) => {
      h.looks.push(input);
      return ++k === nth ? { refused: { code: 'x', text: 'Όχι από το bot.' } } : quoteOf(input);
    };
  };
  const gate2025 = async (h, execute) => {
    expect(await h.send(OPEN_2025)).toBe(AMOUNT_Q);
    if (execute) {
      expect(await h.send('250')).toBe(METHOD_Q);
      expect(await h.press('Μεταφορά')).toBe(MONTH_Q);
    } else expect(await h.send('250')).toBe(MONTH_Q);
  };
  it.each([false, true])('set by the gate and stored; rebuilt after a restart; gone once the question is answered (switch on: %s)', async (execute) => {
    const h = harness({ execute });
    await gate2025(h, execute);
    expect(h.session().monthGateAsked).toBe(true);
    expect(h.store.record.voiceCommand).toMatchObject({ asked: 'month', heardMonth: true, monthGateAsked: true });
    h.restart();
    expect(VS.sessionFromRecord(h.store.record).monthGateAsked).toBe(true);
    const r = await h.send('Νοέμβριος');
    if (execute) expect(r).toMatch(QUOTE('250,00', 'Νοέμβριος 2025'));
    else expect(r).toBe(CONFIRM('250,00', 'Νοέμβριος 2025'));
    expect('monthGateAsked' in h.session()).toBe(false);
    expect('monthGateAsked' in h.store.record.voiceCommand).toBe(false);
  });
  it('kept while the gate\'s question is asked again, across a restart', async () => {
    const h = harness();
    await gate2025(h, false);
    expect(await h.send('450')).toBe(MONTH_Q);
    expect(h.store.record.voiceCommand.monthGateAsked).toBe(true);
    h.restart();
    expect(await h.send('ναι')).toBe(MONTH_Q);
    h.restart();
    expect(await h.send('Νοέμβριος')).toBe(CONFIRM('250,00', 'Νοέμβριος 2025'));
  });
  it('gone with a dialogue replaced by a new command at the gate', async () => {
    const h = harness();
    await gate2025(h, false);
    expect(await h.send('ενοίκιο Θήτα 300')).toBe(MONTH_Q);
    expect(h.session().slots.person.id).toBe('t2');
    expect('monthGateAsked' in h.session()).toBe(false);
    expect(await h.send('Νοέμβριος')).toBe(CONFIRM('300,00', 'Νοέμβριος 2026', 'ΘΗΤΑ ΩΜΕΓΑΣ'));
  });
  it('not set by a manual «Μήνας», nor stored with it', async () => {
    const h = harness();
    await h.send('ενοίκιο Σαράντη 250 Νοέμβριος 2025');
    await h.press('Όχι');
    expect(await h.press('Μήνας')).toBe(MONTH_Q);
    expect('monthGateAsked' in h.session()).toBe(false);
    expect('monthGateAsked' in h.store.record.voiceCommand).toBe(false);
    expect(await h.send('Νοέμβριος')).toBe(CONFIRM('250,00', 'Νοέμβριος 2026'));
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
    const vc = { dialogueId: 'd1', asked: 'month', amount: 250, month: 11, year: 2025, heardMonth: true, expiresAt: new Date(NOW + 60_000), transcript: [], decodes: [] };
    if (raw !== undefined) vc.monthGateAsked = raw;
    const s = VS.sessionFromRecord({ realmId: 'org-m', createdDate: new Date(NOW), voiceCommand: vc });
    expect(!!s.monthGateAsked).toBe(marked);
    if (!marked) expect('monthGateAsked' in s).toBe(false);
  });
  it.each([false, true])('the gate\'s question is rebuilt in both modes (switch on: %s)', (execute) => {
    const vc = { dialogueId: 'd1', asked: 'month', month: 11, year: 2025, heardMonth: true, monthGateAsked: true, expiresAt: new Date(NOW + 60_000), transcript: [], decodes: [], ...(execute ? { mode: 'execute', executeOrg: true, method: 'transfer' } : {}) };
    expect(VS.sessionFromRecord({ realmId: 'org-m', createdDate: new Date(NOW), voiceCommand: vc }).monthGateAsked).toBe(true);
  });
  it.each([false, true])('a record at the month question without the field (switch on: %s), a restart, the same month: read as today (the year of today)', async (execute) => {
    const h = harness({ execute });
    await gate2025(h, execute);
    // the record as a writer without the field wrote it: the heard month held, the month asked
    delete h.store.record.voiceCommand.monthGateAsked;
    h.restart();
    const r = await h.send('Νοέμβριος');
    if (execute) expect(r).toMatch(QUOTE('250,00', 'Νοέμβριος 2026'));
    else expect(r).toBe(CONFIRM('250,00', 'Νοέμβριος 2026'));
  });
  it('the scanner writes the gate\'s question and the schema declares it', () => {
    const scanner = fs.readFileSync(path.join(HERE, '../jobs/telegramInboxScanner.ts'), 'utf8');
    const at = scanner.indexOf('async function _saveVoiceSample');
    const body = scanner.slice(at, scanner.indexOf('\n}', at));
    const written = body.slice(body.indexOf('const voiceCommand = {'), body.indexOf('...(session.executeOrg'));
    expect(written).toContain("...(session.monthGateAsked && !session.outcome && session.asked === 'month' ? { monthGateAsked: true } : {})");
    const kept = new RealInboxItem({ realmId: 'r', kind: 'voiceCommand', voiceCommand: { dialogueId: 'd', monthGateAsked: true } });
    expect(kept.toObject().voiceCommand.monthGateAsked).toBe(true);
  });

  // (R3) the record, written by the scanner's own writer, holds the gate's question only while its
  // dialogue is open at it: the row of a dialogue that ended or left it holds none
  const ENDINGS = [
    ['replaced by a new command', false, async (h) => expect(await h.send('ενοίκιο Θήτα 300')).toBe(MONTH_Q), 'abandoned'],
    ['a message after its time limit', false, async (h) => {
      h.tick(11 * 60 * 1000);
      expect(await h.send('Νοέμβριος')).toBeNull();
    }, 'abandoned'],
    ['swept after its time limit', false, async (h) => {
      h.tick(14 * 60 * 1000);
      await h.expire();
    }, 'abandoned'],
    ['the organisation\'s switch turned off', true, async (h) => {
      h.deps.executeMode = async () => false;
      await h.send('Νοέμβριος');
    }, 'abandoned'],
    ['answered, then «Ναι»', false, async (h) => {
      expect(await h.send('Νοέμβριος')).toBe(CONFIRM('250,00', 'Νοέμβριος 2025'));
      await h.press('Ναι');
    }, 'validated'],
    ['answered, then «Όχι»', false, async (h) => {
      await h.send('Νοέμβριος');
      expect(await h.press('Όχι')).toMatch(/^Τι να διορθώσω/);
    }, undefined],
    ['switch on, a method typed at the gate, the ledger refuses', true, async (h) => {
      // the next look (the first since this stand-in) refuses
      refuseLook(h, 1);
      expect(await h.send('επιταγή')).toBe('Όχι από το bot.');
    }, undefined]
  ];
  for (const restart of [false, true])
    it.each([...ENDINGS, ...ENDINGS.filter(([n, e]) => !e && !/Ναι/.test(n)).map(([n, , end, o]) => [`${n}, switch on`, true, end, o])])(`R3, ${restart ? 'a restart at the gate' : 'no restart'}: the stored row of a dialogue %s holds no gate's question`, async (_n, execute, end, outcome) => {
      const h = harness({ execute, writer: true });
      await gate2025(h, execute);
      const id = h.session().id;
      expect(h.store.rows.get(id).voiceCommand.monthGateAsked).toBe(true);
      if (restart) h.restart();
      await end(h);
      const row = h.store.rows.get(id).voiceCommand;
      expect(row.outcome).toBe(outcome);
      expect('monthGateAsked' in row).toBe(false);
    });
  it.each([false, true])('R3: the stored row of a dialogue still open at the gate holds the gate\'s question, across a restart and a question asked again (switch on: %s)', async (execute) => {
    const h = harness({ execute, writer: true });
    await gate2025(h, execute);
    const id = h.session().id;
    h.restart();
    expect(await h.send('450')).toBe(MONTH_Q);
    expect(h.store.rows.get(id).voiceCommand).toMatchObject({ asked: 'month', monthGateAsked: true });
    h.restart();
    const r = await h.send('Νοέμβριος');
    if (execute) expect(r).toMatch(QUOTE('250,00', 'Νοέμβριος 2025'));
    else expect(r).toBe(CONFIRM('250,00', 'Νοέμβριος 2025'));
    expect('monthGateAsked' in h.store.rows.get(id).voiceCommand).toBe(false);
  });
  // «Μήνας» pressed by hand: the month read as today; a restart anywhere changes nothing
  const RESTARTS = [['no restart', -1], ['a restart before «Μήνας»', 0], ['a restart before the answer', 1]];
  it.each(RESTARTS)('the review\'s case, %s: the ledger refuses the heard November 2027, «Μήνας» PRESSED, a typed command «ενοίκιο Δεκέμβριος 480»: December, the amount kept, as today', async (_n, at) => {
    const h = harness({ execute: true });
    refuseLook(h, 1);
    expect(await h.send(OPEN_2027)).toBe(AMOUNT_Q);
    expect(await h.send('250')).toBe(METHOD_Q);
    expect(await h.press('Μεταφορά')).toBe('Όχι από το bot.');
    expect(h.session().heardMonth).toBe(true);
    if (at === 0) h.restart();
    expect(await h.press('Μήνας')).toBe(MONTH_Q);
    if (at === 1) h.restart();
    expect(await h.send('ενοίκιο Δεκέμβριος 480')).toMatch(QUOTE('250,00', 'Δεκέμβριος 2026'));
    expect(h.looks.at(-1)).toEqual({ tenantId: 't1', term: 2026120100, amountCents: 25000, type: 'transfer' });
  });
  it.each(RESTARTS)('the year exception not after a manual «Μήνας», %s: the ledger refuses the heard November 2025, «Μήνας», «Νοέμβριος»: November of today\'s year', async (_n, at) => {
    const h = harness({ execute: true });
    refuseLook(h, 1);
    await h.send(OPEN_2025);
    await h.send('250');
    expect(await h.press('Μεταφορά')).toBe('Όχι από το bot.');
    if (at === 0) h.restart();
    expect(await h.press('Μήνας')).toBe(MONTH_Q);
    if (at === 1) h.restart();
    expect(await h.send('Νοέμβριος')).toMatch(QUOTE('250,00', 'Νοέμβριος 2026'));
  });
  it.each(RESTARTS)('the gate\'s question left, %s: the gate, a typed method, the ledger refuses, «Μήνας», «Νοέμβριος»: November of today\'s year', async (_n, at) => {
    const h = harness({ execute: true });
    refuseLook(h, 2);
    await gate2025(h, true);
    expect(h.session().monthGateAsked).toBe(true);
    expect(await h.send('επιταγή')).toBe('Όχι από το bot.');
    expect('monthGateAsked' in h.session()).toBe(false);
    expect('monthGateAsked' in h.store.record.voiceCommand).toBe(false);
    if (at === 0) h.restart();
    expect(await h.press('Μήνας')).toBe(MONTH_Q);
    if (at === 1) h.restart();
    expect(await h.send('Νοέμβριος')).toMatch(QUOTE('250,00', 'Νοέμβριος 2026', 'επιταγή'));
  });
  it.each(RESTARTS)('the gate\'s question answered, %s: «Δεκέμβριος 2025» at the gate, «Όχι», «Μήνας», «Δεκέμβριος»: December of today\'s year', async (_n, at) => {
    const h = harness();
    await gate2025(h, false);
    expect(await h.send('Δεκέμβριος 2025')).toBe(CONFIRM('250,00', 'Δεκέμβριος 2025'));
    expect('monthGateAsked' in h.store.record.voiceCommand).toBe(false);
    await h.press('Όχι');
    if (at === 0) h.restart();
    expect(await h.press('Μήνας')).toBe(MONTH_Q);
    if (at === 1) h.restart();
    expect(await h.send('Δεκέμβριος')).toBe(CONFIRM('250,00', 'Δεκέμβριος 2026'));
  });
  // a restart between any two turns of a dialogue that meets the gate: the year held kept AT it
  for (const execute of [false, true]) {
    const steps = execute ? ['open', '250', 'press', 'answer'] : ['open', '250', 'answer'];
    // a rehearsal has no record before the gate (as today a restart there loses the dialogue)
    const restarts = steps.map((s, i) => [s, i]).filter(([s]) => execute || s !== '250');
    it.each(restarts)(`${execute ? 'switch on' : 'rehearsal'}: a restart before «%s»: the year held kept at the gate`, async (_s, k) => {
      const h = harness({ execute });
      const said = [];
      for (const [i, st] of steps.entries()) {
        if (i === k) h.restart();
        if (st === 'open') said.push(await h.send(OPEN_2025));
        else if (st === '250') said.push(await h.send('250'));
        else if (st === 'press') said.push(await h.press('Μεταφορά'));
        else said.push(await h.send('Νοέμβριος'));
      }
      expect(said.at(-2)).toBe(MONTH_Q);
      if (execute) expect(said.at(-1)).toMatch(QUOTE('250,00', 'Νοέμβριος 2025'));
      else expect(said.at(-1)).toBe(CONFIRM('250,00', 'Νοέμβριος 2025'));
    });
  }
});
/**
 * Two clocks. A message's date (Telegram's) times the dialogue; a press has none and is timed by
 * the api's own clock (deps.now), so «Όχι» → «Μήνας» renews the time limit from the moment the
 * month is asked. The gate asks the same question and must renew it the same way.
 */
describe('two clocks: the gate renews the time limit as «Μήνας» does', () => {
  const MIN = 60 * 1000;
  const TTL = 10 * MIN;
  // the heard month's dialogue (the gate) against the same November from the month grammar,
  // «Όχι», «Μήνας»; the presses are handled at the instant the gate would be
  const run = async (gate, { execute, lag, restart, typed }) => {
    VS._clearAll();
    const h = harness({ execute, lag: 0, pressTick: 0 });
    let r;
    if (gate) {
      await h.send(OPEN_HEARD);
      h.lag(lag);
      r = await h.send('250');
    } else {
      await h.send(OPEN_NO_MONTH);
      await h.send('250');
      h.lag(lag);
      r = await h.send(NOV);
    }
    if (r === METHOD_Q) r = typed ? await h.send('μεταφορά') : await h.press('Μεταφορά');
    const asked = h.processed();
    if (gate) expect(r).toBe(MONTH_Q);
    else {
      expect(r).toMatch(/^Επιβεβαιώστε/);
      await h.press('Όχι');
      expect(await h.press('Μήνας')).toBe(MONTH_Q);
    }
    const expiresAt = Date.parse(h.store.record.voiceCommand.expiresAt);
    if (restart) h.restart();
    // the answer is dated two minutes after the question was sent (by the api's clock)
    h.tick(asked + 2 * MIN - 1000 - h.clock());
    const answer = await h.send('Δεκέμβριος');
    return { limit: expiresAt - asked, answer, outcomes: h.saved.map((s) => s.outcome) };
  };
  const LAGS = [-9, -1, 1, 9].map((m) => [`${Math.abs(m)} min ${m < 0 ? 'behind' : 'ahead of'}`, m * MIN]);
  for (const [execute, typed] of [[false, false], [true, false], [true, true]])
    for (const restart of [false, true])
      it.each(LAGS)(
        `${execute ? `switch on, the method ${typed ? 'typed' : 'pressed'}` : 'rehearsal'}, ${restart ? 'a restart at the gate' : 'no restart'}: the api's clock %s the messages': the gate's time limit is «Μήνας»'s`,
        async (_n, lag) => {
          const a = await run(true, { execute, lag, restart, typed });
          const b = await run(false, { execute, lag, restart, typed });
          expect(b.limit).toBe(TTL);
          expect(b.answer).toMatch(execute ? QUOTE('250,00', 'Δεκέμβριος 2026') : /^Επιβεβαιώστε: καταβολή ενοικίου — ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ, 250,00/);
          expect(b.outcomes).toEqual([]);
          expect(a).toEqual(b);
        }
      );
  it('the gate reached 9 minutes late, a restart, the month typed 2 minutes after the question: confirmed', async () => {
    const h = harness({ pressTick: 0 });
    await h.send(OPEN_HEARD);
    h.lag(9 * MIN);
    expect(await h.send('250')).toBe(MONTH_Q);
    expect(Date.parse(h.store.record.voiceCommand.expiresAt)).toBe(h.processed() + TTL);
    h.restart();
    h.lag(0);
    h.tick(11 * MIN - 1000);
    expect(await h.send('Δεκέμβριος')).toBe(CONFIRM('250,00'));
  });
});

/* eslint-env node, jest */
/**
 * EARS-A2: after a cut amount note the bot asks the amount again BEFORE it confirms.
 *
 * The recogniser measures, for an amount, how well a LONGER amount explains the same audio (its
 * truncation margin, in nats; near zero or above: the note was probably cut mid-word) and leaves
 * the threshold to the api. The api stored it and never read it, so «ογδόντα [επτά]» cut after
 * «ογδόντα» was confirmed as 80,00 €.
 *   · the cut note is taken exactly as before: its amount, the questions after it, every
 *     replacement and correction are today's;
 *   · ONE mark, stored with the dialogue: «the amount now held came from a note whose margin is a
 *     number of −4 or above». Set when such an amount is taken, cleared whenever the amount is
 *     given again or replaced; a record without it has none;
 *   · THE GATE: where the confirmation (switch on: the quote «Ναι» records) would be shown, a
 *     marked dialogue is told «Η ηχογράφηση κόπηκε — πείτε το ξανά.» with the amount question and
 *     is put where «Όχι» → «Ποσό» puts it; from there every message is read by today's code.
 * The parity table below holds the last rule against the tree's own «Όχι» → «Ποσό».
 *
 * Clock: 22/12/2026 12:00 Athens. Names and figures are invented.
 */
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

let VS;
let handleVoiceCommand;
let RealInboxItem;

beforeAll(async () => {
  VS = await import('../managers/voicesession.js');
  ({ handleVoiceCommand } = await import('../jobs/voicecommandhandler.js'));
  RealInboxItem = (await import('@microrealestate/common')).Collections.InboxItem;
});

beforeEach(() => VS._clearAll());

const NOW = Date.parse('2026-12-22T10:00:00.000Z');
const PEOPLE = [
  { id: 't1', name: 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ' },
  { id: 't2', name: 'ΘΗΤΑ ΩΜΕΓΑΣ' }
];
const REALM = { realmId: 'org-c', botToken: 'tok' };
const AMOUNT_Q = 'Ποιο είναι το ποσό; Πείτε σκέτο το ποσό (π.χ. «τριακόσια πενήντα») ή γράψτε το με ψηφία (π.χ. 350 ή 80,50).';
const CUT = ' Η ηχογράφηση κόπηκε — πείτε το ξανά.';
const GATE = AMOUNT_Q + CUT;
const MONTH_Q = 'Για ποιον μήνα;';
const METHOD_Q = 'Μέθοδος πληρωμής:';
const CONFIRM = (amount, month = 'Δεκέμβριος 2026', name = 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ') =>
  `Επιβεβαιώστε: καταβολή ενοικίου — ${name}, ${amount}\u00a0€, ${month}. Πατήστε «Ναι» ή «Όχι», ή απαντήστε γραπτά ή φωνητικά. Δοκιμαστική λειτουργία: δεν θα καταχωρηθεί τίποτα αυτόματα.`;

const voiceCmd = (transcript) => ({ ok: true, mode: 'command', transcript, value: null, p: 0, lr: null, accept: false, reason: 'transcript', nFrames: 90, ms: 300 });
const amountNote = (value, extra) => ({ ok: true, mode: 'amount', transcript: 'ΟΓΔΟΝΤΑ', value, p: 0.9959, lr: -18.6, accept: true, reason: 'rank', nFrames: 31, ms: 300, ...extra });
const monthNote = (value, transcript) => ({ ok: true, mode: 'month', transcript, value, p: 0.99, lr: -2, accept: true, reason: 'rank', nFrames: 40, ms: 300 });
/** «ογδόντα [επτά]» cut after «ογδόντα»: 80, margin −1,2, its longer amount 87 */
const CUT_80 = amountNote(80, { truncMargin: -1.2, truncAlt: 87 });
/** the same 80 from a complete note */
const WHOLE_80 = amountNote(80, { truncMargin: -14.67, truncAlt: 88 });
const WHOLE_87 = amountNote(87, { transcript: 'ΟΓΔΟΝΤΑ ΕΦΤΑ', truncMargin: null, truncAlt: null });
const OPEN_NO_MONTH = { r: voiceCmd('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΣΑΡΑΝΤΗ') };
const OPEN_MONTH = { r: voiceCmd('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΣΑΡΑΝΤΗ ΔΕΚΕΜΒΡΙΟΣ') };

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
      // (EARS-B) the scanner writes the heard month's mark and the gate's question too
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
function harness({ execute = false, recognize, lag = 0, pressTick = 1000 } = {}) {
  let n = 100;
  // `clock` is Telegram's (a message's date); the api processes at `clock + skew` (deps.now)
  let clock = NOW;
  let skew = lag;
  const said = [];
  const saved = [];
  const queue = [];
  const looks = [];
  const store = { record: null };
  const deps = {
    now: () => new Date(clock + skew),
    newId: () => `s-${n}`,
    downloadFileById: async () => Buffer.from('ogg'),
    recognize: recognize || (async () => queue.shift()),
    peopleForRealm: async () => PEOPLE,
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
      if (!s.outcome) store.record = recordOf(s);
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
    /** Telegram's time now, and the api's. */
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
    /** A press on a message that no longer shows the button (its data as it was sent). */
    async pressOld(id, data) {
      const from = said.length;
      await handleVoiceCommand(REALM, { press: { id: `cq${n}x`, from: { id: 1 }, message: { message_id: id, chat: { id: 777 } }, data } }, deps);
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

describe('the cut note is taken as before; the bot asks again where it would confirm', () => {
  it('rehearsal: the cut 80 is taken, the month asked as before, then the gate instead of the confirmation', async () => {
    const h = harness();
    expect(await h.send(OPEN_NO_MONTH)).toBe(AMOUNT_Q);
    expect(await h.send({ r: CUT_80 })).toBe(MONTH_Q);
    expect(held(h)).toMatchObject({ asked: 'month', amount: 80 });
    expect(h.session().cutAmount).toBe(true);
    expect(await h.send({ r: monthNote(12, 'ΔΕΚΕΜΒΡΙΟΣ') })).toBe(GATE);
    expect(h.said.some((x) => /Επιβεβαιώστε/.test(x.text))).toBe(false);
    // the state of «Όχι» → «Ποσό»: every piece held, the amount being asked
    expect(held(h)).toEqual({ asked: 'amount', person: 't1', amount: 80, month: 12, year: 2026, method: undefined });
    expect(h.session().phase).toBe('collecting');
    expect(await h.send('87')).toBe(CONFIRM('87,00'));
    expect(h.session().cutAmount).toBeUndefined();
    await h.send('ναι');
    expect(h.saved).toHaveLength(1);
    expect(h.saved[0].slots.amount).toEqual({ value: 87, source: 'text' });
    expect(h.saved[0].outcome).toBe('validated');
  });

  it('rehearsal: a cut note that completes the command meets the gate at once', async () => {
    const h = harness();
    await h.send(OPEN_MONTH);
    expect(await h.send({ r: CUT_80 })).toBe(GATE);
    expect(held(h)).toMatchObject({ asked: 'amount', amount: 80, month: 12 });
  });

  it('switch on: the method asked as before, the ledger looked at, and the gate instead of the quote', async () => {
    const h = harness({ execute: true });
    await h.send(OPEN_MONTH);
    expect(await h.send({ r: CUT_80 })).toBe(METHOD_Q);
    expect(await h.press('Μεταφορά')).toBe(GATE);
    expect(h.looks).toHaveLength(1);
    expect(h.said.some((x) => /Επιβεβαιώστε/.test(x.text))).toBe(false);
    expect(held(h)).toEqual({ asked: 'amount', person: 't1', amount: 80, month: 12, year: 2026, method: 'transfer' });
    expect(h.session().quote).toBeUndefined();
    // the method's buttons are gone with the question they answered
    expect(h.said.some((x) => x.buttons)).toBe(false);
    // (EARS-B) the month heard in the spoken opener is asked again before the quote
    expect(await h.send('87')).toBe(MONTH_Q);
    const q = await h.send({ r: monthNote(12, 'ΔΕΚΕΜΒΡΙΟΣ') });
    expect(q).toMatch(/^Επιβεβαιώστε την καταβολή ενοικίου:\nΣΑΡΑΝΤΗΣ ΚΑΠΠΑ\n87,00\u00a0€ · Δεκέμβριος 2026 · μεταφορά/);
    expect(h.looks.at(-1)).toEqual({ tenantId: 't1', term: 2026120100, amountCents: 8700, type: 'transfer' });
  });

  it('a gate asks again and again while the amount keeps coming from cut notes', async () => {
    const h = harness();
    await h.send(OPEN_MONTH);
    expect(await h.send({ r: CUT_80 })).toBe(GATE);
    expect(await h.send({ r: amountNote(85, { truncMargin: -2, truncAlt: 86 }) })).toBe(GATE);
    expect(held(h).amount).toBe(85);
    // (EARS-B) the month heard in the spoken opener is asked again before the confirmation
    expect(await h.send({ r: WHOLE_87 })).toBe(MONTH_Q);
    expect(await h.send({ r: monthNote(12, 'ΔΕΚΕΜΒΡΙΟΣ') })).toBe(CONFIRM('87,00'));
  });
});

describe('the margin: a number of −4 or above marks the amount', () => {
  it.each([
    ['exactly −4', -4],
    ['−3,999', -3.999],
    ['zero', 0],
    ['above zero (a longer amount explains the audio better)', 20.18]
  ])('a margin of %s: the gate', async (_n, margin) => {
    const h = harness();
    await h.send(OPEN_MONTH);
    expect(await h.send({ r: amountNote(80, { truncMargin: margin, truncAlt: 87 }) })).toBe(GATE);
  });
  it.each([
    ['below −4 (−4,01)', { truncMargin: -4.01, truncAlt: 87 }],
    ['of a complete note (−14,67)', { truncMargin: -14.67, truncAlt: 88 }],
    ['null (no longer amount continues it)', { truncMargin: null, truncAlt: null }],
    ['absent (an older recogniser)', {}],
    ['NaN', { truncMargin: NaN }],
    ['empty text', { truncMargin: '' }],
    ['a number as text', { truncMargin: '-1.2' }],
    ['true', { truncMargin: true }]
  ])('a margin %s: confirmed as before', async (_n, extra) => {
    const h = harness();
    await h.send(OPEN_MONTH);
    // (EARS-B) the month heard in the spoken opener is asked again before the confirmation
    expect(await h.send({ r: amountNote(80, extra) })).toBe(MONTH_Q);
    expect(await h.send({ r: monthNote(12, 'ΔΕΚΕΜΒΡΙΟΣ') })).toBe(CONFIRM('80,00'));
  });
  it('a refused note stays refused for its own reason, the margin speaks only of an accepted amount', async () => {
    const h = harness();
    await h.send(OPEN_MONTH);
    expect(await h.send({ r: amountNote(80, { accept: false, reason: 'low_lr', truncMargin: -1 }) })).toBe(AMOUNT_Q + ' Δεν ακούστηκε καθαρά.');
    expect(h.session().cutAmount).toBeUndefined();
  });
  it('the decode is stored as received', async () => {
    const h = harness();
    await h.send(OPEN_MONTH);
    await h.send({ r: CUT_80 });
    expect(h.store.record.voiceCommand.decodes[1]).toMatchObject({ mode: 'amount', value: '80', accept: true, reason: 'rank', truncMargin: -1.2, truncAlt: 87 });
  });
});

describe('the mark is cleared whenever the amount is given again or replaced', () => {
  const gated = async (opts) => {
    const h = harness(opts);
    await h.send(OPEN_MONTH);
    expect(await h.send({ r: CUT_80 })).toBe(opts?.execute ? METHOD_Q : GATE);
    if (opts?.execute) expect(await h.press('Μεταφορά')).toBe(GATE);
    expect(h.session().cutAmount).toBe(true);
    return h;
  };
  it('by a typed amount', async () => {
    const h = await gated();
    // (EARS-B) the month heard in the spoken opener is asked again before the confirmation
    expect(await h.send('87')).toBe(MONTH_Q);
    expect(await h.send({ r: monthNote(12, 'ΔΕΚΕΜΒΡΙΟΣ') })).toBe(CONFIRM('87,00'));
    expect(h.session().cutAmount).toBeUndefined();
  });
  it('by the same amount typed (it is given again)', async () => {
    const h = await gated();
    // (EARS-B) the month heard in the spoken opener is asked again before the confirmation
    expect(await h.send('80')).toBe(MONTH_Q);
    expect(await h.send({ r: monthNote(12, 'ΔΕΚΕΜΒΡΙΟΣ') })).toBe(CONFIRM('80,00'));
  });
  it('by a spoken amount that is not cut', async () => {
    const h = await gated();
    // (EARS-B) the month heard in the spoken opener is asked again before the confirmation
    expect(await h.send({ r: WHOLE_87 })).toBe(MONTH_Q);
    expect(await h.send({ r: monthNote(12, 'ΔΕΚΕΜΒΡΙΟΣ') })).toBe(CONFIRM('87,00'));
  });
  it('not by a spoken amount that is cut again', async () => {
    const h = await gated();
    expect(await h.send({ r: CUT_80 })).toBe(GATE);
    expect(h.session().cutAmount).toBe(true);
  });
  it('not by a message that gives no amount (the amount is asked again, as after «Ποσό»)', async () => {
    const h = await gated();
    expect(await h.send('Σεπτέμβριος')).toBe(AMOUNT_Q);
    expect(h.session().cutAmount).toBe(true);
    expect(await h.send({ r: amountNote(87, { accept: false, reason: 'low_lr' }) })).toBe(AMOUNT_Q + ' Δεν ακούστηκε καθαρά.');
    expect(h.session().cutAmount).toBe(true);
  });
  it('switch on: by a typed amount with a method, the method taken as today', async () => {
    const h = await gated({ execute: true });
    // (EARS-B) the month heard in the spoken opener is asked again before the quote
    expect(await h.send('87 μετρητά')).toBe(MONTH_Q);
    expect(await h.send({ r: monthNote(12, 'ΔΕΚΕΜΒΡΙΟΣ') })).toMatch(/87,00\u00a0€ · Δεκέμβριος 2026 · μετρητά/);
    expect(h.session().cutAmount).toBeUndefined();
  });
  it('by a new command that replaces the dialogue (its own amount, unmarked)', async () => {
    const h = await gated();
    expect(await h.send('ενοίκιο Θήτα 300 Σεπτέμβριος')).toBe(CONFIRM('300,00', 'Σεπτέμβριος 2026', 'ΘΗΤΑ ΩΜΕΓΑΣ'));
    expect(h.session().cutAmount).toBeUndefined();
    expect(h.saved.map((s) => s.outcome)).toEqual(['abandoned']);
  });
  it('by a correction after «Όχι» (the amount replaced)', async () => {
    const h = harness();
    await h.send(OPEN_NO_MONTH);
    await h.send({ r: CUT_80 });
    const s = h.session();
    // a correction of the confirmation replaces the amount: the reading of a correction fills it
    s.asked = 'whatToFix';
    VS.advance(s, { text: 'όχι 87', source: 'text' }, PEOPLE, NOW);
    expect(s.cutAmount).toBeUndefined();
  });
});

describe('the mark is stored with the dialogue and rebuilt after a restart', () => {
  it('rehearsal: the gate stores the dialogue (where the confirmation would have), a restart, typed 87 is taken', async () => {
    const h = harness();
    await h.send(OPEN_MONTH);
    expect(h.store.record).toBeNull();
    expect(await h.send({ r: CUT_80 })).toBe(GATE);
    expect(h.store.record.voiceCommand).toMatchObject({ asked: 'amount', amount: 80, cutAmount: true });
    h.restart();
    expect(h.session()).toBeNull();
    // (EARS-B) the month heard in the spoken opener is asked again before the confirmation
    expect(await h.send('87')).toBe(MONTH_Q);
    expect(await h.send({ r: monthNote(12, 'ΔΕΚΕΜΒΡΙΟΣ') })).toBe(CONFIRM('87,00'));
  });
  it('rehearsal: no record before the gate, as before (the cut note and the month question store nothing)', async () => {
    const h = harness();
    await h.send(OPEN_NO_MONTH);
    expect(await h.send({ r: CUT_80 })).toBe(MONTH_Q);
    expect(h.store.record).toBeNull();
  });
  it('switch on: the mark is in the record from the cut note on, and a restart before the method keeps the gate', async () => {
    const h = harness({ execute: true });
    await h.send(OPEN_MONTH);
    await h.send({ r: CUT_80 });
    expect(h.store.record.voiceCommand.cutAmount).toBe(true);
    h.restart();
    expect(await h.press('Μεταφορά')).toBe(GATE);
    h.restart();
    // (EARS-B) the month heard in the spoken opener is asked again before the quote
    expect(await h.send('87')).toBe(MONTH_Q);
    expect(await h.send({ r: monthNote(12, 'ΔΕΚΕΜΒΡΙΟΣ') })).toMatch(/87,00\u00a0€ · Δεκέμβριος 2026 · μεταφορά/);
  });
  it('switch on: a restart before the month answer keeps the mark', async () => {
    const h = harness({ execute: true });
    await h.send(OPEN_NO_MONTH);
    await h.send({ r: CUT_80 });
    h.restart();
    expect(await h.send('Δεκέμβριος')).toBe(METHOD_Q);
    expect(h.session().cutAmount).toBe(true);
  });
  it('the mark leaves the record when the amount is given again', async () => {
    const h = harness();
    await h.send(OPEN_MONTH);
    await h.send({ r: CUT_80 });
    await h.send('87');
    expect(h.store.record.voiceCommand.cutAmount).toBeUndefined();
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
    const vc = { dialogueId: 'd1', asked: 'amount', amount: 80, expiresAt: new Date(NOW + 60_000), transcript: [], decodes: [] };
    if (raw !== undefined) vc.cutAmount = raw;
    const s = VS.sessionFromRecord({ realmId: 'org-c', createdDate: new Date(NOW), voiceCommand: vc });
    expect(!!s.cutAmount).toBe(marked);
    if (!marked) expect('cutAmount' in s).toBe(false);
  });
  it.each([false, true])('the mark is rebuilt in both modes (switch on: %s)', (execute) => {
    const vc = { dialogueId: 'd1', asked: 'month', amount: 80, cutAmount: true, expiresAt: new Date(NOW + 60_000), transcript: [], decodes: [], ...(execute ? { mode: 'execute', executeOrg: true } : {}) };
    expect(VS.sessionFromRecord({ realmId: 'org-c', createdDate: new Date(NOW), voiceCommand: vc }).cutAmount).toBe(true);
  });
  it('a pending record made before this change (80 by transfer), «Όχι» → «Ποσό», a restart, typed «87 μετρητά»: cash, as before', async () => {
    const h = harness({ execute: true });
    await h.send(OPEN_MONTH);
    await h.send({ r: WHOLE_80 });
    await h.press('Μεταφορά');
    // (EARS-B) the month heard in the spoken opener is asked again before the quote
    await h.send({ r: monthNote(12, 'ΔΕΚΕΜΒΡΙΟΣ') });
    // the record as the code before this change wrote it: no mark
    delete h.store.record.voiceCommand.cutAmount;
    h.restart();
    await h.press('Όχι');
    expect(await h.press('Ποσό')).toBe(AMOUNT_Q);
    h.restart();
    expect(await h.send('87 μετρητά')).toMatch(/87,00\u00a0€ · Δεκέμβριος 2026 · μετρητά/);
  });
  it('the dialogue timing out at the gate is abandoned by the sweep of the records', async () => {
    const h = harness();
    await h.send(OPEN_MONTH);
    await h.send({ r: CUT_80 });
    h.restart();
    h.tick(14 * 60 * 1000);
    await h.expire();
    expect(h.store.record).toBeNull();
    expect(h.saved.map((s) => [s.outcome, s.slots.amount.value])).toEqual([['abandoned', 80]]);
    expect(await h.send('87')).toBeNull();
  });
  it('the scanner writes the mark and the schema declares it (both modes)', () => {
    const scanner = fs.readFileSync(path.join(HERE, '../jobs/telegramInboxScanner.ts'), 'utf8');
    const at = scanner.indexOf('async function _saveVoiceSample');
    const body = scanner.slice(at, scanner.indexOf('\n}', at));
    const written = body.slice(body.indexOf('const voiceCommand = {'), body.indexOf('...(session.executeOrg'));
    expect(written).toContain('...(session.cutAmount ? { cutAmount: true } : {})');
    const kept = new RealInboxItem({ realmId: 'r', kind: 'voiceCommand', voiceCommand: { dialogueId: 'd', cutAmount: true } });
    expect(kept.toObject().voiceCommand.cutAmount).toBe(true);
  });
});

/**
 * The gate's promise: from the gate on, the dialogue is where today's code is after «Όχι» →
 * «Ποσό». Each row runs twice in this tree: A, the cut note and the gate; B, the same 80 from a
 * complete note, the confirmation, «Όχι», «Ποσό». Then the same messages: every answer and every
 * piece held must be the same (with a restart before them, too).
 */
describe('parity: the gate is «Όχι» → «Ποσό»', () => {
  const ROWS = [
    ['a typed amount', ['87']],
    ['a typed amount with a month', ['87 Σεπτέμβριος']],
    ['a typed amount with a name', ['87 Θήτα']],
    ['a typed amount with a name and a month', ['87 Θήτα Σεπτέμβριος']],
    ['a month alone, then the amount', ['Σεπτέμβριος', '87']],
    ['a name alone, then the amount', ['Θήτα', '87']],
    ['«ναι», then the amount', ['ναι', '87']],
    ['«όχι», then the amount', ['όχι', '87']],
    ['«όχι, 87»', ['όχι, 87']],
    ['a payment sentence that is not a command (W4), then the amount', ['Πληρωμή λογαριασμού Θήτα 419 ευρώ Μάιος', '87']],
    ['the same command with another amount', ['ενοίκιο Σαράντη 87']],
    ['the same command with another amount and month', ['ενοίκιο Σαράντη 87 Σεπτέμβριος']],
    ['the same command with the same amount', ['ενοίκιο Σαράντη 80']],
    ['the same command with the same amount, another month', ['ενοίκιο Σαράντη 80 Σεπτέμβριος']],
    ['a command for another tenant', ['ενοίκιο Θήτα 300 Σεπτέμβριος']],
    ['a command for another tenant, no month', ['ενοίκιο Θήτα 300']],
    ['a spoken amount, right', [{ r: WHOLE_87 }]],
    ['a spoken amount refused, then typed', [{ r: amountNote(87, { accept: false, reason: 'low_lr' }) }, '87']],
    ['a spoken amount cut again, then right', [{ r: CUT_80 }, { r: WHOLE_87 }]],
    ['cut twice, then typed', [{ r: CUT_80 }, { r: amountNote(85, { truncMargin: -0.5 }) }, '87']],
    ['a number of a year', ['2026', '87']],
    ['zero', ['0', '87']],
    ['the amount, then a correction of the month', ['87', 'όχι', 'Ιανουάριος']]
  ];
  const EXEC_ROWS = [
    ['a typed amount with a method', ['87 μετρητά']],
    ['a typed amount with two methods', ['87 μετρητά επιταγή']],
    ['the amount, then «Όχι» and a method', ['87', { press: 'Όχι' }, 'επιταγή']]
  ];
  const run = async (cut, execute, opener, restart, steps) => {
    // the two runs share the dialogues' memory: each starts with none
    VS._clearAll();
    const h = harness({ execute });
    await h.send(opener);
    let r = await h.send({ r: cut ? CUT_80 : WHOLE_80 });
    if (r === MONTH_Q) r = await h.send('Δεκέμβριος');
    if (r === METHOD_Q) r = await h.press('Μεταφορά');
    // (EARS-B) the month heard in the spoken opener is asked again before the confirmation
    if (r === MONTH_Q) r = await h.send('Δεκέμβριος');
    if (cut) expect(r).toBe(GATE);
    else {
      expect(r).toMatch(/^Επιβεβαιώστε/);
      await h.press('Όχι');
      expect(await h.press('Ποσό')).toBe(AMOUNT_Q);
    }
    if (restart) h.restart();
    const out = [];
    for (const st of steps) {
      let said = st?.press ? await h.press(st.press) : await h.send(st);
      // (EARS-B) where the heard month is still held, its question comes before the confirmation
      if (said === MONTH_Q && h.session()?.heardMonth) said = await h.send('Δεκέμβριος');
      out.push([said, held(h)]);
    }
    return out;
  };
  for (const execute of [false, true])
    for (const restart of [false, true])
      for (const [opener, which] of [
        [OPEN_MONTH, 'an opener with the month'],
        [OPEN_NO_MONTH, 'an opener without it'],
        ['ενοίκιο Σαράντη Δεκέμβριος', 'a typed opener']
      ])
        it.each([...ROWS, ...(execute ? EXEC_ROWS : [])])(
          `${execute ? 'switch on' : 'rehearsal'}, ${restart ? 'a restart at the gate' : 'no restart'}, ${which}: %s`,
          async (_n, steps) => {
            const a = await run(true, execute, opener, restart, steps);
            const b = await run(false, execute, opener, restart, steps);
            expect(a).toEqual(b);
          }
        );
});

/**
 * Two clocks. A message's date (Telegram's) times the dialogue; a press has none and is timed by
 * the api's own clock (deps.now), so «Όχι» → «Ποσό» renews the time limit from the moment the
 * amount is asked. The gate asks the same question and must renew it the same way: a message
 * processed late (a slow tick, a catch-up) otherwise leaves the dialogue with the time limit of
 * the cut note's date. The parity table above runs with one clock, where the two cannot differ.
 */
describe('two clocks: the gate renews the time limit as «Ποσό» does', () => {
  const MIN = 60 * 1000;
  const TTL = 10 * MIN;
  const QUOTE_87 = /^Επιβεβαιώστε την καταβολή ενοικίου:\nΣΑΡΑΝΤΗΣ ΚΑΠΠΑ\n87,00\u00a0€ · Δεκέμβριος 2026 · μεταφορά/;

  it("the review's case: a cut «ογδόντα» processed 9 minutes late, a restart, «87» typed 2 minutes after the question: confirmed, as after «Όχι» → «Ποσό»", async () => {
    const run = async (cut) => {
      VS._clearAll();
      const h = harness({ pressTick: 0 });
      await h.send('ενοίκιο Σαράντη Δεκέμβριος'); // dated 10:00:01
      h.lag(9 * MIN);
      const r = await h.send({ r: cut ? CUT_80 : WHOLE_80 }); // dated 10:00:02, processed 10:09:02
      if (cut) expect(r).toBe(GATE);
      else {
        expect(r).toBe(CONFIRM('80,00'));
        await h.press('Όχι');
        expect(await h.press('Ποσό')).toBe(AMOUNT_Q);
      }
      const expiresAt = h.store.record.voiceCommand.expiresAt;
      h.restart();
      h.lag(0);
      h.tick(11 * MIN - 1000);
      const answer = await h.send('87'); // dated 10:11:02
      return { expiresAt, answer, outcomes: h.saved.map((s) => s.outcome), record: h.store.record?.status };
    };
    const gate = await run(true);
    const fix = await run(false);
    expect(fix).toEqual({ expiresAt: '2026-12-22T10:19:02.000Z', answer: CONFIRM('87,00'), outcomes: [], record: 'awaiting_confirmation' });
    expect(gate).toEqual(fix);
  });

  // the cut note's dialogue (the gate) against the same 80 from a complete note, «Όχι», «Ποσό»;
  // the presses are handled at the instant the gate would be, so the two limits are comparable
  // (switch on: the method pressed renews the limit itself; typed, the gate follows a message)
  const run = async (cut, { execute, opener, lag, restart, typed }) => {
    VS._clearAll();
    const h = harness({ execute, lag, pressTick: 0 });
    await h.send(opener);
    let r = await h.send({ r: cut ? CUT_80 : WHOLE_80 });
    if (r === MONTH_Q) r = await h.send('Δεκέμβριος');
    if (r === METHOD_Q) r = typed ? await h.send('μεταφορά') : await h.press('Μεταφορά');
    // (EARS-B) the month heard in the spoken opener is asked again before the confirmation
    if (r === MONTH_Q) r = await h.send('Δεκέμβριος');
    const asked = h.processed();
    if (cut) expect(r).toBe(GATE);
    else {
      expect(r).toMatch(/^Επιβεβαιώστε/);
      await h.press('Όχι');
      expect(await h.press('Ποσό')).toBe(AMOUNT_Q);
    }
    const expiresAt = Date.parse(h.store.record.voiceCommand.expiresAt);
    if (restart) h.restart();
    // the answer is dated two minutes after the question was sent (by the api's clock, which
    // timed the question; with that clock behind, it is dated before the cut note itself)
    h.tick(asked + 2 * MIN - 1000 - h.clock());
    let answer = await h.send('87');
    // (EARS-B) where the heard month is still held, its question comes before the confirmation
    if (answer === MONTH_Q && h.session()?.heardMonth) answer = await h.send('Δεκέμβριος');
    return { limit: expiresAt - asked, answer, outcomes: h.saved.map((s) => s.outcome) };
  };
  const LAGS = [-9, -5, -1, 1, 5, 9].map((m) => [`${Math.abs(m)} min ${m < 0 ? 'behind' : 'ahead of'}`, m * MIN]);
  for (const [execute, typed] of [[false, false], [true, false], [true, true]])
    for (const restart of [false, true])
      for (const [opener, which] of [
        [OPEN_MONTH, 'an opener with the month'],
        [OPEN_NO_MONTH, 'an opener without it'],
        ['ενοίκιο Σαράντη Δεκέμβριος', 'a typed opener']
      ])
        it.each(LAGS)(
          `${execute ? `switch on, the method ${typed ? 'typed' : 'pressed'}` : 'rehearsal'}, ${restart ? 'a restart at the gate' : 'no restart'}, ${which}: the api's clock %s the messages': the gate's time limit is «Ποσό»'s`,
          async (_n, lag) => {
            const a = await run(true, { execute, opener, lag, restart, typed });
            const b = await run(false, { execute, opener, lag, restart, typed });
            expect(b.limit).toBe(TTL);
            expect(b.answer).toMatch(execute ? QUOTE_87 : /^Επιβεβαιώστε: καταβολή ενοικίου — ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ, 87,00/);
            expect(b.outcomes).toEqual([]);
            expect(a).toEqual(b);
          }
        );
});
describe('a press at the gate', () => {
  it('the method buttons answered before the gate are no longer active', async () => {
    const h = harness({ execute: true });
    await h.send(OPEN_MONTH);
    await h.send({ r: CUT_80 });
    const methodMsg = h.said.find((x) => x.text === METHOD_Q);
    const data = methodMsg.buttons.find((b) => b.text === 'Μετρητά').data;
    await h.press('Μεταφορά');
    expect(await h.pressOld(methodMsg.id, data)).toBe(VS.PRESS_REFUSED);
    expect(held(h)).toMatchObject({ asked: 'amount', method: 'transfer' });
  });
});

// ── the lab's stand-in recogniser passes a margin on when it is told one ────────────────
const FAKE = path.resolve(HERE, '../../../../e2e-playwright/tools/fake-telegram.mjs');
let fake;
function startFake() {
  const child = spawn(process.execPath, [FAKE, '--port', '0'], { stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (c) => {
      out += c;
      const m = /fake-telegram listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(out);
      if (m) resolve({ url: m[1], child });
    });
    child.once('exit', (code) => reject(new Error(`the fake Telegram exited (${code})`)));
  });
}
const control = async (what, body = {}) => (await fetch(`${fake.url}/_control/${what}`, { method: 'POST', body: JSON.stringify(body) })).json();
// what voiceasrclient.recognize does: POST the audio, the JSON answer as it is
const viaFake = async (_audio, mode) => (await fetch(`${fake.url}/recognize?mode=${mode}`, { method: 'POST', body: Buffer.from('ogg') })).json();

describe('the stand-in recogniser (e2e-playwright/tools/fake-telegram.mjs)', () => {
  beforeAll(async () => {
    fake = await startFake();
  }, 15_000);
  afterAll(() => fake?.child.kill('SIGTERM'));

  it('told a margin, it answers with it, and the bot meets the gate', async () => {
    await control('recognise', { mode: 'command', transcript: 'ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΣΑΡΑΝΤΗ ΔΕΚΕΜΒΡΙΟΣ' });
    await control('recognise', { mode: 'amount', transcript: 'ΟΓΔΟΝΤΑ', value: 80, accept: true, reason: 'rank', truncMargin: -1.2, truncAlt: 87 });
    const h = harness({ recognize: viaFake });
    await h.send({ r: null });
    expect(await h.send({ r: null })).toBe(GATE);
  });
  it('told nothing of a margin, it gives none, as before', async () => {
    await control('recognise', { mode: 'amount', transcript: 'ΟΓΔΟΝΤΑ', value: 80, accept: true, reason: 'rank' });
    const r = await viaFake(Buffer.from('ogg'), 'amount');
    expect('truncMargin' in r).toBe(false);
    expect('truncAlt' in r).toBe(false);
  });
});

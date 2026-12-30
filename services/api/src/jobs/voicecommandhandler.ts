/**
 * Routes a Telegram message into the money-command dialogue when it is one,
 * and returns false when it is not (so the caller falls through to bill/text
 * handling). SHADOW MODE: the terminal state persists a validation sample via
 * the injected `saveSample`; NOTHING here imports a money manager or the execution engine.
 * In EXECUTE mode (EXEC-1b) the confirming act calls the engine's functions handed in by the wiring.
 *
 * The routing rule (modality-independent, owner requirement):
 *   · an ACTIVE dialogue exists for this realm → the message is its reply,
 *     whatever its modality (voice/audio → recognized; text → parsed);
 *   · else a voice/audio message → START a dialogue (its first utterance);
 *   · else a TEXT message that is a command (a payment phrase, a payment word with
 *     a name, an amount or a month, or the bare «Χ 300 Αύγουστος») → START a dialogue;
 *   · else → not a voice command; caller handles it.
 *
 * All I/O is injected (recognize, download, send, save, people) so the whole
 * router is unit-testable without network/mongo — the same discipline as the
 * scanner it plugs into.
 */
import {
  advance,
  activeSession,
  BUTTONS,
  BUTTONS_NOT_SENT,
  buttonOnly,
  confirmAgain,
  cutGate,
  confirmAnswer,
  couldBeCommand,
  doneRerun,
  endSession,
  EXECUTING,
  extractSlots,
  isCommand,
  isCutAmount,
  LEDGER_REFUSED,
  monthGate,
  nameGate,
  mustRerun,
  noteRerun,
  paymentOf,
  press,
  PRESS_REFUSED,
  quoteConfirm,
  refusedReply,
  restoreSession,
  startSession,
  startsNewCommand,
  SWEEP_GRACE_MS,
  syncMode,
  PersonEntry,
  Quote,
  Reply,
  Utterance,
  VoiceDecode,
  VoiceSession,
  withoutMethods,
  whoPaidQuestion,
  whoPaidText,
  MonthRentRow,
  isUndoWord,
  undoQuestionText,
  UNDO_ALREADY,
  UNDO_BUTTONS,
  UNDO_CHANGED,
  UNDO_FAILED,
  UNDO_KEPT,
  UNDO_NONE,
  UNDO_TOO_LATE
} from '../managers/voicesession.js';
import type { RecognizeMode, RecognizeResult } from '../managers/voiceasrclient.js';
import { randomBytes } from 'crypto';

/** A button of a dialogue message: its label and its `callback_data`. */
export interface Button {
  text: string;
  data: string;
}

export interface VoiceHandlerDeps {
  now: () => Date;
  newId: () => string;
  downloadFileById: (botToken: string, fileId: string) => Promise<Buffer | null>;
  recognize: (audio: Buffer, mode: RecognizeMode) => Promise<RecognizeResult | null>;
  peopleForRealm: (realmId: string) => Promise<PersonEntry[]>;
  sendReply: (
    botToken: string,
    chatId: string | number,
    text: string,
    buttons?: Button[]
  ) => Promise<number | null>;
  /** Persist the dialogue as a validation sample (InboxItem kind voiceCommand),
   *  keyed on the TERMINAL message id for idempotency; without one for a dialogue a
   *  new command replaced (stored as abandoned). A dialogue with no outcome yet is the
   *  PENDING command (status awaiting_confirmation): its record, written from its first
   *  confirmation on, which the outcome is later written into. Answers false when the
   *  record was no longer pending (another act decided it first). */
  saveSample: (session: VoiceSession, terminalMessageId?: number) => Promise<boolean | void>;
  /**
   * Did a stored voiceCommand sample of this realm consume this message (its terminal
   * message or any other message of its dialogue)?
   * Telegram re-delivers a whole batch when setOffset fails after handling, so
   * without this a re-delivered TERMINAL «ναι» starts a fresh dialogue, fails to
   * re-match the intent, and writes a phantom 'rejected' sample for a command the
   * landlord issued once (gate-8 finding 2). The bill lane has the same guard.
   */
  sampleExists: (realmId: string, messageId: number) => Promise<boolean>;
  /** Remove the buttons of a message, its text kept; a refusal is logged, never thrown. */
  removeButtons?: (botToken: string, chatId: string | number, messageId: number) => Promise<void>;
  /** Answer a press (stops the client's spinner); a refusal (too late) is logged, never thrown. */
  answerPress?: (botToken: string, callbackQueryId: string, text?: string) => Promise<void>;
  /**
   * The realm's pending command, from its record: the one whose buttons carry `nonce`, or
   * without one the oldest still pending. Absent where nothing is durable (a test of the
   * dialogue alone): the pending command is then written nowhere and read nowhere.
   */
  pendingSession?: (realmId: string, nonce?: string) => Promise<VoiceSession | null>;
  /**
   * (EXEC-1b) Is the organisation in EXECUTE mode: its rent commands confirmed from a look at
   * the ledger? Absent (the scanner's wiring today): every dialogue is a rehearsal.
   */
  executeMode?: (realmId: string) => boolean | Promise<boolean>;
  /** (EXEC-1b) The look at the ledger before the confirmation: a sealed quote, or a refusal. */
  previewPayment?: (
    realmId: string,
    input: { tenantId: string; term: number; amountCents: number; type: string }
  ) => Promise<{ quote: Quote } | { refused: { code: string; text: string } }>;
  /**
   * (EXEC-1b-B1b) The execution engine (botexecution.ts), handed in: CLAIM of a command confirmed
   * in EXECUTE mode by the act that confirmed it, and RUN of the claim (RECORD and SETTLE). Absent:
   * a yes ends as a rehearsal's does.
   */
  claim?: (
    realmId: string,
    act: { dialogueId: string; nonce: string; actId: string | number },
    now: Date
  ) => Promise<{ state: 'claimed'; attempt: string } | { state: 'busy' | 'done' | 'gone' }>;
  run?: (realmId: string, dialogueId: string, attempt: string, now: Date) => Promise<{ state: string }>;
  /** (EXEC-1b-B1b) TELL the settled outcomes not told yet; with a dialogue: its outcome once more. */
  tell?: (again?: { realmId: string; dialogueId: string }) => Promise<void>;
  /**
   * (EXEC-1b-B1b) The EXECUTE command, no longer pending (claimed or settled), whose buttons
   * carry `nonce`, or that the act `actId` claimed, or (EXEC-2) whose undo's question carries
   * `undoNonce`.
   */
  executedCommand?: (
    realmId: string,
    by: { nonce: string } | { actId: string | number } | { undoNonce: string }
  ) => Promise<{ dialogueId: string; nonce: string; senderId?: number; chatId?: string } | null>;
  /**
   * (WHOPAID) The month's rent rows as the Rents list computes them, for «ποιοι πλήρωσαν;»: a
   * reader, nothing else. Absent: the question is not answered (the message is what it is today).
   */
  rentsOfMonth?: (realmId: string, year: number, month: number) => Promise<MonthRentRow[]>;
  /**
   * (EXEC-2) The question before taking back a payment the bot recorded (botexecution.ts
   * `previewUndo`): the command whose buttons carry `nonce`, or the sender's most recent bot
   * payment of the last 24 hours in that chat (the typed «αναίρεση»). A reader.
   */
  previewUndo?: (realmId: string, by: { nonce: string } | { senderId: number; chatId: string }, now: Date) => Promise<UndoLook>;
  /**
   * (EXEC-2) An act on that question, one decision stored on the command (botexecution.ts `undo`):
   * `q` the question delivered, `n` «Όχι», `y` «Ναι, αναίρεση» (the ledger's undo, the record follows).
   */
  undoPayment?: (
    realmId: string,
    act: { key: 'q' | 'y' | 'n'; undoNonce: string; nonce?: string; actId?: string; messageId?: number },
    now: Date
  ) => Promise<UndoDone>;
}

/** What `previewUndo` answers (botexecution.ts `UndoLook`). */
export type UndoLook = {
  state: 'ask' | 'open' | 'refused' | 'gone';
  code?: 'expired' | 'changed' | 'already' | 'none';
  nonce?: string;
  undoNonce?: string;
  label?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  figures?: any;
  afterCents?: number;
  questionMessageId?: number;
  outcomeMessageId?: number;
};
/** What `undoPayment` answers (botexecution.ts `UndoAnswer`). */
export type UndoDone = {
  state: 'undone' | 'already' | 'failed' | 'refused' | 'gone' | 'asked' | 'open' | 'kept' | 'closed';
  code?: 'expired' | 'changed';
  again?: boolean;
  dialogueId?: string;
  outcomeMessageId?: number;
};

interface Msg {
  message_id: number;
  /** Unix seconds Telegram stamped the message with. */
  date?: number;
  chat: { id: number };
  /** Who sent it; Telegram omits it for some senders (a message without one is never a yes). */
  from?: { id: number };
  /** The message this one answers, when the sender used Telegram's «reply». */
  reply_to_message?: { message_id: number };
  /** A reply to a message of another chat, or a quote (Telegram's ExternalReplyInfo). */
  external_reply?: unknown;
  voice?: { file_id: string };
  audio?: { file_id: string };
  document?: { file_id: string };
  photo?: { file_id: string }[];
  text?: string;
}

/** A press on an inline button (Telegram's `callback_query`); `message` is absent for an old one. */
export interface Press {
  id: string;
  from?: { id: number };
  message?: { message_id: number; chat: { id: number } };
  data?: string;
}

/**
 * What the scanner hands the dialogue: a message of the admin chat, a press on one of the
 * dialogue's buttons, or the minute's sweep of the pending commands whose time is over. One
 * entry point, so the press and the sweep use the dialogue's own dependencies.
 */
export type VoiceInput = Msg | { press: Press } | { expire: true };

/** The recognizer mode the dialogue expects for the NEXT audio reply. */
function expectedMode(session: VoiceSession | null): RecognizeMode {
  if (!session) return 'command';
  if (session.asked === 'confirm') return 'yesno';
  if (session.asked === 'amount') return 'amount';
  if (session.asked === 'month') return 'month';
  return 'command';
}

/**
 * @returns true if the message was a voice command (and fully handled here);
 *          false if the caller should handle it as a bill/other message.
 */
export async function handleVoiceCommand(
  realm: { realmId: string; botToken: string },
  input: VoiceInput,
  deps: VoiceHandlerDeps
): Promise<boolean> {
  if ('press' in input) return handlePress(realm, input.press, deps);
  if ('expire' in input) {
    await expirePending(realm, deps);
    return true;
  }
  const msg = input;
  // The dialogue's clock is the MESSAGE's own time: an answer written within the time
  // limit and processed after it (a slow tick, a retry) is still an answer. Telegram's
  // date is in seconds; a message without one falls back to the processing time.
  const now = msg.date != null ? msg.date * 1000 : deps.now().getTime();
  const sender = msg.from?.id;
  const fileId = msg.voice?.file_id || msg.audio?.file_id;
  const text = (msg.text || '').trim();

  // A message carrying a DOCUMENT or PHOTO is NEVER dialogue material — it is
  // a bill, whatever else is going on. Without this gate, a bill photo sent
  // while a dialogue happened to be open matched none of voice/text below,
  // became an EMPTY text utterance, and was claimed anyway — the bill was
  // swallowed and never ingested (gate-3 review finding, the exact
  // silent-bill-loss shape the recapture code already guards against).
  // Neither audio nor text (sticker, contact, location…) is not a reply we can parse either —
  // leave it to default handling rather than feeding an empty utterance into the machine.
  // Nothing of the dialogue is written for it: it takes a number in the chat, so a yes after
  // it is not the next message after the confirmation (F1).
  if (msg.document?.file_id || msg.photo?.length || (!fileId && !text)) return false;

  // (WHOPAID) «ποιοι πλήρωσαν;» is answered BESIDE the dialogue: before anything of it is read, so
  // an open dialogue, its record and its buttons stay exactly as they were, and nothing is stored.
  const asked = !fileId && deps.rentsOfMonth ? whoPaidQuestion(text, now) : null;
  if (asked) {
    const rows = await deps.rentsOfMonth!(realm.realmId, asked.year, asked.month);
    await deps.sendReply(realm.botToken, msg.chat.id, whoPaidText(rows, asked.year, asked.month));
    return true;
  }
  // (EXEC-2) «αναίρεση»: the sender's most recent bot payment of the last 24 hours, asked about
  // BESIDE the dialogue (whose record and buttons stay as they were), whatever the switch says
  if (!fileId && deps.previewUndo && deps.undoPayment && isUndoWord(text)) {
    const look: UndoLook =
      sender == null
        ? { state: 'refused', code: 'none' }
        : await deps.previewUndo(realm.realmId, { senderId: sender, chatId: String(msg.chat.id) }, deps.now());
    await tellUndoLook(realm, msg.chat.id, look.state === 'gone' ? { state: 'refused', code: 'none' } : look, deps);
    return true;
  }
  let existing = activeSession(realm.realmId, now);
  // IDEMPOTENCY: Telegram delivers a message again when its offset was not stored. A
  // message a dialogue already consumed — the command, a middle answer, the final «ναι» —
  // is swallowed silently (claimed, no reply, no second row): first the open dialogue's
  // own messages, then those of the stored samples and pending records. Checked REGARDLESS
  // of session liveness: a replayed TERMINAL message can arrive with a ghost dialogue live.
  if (existing?.messageIds.includes(msg.message_id)) return true;
  // (R6) ...except the message that replaced a dialogue and whose own turn then failed: its
  // number keys the abandoned row, and its retry must run again.
  const rerun = mustRerun(realm.realmId, msg.message_id);
  if (!rerun && (await deps.sampleExists(realm.realmId, msg.message_id))) {
    // (EXEC-1b-B1b) the yes that claimed an EXECUTE command, delivered again: the engine says
    // what it is now (still executing, or its outcome told once more); any other: silence
    if (deps.executedCommand && deps.claim && deps.run) {
      const cmd = await deps.executedCommand(realm.realmId, { actId: msg.message_id });
      if (cmd) return (await act(realm, cmd, { msg }, deps)) ?? true;
    }
    // (R2) the dialogue's own record holds a turn the memory does not: the memory is a stale
    // copy, dropped; the next message rebuilds from the record
    if (existing && deps.pendingSession && (await deps.pendingSession(realm.realmId))?.id === existing.id) {
      endSession(realm.realmId);
    }
    return true;
  }
  // (C3) After a restart the pending command is in its record, not in memory: rebuilt at
  // the point it stopped, the message is its answer.
  // (EXEC-1b, Y1) the organisation's answer (absent in the scanner's wiring, false or a throw:
  // not EXECUTE), asked at every message
  const execute = await modeNow(realm, deps);
  if (!existing) existing = await rebuild(realm, now, deps);
  // (Y1) another answer than the one the dialogue began with: the dialogue is over, as at its
  // time limit; the message is then one with no dialogue (a record no longer pending: silence)
  if (existing && !!existing.executeOrg !== execute) {
    const stored = await abandon(realm, existing, deps);
    existing = null;
    if (stored === false) return true;
  }
  if (existing?.messageIds.includes(msg.message_id)) {
    doneRerun(realm.realmId, msg.message_id);
    return true;
  }
  // (R5) A dialogue of another chat (the admin chat was changed) is abandoned, never answered.
  if (existing && existing.chatId != null && existing.chatId !== String(msg.chat.id)) {
    await abandon(realm, existing, deps, true);
    existing = null;
  }

  // A text only STARTS a dialogue when it is a command; a voice/audio message always
  // does (the landlord sent a voice note). The cheap test first, so chit-chat costs no
  // tenant read.
  let people: PersonEntry[] | null = null;
  if (!existing && !fileId) {
    // (X2) in EXECUTE mode the cheap test reads the text without its method words too
    if (!couldBeCommand(execute ? withoutMethods(text) : text)) return false;
    people = await deps.peopleForRealm(realm.realmId);
    if (!isCommand(extractSlots({ text, source: 'text' }, people, now, { methods: execute }))) return false;
  }

  // The dialogue as it was BEFORE this turn. If the turn fails (a save, a lookup) it is
  // put back, so the scanner's retry of the same message meets the same state: a failed
  // save at «ναι» left the dialogue «done», the retry found none and the confirmed
  // command was lost; a retried voice turn stored its decode twice.
  const before = existing ? structuredClone(existing) : null;
  let session = existing || begin(realm.realmId, deps, now, sender, msg.chat.id, execute);
  let replaced = false;
  try {
    // Build the normalized utterance. Modality is erased AFTER this point.
    let utt: Utterance;
    let decode: VoiceDecode | null = null;
    if (fileId) {
      const audio = await deps.downloadFileById(realm.botToken, fileId);
      if (!audio) {
        return await refuse('Δεν μπόρεσα να κατεβάσω το ηχητικό. Δοκιμάστε ξανά ή γράψτε το.');
      }
      const mode = expectedMode(existing);
      const rec = await deps.recognize(audio, mode);
      if (!rec) {
        return await refuse(
          'Η φωνητική αναγνώριση δεν είναι διαθέσιμη αυτή τη στιγμή. Γράψτε την εντολή ή δοκιμάστε αργότερα.'
        );
      }
      // Record the RAW scores beside the dialogue. The container returns p/lr/
      // nFrames precisely so the api can calibrate thresholds from confirmed
      // samples — dropping them here made every sample a label with no score to
      // calibrate, which defeats the stated purpose of the shadow phase.
      decode = {
        mode,
        value: rec.value == null ? null : String(rec.value),
        p: typeof rec.p === 'number' ? rec.p : null,
        lr: typeof rec.lr === 'number' ? rec.lr : null,
        nFrames: typeof rec.nFrames === 'number' ? rec.nFrames : null,
        truncMargin: typeof rec.truncMargin === 'number' ? rec.truncMargin : null,
        truncAlt: typeof rec.truncAlt === 'number' ? rec.truncAlt : null,
        accept: !!rec.accept,
        reason: rec.reason || '',
        ms: typeof rec.ms === 'number' ? rec.ms : null
      };
      utt = {
        text: rec.transcript || '',
        source: 'voice',
        ...(mode === 'amount'
          ? {
              voiceAmount: {
                value: typeof rec.value === 'number' ? rec.value : null,
                accept: rec.accept,
                reason: rec.reason,
                // (EARS-A2) its margin says the note may be cut: the amount is taken, and marked
                ...(isCutAmount(decode) ? { cut: true } : {})
              }
            }
          : {}),
        ...(mode === 'yesno'
          ? {
              voiceYesNo: {
                value: (rec.value as 'yes' | 'no' | null) ?? null,
                accept: rec.accept
              }
            }
          : {}),
        ...(mode === 'month'
          ? {
              voiceMonth: {
                value: typeof rec.value === 'number' ? rec.value : null,
                accept: rec.accept
              }
            }
          : {})
      };
    } else {
      utt = { text, source: 'text' };
    }

    people = people ?? (await deps.peopleForRealm(realm.realmId));
    // A NEW command while a piece is missing starts a new dialogue from this message;
    // the one waiting is stored as abandoned, never mixed with it.
    if (existing && startsNewCommand(existing, utt, people, now, execute)) {
      // (R6, F3) the old dialogue is stored under this message's number: noted BEFORE that
      // write (its answer may be lost after it committed), so a retry runs again
      noteRerun(realm.realmId, msg.message_id);
      existing.outcome = 'abandoned';
      // keyed on the message that replaced it, like a terminal sample: a repeated write
      // (its first answer lost) stores one row (Z3)
      await deps.saveSample(existing, msg.message_id);
      await retireButtons(realm, msg.chat.id, existing, deps);
      endSession(realm.realmId);
      replaced = true;
      session = begin(realm.realmId, deps, now, sender, msg.chat.id, execute);
    }
    if (decode) {
      session.decodes.push(decode);
      session.fileIds.push(fileId!);
    }
    session.messageIds.push(msg.message_id);
    // (F1) A typed or spoken yes or no counts only as THE VERY NEXT MESSAGE of the chat after
    // the delivered confirmation: Telegram numbers the messages of a chat in one rising
    // sequence, the bot's own among them, so a photo, a sticker, a failed voice note, anyone
    // else's message or another message of the bot in between leaves a gap. And only from the
    // sender who gave the command, in the dialogue's chat, not as a reply or a quote of
    // anything but that confirmation. No state: nothing has to be remembered or stored.
    // Any other yes or no shows the confirmation again.
    const stage = session.asked;
    const gap = session.confirmationMessageId != null ? msg.message_id - session.confirmationMessageId : NaN;
    const bound =
      session.confirmationDelivered === true &&
      0 < gap &&
      gap <= 1 &&
      sender != null &&
      sender === session.senderId &&
      session.chatId === String(msg.chat.id) &&
      (msg.reply_to_message == null || msg.reply_to_message.message_id === session.confirmationMessageId) &&
      msg.external_reply == null;
    const answer = stage === 'confirm' ? confirmAnswer(session, utt, people, now, execute) : null;
    // (EXEC-1b-B1b, D) In EXECUTE mode a yes bound to the confirmation is the act, unless only the
    // button counts (a piece was spoken, or a second bot payment of the month is asked): then the
    // confirmation is shown again with T5.
    const onlyButton = session.mode === 'execute' && answer === 'yes' && buttonOnly(session);
    if (session.mode === 'execute' && answer === 'yes' && bound && !onlyButton && deps.claim && deps.run) {
      // its act id is its message number, the one after the confirmation's (`bound`): TELL tells a
      // yes from a press by it; a retry of a claim that did not land meets the pending record again
      const acted = await act(realm, { dialogueId: session.id, nonce: session.nonce ?? '' }, { msg }, deps);
      doneRerun(realm.realmId, msg.message_id);
      if (acted !== null) return acted;
      // the command is not this act's any more: a yes with no dialogue
      if (activeSession(realm.realmId, now)?.id === session.id) endSession(realm.realmId);
      return false;
    }
    let reply: Reply =
      ((answer === 'yes' || answer === 'no') && !bound) || onlyButton
        ? confirmAgain(session, utt, now)
        : advance(session, utt, people, now, execute);
    if (onlyButton) reply = { ...reply, hint: true };
    reply = await look(realm, session, reply, deps);

    if (reply.outcome) {
      // PERSIST BEFORE REPLYING, and let a failure THROW. The terminal message
      // says «Καταγράφηκε ως δείγμα» — sending that before the write meant a
      // mongo blip left the landlord told the sample was saved while it was
      // silently lost. Saving first, and rethrowing, lets the scanner retry the
      // message, and the catch below puts the dialogue back at its confirmation, so
      // the only outcomes are "saved + told" or "not saved + not told, will retry".
      // The terminal message id keys the dedup.
      const stored = await deps.saveSample(session, msg.message_id);
      endSession(realm.realmId);
      doneRerun(realm.realmId, msg.message_id);
      // false: a press or the sweep decided this command first; nothing to tell
      if (stored === false) return true;
      await retireButtons(realm, msg.chat.id, session, deps);
      await deps.sendReply(realm.botToken, msg.chat.id, reply.say);
      return true;
    }
    // Non-terminal turn: the dialogue continues, so just prompt.
    await deliver(realm, msg.chat.id, session, reply, stage, deps);
    doneRerun(realm.realmId, msg.message_id);
    return true;
  } catch (err) {
    // (R2) From its first confirmation on, the record is the truth and the memory its copy:
    // a failed turn drops the copy, and the retry or the next message rebuilds from the
    // record. Before that there is no record: the dialogue is put back as it was.
    if (before && !replaced && !before.recorded) restoreSession(realm.realmId, before);
    else endSession(realm.realmId);
    throw err;
  }

  // A voice note that cannot be heard leaves the dialogue as it was — and when it was
  // the FIRST message, no dialogue at all (an empty one swallowed the next «γεια»).
  async function refuse(say: string): Promise<boolean> {
    if (!existing) endSession(realm.realmId);
    await deps.sendReply(realm.botToken, msg.chat.id, say);
    return true;
  }
}

function begin(
  realmId: string,
  deps: VoiceHandlerDeps,
  now: number,
  sender: number | undefined,
  chatId: string | number,
  execute: boolean
): VoiceSession {
  const s = startSession(realmId, deps.newId(), now);
  if (sender != null) s.senderId = sender;
  if (execute) s.executeOrg = true;
  s.chatId = String(chatId);
  return s;
}

/**
 * The pending command of the realm after a restart (C3), put back in memory. One met past its
 * time (on the message's own clock) is closed as abandoned on the way: a message written after
 * the limit finds no dialogue, as it would in memory.
 */
async function rebuild(
  realm: { realmId: string; botToken: string },
  at: number,
  deps: VoiceHandlerDeps
): Promise<VoiceSession | null> {
  if (!deps.pendingSession) return null;
  for (let i = 0; i < 5; i++) {
    const s = await deps.pendingSession(realm.realmId);
    if (!s) return null;
    if (at <= s.expiresAt) {
      restoreSession(realm.realmId, s);
      return s;
    }
    await abandon(realm, s, deps);
  }
  return null;
}

async function abandon(
  realm: { realmId: string; botToken: string },
  s: VoiceSession,
  deps: VoiceHandlerDeps,
  quiet = false
): Promise<boolean | void> {
  s.outcome = 'abandoned';
  let stored: boolean | void;
  try {
    stored = await deps.saveSample(s);
  } catch (err) {
    // (Z1) the record was not written: nothing of the ending stays in memory, the dialogue
    // is dropped as after any failed save, and the retry rebuilds it from its record. (B1b, I)
    // A dialogue with no record yet is only in memory: it stays there as it was.
    s.outcome = undefined;
    if (s.recorded && activeSession(realm.realmId, s.expiresAt)?.id === s.id) endSession(realm.realmId);
    throw err;
  }
  if (activeSession(realm.realmId, s.expiresAt)?.id === s.id) endSession(realm.realmId);
  if (quiet) s.nonce = undefined;
  else await retireButtons(realm, null, s, deps);
  return stored;
}

/** (X1) The organisation's mode NOW: only an answer of exactly true is EXECUTE; a throw is not. */
async function modeNow(realm: { realmId: string }, deps: VoiceHandlerDeps): Promise<boolean> {
  try {
    return (await deps.executeMode?.(realm.realmId)) === true;
  } catch {
    return false;
  }
}
/** (C4) The pending commands past the limit and the grace become abandoned; their buttons go. */
async function expirePending(realm: { realmId: string; botToken: string }, deps: VoiceHandlerDeps): Promise<void> {
  if (!deps.pendingSession) return;
  const now = deps.now().getTime();
  for (let i = 0; i < 20; i++) {
    const s = await deps.pendingSession(realm.realmId);
    if (!s || now < s.expiresAt + SWEEP_GRACE_MS) return;
    await abandon(realm, s, deps);
  }
}

/**
 * The live buttons of the dialogue's last message go (the dialogue has left it). Removal is
 * best effort: the nonce stops being pending here, so a later press on them is refused (B2).
 */
async function retireButtons(
  realm: { realmId: string; botToken: string; adminChatId?: string },
  chatId: string | number | null,
  s: VoiceSession,
  deps: VoiceHandlerDeps
): Promise<void> {
  const messageId = s.confirmationMessageId;
  const chat = chatId ?? s.chatId ?? realm.adminChatId;
  // (B1b) an EXECUTE confirmation keeps its nonce when its buttons were refused: none to remove
  if (s.nonce && s.buttonsDelivered !== false && messageId != null && chat != null) {
    await deps.removeButtons?.(realm.botToken, chat, messageId);
  }
  s.nonce = undefined;
}

/**
 * Send a turn's reply. A confirmation or «Τι να διορθώσω;» carries its buttons, bound by a
 * fresh random nonce (never a name, an amount or a month); refused with them, it is sent once
 * more without (A3). The buttons of the last message go when new ones come or the dialogue
 * leaves that message's stage. From its first confirmation on, the dialogue is a record (C1).
 */
async function deliver(
  realm: { realmId: string; botToken: string },
  chatId: string | number,
  session: VoiceSession,
  reply: Reply,
  stage: VoiceSession['asked'],
  deps: VoiceHandlerDeps
): Promise<void> {
  const nonce = reply.keyboard ? randomBytes(9).toString('base64url') : undefined;
  const buttons = reply.keyboard
    ? BUTTONS[reply.keyboard].map(([text, key]) => ({ text, data: `vc:${nonce}:${key}` }))
    : undefined;
  if (buttons || reply.asked !== stage) await retireButtons(realm, chatId, session, deps);
  let sent = await deps.sendReply(realm.botToken, chatId, reply.say, buttons);
  let carried = !!buttons;
  if (sent == null && buttons) {
    // (B1b, D3) the confirmation shown again because only its button counts is nothing without
    // it: the dialogue ends (T10)
    if (reply.hint) {
      await abandon(realm, session, deps);
      await deps.sendReply(realm.botToken, chatId, BUTTONS_NOT_SENT);
      return;
    }
    sent = await deps.sendReply(realm.botToken, chatId, reply.plain ?? reply.say);
    carried = false;
  }
  if (reply.keyboard && sent != null) {
    session.confirmationMessageId = sent;
    // (B1b) in EXECUTE mode the nonce names THIS confirmation whether or not its buttons came
    // (the act's claim takes it); that they came is its own fact
    session.nonce = carried || session.mode === 'execute' ? nonce : undefined;
    if (session.mode === 'execute') session.buttonsDelivered = carried;
    else delete session.buttonsDelivered;
  }
  // Whether Telegram accepted a confirmation decides whether a «ναι» may validate it (Z4, D1).
  if (reply.keyboard === 'confirm' || reply.keyboard === 'confirmSecond') {
    session.confirmationDelivered = sent != null;
  } else if (reply.asked !== 'confirm') {
    session.confirmationDelivered = undefined;
  }
  // (EXEC-1b) an EXECUTE dialogue is a record from its first reply on: its buttons (the
  // method's, the corrections' after a refusal) and its stage survive a restart
  // (EARS-A2) the gate stands where the first confirmation would have been: stored as it would
  if (deps.pendingSession && (session.recorded || reply.asked === 'confirm' || reply.gate || session.mode === 'execute')) {
    await deps.saveSample(session);
    session.recorded = true;
  }
}

/**
 * (EXEC-1b) The EXECUTE-mode confirmation, made from a look at the ledger: the stored quote when
 * it is only shown again, else a new look. A refusal is the ledger's sentence with the
 * correction's buttons; a look that fails is the ledger's «ledger» sentence (never a crash,
 * never a rehearsal's confirmation). Any other reply passes as it is.
 */
async function look(
  realm: { realmId: string },
  session: VoiceSession,
  reply: Reply,
  deps: VoiceHandlerDeps
): Promise<Reply> {
  // (EARS-A2) THE GATE: a confirmation of an amount from a note that may be cut is not shown;
  // (EARS-B) nor one of a month heard in a spoken message, asked after the amount's gate. The
  // gate's month question is open while the month is asked: any other reply leaves it
  if (reply.asked !== 'month') delete session.monthGateAsked;
  // (EARS-C) nor one of a tenant named by a word that sounds like a number, asked FIRST; the gate's
  // person question is open while the person is asked: any other reply leaves it
  if (reply.asked !== 'person') delete session.nameGateAsked;
  if (!reply.preview) {
    if (reply.asked !== 'confirm') return reply;
    if (session.numberName) return nameGate(session, deps.now().getTime());
    if (session.cutAmount) return cutGate(session, deps.now().getTime());
    if (session.heardMonth) return monthGate(session, deps.now().getTime());
    return reply;
  }
  if (!session.quote) {
    let answer: Awaited<ReturnType<NonNullable<VoiceHandlerDeps['previewPayment']>>>;
    try {
      if (!deps.previewPayment) throw new Error('no look at the ledger is wired');
      answer = await deps.previewPayment(realm.realmId, paymentOf(session.slots));
    } catch {
      return refusedReply(session, LEDGER_REFUSED);
    }
    if (!answer || !('quote' in answer) || !answer.quote) {
      const text = answer && 'refused' in answer ? answer.refused?.text : undefined;
      return refusedReply(session, text || LEDGER_REFUSED);
    }
    session.quote = answer.quote;
  }
  // (EARS-C) THE GATE in EXECUTE mode, before the amount's and the month's
  if (session.numberName) return nameGate(session, deps.now().getTime());
  // (EARS-A2) THE GATE in EXECUTE mode: at the quote that «Ναι» would record
  if (session.cutAmount) return cutGate(session, deps.now().getTime());
  // (EARS-B) THE GATE in EXECUTE mode, after the amount's
  if (session.heardMonth) return monthGate(session, deps.now().getTime());
  return quoteConfirm(session, !!reply.hint);
}

/**
 * A press on a button of the dialogue (B). ACCEPTED only when its message is the pending
 * command's live message, its data is that command's `vc:<nonce>:<key>` with a key of that
 * message's stage, and the command is still within its time (a press carries no time of its
 * own: the sweep's grace covers one made in time and fetched later). Anything else changes
 * nothing, is answered «Η εντολή αυτή δεν είναι πια ενεργή.», and its buttons are removed.
 */
async function handlePress(
  realm: { realmId: string; botToken: string },
  p: Press,
  deps: VoiceHandlerDeps
): Promise<boolean> {
  // (EXEC-2) the buttons of a payment's undo
  const u = /^vu:([A-Za-z0-9_-]{8,48}):([uyn])$/.exec(p.data || '');
  if (u) return handleUndoPress(realm, p, u[1], u[2] as 'u' | 'y' | 'n', deps);
  const at = deps.now().getTime();
  const m = /^vc:([A-Za-z0-9_-]{8,48}):([ynpamhtcq])$/.exec(p.data || '');
  const msg = p.message;
  const rec = msg && m && deps.pendingSession ? await deps.pendingSession(realm.realmId, m[1]) : null;
  const live = activeSession(realm.realmId, at);
  const key = m?.[2] as 'y' | 'n' | 'p' | 'a' | 'm' | 'h' | 't' | 'c' | 'q' | undefined;
  const stillExecute = rec?.mode === 'execute';
  // (B1b, D2) in EXECUTE mode a press counts only from the command's sender: another's, or one
  // with no sender, is refused and the buttons stay for him
  const fromSender = (senderId: number | undefined) => p.from?.id != null && p.from.id === senderId;
  if (stillExecute && !fromSender(rec!.senderId)) return refusePress(realm, p, deps, true);
  // (B1b, E) a press on an EXECUTE command that is no longer pending: the engine says what it is
  // now (being recorded, its outcome told once more for the same press, else refused)
  if (!rec && msg && m && deps.executedCommand && deps.claim && deps.run) {
    const cmd = await deps.executedCommand(realm.realmId, { nonce: m[1] });
    if (cmd) {
      if (!fromSender(cmd.senderId)) return refusePress(realm, p, deps, true);
      // (BOTV) the pressed message is the command's: its buttons stay where they are TELL's
      // («Αναίρεση» of the outcome), as the command's record says
      return (await act(realm, cmd, { press: p }, deps)) ?? refusePress(realm, p, deps, await keptByRecord(realm, cmd.nonce, p, deps));
    }
  }
  // the keys of the stage the pressed message shows: «Μέθοδος» only on an EXECUTE correction
  const stageKeys =
    rec?.asked === 'confirm'
      ? 'yn'
      : rec?.asked === 'whatToFix'
        ? stillExecute
          ? 'pamh'
          : 'pam'
        : rec?.asked === 'method' && stillExecute
          ? 'tcq'
          : '';
  const accepted =
    !!rec &&
    !!msg &&
    !!key &&
    rec.nonce === m![1] &&
    rec.confirmationMessageId === msg.message_id &&
    // (R5) in the chat its confirmation was sent to
    (rec.chatId == null || rec.chatId === String(msg.chat.id)) &&
    at <= rec.expiresAt + SWEEP_GRACE_MS &&
    (!live || live.id === rec.id) &&
    stageKeys.includes(key);
  if (!accepted) return refusePress(realm, p, deps);
  // (Y1) the organisation's answer, asked at every press: another one than the dialogue began
  // with ends it as its time limit does, and the press is refused as today's are
  const execute = await modeNow(realm, deps);
  if (!!rec!.executeOrg !== execute) {
    await abandon(realm, rec!, deps);
    return refusePress(realm, p, deps);
  }

  // (B1b, E) «Ναι» on an EXECUTE confirmation is the act: the record is the engine's from its claim
  if (key === 'y' && stillExecute && deps.claim && deps.run) {
    try {
      return (await act(realm, { dialogueId: rec!.id, nonce: rec!.nonce! }, { press: p }, deps)) ?? refusePress(realm, p, deps, await keptByRecord(realm, rec!.nonce!, p, deps));
    } catch (err) {
      // nothing of it is in memory: the retry of the press claims again from the record
      if (activeSession(realm.realmId, at)?.id === rec!.id) endSession(realm.realmId);
      throw err;
    }
  }
  // the record holds exactly what the pressed message shows: the memory follows it
  restoreSession(realm.realmId, rec!);
  const session = rec!;
  try {
    const stage = session.asked;
    syncMode(session, execute);
    const reply = await look(realm, session, press(session, key!, at), deps);
    if (reply.outcome) {
      const stored = await deps.saveSample(session);
      endSession(realm.realmId);
      if (stored === false) return refusePress(realm, p, deps);
      await deps.answerPress?.(realm.botToken, p.id);
      await retireButtons(realm, msg!.chat.id, session, deps);
      await deps.sendReply(realm.botToken, msg!.chat.id, reply.say);
      return true;
    }
    await deps.answerPress?.(realm.botToken, p.id);
    await deliver(realm, msg!.chat.id, session, reply, stage, deps);
    return true;
  } catch (err) {
    // the record is unchanged: the retry of the press, or the next message, rebuilds from it
    endSession(realm.realmId);
    throw err;
  }
}

/**
 * (BOTV) Whether a refused press keeps the buttons of the message it was made on, as the command's
 * record says (the undo's look at it, a reader): the outcome's message keeps «Αναίρεση» while the
 * payment is recorded and not taken back, and the confirmation pressed «Ναι» keeps its buttons while
 * no other message is noted as the outcome's (TELL turns it into the outcome); the undo question
 * keeps its two while its «Ναι, αναίρεση» is pending (one that failed is pressed again). Whatever
 * else the record says, nothing will rewrite the message: its buttons go, as before. Where the
 * record cannot be read (no look wired, a look that fails), they stay.
 */
async function keptByRecord(
  realm: { realmId: string },
  nonce: string,
  p: Press,
  deps: VoiceHandlerDeps,
  question = false
): Promise<boolean> {
  if (!deps.previewUndo || !p.message) return true;
  let look: UndoLook;
  try {
    look = await deps.previewUndo(realm.realmId, { nonce }, deps.now());
  } catch {
    return true;
  }
  const live = question ? look.state === 'open' : look.state !== 'gone' && look.code !== 'already';
  const at = question ? look.questionMessageId : look.outcomeMessageId;
  return live && (at == null || at === p.message.message_id);
}
async function refusePress(
  realm: { realmId: string; botToken: string },
  p: Press,
  deps: VoiceHandlerDeps,
  keepButtons = false
): Promise<boolean> {
  await deps.answerPress?.(realm.botToken, p.id, PRESS_REFUSED);
  if (keepButtons) return true;
  if (p.message) await deps.removeButtons?.(realm.botToken, p.message.chat.id, p.message.message_id);
  return true;
}

/**
 * (EXEC-1b-B1b, E) THE ACT: a press on «Ναι» (its id: the callback query's) or a yes (its id:
 * its message number) confirms the command `cmd`. CLAIM; `claimed` → RUN at once and, settled,
 * TELL at once; `busy` → T8; `done` (this act settled it, delivered again) → its outcome told
 * once more; `retry` / `lost` of the run → nothing more now (RESUME goes on). `gone` answers
 * null: the caller treats the act as one with no command. Once claimed the record is the
 * engine's: the dialogue in memory is over whatever the answer. A throw of the claim is the
 * claim's (the same act again); a throw of the run or the telling is the engine's to finish.
 */
async function act(
  realm: { realmId: string; botToken: string },
  cmd: { dialogueId: string; nonce: string },
  a: { press: Press } | { msg: Msg },
  deps: VoiceHandlerDeps
): Promise<boolean | null> {
  const now = deps.now();
  const answer = await deps.claim!(
    realm.realmId,
    { dialogueId: cmd.dialogueId, nonce: cmd.nonce, actId: 'press' in a ? a.press.id : a.msg.message_id },
    now
  );
  if (activeSession(realm.realmId, now.getTime())?.id === cmd.dialogueId) endSession(realm.realmId);
  const answerPress = async (text?: string) => {
    if ('press' in a) await deps.answerPress?.(realm.botToken, a.press.id, text);
  };
  const finish = async (work: () => Promise<unknown>) => {
    try {
      await work();
    } catch {
      // the record says what is left to do: RESUME and TELL on the next pass
    }
  };
  switch (answer.state) {
    case 'claimed': {
      const attempt = answer.attempt;
      await answerPress();
      await finish(async () => {
        const ran = await deps.run!(realm.realmId, cmd.dialogueId, attempt, now);
        if (ran.state === 'settled') await deps.tell?.();
      });
      return true;
    }
    case 'busy':
      if ('press' in a) await answerPress(EXECUTING);
      else await deps.sendReply(realm.botToken, a.msg.chat.id, EXECUTING);
      return true;
    case 'done':
      await answerPress();
      await finish(async () => deps.tell?.({ realmId: realm.realmId, dialogueId: cmd.dialogueId }));
      return true;
    default:
      return null;
  }
}

/**
 * (EXEC-2) A press on «Αναίρεση» (`u`, its nonce the command's, on the message that told the
 * payment) or on the question's «Ναι, αναίρεση» (`y`) / «Όχι» (`n`) (their nonce the question's).
 * WHO: the command's sender in the command's chat, as the confirming act (another sender's press
 * is refused and the buttons stay). The question is ONE decision stored on the command: a press
 * on a question answered already is refused as a press on a message no longer active. Whatever
 * the switch says now: an undo only takes back.
 */
async function handleUndoPress(
  realm: { realmId: string; botToken: string },
  p: Press,
  nonce: string,
  key: 'u' | 'y' | 'n',
  deps: VoiceHandlerDeps
): Promise<boolean> {
  const msg = p.message;
  if (!msg || !deps.previewUndo || !deps.undoPayment || !deps.executedCommand) return refusePress(realm, p, deps);
  const cmd = await deps.executedCommand(realm.realmId, key === 'u' ? { nonce } : { undoNonce: nonce });
  if (!cmd) return refusePress(realm, p, deps);
  if (!(p.from?.id != null && p.from.id === cmd.senderId)) return refusePress(realm, p, deps, true);
  if (cmd.chatId != null && cmd.chatId !== String(msg.chat.id)) return refusePress(realm, p, deps);
  const now = deps.now();
  const chat = msg.chat.id;
  if (key === 'u') {
    const look = await deps.previewUndo(realm.realmId, { nonce }, now);
    if (look.state === 'gone') return refusePress(realm, p, deps);
    await deps.answerPress?.(realm.botToken, p.id);
    await tellUndoLook(realm, chat, { outcomeMessageId: msg.message_id, ...look }, deps);
    return true;
  }
  const question = msg.message_id;
  if (key === 'n') {
    const kept = await deps.undoPayment(realm.realmId, { key: 'n', undoNonce: nonce }, now);
    // (BOTV) a question whose «Ναι, αναίρεση» failed keeps it, to be pressed again
    if (kept.state !== 'kept') return refusePress(realm, p, deps, await keptByRecord(realm, cmd.nonce, p, deps, true));
    await deps.answerPress?.(realm.botToken, p.id);
    await deps.sendReply(realm.botToken, chat, UNDO_KEPT);
    await deps.removeButtons?.(realm.botToken, chat, question);
    return true;
  }
  const done = await deps.undoPayment(realm.realmId, { key: 'y', undoNonce: nonce, actId: p.id, messageId: question }, now);
  if (done.state === 'gone' || done.state === 'closed') return refusePress(realm, p, deps);
  await deps.answerPress?.(realm.botToken, p.id);
  switch (done.state) {
    case 'undone':
      // TELL turns the question into the outcome and takes «Αναίρεση» off the payment's message
      try {
        await deps.tell?.();
        if (done.again && done.dialogueId) await deps.tell?.({ realmId: realm.realmId, dialogueId: done.dialogueId });
      } catch {
        // the record says what is left to tell: TELL on the next pass
      }
      return true;
    case 'failed':
      // the question's buttons stay: he presses again
      await deps.sendReply(realm.botToken, chat, UNDO_FAILED);
      return true;
    case 'already':
      await deps.sendReply(realm.botToken, chat, UNDO_ALREADY);
      await deps.removeButtons?.(realm.botToken, chat, question);
      await removeUndoButton(realm, chat, done.outcomeMessageId, question, deps);
      return true;
    default:
      await deps.sendReply(realm.botToken, chat, done.code === 'expired' ? UNDO_TOO_LATE : UNDO_CHANGED);
      await deps.removeButtons?.(realm.botToken, chat, question);
      if (done.code === 'expired') await removeUndoButton(realm, chat, done.outcomeMessageId, question, deps);
      return true;
  }
}

/**
 * The answer to «Αναίρεση» or to the typed word: the question with its two buttons (stored as the
 * command's one question once Telegram accepted it), nothing new while a question of the command
 * waits for its answer (that message is the one to answer), or a refusal.
 */
async function tellUndoLook(
  realm: { realmId: string; botToken: string },
  chat: string | number,
  look: UndoLook,
  deps: VoiceHandlerDeps
): Promise<void> {
  if (look.state === 'open') return;
  if (look.state === 'ask' && look.nonce && look.undoNonce) {
    const buttons = UNDO_BUTTONS.map(([text, key]) => ({ text, data: `vu:${look.undoNonce}:${key}` }));
    const sent = await deps.sendReply(realm.botToken, chat, undoQuestionText({ label: look.label, figures: look.figures, afterCents: look.afterCents ?? 0 }), buttons);
    if (sent == null) return;
    const stored = await deps.undoPayment!(realm.realmId, { key: 'q', undoNonce: look.undoNonce, nonce: look.nonce, messageId: sent }, deps.now());
    // another question of the command came first: this one is none, its buttons go
    if (stored.state !== 'asked') await deps.removeButtons?.(realm.botToken, chat, sent);
    return;
  }
  const say =
    look.code === 'already' ? UNDO_ALREADY : look.code === 'expired' ? UNDO_TOO_LATE : look.code === 'changed' ? UNDO_CHANGED : UNDO_NONE;
  await deps.sendReply(realm.botToken, chat, say);
  if (look.code === 'already' || look.code === 'expired') await removeUndoButton(realm, chat, look.outcomeMessageId, undefined, deps);
}

/** «Αναίρεση» off the message that told the payment, when it is known (a payment told before EXEC-2 has none). */
async function removeUndoButton(
  realm: { realmId: string; botToken: string },
  chat: string | number,
  outcomeMessageId: number | undefined,
  already: number | undefined,
  deps: VoiceHandlerDeps
): Promise<void> {
  if (typeof outcomeMessageId === 'number' && outcomeMessageId !== already) {
    await deps.removeButtons?.(realm.botToken, chat, outcomeMessageId);
  }
}

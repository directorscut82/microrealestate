/**
 * Routes a Telegram message into the money-command dialogue when it is one,
 * and returns false when it is not (so the caller falls through to bill/text
 * handling). SHADOW MODE: the terminal state persists a validation sample via
 * the injected `saveSample`; NOTHING here imports or calls a money manager.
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
  couldBeCommand,
  endSession,
  extractSlots,
  isCommand,
  restoreSession,
  startSession,
  startsNewCommand,
  PersonEntry,
  Reply,
  Utterance,
  VoiceDecode,
  VoiceSession
} from '../managers/voicesession.js';
import type { RecognizeMode, RecognizeResult } from '../managers/voiceasrclient.js';

export interface VoiceHandlerDeps {
  now: () => Date;
  newId: () => string;
  downloadFileById: (botToken: string, fileId: string) => Promise<Buffer | null>;
  recognize: (audio: Buffer, mode: RecognizeMode) => Promise<RecognizeResult | null>;
  peopleForRealm: (realmId: string) => Promise<PersonEntry[]>;
  sendReply: (
    botToken: string,
    chatId: string | number,
    text: string
  ) => Promise<number | null>;
  /** Persist the dialogue as a validation sample (InboxItem kind voiceCommand),
   *  keyed on the TERMINAL message id for idempotency; without one for a dialogue a
   *  new command replaced (stored as abandoned). */
  saveSample: (session: VoiceSession, terminalMessageId?: number) => Promise<void>;
  /**
   * Did a stored voiceCommand sample of this realm consume this message (its terminal
   * message or any other message of its dialogue)?
   * Telegram re-delivers a whole batch when setOffset fails after handling, so
   * without this a re-delivered TERMINAL «ναι» starts a fresh dialogue, fails to
   * re-match the intent, and writes a phantom 'rejected' sample for a command the
   * landlord issued once (gate-8 finding 2). The bill lane has the same guard.
   */
  sampleExists: (realmId: string, messageId: number) => Promise<boolean>;
}

interface Msg {
  message_id: number;
  /** Unix seconds Telegram stamped the message with. */
  date?: number;
  chat: { id: number };
  voice?: { file_id: string };
  audio?: { file_id: string };
  document?: { file_id: string };
  photo?: { file_id: string }[];
  text?: string;
}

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
  msg: Msg,
  deps: VoiceHandlerDeps
): Promise<boolean> {
  // A message carrying a DOCUMENT or PHOTO is NEVER dialogue material — it is
  // a bill, whatever else is going on. Without this gate, a bill photo sent
  // while a dialogue happened to be open matched none of voice/text below,
  // became an EMPTY text utterance, and was claimed anyway — the bill was
  // swallowed and never ingested (gate-3 review finding, the exact
  // silent-bill-loss shape the recapture code already guards against).
  if (msg.document?.file_id || msg.photo?.length) return false;

  // The dialogue's clock is the MESSAGE's own time: an answer written within the time
  // limit and processed after it (a slow tick, a retry) is still an answer. Telegram's
  // date is in seconds; a message without one falls back to the processing time.
  const now = msg.date != null ? msg.date * 1000 : deps.now().getTime();
  const existing = activeSession(realm.realmId, now);
  const fileId = msg.voice?.file_id || msg.audio?.file_id;
  const text = (msg.text || '').trim();

  // Neither audio nor text (sticker, contact, location…) is not a reply we can parse —
  // leave it to default handling rather than feeding an empty utterance into the machine.
  if (!fileId && !text) return false;

  // IDEMPOTENCY: Telegram delivers a message again when its offset was not stored. A
  // message a dialogue already consumed — the command, a middle answer, the final «ναι» —
  // is swallowed silently (claimed, no reply, no second row): first the open dialogue's
  // own messages, then those of the stored samples. Checked REGARDLESS of session
  // liveness: a replayed TERMINAL message can arrive with a ghost dialogue live.
  if (existing?.messageIds.includes(msg.message_id)) return true;
  if (await deps.sampleExists(realm.realmId, msg.message_id)) return true;

  // A text only STARTS a dialogue when it is a command; a voice/audio message always
  // does (the landlord sent a voice note). The cheap test first, so chit-chat costs no
  // tenant read.
  let people: PersonEntry[] | null = null;
  if (!existing && !fileId) {
    if (!couldBeCommand(text)) return false;
    people = await deps.peopleForRealm(realm.realmId);
    if (!isCommand(extractSlots({ text, source: 'text' }, people, now))) return false;
  }

  // The dialogue as it was BEFORE this turn. If the turn fails (a save, a lookup) it is
  // put back, so the scanner's retry of the same message meets the same state: a failed
  // save at «ναι» left the dialogue «done», the retry found none and the confirmed
  // command was lost; a retried voice turn stored its decode twice.
  const before = existing ? structuredClone(existing) : null;
  let session = existing || startSession(realm.realmId, deps.newId(), now);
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
                reason: rec.reason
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
    if (existing && startsNewCommand(existing, utt, people, now)) {
      existing.outcome = 'abandoned';
      // keyed on the message that replaced it, like a terminal sample: a repeated write
      // (its first answer lost) stores one row (Z3)
      await deps.saveSample(existing, msg.message_id);
      endSession(realm.realmId);
      replaced = true;
      session = startSession(realm.realmId, deps.newId(), now);
    }
    if (decode) {
      session.decodes.push(decode);
      session.fileIds.push(fileId!);
    }
    session.messageIds.push(msg.message_id);
    const reply: Reply = advance(session, utt, people, now);

    if (reply.outcome) {
      // PERSIST BEFORE REPLYING, and let a failure THROW. The terminal message
      // says «Καταγράφηκε ως δείγμα» — sending that before the write meant a
      // mongo blip left the landlord told the sample was saved while it was
      // silently lost. Saving first, and rethrowing, lets the scanner retry the
      // message, and the catch below puts the dialogue back at its confirmation, so
      // the only outcomes are "saved + told" or "not saved + not told, will retry".
      // The terminal message id keys the dedup.
      await deps.saveSample(session, msg.message_id);
      await deps.sendReply(realm.botToken, msg.chat.id, reply.say);
      endSession(realm.realmId);
      return true;
    }
    // Non-terminal turn: the dialogue continues, so just prompt. Whether Telegram accepted a
    // confirmation decides whether a «ναι» may validate it (Z4).
    const sent = await deps.sendReply(realm.botToken, msg.chat.id, reply.say);
    session.confirmationDelivered = reply.asked === 'confirm' ? sent != null : undefined;
    return true;
  } catch (err) {
    if (before && !replaced) restoreSession(realm.realmId, before);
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

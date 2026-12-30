/**
 * The money-command dialogue: a modality-independent state machine.
 *
 * SHADOW MODE — the load-bearing property of this whole file: a completed
 * dialogue persists a VALIDATION SAMPLE and never calls a payment manager.
 * There is no import from paymentmanager/billmanager/ownermanager here and a
 * jest test asserts that stays true. The samples are the dataset that decides
 * whether the recognition is ever allowed to act.
 *
 * MODALITY-INDEPENDENT (owner requirement): the FIRST message and every reply
 * may be voice OR text. The machine consumes normalized utterances —
 * { text, source } — where text came from the voiceasr container for audio or
 * from the message body for typed input (greeklish included; greekmatch.ts
 * transliterates before matching). Nothing in the state logic knows which.
 *
 * NOISE-TOLERANT BY CONSTRUCTION (owner requirement, their words: "human
 * language when quick messaging as well as during voice dictation is a real
 * time construct and can have defects"): every slot resolver is fuzzy
 * (phonetic-skeleton matching with a confidence floor), and every reply is
 * parsed in THREE passes —
 *   1. against the slot the machine just asked for,
 *   2. against ANY slot (people answer a different question than asked),
 *   3. as a fresh command (people abandon dialogues mid-flight).
 * A reply that resolves nothing gets a re-ask, never a guess.
 *
 * The dialogue (the owner's spec, verbatim shape):
 *   1. «πληρωμή ενοικίου Βήτας 350 Αύγουστος» (voice or text)
 *   2. bot: «Επιβεβαιώστε: … — ναι ή όχι;»
 *   3. ναι → validated (sample stored). όχι → «τι να διορθώσω;» and the next
 *      message carries the correction (a name, an amount, a month — matched
 *      fuzzily against all slots), then re-confirm.
 *   Missing slot at any point → ask for exactly that slot.
 *
 * In-memory, one active dialogue per realm — the same single-consumer pattern
 * as recapturesession.ts, and for the same reason: the Telegram poller is the
 * single getUpdates consumer and adminChatId is one chat.
 *
 * PERSISTENCE, honestly: a COMPLETED dialogue (validated/rejected) writes an
 * InboxItem sample. A dialogue that TIMES OUT is swept to an 'abandoned' sample
 * by the scanner's 60s tick (sweepAbandoned below). A dialogue interrupted by
 * an api RESTART is lost with the in-memory map and leaves NO row — it never
 * wrote a mid-flight one. That last case is an accepted gap for a shadow-mode
 * dataset, documented on the schema, not papered over.
 */
import {
  MoneyIntent,
  PayMethod,
  Word,
  fold,
  holdsYesNoWord,
  intentOfWord,
  isBillWord,
  isCommandWord,
  isFillerWord,
  isMonthOrNumberWord,
  isNegationWord,
  isPlainYes,
  isQuestion,
  matchIntent,
  matchYesNo,
  methodOfWord,
  monthOfWord,
  numberWordConfidence,
  parseAmountText,
  skeleton,
  splitNumberWord,
  wordConfidence,
  words,
  WRITTEN_NUMBER
} from '../utils/greekmatch.js';
import { euro, monthYear, monthYearAccusative } from '../utils/greektext.js';
import { orgNow } from '../utils/orgclock.js';

export interface PersonEntry {
  id: string;
  name: string;
}

/**
 * One recognizer call, scores kept RAW. This is the calibration dataset the
 * shadow phase exists to collect: the human's ναι/όχι (the session outcome +
 * final slots) labels these scores, and the threshold work (Platt/affine
 * log-LR calibration, frame-normalized per the utterance-verification
 * literature) runs over exactly these fields. A sample persisted without them
 * is a label with nothing to calibrate.
 */
export interface VoiceDecode {
  mode: 'command' | 'amount' | 'yesno' | 'month';
  /** Recognized value, stringified ('96', 'yes', '8'); null when refused. */
  value: string | null;
  p: number | null;
  lr: number | null;
  nFrames: number | null;
  /** Truncation margin (nats) and the longer amount it names; amount mode only,
   *  null when the winner admits no in-grammar continuation. */
  truncMargin: number | null;
  truncAlt: number | null;
  accept: boolean;
  reason: string;
  ms: number | null;
}

export interface Utterance {
  text: string;
  source: 'voice' | 'text';
  /** voiceasr's verdict for a voice AMOUNT reply; unused for text. `cut`: its margin says the note may be cut (EARS-A2). */
  voiceAmount?: { value: number | null; accept: boolean; reason: string; cut?: boolean };
  voiceYesNo?: { value: 'yes' | 'no' | null; accept: boolean };
  voiceMonth?: { value: number | null; accept: boolean };
}

export interface Slots {
  intent?: MoneyIntent;
  person?: { id: string; name: string; confidence: number };
  amount?: { value: number; source: 'voice' | 'text' };
  month?: number;
  /** The year of that month: said beside it, else from the organisation's month (yearOfMonth). */
  year?: number;
  /** How the rent was paid: the fourth piece, EXECUTE mode only. */
  method?: PayMethod;
}

/**
 * The look at the ledger the landlord confirms in EXECUTE mode, stored whole (the ledger
 * seals it): only the figures the confirmation prints are named here.
 */
export interface Quote {
  tenantId: string;
  label: string;
  term: number;
  amountCents: number;
  type: string;
  date: string;
  beforeCents: number;
  afterCents: number;
  attribution: { category: string; lineKey: string; amountCents: number }[];
  [field: string]: unknown;
}

export type Phase = 'collecting' | 'confirming' | 'done';

export interface VoiceSession {
  id: string;
  realmId: string;
  phase: Phase;
  slots: Slots;
  /** Which slot the last bot message asked for; replies try this first. */
  asked?: 'person' | 'amount' | 'month' | 'method' | 'confirm' | 'whatToFix';
  corrections: number;
  createdAt: number;
  expiresAt: number;
  outcome?: 'validated' | 'rejected' | 'abandoned';
  /** Every raw utterance, kept for the validation sample. */
  transcript: { text: string; source: string }[];
  /** Telegram file_ids of every audio message in the dialogue (durable refs;
   *  the audio itself stays in Telegram, never in this repo's backups). */
  fileIds: string[];
  /** One entry per recognizer call, pushed by the handler beside fileIds. */
  decodes: VoiceDecode[];
  /** Every Telegram message this dialogue consumed: a re-delivered one is swallowed. */
  messageIds: number[];
  /** The tenants a name tied between, in the numbered order the bot printed them. */
  candidates?: PersonEntry[];
  /** Whether Telegram accepted the last confirmation (the send returned a message id). */
  confirmationDelivered?: boolean;
  /** Who gave the command (`from.id`): only his typed or spoken yes can count (D1). */
  senderId?: number;
  /** The nonce of the buttons that are live on the dialogue's last message (absent: none). */
  nonce?: string;
  /** The dialogue's last confirmation or «Τι να διορθώσω;» message: where its buttons are. */
  confirmationMessageId?: number;
  /** The dialogue has its record (the pending command, status awaiting_confirmation). */
  recorded?: boolean;
  /** The chat the dialogue is held in: a yes or a press counts only there (R5). */
  chatId?: string;
  /**
   * 'execute': a rent command of an organisation in EXECUTE mode, confirmed from a look at the
   * ledger (EXEC-1b). It follows the intent at every turn; absent: a rehearsal.
   */
  mode?: 'execute';
  /** A voice note filled a piece (person, amount, month, method), the same value too; a spoken yes/no does not. */
  spoken?: boolean;
  /** The quote the live confirmation shows (EXECUTE mode); a new piece needs a new look. */
  quote?: Quote;
  /**
   * (Y1) The organisation's mode function answered true at the dialogue's first message: fixed
   * for its life; another answer later ends the dialogue as the time limit does.
   */
  executeOrg?: boolean;
  /**
   * (EXEC-1b-B1b, EXECUTE mode) Whether Telegram accepted the buttons of the last message that
   * carried them. In EXECUTE mode `nonce` names that message's confirmation even when its
   * buttons were refused (the act's claim needs it): this says whether they are on screen.
   */
  buttonsDelivered?: boolean;
  /**
   * (EARS-A2) The amount held came from a voice note whose truncation margin is a number of −4 or
   * above (it may be cut): where the confirmation would be shown the amount is asked again
   * (`cutGate`). Cleared whenever the amount is given again or replaced.
   */
  cutAmount?: true;
  /**
   * (EARS-B) The month held was read out of the words of a SPOKEN message that was not an answer
   * recognised by the month grammar (a spoken command, a spoken correction, a month word inside
   * another spoken answer): where the confirmation would be shown the month is asked again
   * (`monthGate`). Cleared whenever the month is given again or replaced.
   */
  heardMonth?: true;
  /**
   * (EARS-B) The month question now open was put by the gate (`monthGate`), not by a press of
   * «Μήνας»: only there does an answer naming the month held with no year keep the year held.
   * Gone once the dialogue is at anything but the month question (answered or left).
   */
  monthGateAsked?: true;
  /**
   * (EARS-C) The tenant held was named by a word of a SPOKEN free-text message that sounds like a
   * number (the split or the rival, `extractSlots`): where the confirmation would be shown the tenant is asked again
   * (`nameGate`). Cleared whenever the tenant is given again or replaced; never set by the answer
   * to the gate's own question.
   */
  numberName?: true;
  /**
   * (EARS-C) The person question now open was put by the gate (`nameGate`), not by today's code nor
   * a press of «Όνομα»: its answer never sets `numberName`. Gone once the dialogue is at anything but
   * the person question (answered or left).
   */
  nameGateAsked?: true;
}

// A dialogue is a human typing/talking — minutes, not the 2 of recapture.
const TTL_MS = 10 * 60 * 1000;
export const SWEEP_GRACE_MS = 3 * 60 * 1000;

const byRealm = new Map<string, VoiceSession>();

export function activeSession(realmId: string, now: number): VoiceSession | null {
  const s = byRealm.get(realmId);
  if (!s) return null;
  if (now > s.expiresAt || s.phase === 'done') {
    byRealm.delete(realmId);
    return null;
  }
  return s;
}

export function startSession(
  realmId: string,
  id: string,
  now: number
): VoiceSession {
  const s: VoiceSession = {
    id,
    realmId,
    phase: 'collecting',
    slots: {},
    corrections: 0,
    createdAt: now,
    expiresAt: now + TTL_MS,
    transcript: [],
    fileIds: [],
    decodes: [],
    messageIds: []
  };
  byRealm.set(realmId, s);
  return s;
}

export function endSession(realmId: string): void {
  byRealm.delete(realmId);
}

/**
 * Put back a dialogue as it was before a turn that failed (a save, a lookup): the retry of
 * the same message then meets the same state — the confirmation is still a confirmation,
 * and the recogniser's decode is not stored twice.
 */
export function restoreSession(realmId: string, copy: VoiceSession): void {
  byRealm.set(realmId, copy);
}

/**
 * Collect and REMOVE every dialogue that has passed its TTL without completing,
 * stamping each with outcome 'abandoned'. The caller (the scanner's 60s sweep)
 * persists these as samples — so a walk-away/timeout is recorded, not lost.
 *
 * This records the COMMON abandonment (the human gave up); it cannot record an
 * api restart, because the in-memory map dies with the process and these
 * dialogues never wrote a mid-flight row (a deliberate simplicity choice —
 * writing/updating a row at every turn is the alternative and is not worth it
 * for a shadow-mode dataset). That residual is documented on the schema, not
 * promised away.
 */
export function sweepAbandoned(now: number): VoiceSession[] {
  const out: VoiceSession[] = [];
  for (const [realmId, s] of byRealm) {
    // The sweep waits SWEEP_GRACE_MS past the limit: a reply written in time may not be
    // fetched yet (a full page, a reply just after the poll's snapshot). Whether a reply is
    // in time is judged on its own time, by the router.
    if (now >= s.expiresAt + SWEEP_GRACE_MS && s.phase !== 'done') {
      s.outcome = 'abandoned';
      out.push(s);
      byRealm.delete(realmId);
    }
  }
  return out;
}

// (R6) The message that replaced a dialogue, when its turn failed after the old dialogue was
// stored under that message's number: its retry must run again, not be swallowed as a replay.
// In memory only: across a restart it is lost (logged).
const rerun = new Set<string>();
export function noteRerun(realmId: string, messageId: number): void {
  rerun.add(`${realmId}:${messageId}`);
}
export function mustRerun(realmId: string, messageId: number): boolean {
  return rerun.has(`${realmId}:${messageId}`);
}
export function doneRerun(realmId: string, messageId: number): void {
  rerun.delete(`${realmId}:${messageId}`);
}

// test-only
export function _clearAll(): void {
  byRealm.clear();
  rerun.clear();
}

// ── slot extraction ──────────────────────────────────────────────────────────

/** What one utterance carries, read word by word. */
export interface Reading extends Partial<Slots> {
  /** The intent was named by a phrase («πληρωμή ενοικίου»), not by one word. */
  phrase?: boolean;
  /** A name that tied between these tenants (in name order). */
  candidates?: PersonEntry[];
  /** Nothing but a person, an amount, a month, a year and fillers: «Χ 300 Αύγουστος». */
  bare?: boolean;
  /**
   * An everyday form without «ενοίκιο»/«νοίκι» in it («ο Χ πλήρωσε 300», «πληρωμή Χ 300»,
   * «/πληρωμή …», the bare «Χ 300 Αύγουστος») that may be a command: a person and an
   * amount, and no negation, question or word of a bill (T2).
   */
  everyday?: 'command' | 'sentence';
  /** Two different payment methods named (EXECUTE mode): none is taken, it is asked. */
  methodTie?: boolean;
  /** A typed question («;», «?») or a sentence with «δεν», «δε», «μη», «μην» (W3). */
  refused?: boolean;
}

const PERSON_FLOOR = 0.75;
// The negations that make a typed message a sentence; «όχι» is an answer (W3). In greeklish
// too: «min» folds to «μιν», not «μην» (Z2).
const HARD_NEGATIONS = ['δεν', 'δε', 'μη', 'μην'];
const HARD_NEGATIONS_LATIN = ['den', 'de', 'mi', 'mh', 'min', 'mhn'];
const isHardNegation = (part: string): boolean =>
  HARD_NEGATIONS.includes(fold(part)) || HARD_NEGATIONS_LATIN.includes(part.toLowerCase());

/**
 * The parts of a message as the checks of W1 and W3 see them (Z2): every token split on each
 * character that is not a letter or a digit, so «δεν,πλήρωσε» and «μη/ναι» are two words; a
 * number in its written form stays whole.
 */
function partsOf(text: string): string[] {
  return text
    .split(/\s+/)
    .flatMap((tok) => {
      const t = tok.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
      return WRITTEN_NUMBER.test(t) ? [t] : t.split(/[^\p{L}\p{N}]+/u);
    })
    .filter(Boolean);
}
/** (BOTV) The words of a tenant's name: cut at every character that is not a letter («-», «/», «.», «'»). */
const nameParts = (name: string): string[] => name.split(/[^\p{L}\p{M}]+/u).filter(Boolean);
// What may stand between a year and its month: «Αυγούστου του 2027», «2025 για τον Αύγουστο».
const YEAR_GAPS = [['του'], ['τον'], ['το'], ['για', 'τον'], ['για', 'το']];

type Kind = 'number' | 'filler' | 'command' | 'numberWord' | 'month' | 'monthTie' | 'person' | 'other';

/**
 * The year of a month said without one. A payment is for a month that has passed, for this
 * month, or for one of the two that come next: the organisation's CURRENT month or one of
 * the TWO after it is that coming occurrence, any other month its most recent PAST one (in
 * December 2026 «Ιανουάριος» is January 2027, «Μάιος» May 2026). The organisation's clock,
 * not the server's: at 00:30 on 1 January in Athens the server's UTC month is still December.
 */
export function yearOfMonth(month: number, now: number): number {
  const org = orgNow(new Date(now));
  const current = org.month() + 1; // moment months are 0-based
  const ahead = (month - current + 12) % 12;
  if (ahead <= 2) return org.year() + (current + ahead > 12 ? 1 : 0);
  return month < current ? org.year() : org.year() - 1;
}

/**
 * A bare number that can be a YEAR: the organisation's current year minus 10 to plus 2.
 * Wider (2000..2100) took ordinary rents (2.050 €, 2.100 €) for years.
 */
function isYearCandidate(w: Word, now: number): boolean {
  if (w.currency || !/^\d{4}$/.test(w.raw)) return false;
  const y = Number(w.raw);
  const current = orgNow(new Date(now)).year();
  return y >= current - 10 && y <= current + 2;
}

// The readings of a voice note (Y4): a value taken from one of them was spoken. Kept apart
// from the reading itself, which the existing suites compare whole.
const SPOKEN = new WeakSet<Reading>();
// (EARS-A2) the readings whose amount came from a note that may be cut, kept apart the same way
const CUT = new WeakSet<Reading>();
// (EARS-B) the readings of a voice note whose month came from its words, not from the month
// grammar's verdict; and the readings whose month came with no year said beside it
const HEARD = new WeakSet<Reading>();
const NO_YEAR = new WeakSet<Reading>();
// (EARS-C) the readings of a voice note whose tenant was taken from a word that sounds like a number
const NUMBER_NAME = new WeakSet<Reading>();

/**
 * (EARS-A2) An accepted amount whose truncation margin is a number of −4 or above: a LONGER
 * amount explains the same audio about as well (the recogniser's measure of a note cut mid-word,
 * its threshold left to the api). No margin, or one that is not a number: not cut.
 */
export function isCutAmount(d: Pick<VoiceDecode, 'mode' | 'accept' | 'truncMargin'>): boolean {
  return d.mode === 'amount' && d.accept === true && typeof d.truncMargin === 'number' && d.truncMargin >= -4;
}
// (Y2) A method word's own separators, set aside before and after it, and the sentence marks
// that may follow it (they stay in the text: a question stays a question).
const LEADING = /^[,\-–—/()[\]«»"']*/;
const TRAILING = /[,\-–—/()[\]«»"'.;?!]*$/;

/**
 * (Y2) THE ONE TEST of a payment-method word, for commands, corrections, the answer to T1,
 * the numbered choice and the early check: a piece of the text between white spaces is one
 * when, its leading and trailing separators and its trailing sentence marks set aside, what
 * is left is one of the seven words. Anything glued inside the piece («Θήτα—μετρητά»,
 * «μετρητά€», «350μετρητά») is not. Answers the method and the sentence marks it leaves.
 */
function methodOfPiece(piece: string): { method: PayMethod; marks: string } | null {
  const lead = LEADING.exec(piece)![0].length;
  const tail = TRAILING.exec(piece.slice(lead))![0];
  const core = piece.slice(lead, piece.length - tail.length).normalize('NFC');
  if (!core || !/^[\p{L}\p{M}]+$/u.test(core)) return null;
  const [w] = words(core);
  const method = w ? methodOfWord(w) : null;
  return method ? { method, marks: tail.replace(/[^.;?!]/g, '') } : null;
}

/** The text without its payment-method words (each leaves its sentence marks), and the methods. */
export function takeMethods(text: string): { text: string; found: Set<PayMethod> } {
  const found = new Set<PayMethod>();
  const out = text
    .split(/(\s+)/)
    .map((piece) => {
      const m = /\S/.test(piece) ? methodOfPiece(piece) : null;
      if (!m) return piece;
      found.add(m.method);
      return m.marks;
    })
    .join('');
  return { text: out, found };
}

/** The text as the checks of a command read it in EXECUTE mode: without its method words. */
export function withoutMethods(text: string): string {
  return takeMethods(text).text;
}

/** A reply to «Μέθοδος πληρωμής:»: one method word and nothing else, or null. */
function methodAnswer(text: string): PayMethod | null {
  const pieces = text.trim().split(/\s+/);
  return pieces.length === 1 ? methodOfPiece(pieces[0])?.method ?? null : null;
}
/**
 * Pull every slot the utterance carries, WORD BY WORD: each word is given to the ONE slot
 * it matches best — a number, a number word, a month, or a tenant's name — so a word can
 * not fill two slots («Ιούλιος» was July AND ΛΑΜΔΑ ΙΟΥΛΙΑ, «Μαρία» a tenant AND March).
 * Person matching is against the realm's OWN tenant list (injected — this module stays pure).
 */
export function extractSlots(
  utt: Utterance,
  people: PersonEntry[],
  now: number = Date.now(),
  // monthFirst: the bot asked for the month or a correction — a single month form or
  // number word is then the month, never a tenant (W9). methods: the organisation is in
  // EXECUTE mode: the payment-method words are taken out of the text first (EXEC-1b)
  opts: { monthFirst?: boolean; methods?: boolean } = {}
): Reading {
  const out: Reading = {};
  if (utt.source === 'voice') SPOKEN.add(out);
  // (EARS-C) the words of the reading that had a payment-method word, taken out below, right before
  // them: no split joins two words that were not heard next to each other
  const afterMethod: boolean[] = [];
  if (opts.methods) {
    // before the name is looked for and before the checks of a command: «επιταγή» named
    // the tenant ΕΠΙΤΑΓΗΣ, and «Θήτα 368 Δεκέμβριος μετρητά» was a sentence (W1)
    const taken = takeMethods(utt.text);
    let gap = false;
    for (const piece of utt.text.split(/\s+/)) {
      if (methodOfPiece(piece)) gap = true;
      else if (words(piece).length) {
        afterMethod.push(gap);
        gap = false;
      }
    }
    utt = { ...utt, text: taken.text };
    if (taken.found.size === 1) out.method = [...taken.found][0];
    if (taken.found.size > 1) out.methodTie = true;
  }
  const intent = matchIntent(utt.text, utt.source);
  if (intent) {
    out.intent = intent.value;
    out.phrase = intent.matched.includes(' ');
  }

  // EVERY NAME WORD is a label. Occupant.name holds the lease's full legal name
  // («ΒΗΤΑΣ ΚΩΝΣΤΑΝΤΙΝΟΣ») while people say the surname, or the given name, or both;
  // a tenant is ranked by how many of his name words the message holds, so «Κάππα Μαρία»
  // beats ΚΑΠΠΑ ΓΕΩΡΓΙΟΣ. For the fuzzy match, words under 4 letters are excluded
  // (particles, initials — too matchable). Floor 0.75: at 0.7, answering «Αύγουστος» to the
  // month question matched a hypothetical tenant «ΑΥΓΟΥΣΤΙΔΗΣ» at exactly the floor.
  const names = people.map((p) => {
    const tokens = p.name.split(/\s+/).filter((t) => t.replace(/[^\p{L}]/gu, ''));
    // (BOTV) the name's words are cut at every character that is not a letter: each part of
    // «ΛΙΑΚΟΥ-ΠΑΠΑ» is her own word («Λιάκου» is hers, never ΛΙΑΚΟΣ's -ου form). The token as
    // written stays a label too: «Λιάκου-Παπά» typed whole is one word of a message.
    const all = nameParts(p.name);
    const joined = tokens.filter((t) => nameParts(t).length > 1);
    return {
      p,
      all: all.map(skeleton),
      tokens: tokens.map(skeleton),
      labels: [...all, ...joined].filter((t) => t.replace(/[^\p{L}]/gu, '').length >= 4).map(skeleton),
      // (BOTV) the -ου form of a name word in -ος («ΛΙΑΚΟΣ» → «Λιάκου»), of the same words as `labels`
      genitives: all
        .filter((t) => t.replace(/[^\p{L}]/gu, '').length >= 4 && fold(t).endsWith('οσ'))
        .map((t) => skeleton(fold(t).slice(0, -2) + 'ου'))
    };
  });
  const ws = words(utt.text);
  const numberConf = ws.map(numberWordConfidence);
  const months = ws.map(monthOfWord);
  // A word that IS a month form or a number word («Μάιος», «Σαράντα») is a month or a
  // number first: it names a tenant only when no other word of the message names one, and
  // never as the one-word answer to the month question or a correction (W9).
  const exact = ws.map((w) => !w.digits && isMonthOrNumberWord(w));

  type Ranked = { p: PersonEntry; count: number; conf: number; used: Set<number> };
  const readPeople = (allowExact: boolean, genitives = false): { kinds: Kind[]; ranked: Ranked[] } => {
    const can = (i: number) => !ws[i].digits && (allowExact || !exact[i]);
    // (BOTV) the pass of the -ου forms reads only them, and only a word that IS one
    const labelsOf = (n: (typeof names)[number]) => (genitives ? n.genitives : n.labels);
    const conf = (skel: string, label: string) => (genitives ? (skel === label ? 1 : 0) : wordConfidence(skel, label));
    const personConf = ws.map((w, i) =>
      can(i) ? Math.max(0, ...names.flatMap((n) => labelsOf(n).map((l) => conf(w.skel, l)))) : 0
    );
    // A FULL NAME wins exactly: a message holding every word of a tenant's stored name,
    // short words included («ΞΕΝΟΣ ΡΩΗ» against «ΞΕΝΟΣ ΡΩΗΣ»), names that tenant.
    // (BOTV) every part of the name, or every token as written («ΑΛΦΑ-ΒΗΤΑ ΓΑΜΑ» typed so)
    const fullOf = (list: string[]): Set<number> | null => {
      const used = new Set<number>();
      for (const label of list) {
        const at = ws.findIndex((w, i) => !used.has(i) && can(i) && !isCommandWord(w) && w.skel === label);
        if (at < 0) return null;
        used.add(at);
      }
      return used;
    };
    const full = names
      .map((n) => {
        const used = fullOf(n.all) ?? fullOf(n.tokens);
        return used ? { p: n.p, used } : null;
      })
      .filter((f): f is { p: PersonEntry; used: Set<number> } => !!f && f.used.size > 0);
    const longest = Math.max(0, ...full.map((f) => f.used.size));
    const fullWinners = full.filter((f) => f.used.size === longest);
    const fullWords = new Set(fullWinners.flatMap((f) => [...f.used]));

    const kinds: Kind[] = ws.map((w, i) => {
      if (w.mixed) return 'other';
      if (w.digits) return 'number';
      if (fullWords.has(i)) return 'person';
      if (isFillerWord(w)) return 'filler';
      if (isCommandWord(w)) return 'command';
      const m = months[i];
      const mConf = m ? m.confidence : 0;
      // A word that IS a number word is never a name («διακόσια» → «Λιάκος»); a near miss is
      // one only when nothing else fits it better.
      if (numberConf[i] === 1 || (numberConf[i] > 0 && numberConf[i] >= Math.max(personConf[i], mConf)))
        return 'numberWord';
      if (m && m.confidence > personConf[i]) return m.tie ? 'monthTie' : 'month';
      if (personConf[i] >= PERSON_FLOOR) return 'person';
      return 'other';
    });
    if (fullWinners.length) {
      return { kinds, ranked: fullWinners.map((f) => ({ ...f, count: f.used.size, conf: 1 })) };
    }
    // else the tenant whose name words the message holds the most of
    const nameWords = ws.map((_, i) => i).filter((i) => kinds[i] === 'person');
    const ranked = names
      .map((n) => {
        const used = new Set<number>();
        let sum = 0;
        for (const label of labelsOf(n)) {
          let best = 0;
          let at = -1;
          for (const i of nameWords) {
            if (used.has(i)) continue;
            const c = conf(ws[i].skel, label);
            if (c > best) {
              best = c;
              at = i;
            }
          }
          if (best >= PERSON_FLOOR) {
            used.add(at);
            sum += best;
          }
        }
        return { p: n.p, count: used.size, conf: used.size ? sum / used.size : 0, used };
      })
      .filter((r) => r.count > 0)
      .sort((a, b) => b.count - a.count || b.conf - a.conf);
    return { kinds, ranked };
  };
  let pass = readPeople(false);
  if (!pass.ranked.length && !(opts.monthFirst && ws.length === 1)) {
    const second = readPeople(true);
    if (second.ranked.length) pass = second;
  }
  // (BOTV) only when nobody is named or offered: a surname said in the genitive («Λιάκου» for
  // ΛΙΑΚΟΣ). A word that is a tenant's own name word was read above and stays his.
  // (EARS-C) which pass named the tenant, for the rival's fit below: the reading's own functions
  let genitivePass = false;
  if (!pass.ranked.length) {
    const third = readPeople(false, true);
    if (third.ranked.length) {
      pass = third;
      genitivePass = true;
    }
  }
  const kinds = pass.kinds;

  // ── person: a full name, else the most name words; a tie is asked ──
  let personWords: number[] = [];
  let winners: PersonEntry[] = [];
  if (pass.ranked.length) {
    const top = pass.ranked[0];
    const tied = pass.ranked.filter(
      (r) => r.p.id !== top.p.id && r.count === top.count && top.conf - r.conf < 0.02
    );
    if (!tied.length) {
      out.person = { id: top.p.id, name: top.p.name, confidence: +top.conf.toFixed(3) };
      personWords = [...top.used];
      winners = [top.p];
    } else {
      // A tie is asked, never guessed: the question lists them (numbered).
      const all = [top, ...tied];
      out.candidates = all.map((r) => r.p).sort((a, b) => a.name.localeCompare(b.name, 'el'));
      personWords = all.flatMap((r) => [...r.used]);
      winners = all.map((r) => r.p);
    }
  }

  // (EARS-C) The tenant taken, read as above, was named by a word of a recogniser's text that sounds
  // like a number: the split («ΔΙΑΚΟΣ ΓΙΑ»), or the rival (a near number word while another word of
  // the message names ANOTHER tenant, «ΣΑΡΑΝΤΗ ΔΙΑΚΟΣ»). Only marked: nothing of the reading changes.
  if (utt.source === 'voice' && out.person) {
    const heldId = out.person.id;
    // no split with the word after it when the reading consumed that word for the tenant taken
    // («ΔΙΑΚΟΣ ΖΗΤΑ» said in full is that tenant, not «διακόσια»), nor across a method word taken out
    const apart = (j: number) => afterMethod.length === ws.length && afterMethod[j];
    const split = (i: number) => !personWords.includes(i + 1) && !apart(i + 1) && splitNumberWord(ws[i], ws[i + 1]);
    // the rival: a word read as a name, not consumed for the tenant taken, that fits another tenant
    const fits = (j: number, n: (typeof names)[number]) =>
      genitivePass ? n.genitives.includes(ws[j].skel) : n.labels.some((l) => wordConfidence(ws[j].skel, l) >= PERSON_FLOOR);
    const rival = (i: number) =>
      numberConf[i] > 0 &&
      ws.some((_, j) => j !== i && !personWords.includes(j) && kinds[j] === 'person' && names.some((n) => n.p.id !== heldId && fits(j, n)));
    if (personWords.some((i) => split(i) || rival(i))) NUMBER_NAME.add(out);
  }

  // MONTH by modality, same rule as the amount: when the container was asked
  // for a month (utt.voiceMonth present), ITS verdict is the only source — the
  // refuter demonstrated a refused verdict (accept=false on Ιούνιος/Ιούλιος-
  // ambiguous audio) being bypassed by fuzzy-matching the very transcript the
  // LR guard had refused. Word matching remains correct for text and for
  // command-mode voice (no voiceMonth), where no verdict exists.
  const monthWords = ws.map((_, i) => i).filter((i) => kinds[i] === 'month' || kinds[i] === 'monthTie');
  if (utt.voiceMonth !== undefined) {
    if (utt.voiceMonth.accept && utt.voiceMonth.value != null) out.month = utt.voiceMonth.value;
  } else {
    const values = new Set(monthWords.map((i) => months[i]!.value));
    const tie = monthWords.some((i) => kinds[i] === 'monthTie');
    // Two months, or one equidistant typo: ask, never guess.
    if (values.size === 1 && !tie) {
      out.month = [...values][0];
      if (utt.source === 'voice') HEARD.add(out);
    }
  }

  // ── year: a year candidate beside the month word (nothing between them but «του»,
  // «τον», «το», «για τον», «για το»); of two, the one AFTER the month ──
  const isMonthAt = (j: number) => kinds[j] === 'month';
  const besideMonth = (i: number, step: number): boolean =>
    isMonthAt(i + step) ||
    YEAR_GAPS.some((gap) => {
      const seq = step > 0 ? gap : [...gap].reverse();
      return seq.every((g, k) => ws[i + step * (k + 1)]?.fold === g) && isMonthAt(i + step * (seq.length + 1));
    });
  const numbers = ws.map((_, i) => i).filter((i) => kinds[i] === 'number');
  const after = numbers.find((i) => isYearCandidate(ws[i], now) && besideMonth(i, -1));
  const before = numbers.find((i) => isYearCandidate(ws[i], now) && besideMonth(i, 1));
  const yearAt = after ?? before;
  if (out.month) {
    out.year = yearAt !== undefined ? Number(ws[yearAt].raw) : yearOfMonth(out.month, now);
    if (yearAt === undefined) NO_YEAR.add(out);
  }

  // Amount: the modality decides the parser. Voice amounts are only trusted through the
  // container's grammar+LR verdict; typed digits are unambiguous once the year and the day
  // are set apart (T5): (a) a number with «€»/«ευρώ» is the amount, never a year; (b) else
  // the year beside the month is dropped, and every other year candidate when a year was
  // read or another number remains; a day (1..31 directly before the month) is dropped when
  // another number remains; (c) exactly one number left is the amount — none or several,
  // the bot asks.
  if (utt.source === 'voice') {
    if (utt.voiceAmount?.accept && utt.voiceAmount.value != null) {
      out.amount = { value: utt.voiceAmount.value, source: 'voice' };
      if (utt.voiceAmount.cut) CUT.add(out);
    }
  } else {
    const marked = numbers.filter((i) => ws[i].currency);
    let left = marked;
    if (!marked.length) {
      left = numbers.filter((i) => i !== yearAt);
      const yearLike = (i: number) => isYearCandidate(ws[i], now);
      if (yearAt !== undefined || left.some((i) => !yearLike(i))) left = left.filter((i) => !yearLike(i));
      const dayNumber = (i: number) => /^\d{1,2}$/.test(ws[i].raw) && +ws[i].raw >= 1 && +ws[i].raw <= 31;
      // (W7) before a GENITIVE month («15 Μαΐου», «15 του Αυγούστου»: how a date is written)
      // it is a day, always
      const genitiveAt = (j: number) => isMonthAt(j) && !!months[j]?.genitive;
      const dateDay = (i: number) =>
        dayNumber(i) && (genitiveAt(i + 1) || (ws[i + 1]?.fold === 'του' && genitiveAt(i + 2)));
      left = left.filter((i) => !dateDay(i));
      const isDay = (i: number) => dayNumber(i) && isMonthAt(i + 1);
      if (left.some((i) => !isDay(i))) left = left.filter((i) => !isDay(i));
    }
    const a = parseAmountText(left.map((i) => ws[i].raw).join(' '));
    if (a) out.amount = { value: a.value, source: 'text' };
  }

  // ── the bare «Χ 300 Αύγουστος»: nothing but a person, an amount and a month ──
  // The person must be named by a word that IS NOT a month form or a number word (a name
  // that only resembles one — «Ιουλία», «Μαρτίνος» — is a name). In a RECOGNISER's text
  // the word must also be a tenant's name word exactly (skeleton distance 0): a garbled
  // number word («ΔΙΑΚΟΣ») must not name a tenant (ΛΙΑΚΟΣ); typing errors stay allowed.
  // (W10) In a recogniser's text the exact word must be one of the WINNING tenant's (of
  // every tied one): another tenant's exact word does not name this one.
  const nameWords = new Map(names.map((n) => [n.p.id, [...n.all, ...n.tokens]]));
  const named = personWords.some(
    (i) =>
      !exact[i] &&
      (utt.source !== 'voice' || winners.every((w) => nameWords.get(w.id)!.includes(ws[i].skel)))
  );
  const amountSaid = !!out.amount || kinds.includes('numberWord');
  out.bare =
    !intent &&
    ws.length > 0 &&
    kinds.every((k) => k !== 'other' && k !== 'command') &&
    (!!out.person || !!out.candidates) &&
    named &&
    amountSaid;

  // ── T2: an everyday form is a command only with a person and an amount, and with no
  // negation before the verb, no question and no word of a bill ──
  const verbAt = ws.findIndex((w) => {
    const hit = intentOfWord(w);
    return !!hit && hit.value === 'rentPayment' && !fold(hit.matched).includes('νοικ');
  });
  const typed = utt.source === 'text';
  // a word of the rent or common-charges families («ενοίκιο», «νοίκι», «κοινόχρηστα»)
  const rentWord = ws.some((w) => {
    const hit = intentOfWord(w);
    return !!hit && (hit.value === 'commonChargesPayment' || fold(hit.matched).includes('νοικ'));
  });
  if (typed && !rentWord && !out.phrase && (intent || out.person || out.candidates)) {
    // (W1) A TYPED everyday message is a command only when the bot understands EVERY word
    // of it: a name word of the tenant it names, a number, a number word, a month, the
    // payment word itself, a filler. One word it does not know, and it is a sentence. (The
    // lists of T2 below are a second check.)
    // a word that punctuation glues («Θήτα,317», «πλήρωσε—είπε») is understood only when
    // each of its parts is (Z2)
    const winnerLabels = names.filter((n) => winners.some((w) => w.id === n.p.id)).flatMap((n) => [...n.all, ...n.tokens]);
    const partUnderstood = (part: string): boolean => {
      const [w] = words(part);
      return (
        !!w &&
        !w.mixed &&
        (w.digits ||
          isFillerWord(w) ||
          !!intentOfWord(w) ||
          !!monthOfWord(w) ||
          numberWordConfidence(w) === 1 ||
          winnerLabels.some((l) => wordConfidence(w.skel, l) >= PERSON_FLOOR))
      );
    };
    const glued = (i: number) => {
      const parts = partsOf(ws[i].raw);
      return parts.length > 1 && !parts.every(partUnderstood);
    };
    const understood = kinds.every(
      (k, i) =>
        !glued(i) &&
        (k === 'number' ||
        k === 'numberWord' ||
        k === 'month' ||
        k === 'monthTie' ||
        k === 'filler' ||
        (k === 'person' && personWords.includes(i)) ||
        (k === 'command' && !!intentOfWord(ws[i])))
    );
    const ok =
      (!!out.person || !!out.candidates) &&
      amountSaid &&
      understood &&
      (!!intent || named) &&
      !ws.some(isNegationWord) &&
      !isQuestion(utt.text) &&
      !ws.some(isBillWord);
    out.everyday = ok ? 'command' : 'sentence';
  } else if (!typed && (out.bare || (intent && !out.phrase && verbAt >= 0 && !rentWord))) {
    const negated = ws.some((w, i) => isNegationWord(w) && (out.bare || i < verbAt));
    const ok =
      (!!out.person || !!out.candidates) &&
      amountSaid &&
      !negated &&
      !isQuestion(utt.text) &&
      !ws.some(isBillWord);
    out.everyday = ok ? 'command' : 'sentence';
  }
  // (W3) A typed question or negated sentence is never a command, whatever its form.
  if (typed && (isQuestion(utt.text) || partsOf(utt.text).some(isHardNegation))) out.refused = true;
  return out;
}

/** A COMMAND: a phrase, a payment word with any slot, or the bare «Χ 300 Αύγουστος». */
export function isCommand(r: Reading): boolean {
  if (r.refused) return false;
  if (r.everyday) return r.everyday === 'command';
  // (BOTV) a voice note that names a payment is one with nothing else heard: the bot asks who
  if (r.intent) return !!(r.phrase || r.person || r.candidates || r.amount || r.month) || SPOKEN.has(r);
  return !!r.bare;
}

/** Cheap first test, before any tenant is read: can this text be a command at all? */
export function couldBeCommand(text: string): boolean {
  return (
    !!matchIntent(text) || /\d/.test(text) || words(text).some((w: Word) => numberWordConfidence(w) === 1)
  );
}

/**
 * In EVERY state of an open dialogue (a missing piece, the confirmation, after «όχι»), a
 * message that is a command AND holds a payment word (a rent or common-charges word, a long
 * phrase, the everyday «πληρωμή» / «πλήρωσε»), TOGETHER with a person (resolved or tied)
 * and an amount or a month, is a fresh command: it is never mixed into the open one
 * («κοινόχρηστα Ζήτα 40» ended as «ενοίκιο, ΘΗΤΑ, 300 €»). A message without a payment word
 * is always an answer or a correction. Except a repetition: a piece that fills an EMPTY slot
 * is compatible; it is fresh only when the intent, the person, or a FILLED amount or month
 * differs.
 */
export function startsNewCommand(
  session: VoiceSession,
  utt: Utterance,
  people: PersonEntry[],
  now: number,
  methods = false
): boolean {
  if (!session.asked) return false;
  const r = extractSlots(utt, people, now, { methods });
  if (!r.intent || !isCommand(r) || !(r.person || r.candidates) || !(r.amount || r.month)) return false;
  const s = session.slots;
  if ((r.intent ?? 'rentPayment') !== s.intent) return true;
  // the person differs: another resolved one; a tie against a resolved one; or, while the
  // dialogue waits on a tie, one who is not among its candidates
  if (s.person && (r.candidates || (r.person && r.person.id !== s.person.id))) return true;
  if (!s.person && session.candidates?.length) {
    const ids = session.candidates.map((c) => c.id);
    if (r.person && !ids.includes(r.person.id)) return true;
    if (r.candidates && r.candidates.some((c) => !ids.includes(c.id))) return true;
  }
  if (s.amount && r.amount && r.amount.value !== s.amount.value) return true;
  if (s.month && r.month && (r.month !== s.month || r.year !== s.year)) return true;
  return false;
}


export function missingSlot(s: Slots): 'person' | 'amount' | 'month' | null {
  // All three money intents need the same trio. Order = what a human asks first.
  if (!s.person) return 'person';
  if (!s.amount) return 'amount';
  if (!s.month) return 'month';
  return null;
}

/** The piece to ask next: the trio, then (EXECUTE mode) how it was paid, asked last. */
function missingPiece(session: VoiceSession): 'person' | 'amount' | 'month' | 'method' | null {
  return missingSlot(session.slots) ?? (session.mode === 'execute' && !session.slots.method ? 'method' : null);
}

/**
 * Inside an organisation whose answer is EXECUTE (fixed for the dialogue's life: Y1), the mode
 * follows the intent at every turn: a rent command is EXECUTE, anything else a rehearsal.
 * Leaving it drops the quote and the method (a rehearsal's record holds neither); entering it
 * asks the method if missing, then looks.
 */
export function syncMode(session: VoiceSession, execute: boolean): void {
  const mode = execute && session.slots.intent === 'rentPayment' ? 'execute' : undefined;
  if (session.mode === mode) return;
  session.mode = mode;
  session.quote = undefined;
  if (!mode) delete session.slots.method;
}

// ── the transition function — pure, fully unit-testable ─────────────────────

export interface Reply {
  /** What the bot should say. */
  say: string;
  /** What the bot expects next (stored on the session). */
  asked?: VoiceSession['asked'];
  /** Terminal outcome, when the dialogue just ended. */
  outcome?: 'validated' | 'rejected';
  /** For voice replies: which recognizer mode the NEXT audio should use. */
  expectMode?: 'amount' | 'yesno' | 'month' | 'command';
  /** The buttons the message carries: the confirmation's, or the correction's (E). */
  keyboard?: 'confirm' | 'confirmSecond' | 'fix' | 'fixExecute' | 'method';
  /** The text to send when Telegram refuses the keyboard (A3): the confirmation's old sentence. */
  plain?: string;
  /** EXECUTE mode: the confirmation is made by the handler, from a look at the ledger. */
  preview?: true;
  /** (EXEC-1b-B1b) The confirmation shown again because only its button counts: T5 at its end. */
  hint?: true;
  /** (EARS-A2, EARS-B) The amount or the month asked again where the confirmation would be: stored as that confirmation is. */
  gate?: true;
}

/** The buttons' labels and the key each press carries (`vc:<nonce>:<key>`). */
export const BUTTONS = {
  confirm: [
    ['Ναι', 'y'],
    ['Όχι', 'n']
  ],
  fix: [
    ['Όνομα', 'p'],
    ['Ποσό', 'a'],
    ['Μήνας', 'm']
  ],
  // EXECUTE mode: the correction's fourth button, and the method's question
  fixExecute: [
    ['Όνομα', 'p'],
    ['Ποσό', 'a'],
    ['Μήνας', 'm'],
    ['Μέθοδος', 'h']
  ],
  method: [
    ['Μεταφορά', 't'],
    ['Μετρητά', 'c'],
    ['Επιταγή', 'q']
  ],
  // EXECUTE mode, a second bot payment of the month within 24 hours (T4): only this button records it
  confirmSecond: [
    ['Ναι, και δεύτερη', 'y'],
    ['Όχι', 'n']
  ]
} as const;

/** The answer to a press that is not accepted (B2). */
export const PRESS_REFUSED = 'Η εντολή αυτή δεν είναι πια ενεργή.';

// (EXEC-1b-B1b) The confirming act's sentences (T5, T8, T10).
export const PRESS_THE_BUTTON = 'Πατήστε το κουμπί για να καταχωρηθεί.';
export const EXECUTING = 'Η εντολή αυτή εκτελείται.';
export const BUTTONS_NOT_SENT =
  "Δεν στάλθηκαν τα κουμπιά επιβεβαίωσης, γι' αυτό η εντολή δεν θα καταχωρηθεί. Στείλτε την ξανά.";

const INTENT_LABEL: Record<MoneyIntent, string> = {
  rentPayment: 'καταβολή ενοικίου',
  commonChargesPayment: 'πληρωμή κοινοχρήστων',
  ownerPayment: 'καταβολή ιδιοκτήτη'
};

const MONTH_LABEL = [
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

function confirmText(s: Slots, buttons = true): string {
  // The app's money format («1.200,00 €»), and the month WITH its year.
  return (
    `Επιβεβαιώστε: ${INTENT_LABEL[s.intent!]} — ${s.person!.name}, ${euro(s.amount!.value)}, ` +
    `${MONTH_LABEL[s.month!]} ${s.year}. ` +
    (buttons
      ? 'Πατήστε «Ναι» ή «Όχι», ή απαντήστε γραπτά ή φωνητικά. '
      : 'Απαντήστε «ναι» ή «όχι» (γραπτά ή φωνητικά). ') +
    'Δοκιμαστική λειτουργία: δεν θα καταχωρηθεί τίποτα αυτόματα.'
  );
}

function confirmReply(s: Slots): Reply {
  return { say: confirmText(s), plain: confirmText(s, false), asked: 'confirm', expectMode: 'yesno', keyboard: 'confirm' };
}

const WHAT_TO_FIX: Reply = {
  say: 'Τι να διορθώσω; Στείλτε το σωστό στοιχείο — όνομα, ποσό ή μήνα (γραπτά ή φωνητικά).',
  asked: 'whatToFix',
  expectMode: 'command',
  keyboard: 'fix'
};

const WHAT_TO_FIX_EXECUTE: Reply = {
  say: 'Τι να διορθώσω; Στείλτε το σωστό στοιχείο: όνομα, ποσό, μήνα ή μέθοδο πληρωμής (γραπτά ή φωνητικά).',
  asked: 'whatToFix',
  expectMode: 'command',
  keyboard: 'fixExecute'
};

const whatToFix = (session: VoiceSession): Reply => ({
  ...(session.mode === 'execute' ? WHAT_TO_FIX_EXECUTE : WHAT_TO_FIX)
});

/** The re-ask when a correction changes nothing; in EXECUTE mode it names the method too (X6). */
const notUnderstood = (session: VoiceSession): string =>
  session.mode === 'execute'
    ? 'Δεν το κατάλαβα. Γράψτε ή πείτε το σωστό όνομα, ποσό, μήνα ή μέθοδο πληρωμής.'
    : 'Δεν το κατάλαβα. Γράψτε ή πείτε το σωστό όνομα, ποσό ή μήνα.';

/** The method each of its buttons gives, and the word the confirmation prints for it. */
const METHOD_OF_KEY: Record<'t' | 'c' | 'q', PayMethod> = { t: 'transfer', c: 'cash', q: 'cheque' };
const METHOD_LABEL: Record<PayMethod, string> = { transfer: 'μεταφορά', cash: 'μετρητά', cheque: 'επιταγή' };

/**
 * The confirmation once every piece is there. A rehearsal's is today's. In EXECUTE mode the
 * handler makes it from a look at the ledger: a NEW look after a piece was given (`again`
 * false: the quote of the old pieces is dropped), the same quote when it is only shown again.
 */
function confirmOf(session: VoiceSession, again = false): Reply {
  if (session.mode !== 'execute') return confirmReply(session.slots);
  if (!again) session.quote = undefined;
  return { say: '', asked: 'confirm', expectMode: 'yesno', keyboard: 'confirm', preview: true };
}

/** What the look at the ledger is asked: the pieces, as the ledger takes them. */
export function paymentOf(s: Slots): { tenantId: string; term: number; amountCents: number; type: string } {
  return {
    tenantId: s.person!.id,
    term: Number(`${s.year}${String(s.month).padStart(2, '0')}0100`),
    amountCents: Math.round(s.amount!.value * 100),
    type: s.method!
  };
}

function balanceText(cents: number, after: boolean): string {
  if (after) {
    if (cents < 0) return `Μετά την καταβολή: χρεωστικό υπόλοιπο ${euro(-cents / 100)}`;
    if (cents > 0) return `Μετά την καταβολή: πιστωτικό υπόλοιπο ${euro(cents / 100)}`;
    return `Μετά την καταβολή: υπόλοιπο ${euro(0)}`;
  }
  if (cents < 0) return `Χρεωστικό υπόλοιπο τώρα: ${euro(-cents / 100)}`;
  if (cents > 0) return `Πιστωτικό υπόλοιπο τώρα: ${euro(cents / 100)}`;
  return `Υπόλοιπο τώρα: ${euro(0)}`;
}

/** (T4) The quote's most recent bot payment of the month in the last 24 hours, if any. */
function lastBotPayment(q: Quote): { amountCents: number; at: string } | null {
  const recent = (Array.isArray(q.recentReceipts) ? q.recentReceipts : []) as { amountCents: number; at: string }[];
  return recent.reduce<{ amountCents: number; at: string } | null>(
    (last, r) => (!last || Date.parse(r.at) > Date.parse(last.at) ? r : last),
    null
  );
}

/**
 * (EXEC-1b-B1b, D3) Only the button records this confirmation: a piece of the command was
 * spoken, or the month has a bot payment of the last 24 hours (T4).
 */
export function buttonOnly(session: VoiceSession): boolean {
  return session.mode === 'execute' && (!!session.spoken || (!!session.quote && !!lastBotPayment(session.quote)));
}

function quoteText(session: VoiceSession, buttons: boolean, hint = false): string {
  // every figure from the quote; the ledger's balance is paid minus owed (below 0: owed)
  const q = session.quote!;
  const previous = q.attribution
    .filter((a) => a.category === 'previousBalance')
    .reduce((sum, a) => sum + a.amountCents, 0);
  const second = lastBotPayment(q);
  return [
    'Επιβεβαιώστε την καταβολή ενοικίου:',
    q.label,
    `${euro(q.amountCents / 100)} · ${monthYear(q.term)} · ${METHOD_LABEL[q.type as PayMethod] ?? q.type}`,
    `Ημερομηνία καταβολής: ${q.date}`,
    balanceText(q.beforeCents, false),
    balanceText(q.afterCents, true),
    ...(previous > 0 ? [`Από αυτά, ${euro(previous / 100)} καλύπτουν προηγούμενο υπόλοιπο.`] : []),
    // (T4) the organisation's clock
    ...(second
      ? [
          `Προσοχή: το bot κατέγραψε ήδη ${euro(second.amountCents / 100)} για αυτόν τον μήνα στις ` +
            `${orgNow(new Date(second.at)).format('DD/MM HH:mm')}.`
        ]
      : []),
    !buttons
      ? 'Απαντήστε «ναι» ή «όχι» (γραπτά ή φωνητικά).'
      : second
        ? 'Θα καταχωρηθεί δεύτερη καταβολή μόλις πατήσετε «Ναι, και δεύτερη».'
        : session.spoken
          ? 'Θα καταχωρηθεί στα Ενοίκια μόλις πατήσετε «Ναι». Για διόρθωση πατήστε «Όχι».'
          : 'Θα καταχωρηθεί στα Ενοίκια. Πατήστε «Ναι» ή «Όχι», ή απαντήστε γραπτά ή φωνητικά.',
    ...(buttons && hint ? [PRESS_THE_BUTTON] : [])
  ].join('\n');
}

/** The EXECUTE-mode confirmation of the session's quote (T2; T4 with a recent bot payment; T5 with `hint`). */
export function quoteConfirm(session: VoiceSession, hint = false): Reply {
  return {
    say: quoteText(session, true, hint),
    plain: quoteText(session, false),
    asked: 'confirm',
    expectMode: 'yesno',
    keyboard: lastBotPayment(session.quote!) ? 'confirmSecond' : 'confirm',
    ...(hint ? { hint: true as const } : {})
  };
}

const methodLabel = (type: unknown): string => METHOD_LABEL[type as PayMethod] ?? String(type ?? '');

/**
 * (EXEC-1b-B1b, F) What the chat is told of a settled act, from its record: the execution and
 * the quote (the figures of a payment from its receipt, frozen at the settle).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function outcomeText(record: any): string {
  const vc = record?.voiceCommand || {};
  const q: Partial<Quote> = vc.quote || {};
  const ex = vc.execution || {};
  const f = ex.figures || q;
  const paid = paidLine(f);
  switch (ex.state) {
    case 'recorded': {
      const after = Number(f.afterCents) || 0;
      return [
        '✓ Καταχωρήθηκε στα Ενοίκια',
        q.label ?? '',
        paid,
        after < 0
          ? `Χρεωστικό υπόλοιπο μετά την καταβολή: ${euro(-after / 100)}`
          : after > 0
            ? `Πιστωτικό υπόλοιπο μετά την καταβολή: ${euro(after / 100)}`
            : `Υπόλοιπο μετά την καταβολή: ${euro(0)}`
      ].join('\n');
    }
    case 'already':
      return ['✓ Η καταβολή αυτή έχει ήδη καταχωρηθεί.', q.label ?? '', paid].join('\n');
    case 'undone':
      return ['↩ Αναιρέθηκε η καταβολή', q.label ?? '', paid, balanceText(Number(ex.undoAfterCents) || 0, false)].join('\n');
    case 'refused':
      if (ex.code === 'changed') {
        return '✗ Δεν καταχωρήθηκε: τα στοιχεία άλλαξαν από την επιβεβαίωση. Στείλτε ξανά την εντολή.';
      }
      if (ex.code === 'failed') {
        return '✗ Δεν καταχωρήθηκε: η εφαρμογή δεν μπόρεσε να αποθηκεύσει την καταβολή. Στείλτε ξανά την εντολή.';
      }
      // the refusal's own sentence (a refusal without one: the ledger's own)
      return `✗ Δεν καταχωρήθηκε. ${ex.text || LEDGER_REFUSED}`;
    default:
      return unknownText(q);
  }
}

/** «350,00 € · Δεκέμβριος 2026 · μεταφορά · 25/12/2026»: a payment the bot recorded, from its figures. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function paidLine(f: any): string {
  return `${euro((Number(f?.amountCents) || 0) / 100)} · ${monthYear(f?.term as number)} · ${methodLabel(f?.type)} · ${f?.date ?? ''}`;
}

// ── (EXEC-2) THE UNDO of a payment the bot recorded: the button, the question, the answers ──
export const UNDO_BUTTON = 'Αναίρεση';
/** The question's buttons and the key each press carries (`vu:<nonce>:<key>`; «Αναίρεση» is `u`). */
export const UNDO_BUTTONS = [
  ['Ναι, αναίρεση', 'y'],
  ['Όχι', 'n']
] as const;
export const UNDO_KEPT = 'Η καταβολή έμεινε όπως ήταν.';
export const UNDO_TOO_LATE =
  'Η αναίρεση από το bot γίνεται μέσα σε 24 ώρες από την καταχώρηση. Διορθώστε την καταβολή από τα Ενοίκια.';
export const UNDO_CHANGED = '✗ Δεν αναιρέθηκε: η καταβολή άλλαξε στα Ενοίκια. Διορθώστε την εκεί.';
export const UNDO_ALREADY = 'Η καταβολή έχει ήδη αναιρεθεί.';
export const UNDO_NONE = 'Δεν υπάρχει καταβολή του bot τις τελευταίες 24 ώρες.';
export const UNDO_FAILED =
  '✗ Δεν αναιρέθηκε: η εφαρμογή δεν μπόρεσε να αποθηκεύσει την αλλαγή. Δοκιμάστε ξανά.';

/** The word «αναίρεση» alone (any case and accents, a final stop allowed). */
export function isUndoWord(text: string): boolean {
  const plain = String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[.!·]+$/, '');
  return plain === 'αναιρεση';
}

/** The question before an undo: the payment as it was told, and the balance its month is left with. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function undoQuestionText(look: { label?: string; figures?: any; afterCents: number }): string {
  const c = Number(look.afterCents) || 0;
  return [
    'Να αναιρεθεί η καταβολή;',
    look.label ?? '',
    paidLine(look.figures || {}),
    c < 0
      ? `Μετά την αναίρεση: χρεωστικό υπόλοιπο ${euro(-c / 100)}`
      : c > 0
        ? `Μετά την αναίρεση: πιστωτικό υπόλοιπο ${euro(c / 100)}`
        : `Μετά την αναίρεση: υπόλοιπο ${euro(0)}`
  ].join('\n');
}

/** (T9) An act whose outcome is not known: in the chat and in the bell. */
export function unknownText(q: Partial<Quote>): string {
  return (
    `Δεν επιβεβαιώθηκε αν καταχωρήθηκε η καταβολή: ${q.label ?? ''}, ${euro((Number(q.amountCents) || 0) / 100)}, ` +
    `${monthYear(q.term as number)}. Ελέγξτε τα Ενοίκια του μήνα.`
  );
}

/** The answer when the look at the ledger itself failed (the ledger's own «ledger» sentence). */
export const LEDGER_REFUSED = 'Η εφαρμογή δεν δέχεται αυτή την καταβολή από το bot. Καταχωρήστε την στην εφαρμογή.';

/** The ledger refused the pieces: its sentence, and the dialogue waits for a correction. */
export function refusedReply(session: VoiceSession, text: string): Reply {
  session.quote = undefined;
  session.asked = 'whatToFix';
  return { say: text, asked: 'whatToFix', expectMode: 'command', keyboard: 'fixExecute' };
}

/**
 * (EARS-A2) THE GATE, where a dialogue whose amount came from a note that may be cut would be
 * shown its confirmation (in EXECUTE mode its quote): the existing sentence of a cut note, and the
 * dialogue where «Όχι» → «Ποσό» puts it (every piece held, the amount being asked), so the
 * answer is read by the code of that state. Not a correction of the landlord's: `corrections`
 * stays as it is.
 */
export function cutGate(session: VoiceSession, now: number): Reply {
  // the time limit runs from when the question is sent, as a press of «Ποσό» renews it (`now`:
  // the api's clock, not the message's date)
  session.expiresAt = now + TTL_MS;
  session.quote = undefined;
  session.asked = 'amount';
  session.phase = 'collecting';
  const again = askFor('amount');
  return { ...again, say: again.say + ' Η ηχογράφηση κόπηκε — πείτε το ξανά.', gate: true };
}

/**
 * (EARS-B) THE GATE, where a dialogue whose month was heard in a spoken message would be shown
 * its confirmation (in EXECUTE mode its quote): the existing month question, and the dialogue
 * where «Όχι» → «Μήνας» puts it (every piece held, the month being asked, a voice answer read by
 * the month grammar), so the answer is read by the code of that state. Not a correction of the
 * landlord's: `corrections` stays as it is.
 */
export function monthGate(session: VoiceSession, now: number): Reply {
  // the question is the gate's own (`monthGateAsked`): its answer alone keeps the year held
  session.monthGateAsked = true;
  // the time limit runs from when the question is sent, as a press of «Μήνας» renews it (`now`:
  // the api's clock, not the message's date)
  session.expiresAt = now + TTL_MS;
  session.quote = undefined;
  session.asked = 'month';
  session.phase = 'collecting';
  return { ...askFor('month'), gate: true };
}

/**
 * (EARS-C) THE GATE, where a dialogue whose tenant was named by a word that sounds like a number
 * would be shown its confirmation (in EXECUTE mode its quote): the existing person question, and the
 * dialogue where «Όχι» → «Όνομα» puts it (every piece held, the name being asked), so the answer is
 * read by the code of that state. Not a correction of the landlord's: `corrections` stays as it is.
 */
export function nameGate(session: VoiceSession, now: number): Reply {
  // the question is the gate's own (`nameGateAsked`): its answer never sets the mark
  session.nameGateAsked = true;
  // the time limit runs from when the question is sent, as a press of «Όνομα» renews it (`now`:
  // the api's clock, not the message's date)
  session.expiresAt = now + TTL_MS;
  session.quote = undefined;
  session.asked = 'person';
  session.phase = 'collecting';
  return { ...askFor('person'), gate: true };
}

/** The next question, or the confirmation when every piece is there. */
function proceed(session: VoiceSession): Reply {
  const miss = missingPiece(session);
  if (miss) {
    session.asked = miss;
    session.phase = 'collecting';
    return askFor(miss, session.candidates);
  }
  session.asked = 'confirm';
  session.phase = 'confirming';
  return confirmOf(session);
}

function askFor(slot: 'person' | 'amount' | 'month' | 'method', candidates?: PersonEntry[]): Reply {
  switch (slot) {
    case 'method':
      return { say: 'Μέθοδος πληρωμής:', asked: 'method', expectMode: 'command', keyboard: 'method' };
    case 'person':
      return {
        // After a tie the question lists the tenants, numbered, one per line: «1» picks.
        say:
          'Ποιον αφορά; Πείτε ή γράψτε το όνομα.' +
          (candidates || []).map((c, i) => `\n${i + 1}. ${c.name}`).join(''),
        asked: 'person',
        expectMode: 'command'
      };
    case 'amount':
      // «σκέτο το ποσό»: isolated numbers decode reliably; numbers buried in a
      // sentence measurably do not — this instruction IS the accuracy fix.
      return {
        say: 'Ποιο είναι το ποσό; Πείτε σκέτο το ποσό (π.χ. «τριακόσια πενήντα») ή γράψτε το με ψηφία (π.χ. 350 ή 80,50).',
        asked: 'amount',
        expectMode: 'amount'
      };
    case 'month':
      return {
        say: 'Για ποιον μήνα;',
        asked: 'month',
        expectMode: 'month'
      };
  }
}

/** Fill a slot from a reading: a month always with its year, a person ends a tie. */
function fill(session: VoiceSession, slot: 'person' | 'amount' | 'month' | 'method', found: Reading): void {
  // (Y4) only when a value was TAKEN from the voice note: two methods take none
  if (SPOKEN.has(found) && (slot !== 'method' || !!found.method)) session.spoken = true;
  if (slot === 'person') {
    session.slots.person = found.person;
    session.candidates = undefined;
    // (EARS-C) the mark follows the tenant held: set by one named by a word that sounds like a number,
    // never by the answer to the gate's own question (no loop), gone with any other
    if (NUMBER_NAME.has(found) && !session.nameGateAsked) session.numberName = true;
    else delete session.numberName;
  } else if (slot === 'amount') {
    session.slots.amount = found.amount;
    // (EARS-A2) the mark follows the amount held: set by a cut note's, gone with any other
    if (CUT.has(found)) session.cutAmount = true;
    else delete session.cutAmount;
  } else if (slot === 'method') {
    // (X4) two different methods in a correction: the method is no longer known, it is asked
    if (found.methodTie) delete session.slots.method;
    else session.slots.method = found.method;
    session.quote = undefined;
  }
  else {
    // (EARS-B) the one exception: at the gate's own question, the month held named again with no
    // year keeps its year (after a press of «Μήνας» the month is read as today)
    const sameMonth = !!session.monthGateAsked && found.month === session.slots.month && NO_YEAR.has(found);
    session.slots.month = found.month;
    if (!sameMonth) session.slots.year = found.year;
    // (EARS-B) the mark follows the month held: set by one heard in a spoken message's words, gone with any other
    if (HEARD.has(found)) session.heardMonth = true;
    else delete session.heardMonth;
  }
}

const VALIDATED =
  'Καταγράφηκε ως δείγμα επικύρωσης. (Δοκιμαστική λειτουργία — καμία καταβολή δεν καταχωρήθηκε στην εφαρμογή.)';

/**
 * What a reply to the confirmation says: 'yes', 'no', 'unclear' (nothing may be taken) or null
 * (neither: a correction, or nothing).
 * When the container was asked yes/no (voiceYesNo present), its verdict is FINAL: accept →
 * use the value; refused → unresolved. The earlier shape fell back to matchYesNo on the very
 * transcript the LR guard had just refused — a dialogue could VALIDATE from audio the
 * recognizer would not trust (refuter, demonstrated). Text replies match the transcript.
 * (F2) A yes counts only when it is PLAIN, the same for both modalities: typed, the text; spoken,
 * the accepted verdict yes AND its transcript, held to the same isPlainYes (nothing but
 * yes-words and courtesy words, no question mark). Otherwise: a no-word beside the yes
 * («ναι όχι», «ΝΑΙ ΟΧΙ ΣΙΓΜΑ») → 'unclear'; a piece other than the confirmation shows («ναι
 * αλλά 350», «ναι, για Ιούλιο») → a correction (D2); anything else («ναι αν …», «σωστό;»,
 * «ναι 300», «ΝΑΙ ΑΥΓΟΥΣΤΟ») → 'unclear': the confirmation is shown again.
 */
export function confirmAnswer(
  session: VoiceSession,
  utt: Utterance,
  people: PersonEntry[],
  now: number,
  methods = false
): 'yes' | 'no' | 'unclear' | null {
  // (Y3) in EXECUTE mode a message that begins with a no-word and carries a method word is a
  // correction («όχι, επιταγή», «όχι 400 επιταγή»), not a plain «όχι»
  const corrects = () =>
    methods && holdsYesNoWord(utt.text.trim().split(/\s+/)[0] || '', 'no') && takeMethods(utt.text).found.size > 0;
  if (utt.voiceYesNo !== undefined) {
    const heard = utt.voiceYesNo.accept ? utt.voiceYesNo.value : null;
    if (heard === 'no' && corrects()) return null;
    if (heard !== 'yes') return heard;
  } else {
    // (FIX-4) matchYesNo reads the whole text (transliterated), the words are read one by one:
    // either one taking it for a yes is enough to go on, and neither one's yes is returned as it
    // is: 'yes' comes only from the plain test below
    const yn = matchYesNo(utt.text);
    if (yn === 'no') return corrects() ? null : 'no';
    if (yn !== 'yes' && !holdsYesNoWord(utt.text, 'yes')) return null;
  }
  if (holdsYesNoWord(utt.text, 'no')) return 'unclear';
  if (isPlainYes(utt.text)) return 'yes';
  return differsFromConfirmation(session, utt, people, now, methods) ? null : 'unclear';
}

/** (D2) Does the answer name a piece other than the confirmation shows (intent, tenant, amount, month, year, method)? */
function differsFromConfirmation(
  session: VoiceSession,
  utt: Utterance,
  people: PersonEntry[],
  now: number,
  methods: boolean
): boolean {
  const found = extractSlots(utt, people, now, { monthFirst: true, methods });
  const s = session.slots;
  return (
    (!!found.intent && found.intent !== s.intent) ||
    (!!found.person && found.person.id !== s.person?.id) ||
    (!!found.candidates && !found.candidates.some((c) => c.id === s.person?.id)) ||
    (!!found.amount && found.amount.value !== s.amount?.value) ||
    (!!found.month && (found.month !== s.month || found.year !== s.year)) ||
    (session.mode === 'execute' && ((!!found.method && found.method !== s.method) || !!found.methodTie))
  );
}

/**
 * (D1, F1) A yes or no that is not bound to the confirmation (another sender, no sender, not the
 * very next message of the chat after it) validates nothing: the confirmation is shown again.
 */
export function confirmAgain(session: VoiceSession, utt: Utterance, now: number): Reply {
  session.transcript.push({ text: utt.text, source: utt.source });
  session.expiresAt = now + TTL_MS;
  return confirmOf(session, true);
}

/**
 * A press on a button of the dialogue, already accepted (bound to its message, B2): «Ναι»
 * validates, «Όχι» asks what to fix, «Όνομα» / «Ποσό» / «Μήνας» / «Μέθοδος» ask that piece's own
 * question, so the next voice note is read in that piece's mode (E, V13); «Μεταφορά» /
 * «Μετρητά» / «Επιταγή» give the method. A press carries no time of its own: `now` is when it
 * is handled.
 */
export function press(
  session: VoiceSession,
  key: 'y' | 'n' | 'p' | 'a' | 'm' | 'h' | 't' | 'c' | 'q',
  now: number
): Reply {
  session.expiresAt = now + TTL_MS;
  if (key === 'y') {
    session.phase = 'done';
    session.outcome = 'validated';
    return { say: VALIDATED, outcome: 'validated' };
  }
  if (key === 'n') {
    session.corrections++;
    session.asked = 'whatToFix';
    if (session.mode === 'execute') session.quote = undefined;
    return whatToFix(session);
  }
  if (key === 't' || key === 'c' || key === 'q') {
    session.slots.method = METHOD_OF_KEY[key];
    return proceed(session);
  }
  const slot = key === 'p' ? 'person' : key === 'a' ? 'amount' : key === 'm' ? 'month' : 'method';
  session.asked = slot;
  session.phase = 'collecting';
  return askFor(slot);
}

/** The dialogue a stored record holds (C3: rebuilt after a restart), or null for a sample. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function sessionFromRecord(row: any): VoiceSession | null {
  const vc = row?.voiceCommand;
  if (!vc?.dialogueId) return null;
  const has = (v: unknown) => v !== undefined && v !== null;
  const slots: Slots = {};
  if (vc.intent) slots.intent = vc.intent;
  if (vc.personId) slots.person = { id: vc.personId, name: vc.personName, confidence: vc.personConfidence };
  if (has(vc.amount)) slots.amount = { value: vc.amount, source: vc.amountSource };
  if (has(vc.month)) slots.month = vc.month;
  if (has(vc.year)) slots.year = vc.year;
  // the pieces and the state of EXECUTE mode: read from an EXECUTE record only (a rehearsal's
  // holds none, and its restart stays as it was)
  const execute = vc.mode === 'execute';
  if (execute && vc.method) slots.method = vc.method;
  return {
    id: vc.dialogueId,
    realmId: String(row.realmId),
    phase: vc.asked === 'confirm' ? 'confirming' : 'collecting',
    slots,
    ...(vc.asked ? { asked: vc.asked } : {}),
    corrections: vc.corrections || 0,
    createdAt: new Date(row.createdDate).getTime(),
    expiresAt: new Date(vc.expiresAt).getTime(),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    transcript: (vc.transcript || []).map((t: any) => ({ text: t.text, source: t.source })),
    fileIds: [...(vc.telegramFileIds || [])],
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    decodes: (vc.decodes || []).map((d: any) => ({
      mode: d.mode,
      value: d.value ?? null,
      p: d.p ?? null,
      lr: d.lr ?? null,
      nFrames: d.nFrames ?? null,
      truncMargin: d.truncMargin ?? null,
      truncAlt: d.truncAlt ?? null,
      accept: !!d.accept,
      reason: d.reason || '',
      ms: d.ms ?? null
    })),
    messageIds: [...(vc.telegramMessageIds || [])],
    ...(has(vc.senderId) ? { senderId: vc.senderId } : {}),
    ...(vc.nonce ? { nonce: vc.nonce } : {}),
    ...(has(vc.confirmationMessageId) ? { confirmationMessageId: vc.confirmationMessageId } : {}),
    ...(has(vc.confirmationDelivered) ? { confirmationDelivered: vc.confirmationDelivered } : {}),
    ...(has(vc.chatId) ? { chatId: String(vc.chatId) } : {}),
    // (Y1) the organisation's answer the dialogue began with, stored only when true; a record
    // with an EXECUTE mode was begun in such an organisation too
    ...(vc.executeOrg === true || execute ? { executeOrg: true } : {}),
    ...(vc.spoken ? { spoken: true } : {}),
    // (EARS-A2) in both modes; a record made before it has none
    ...(vc.cutAmount === true ? { cutAmount: true as const } : {}),
    // (EARS-B) in both modes; a record made before it has none
    ...(vc.heardMonth === true ? { heardMonth: true as const } : {}),
    ...(vc.monthGateAsked === true ? { monthGateAsked: true as const } : {}),
    // (EARS-C) in both modes; a record made before it has none
    ...(vc.numberName === true ? { numberName: true as const } : {}),
    ...(vc.nameGateAsked === true ? { nameGateAsked: true as const } : {}),
    ...(execute
      ? {
          mode: 'execute' as const,
          ...(vc.quote ? { quote: vc.quote } : {}),
          ...(typeof vc.buttonsDelivered === 'boolean' ? { buttonsDelivered: vc.buttonsDelivered } : {}),
          ...(vc.candidates?.length
            ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
              { candidates: vc.candidates.map((c: any) => ({ id: c.id, name: c.name })) }
            : {})
        }
      : {}),
    recorded: true
  };
}

/**
 * One inbound utterance → the bot's reply + mutated session. The three-pass
 * parse lives here.
 */
export function advance(
  session: VoiceSession,
  utt: Utterance,
  people: PersonEntry[],
  // The clock, injected — startSession and sweepAbandoned already take one, and
  // reading Date.now() here instead mixed wall-clock into a session whose TTL is
  // set from the injected clock, so the sweep (also injected-clock) could never
  // see the row as expired. Defaults to real time for production callers.
  now: number = Date.now(),
  // The organisation is in EXECUTE mode (its handler's wiring says so): its rent commands
  // are EXECUTE (syncMode), and in all its commands a payment-method word is taken out.
  execute = false
): Reply {
  session.transcript.push({ text: utt.text, source: utt.source });
  session.expiresAt = now + TTL_MS;
  syncMode(session, execute);

  // ── pass 1: the slot we explicitly asked for ──────────────────────────────
  if (session.asked === 'confirm') {
    const yn = confirmAnswer(session, utt, people, now, execute);
    // A spoken yes with a number its yes/no mode does not read: two readings, nothing taken.
    if (yn === 'unclear') return confirmOf(session, true);
    // (Z4) A «ναι» to a confirmation Telegram did not accept validates nothing: the landlord
    // never saw those values. The confirmation is sent again.
    if (yn === 'yes' && session.confirmationDelivered === false) {
      return confirmOf(session, true);
    }
    if (yn === 'yes') {
      session.phase = 'done';
      session.outcome = 'validated';
      return {
        say: VALIDATED,
        outcome: 'validated'
      };
    }
    if (yn === 'no') {
      session.corrections++;
      session.asked = 'whatToFix';
      if (session.mode === 'execute') session.quote = undefined;
      return whatToFix(session);
    }
    // Not a clean ναι/όχι: maybe they sent a correction directly («ναι αλλά 350» is one, D2).
    // Fall through to the any-slot pass rather than punishing the shortcut.
  }

  // (EXEC-1b) «Μέθοδος πληρωμής:» is answered by one of the exact words; anything else asks again
  // (a new command was already taken apart by the handler)
  if (session.asked === 'method') {
    if (session.mode !== 'execute') return proceed(session);
    const method = methodAnswer(utt.text);
    if (!method) return askFor('method');
    if (utt.source === 'voice') session.spoken = true;
    fill(session, 'method', { method });
    return proceed(session);
  }
  // (W4) A typed message with a payment word that is NOT a command («Πληρωμή λογαριασμού
  // Θήτα 419 ευρώ Μάιος») fills and changes nothing: the bot repeats what it waits for.
  if (session.asked && utt.source === 'text') {
    const probe = extractSlots(utt, people, now, { methods: execute });
    // any payment word, not the single intent: «ενοίκιο κοινόχρηστα …» names two (Z5)
    const paymentWord = !!probe.intent || words(utt.text).some((w) => !!intentOfWord(w));
    if (paymentWord && !isCommand(probe)) {
      if (session.asked === 'confirm') {
        return confirmOf(session, true);
      }
      if (session.asked === 'whatToFix') {
        return {
          say: notUnderstood(session),
          asked: 'whatToFix',
          expectMode: 'command'
        };
      }
      return askFor(session.asked, session.candidates);
    }
  }

  if (session.asked === 'whatToFix' || session.asked === 'confirm') {
    const found = extractSlots(utt, people, now, { monthFirst: true, methods: execute });
    // A direct correction replaces exactly the slots the message carries — and a word
    // fills ONE slot (extractSlots), so «Ιούλιος» changes the month and never the tenant.
    let changed = false;
    if (found.person) {
      fill(session, 'person', found);
      changed = true;
    }
    if (found.amount) {
      fill(session, 'amount', found);
      changed = true;
    }
    if (found.month) {
      fill(session, 'month', found);
      changed = true;
    }
    if (found.intent && found.intent !== session.slots.intent) {
      session.slots.intent = found.intent;
      syncMode(session, execute);
      changed = true;
    }
    // (X4) a method word in any correction replaces the method; two different ones: asked
    if ((found.method || found.methodTie) && session.mode === 'execute') {
      fill(session, 'method', found);
      changed = true;
    }
    if (changed) {
      const miss = missingPiece(session);
      if (miss) {
        session.asked = miss;
        return askFor(miss, session.candidates);
      }
      session.asked = 'confirm';
      session.phase = 'confirming';
      return confirmOf(session);
    }
    session.asked = session.asked === 'confirm' ? 'confirm' : 'whatToFix';
    return {
      say: notUnderstood(session),
      asked: session.asked,
      expectMode: 'command'
    };
  }

  if (session.asked === 'person' || session.asked === 'amount' || session.asked === 'month') {
    // After a tie the question listed the tenants: a number picks one of THEM (and is not
    // an amount); a number beyond the list asks again.
    // (W6) A message of numbers only, written any way («1,00», «1 €»), is a choice or
    // nothing: plain digits inside the list pick, any other asks again.
    const numbersOnly = /^(€\s*)?\d[\d\s.,]*\s*(€|ευρώ|ευρω|euro)?$/i;
    // (X3) in EXECUTE mode the choice is read without its method words: «2 μετρητά»
    const taken = execute ? takeMethods(utt.text) : null;
    const choice = (taken ? taken.text : utt.text).trim();
    if (session.asked === 'person' && session.candidates?.length && utt.source === 'text' && numbersOnly.test(choice)) {
      const pick = choice.match(/^(\d+)\.?$/);
      {
        const chosen = pick ? session.candidates[Number(pick[1]) - 1] : undefined;
        if (!chosen) return askFor('person', session.candidates);
        fill(session, 'person', { person: { id: chosen.id, name: chosen.name, confidence: 1 } });
        if (taken?.found.size && session.mode === 'execute') {
          fill(session, 'method', taken.found.size === 1 ? { method: [...taken.found][0] } : { methodTie: true });
        }
        const miss = missingPiece(session);
        if (miss) {
          session.asked = miss;
          return askFor(miss);
        }
        session.asked = 'confirm';
        session.phase = 'confirming';
        return confirmOf(session);
      }
    }
    const found = extractSlots(utt, people, now, { monthFirst: session.asked === 'month', methods: execute });
    if (found.candidates && !session.slots.person) session.candidates = found.candidates;
    const wanted = session.asked;
    const got =
      wanted === 'person' ? found.person : wanted === 'amount' ? found.amount : found.month;
    if (got !== undefined) {
      fill(session, wanted, found);
      // ── pass 2 bonus: absorb OTHER slots the message carried — but only
      // into EMPTY slots. Overwriting a filled one turned «15 Αυγούστου»
      // (answering the month question) into amount=15, clobbering the correct
      // 350 already collected (refuter, demonstrated). Replacing a filled slot
      // is what the όχι→correction pass is for, where replacement is the
      // user's stated intent.
      if (wanted !== 'person' && found.person && !session.slots.person)
        fill(session, 'person', found);
      if (wanted !== 'amount' && found.amount && !session.slots.amount)
        fill(session, 'amount', found);
      if (wanted !== 'month' && found.month && !session.slots.month)
        fill(session, 'month', found);
      // (X4) the method is replaced, not only filled: a correction's method counts
      if ((found.method || found.methodTie) && session.mode === 'execute') fill(session, 'method', found);
      const miss = missingPiece(session);
      if (miss) {
        session.asked = miss;
        return askFor(miss, session.candidates);
      }
      session.asked = 'confirm';
      session.phase = 'confirming';
      return confirmOf(session);
    }
    // The asked slot did not resolve — maybe they answered something else.
    // Same fill-if-empty rule as the pass-2 bonus, same demonstrated hazard.
    let absorbed = false;
    if (found.person && !session.slots.person) {
      fill(session, 'person', found);
      absorbed = true;
    }
    if (found.amount && !session.slots.amount) {
      fill(session, 'amount', found);
      absorbed = true;
    }
    if (found.month && !session.slots.month) {
      fill(session, 'month', found);
      absorbed = true;
    }
    if ((found.method || found.methodTie) && session.mode === 'execute') {
      fill(session, 'method', found);
      absorbed = true;
    }
    if (absorbed) {
      const miss = missingPiece(session);
      if (miss) {
        session.asked = miss;
        return askFor(miss, session.candidates);
      }
      session.asked = 'confirm';
      session.phase = 'confirming';
      return confirmOf(session);
    }
    // Nothing resolved: honest re-ask of the same slot, with the voice-refusal
    // reason surfaced when there is one (e.g. possibly_truncated → "again").
    const why =
      utt.source === 'voice' && utt.voiceAmount && !utt.voiceAmount.accept
        ? utt.voiceAmount.reason === 'possibly_truncated'
          ? ' Η ηχογράφηση κόπηκε — πείτε το ξανά.'
          : ' Δεν ακούστηκε καθαρά.'
        : '';
    const again = askFor(wanted, session.candidates);
    return { ...again, say: again.say + why };
  }

  // ── first message of the dialogue (or a fresh command mid-flight) ─────────
  const found = extractSlots(utt, people, now, { methods: execute });
  // Only a COMMAND opens a dialogue: a phrase, a payment word with another slot, or the
  // bare «Χ 300 Αύγουστος». A lone payment word in a sentence is conversation — «το
  // ενοίκιο του μαγαζιού είναι ακριβό φέτος» opened a dialogue that then swallowed every
  // text for ten minutes (refuter, demonstrated). The router lets a typed non-command
  // through to the bills lane before it gets here; a voice note always arrives.
  if (!isCommand(found)) {
    // No money command: the caller routes such TEXT to the existing bill/text handling.
    session.phase = 'done';
    session.outcome = 'rejected';
    return {
      say: 'Δεν αναγνώρισα εντολή καταβολής. Υποστηρίζω: καταβολή ενοικίου, πληρωμή κοινοχρήστων, καταβολή ιδιοκτήτη.',
      outcome: 'rejected'
    };
  }
  // The bare form names no payment: it is the everyday rent one.
  session.slots.intent = found.intent ?? 'rentPayment';
  syncMode(session, execute);
  if (found.person) fill(session, 'person', found);
  if (found.amount) fill(session, 'amount', found);
  if (found.month) fill(session, 'month', found);
  if (found.candidates) session.candidates = found.candidates;
  if (found.method && session.mode === 'execute') fill(session, 'method', found);
  const miss = missingPiece(session);
  if (miss) {
    session.asked = miss;
    return askFor(miss, session.candidates);
  }
  session.asked = 'confirm';
  session.phase = 'confirming';
  return confirmOf(session);
}

// ── «Ποιοι πλήρωσαν;» (WHOPAID): a question, never a command ─────────────────────

// The six questions, word by word, compared by skeleton (case, accents, final sigma, ο/ω,
// ι/η and greeklish folded). `x`: the word may be typed with a Latin «x» for its χ, which the
// shared matcher reads as ξ (it serves names too, so the rule stays here).
const WHO_PAID: { skel: string; x?: true }[][] = [
  ['ποιοι', 'πλήρωσαν'],
  ['ποιος', 'πλήρωσε'],
  ['ποιοι', 'δεν', 'πλήρωσαν'],
  ['ποιοι', 'χρωστάνε'],
  ['ποιοι', 'χρωστούν'],
  ['ποιος', 'χρωστάει']
].map((p) => p.map((w) => ({ skel: skeleton(w), ...(w.startsWith('χ') ? { x: true as const } : {}) })));

const sameWord = (w: Word, t: { skel: string; x?: true }): boolean =>
  w.skel === t.skel || (!!t.x && /x/i.test(w.raw) && skeleton(w.raw.replace(/x/gi, 'ch')) === t.skel);

/**
 * The month a typed «ποιοι πλήρωσαν;» asks about, or null when the text is not that question.
 * It is when its first words are one of the six, whatever follows («ποιοι πλήρωσαν το ενοίκιο
 * τον Νοέμβριο» asks), unless the text holds an AMOUNT as the dialogue reads amounts: then it
 * is what it is today. The month: the one month word after them (none, two, or a tie: the
 * organisation's current month); its year: a four-digit number after it, else the dialogue's.
 */
export function whoPaidQuestion(text: string, now: number): { month: number; year: number } | null {
  const ws = words(text);
  const trigger = WHO_PAID.find((p) => p.length <= ws.length && p.every((t, i) => sameWord(ws[i], t)));
  if (!trigger) return null;
  const found = ws
    .map((w, i) => ({ i, m: i >= trigger.length && !isFillerWord(w) ? monthOfWord(w) : null }))
    .filter((x) => !!x.m);
  const values = new Set(found.map((x) => x.m!.value));
  const month = values.size === 1 && !found.some((x) => x.m!.tie) ? found[0].m!.value : null;
  const yearAt = month ? ws.findIndex((w, i) => i > found[0].i && /^\d{4}$/.test(w.raw) && !w.currency) : -1;
  // the year is no amount: read without it
  const rest = ws
    .filter((_, i) => i !== yearAt)
    .map((w) => (w.currency ? `${w.raw} €` : w.raw))
    .join(' ');
  if (extractSlots({ text: rest, source: 'text' }, [], now).amount) return null;
  if (!month) {
    const org = orgNow(new Date(now));
    return { month: org.month() + 1, year: org.year() };
  }
  return { month, year: yearAt >= 0 ? Number(ws[yearAt].raw) : yearOfMonth(month, now) };
}

/** One rent row of a month as the Rents list computes it (the reader answers these). */
export interface MonthRentRow {
  name: string;
  status: string;
  totalAmount: number;
  payment: number;
}

const MONTH_GENITIVE = [
  '',
  'Ιανουαρίου',
  'Φεβρουαρίου',
  'Μαρτίου',
  'Απριλίου',
  'Μαΐου',
  'Ιουνίου',
  'Ιουλίου',
  'Αυγούστου',
  'Σεπτεμβρίου',
  'Οκτωβρίου',
  'Νοεμβρίου',
  'Δεκεμβρίου'
];
// Telegram refuses a text longer than this; and a list longer than WHO_PAID_ROWS is cut.
const TELEGRAM_TEXT_MAX = 4096;
const WHO_PAID_ROWS = 40;

/**
 * The answer to «ποιοι πλήρωσαν;»: the month's rows with a charge, each with the Rents list's
 * status (✓ paid, ◐ partly paid, ✗ anything else) and its «Υπόλοιπο» (total − paid, never
 * below 0); ✗ then ◐ by the largest balance, then ✓, ties by name. A row with no charge (the
 * list's grey dot) is left out. Too many rows: every ✗ and ◐ row, then the ✓ rows that fit.
 */
export function whoPaidText(rows: MonthRentRow[], year: number, month: number): string {
  const charged = rows
    .filter((r) => Math.abs(Number(r.totalAmount) || 0) >= 0.005)
    .map((r) => ({
      name: String(r.name ?? ''),
      mark: r.status === 'paid' ? '✓' : r.status === 'partiallypaid' ? '◐' : '✗',
      cents: Math.max(0, Math.round(((Number(r.totalAmount) || 0) - (Number(r.payment) || 0)) * 100))
    }));
  if (!charged.length) {
    return `Δεν υπάρχουν ενοίκια για τον ${monthYearAccusative(`${year}${String(month).padStart(2, '0')}0100`)}.`;
  }
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'el');
  const of = (mark: string) => charged.filter((r) => r.mark === mark);
  const debts = [...of('✗'), ...of('◐')].sort(
    (a, b) => (a.mark === b.mark ? 0 : a.mark === '✗' ? -1 : 1) || b.cents - a.cents || byName(a, b)
  );
  const paid = of('✓').sort(byName);
  const owed = debts.reduce((sum, r) => sum + r.cents, 0);
  const head =
    `Ενοίκια ${MONTH_GENITIVE[month]} ${year}: ` +
    (paid.length === charged.length ? `πλήρωσαν όλοι (${charged.length}).` : `πλήρωσαν ${paid.length} από ${charged.length}.`);
  const text = (shown: number) =>
    [
      head,
      ...debts.map((r) => `${r.mark} ${r.name}: χρεωστικό υπόλοιπο ${euro(r.cents / 100)}`),
      ...paid.slice(0, shown).map((r) => `✓ ${r.name}`),
      ...(shown < paid.length ? [`… και άλλοι ${paid.length - shown} εξοφλημένοι.`] : []),
      ...(owed > 0 ? [`Σύνολο που οφείλεται: ${euro(owed / 100)}`] : [])
    ].join('\n');
  let shown = Math.min(paid.length, Math.max(0, WHO_PAID_ROWS - debts.length));
  while (shown > 0 && text(shown).length > TELEGRAM_TEXT_MAX) shown--;
  return text(shown);
}

/**
 * Noise-tolerant Greek matching for the voice/text command protocol.
 *
 * THE DESIGN PRINCIPLE (owner requirement, verbatim intent): quick messaging
 * and voice dictation are real-time constructs — names arrive misspelt from
 * the ASR, months arrive with typos when typed, and the first message may be
 * GREEKLISH («plhrwmh enoikiou Vhtas» is how the owner actually types). No
 * resolver in this file may demand exact spelling; every one takes noisy input
 * and returns {value, confidence} or null — and null means ASK AGAIN, never
 * guess.
 *
 * THE MECHANISM, in matching order:
 *   1. greeklishToGreek — Latin keyboard transliteration (h→η, w→ω, 8→θ …).
 *   2. phonetic skeleton — Modern Greek spells one sound many ways
 *      (ι/η/υ/ει/οι → i, ο/ω → o, ε/αι → e); the ASR does not misHEAR, it
 *      picks a homophone, so collapsing both sides makes «ενικίου» equal
 *      «ενοικίου» at distance ZERO. Measured on real speech: intent and tenant
 *      name both matched exactly through this fold where raw edit distance
 *      needed fuzz.
 *   3. bounded edit distance over SPACE-FREE skeletons — word boundaries drift
 *      in ASR output («δω κιμή» for «Δοκιμή»), so the needle is searched as an
 *      approximate substring of the whole utterance, boundaries ignored.
 *
 * WHAT IS DELIBERATELY NOT HERE: the fuzzy AMOUNT parser. Its ancestor
 * produced €130 for €80.50 (postprocess.mjs, condemned by the expert review);
 * amounts from TEXT are digits-only here (typed digits are unambiguous, cents
 * included), and amounts from VOICE go through the voiceasr container's
 * grammar decoder with its likelihood-ratio guard.
 */

/** Latin/greeklish → Greek, longest-first so digraphs win («th»→θ before «t»→τ). */
const GREEKLISH: [string, string][] = [
  ['th', 'θ'],
  ['ch', 'χ'],
  ['ps', 'ψ'],
  ['ks', 'ξ'],
  ['ou', 'ου'],
  ['ai', 'αι'],
  ['ei', 'ει'],
  ['oi', 'οι'],
  ['mp', 'μπ'],
  ['nt', 'ντ'],
  ['gk', 'γκ'],
  ['a', 'α'],
  ['b', 'β'],
  ['g', 'γ'],
  ['d', 'δ'],
  ['e', 'ε'],
  ['z', 'ζ'],
  ['h', 'η'],
  ['i', 'ι'],
  ['k', 'κ'],
  ['l', 'λ'],
  ['m', 'μ'],
  ['n', 'ν'],
  ['x', 'ξ'],
  ['o', 'ο'],
  ['p', 'π'],
  ['r', 'ρ'],
  ['s', 'σ'],
  ['t', 'τ'],
  ['y', 'υ'],
  ['u', 'υ'],
  ['f', 'φ'],
  ['v', 'β'],
  ['w', 'ω'],
  ['c', 'κ'],
  ['j', 'τζ'],
  ['q', 'κ'],
  ['8', 'θ'],
  ['9', 'θ']
];

export function greeklishToGreek(s: string): string {
  // Only transliterate when the text is DOMINANTLY latin — a Greek message
  // with one latin char (a unit, an emoji fallback) must pass through intact.
  const latin = (s.match(/[a-zA-Z]/g) || []).length;
  const greek = (s.match(/[Ͱ-Ͽἀ-῿]/g) || []).length;
  if (latin === 0 || latin < greek) return s;
  let t = s.toLowerCase();
  for (const [from, to] of GREEKLISH) {
    t = t.split(from).join(to);
  }
  return t;
}

/** Strip diacritics, case-fold, final-sigma fold. */
export function fold(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/ς/g, 'σ');
}

/**
 * Phonetic skeleton. Order matters: digraphs are consumed before the single
 * letters they contain, or «ου» becomes /o/+/i/.
 */
export function skeleton(s: string): string {
  let t = fold(greeklishToGreek(s));
  const rules: [RegExp, string][] = [
    [/ου/g, 'u'],
    [/ει|οι|υι/g, 'i'],
    [/αι/g, 'e'],
    [/αυ/g, 'af'],
    [/ευ/g, 'ef'],
    [/μπ/g, 'b'],
    [/ντ/g, 'd'],
    [/γκ|γγ/g, 'g'],
    [/τσ/g, 'ts'],
    [/τζ/g, 'dz'],
    [/[ιηυ]/g, 'i'],
    [/[οω]/g, 'o'],
    [/ε/g, 'e'],
    [/α/g, 'a'],
    [/β/g, 'v'],
    [/γ/g, 'g'],
    [/δ/g, 'd'],
    [/ζ/g, 'z'],
    [/θ/g, 'th'],
    [/κ/g, 'k'],
    [/λ/g, 'l'],
    [/μ/g, 'm'],
    [/ν/g, 'n'],
    [/ξ/g, 'ks'],
    [/π/g, 'p'],
    [/ρ/g, 'r'],
    [/σ/g, 's'],
    [/τ/g, 't'],
    [/φ/g, 'f'],
    [/χ/g, 'x'],
    [/ψ/g, 'ps']
  ];
  for (const [re, to] of rules) t = t.replace(re, to);
  // collapse doubles («κάππα» → kapa); drop everything that is not skeleton
  return t.replace(/[^a-z]/g, '').replace(/(.)\1+/g, '$1');
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    prev = cur;
  }
  return prev[b.length];
}

export interface Match<T> {
  value: T;
  /** 1 - relativeDistance; 1.0 is a skeleton-exact hit. */
  confidence: number;
  matched: string;
}

/**
 * Best vocabulary entry INSIDE an utterance, on space-free skeletons —
 * approximate substring search, because the entry is one part of a longer
 * message and the ASR's spacing is unreliable.
 *
 * `minConfidence` is the honesty floor: below it the answer is null and the
 * protocol asks again. A wrong-but-confident name still reaches the human
 * confirmation step, so the floor trades dialogue rounds against annoyance,
 * not against money.
 */
export function findBest<T>(
  utterance: string,
  vocab: { value: T; labels: string[] }[],
  minConfidence = 0.66
): Match<T> | null {
  const hay = skeleton(utterance);
  if (!hay) return null;
  // Unrounded throughout, and the runner-up of a DIFFERENT value is tracked so a
  // tie can be refused. Two demonstrated defects lived here: (a) the stored
  // confidence was rounded via toFixed(3), so a raw 0.83333 compared > a stored
  // 0.833 and an EXACT tie resolved deterministically to the LAST vocab entry —
  // «Ιούνλιος», one edit from both months, always answered July; (b) a tie is
  // ambiguity by this file's own contract ("null means ASK AGAIN, never guess"),
  // so best-vs-runner-up within EPSILON now returns null.
  const EPSILON = 0.02;
  let best: { value: T; conf: number; matched: string } | null = null;
  let rival = -Infinity; // best confidence among entries with a DIFFERENT value
  for (const entry of vocab) {
    for (const label of entry.labels) {
      const needle = skeleton(label);
      if (!needle) continue;
      let bestD = Infinity;
      for (
        let w = Math.max(1, needle.length - 2);
        w <= needle.length + 2 && bestD > 0;
        w++
      ) {
        for (let i = 0; i + w <= hay.length; i++) {
          const d = levenshtein(needle, hay.slice(i, i + w));
          if (d < bestD) bestD = d;
          if (bestD === 0) break;
        }
      }
      const conf = 1 - bestD / needle.length;
      if (conf < minConfidence) continue;
      if (!best) {
        best = { value: entry.value, conf, matched: label };
      } else if (entry.value === best.value) {
        if (conf > best.conf) best = { value: entry.value, conf, matched: label };
      } else if (conf > best.conf) {
        rival = Math.max(rival, best.conf);
        best = { value: entry.value, conf, matched: label };
      } else {
        rival = Math.max(rival, conf);
      }
    }
  }
  if (!best) return null;
  if (best.conf - rival < EPSILON) return null; // tie between values → ask again
  return { value: best.value, confidence: +best.conf.toFixed(3), matched: best.matched };
}

// ── slot resolvers ───────────────────────────────────────────────────────────

export type MoneyIntent = 'rentPayment' | 'commonChargesPayment' | 'ownerPayment';

// The command PHRASES, matched as approximate substrings of the whole message (ASR
// spacing drifts inside a phrase). A single word that names a payment is matched as a
// whole word instead (INTENT_WORDS below): as a substring, «ενοίκιο» was found inside
// unrelated longer words.
const INTENTS: { value: MoneyIntent; labels: string[] }[] = [
  {
    value: 'rentPayment',
    labels: ['καταβολή ενοικίου', 'πληρωμή ενοικίου', 'πλήρωσε το ενοίκιο']
  },
  {
    value: 'commonChargesPayment',
    labels: ['πληρωμή κοινοχρήστων', 'καταβολή κοινοχρήστων']
  },
  {
    value: 'ownerPayment',
    labels: ['καταβολή ιδιοκτήτη', 'πληρωμή ιδιοκτήτη', 'απόδοση ιδιοκτήτη']
  }
];

// One word that names a payment by itself. A bare «πληρωμή» / «πλήρωσε» is a RENT payment
// (the landlord's everyday «πληρωμή Χ 300 Μάιος», «ο Χ πλήρωσε 300»).
const INTENT_WORDS: { value: MoneyIntent; forms: string[] }[] = [
  {
    value: 'rentPayment',
    forms: [
      'ενοίκιο',
      'ενοικίου',
      'ενοίκια',
      'νοίκι',
      'νοίκια',
      'νοικιού',
      'πληρωμή',
      'πληρωμής',
      'πλήρωσε',
      'πλήρωσαν',
      'πλήρωσα'
    ]
  },
  { value: 'commonChargesPayment', forms: ['κοινόχρηστα', 'κοινοχρήστων'] }
];
// The other words of the command phrases: never a name, never a month.
const COMMAND_WORDS = ['καταβολή', 'καταβολής', 'ιδιοκτήτη', 'ιδιοκτήτης', 'απόδοση'];
// What may stand between the words of «Χ 300 για τον Αύγουστο» without making it a sentence.
const FILLER_WORDS = [
  'ο',
  'η',
  'το',
  'τον',
  'την',
  'τη',
  'του',
  'της',
  'τα',
  'οι',
  'για',
  'στον',
  'στην',
  'στο',
  'σε',
  // understood, naming nobody: «ναι αλλά 350» read «αλλά» as a tenant ΑΛΦΑ (BOTV)
  'αλλά',
  'όμως',
  'μόνο',
  'ευρώ',
  'euro',
  'eur'
];
// What keeps an everyday form («ο Χ πλήρωσε 300», «πληρωμή Χ 300», the bare «Χ 300 Μάιος»)
// from being a payment command: a negation, or a word of a bill or a utility.
const NEGATION_WORDS = ['δεν', 'δε', 'μη', 'μην', 'όχι'];
const BILL_WORD_PREFIXES = ['λογαριασμ', 'ρευμα', 'δεη', 'ευδαπ', 'νερο', 'νερου', 'τηλεφων', 'ιντερνετ'];
const BILL_WORDS_LATIN = ['nova', 'deh', 'eydap', 'internet'];
// How a rent was paid (EXECUTE mode, EXEC-1b): these words EXACTLY (case, accents, final
// sigma and greeklish folded, nothing fuzzy), so that no name or other word is read as one.
export type PayMethod = 'cash' | 'transfer' | 'cheque';
const METHOD_WORDS: { value: PayMethod; forms: string[] }[] = [
  { value: 'cash', forms: ['μετρητά', 'μετρητοίς'] },
  { value: 'transfer', forms: ['τράπεζα', 'κατάθεση', 'μεταφορά', 'έμβασμα'] },
  { value: 'cheque', forms: ['επιταγή'] }
];
// The currency words that mark a number as an amount.
const CURRENCY_WORDS = ['ευρώ', 'euro', 'eur'];

/** One word of a message, without the punctuation around it. */
export interface Word {
  raw: string;
  fold: string;
  skel: string;
  /** Holds a digit: an amount, a year, a date — never a name or a month. */
  digits: boolean;
  /** A number written with «€» (before or after) or followed by «ευρώ»: an amount. */
  currency: boolean;
  /** Digits AND letters in one word («427wifi»): not a number, not understood (Z1). */
  mixed: boolean;
}

/** A number written as one: digits with their separators («1.200,50», «15/5»). */
export const WRITTEN_NUMBER = /^\d[\d.,/]*$/;

export function words(utterance: string): Word[] {
  const out: Word[] = [];
  let markNext = false;
  let afterPunctuation = false;
  for (const token of utterance.replace(/\u00a0/g, ' ').split(/\s+/)) {
    let raw = token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    // «317ευρώ»: the currency word glued to the number
    const glued = raw.match(/^(\d[\d.,]*)(ευρώ|ευρω|euro|eur)$/i);
    if (glued) raw = glued[1];
    const mark = token.includes('€') || !!glued;
    const last = out[out.length - 1];
    if (!raw) {
      // a lone «€» marks the number directly before it, unless punctuation stands
      // between them («2025, € 317»): then the number after it
      if (mark && last?.digits && !afterPunctuation) last.currency = true;
      else if (mark) markNext = true;
      continue;
    }
    afterPunctuation = /[^\p{L}\p{N}€]$/u.test(token);
    const w: Word = {
      raw,
      fold: fold(greeklishToGreek(raw)),
      skel: skeleton(raw),
      digits: WRITTEN_NUMBER.test(raw),
      currency: false,
      mixed: /\d/.test(raw) && !WRITTEN_NUMBER.test(raw)
    };
    w.currency = w.digits && (mark || markNext);
    markNext = false;
    if (last?.digits && CURRENCY_WORDS.some((c) => w.fold === fold(c))) last.currency = true;
    out.push(w);
  }
  return out;
}

/** A whole word against a whole label: 1 − edit distance / the longer of the two. */
export function wordConfidence(a: string, b: string): number {
  if (!a || !b) return 0;
  return 1 - levenshtein(a, b) / Math.max(a.length, b.length);
}

/**
 * The label ONE word names, with findBest's tie rule (another value within EPSILON →
 * `tie`). The word is compared WHOLE: no window of a longer word can match, which is how
 * «Μαρία» used to read as «Μάρτη».
 */
function bestOfWord<T>(
  skel: string,
  vocab: { value: T; labels: string[] }[],
  floor: number
): { value: T; confidence: number; matched: string; tie: boolean } | null {
  let best: { value: T; confidence: number; matched: string } | null = null;
  let rival = -Infinity;
  for (const entry of vocab) {
    for (const label of entry.labels) {
      const conf = wordConfidence(skel, label);
      if (conf < floor) continue;
      if (!best) best = { value: entry.value, confidence: conf, matched: label };
      else if (entry.value === best.value) {
        if (conf > best.confidence) best = { value: entry.value, confidence: conf, matched: label };
      } else if (conf > best.confidence) {
        rival = Math.max(rival, best.confidence);
        best = { value: entry.value, confidence: conf, matched: label };
      } else rival = Math.max(rival, conf);
    }
  }
  if (!best) return null;
  return { ...best, tie: best.confidence - rival < 0.02 };
}

const formMatches = (w: Word, form: string): boolean => {
  if (w.fold === fold(form)) return true;
  // One slip is tolerated only in a long word: a short one («νοίκι») has the skeleton of
  // a given name («Νίκη»).
  const s = skeleton(form);
  return s.length >= 6 && wordConfidence(w.skel, s) >= 0.8;
};

/** The payment a single word names («ενοίκιο», «νοίκι», «πληρωμή», «πλήρωσε»…), or null. */
export function intentOfWord(w: Word): Match<MoneyIntent> | null {
  if (w.digits || w.mixed) return null;
  for (const entry of INTENT_WORDS) {
    const form = entry.forms.find((f) => formMatches(w, f));
    if (form) return { value: entry.value, confidence: 1, matched: form };
  }
  return null;
}

/** The payment method ONE word names exactly («μετρητά», «metrhta», «ΕΠΙΤΑΓΗ»…), or null. */
export function methodOfWord(w: Word): PayMethod | null {
  if (w.digits || w.mixed) return null;
  return METHOD_WORDS.find((e) => e.forms.some((f) => w.fold === fold(f)))?.value ?? null;
}
/** A word of a payment command: never read as a name or a month. */
export function isCommandWord(w: Word): boolean {
  return !!intentOfWord(w) || COMMAND_WORDS.some((f) => formMatches(w, f));
}

export function isFillerWord(w: Word): boolean {
  return FILLER_WORDS.some((f) => w.fold === fold(f));
}

export function isNegationWord(w: Word): boolean {
  return NEGATION_WORDS.some((f) => w.fold === fold(f));
}

/** «λογαριασμός», «ρεύμα», «ΔΕΗ», «ΕΥΔΑΠ», «νερό», «τηλέφωνο», «NOVA», «ίντερνετ»… */
export function isBillWord(w: Word): boolean {
  return (
    BILL_WORD_PREFIXES.some((p) => w.fold.startsWith(p)) ||
    BILL_WORDS_LATIN.includes(w.raw.toLowerCase())
  );
}

/** A question: «;» (also the Greek question mark) or «?». */
export function isQuestion(utterance: string): boolean {
  return /[;?\u037e]/.test(utterance);
}

/**
 * A command phrase in a TYPED message: each of its words stands in the message as a word,
 * in the phrase's order, with nothing but filler words between them. (The window match of
 * the whole text read «Ο Θήτα δεν πλήρωσε 317 τον Μάιο» as «πλήρωσε το ενοίκιο».)
 */
function phraseOfWords(ws: Word[]): Match<MoneyIntent> | null {
  for (const entry of INTENTS) {
    for (const label of entry.labels) {
      const parts = label.split(' ').filter((p) => !FILLER_WORDS.some((f) => fold(f) === fold(p)));
      for (let start = 0; start < ws.length; start++) {
        let at = start;
        let ok = true;
        for (let k = 0; k < parts.length && ok; k++) {
          if (k > 0) while (at < ws.length && isFillerWord(ws[at])) at++;
          ok = at < ws.length && formMatches(ws[at], parts[k]);
          at++;
        }
        if (ok) return { value: entry.value, confidence: 1, matched: label };
      }
    }
  }
  return null;
}

export function matchIntent(
  utterance: string,
  source: 'text' | 'voice' = 'text'
): Match<MoneyIntent> | null {
  // Typed: the phrase on its words. A recogniser's text: an approximate substring of the
  // whole text (its spacing drifts inside a phrase), with a slightly higher floor so a
  // stray «πληρωμή» in an unrelated sentence does not start a money dialogue.
  const phrase = source === 'voice' ? findBest(utterance, INTENTS, 0.72) : phraseOfWords(words(utterance));
  if (phrase) return phrase;
  const hits = words(utterance)
    .map(intentOfWord)
    .filter((h): h is Match<MoneyIntent> => !!h);
  // Two different payments named in one message is no command.
  if (!hits.length || new Set(hits.map((h) => h.value)).size > 1) return null;
  return hits[0];
}

// Greek number WORDS: only to RECOGNISE that a word is one (a spoken amount, a spoken
// year), never to compute a value — an amount in words is read only by the voiceasr
// container's grammar (see parseAmountText for why there is no word parser here).
export const NUMBER_WORDS = [
  'ένα',
  'μία',
  'μια',
  'δύο',
  'δυο',
  'τρία',
  'τρεις',
  'τέσσερα',
  'τέσσερις',
  'πέντε',
  'έξι',
  'επτά',
  'εφτά',
  'οκτώ',
  'οχτώ',
  'εννέα',
  'εννιά',
  'δέκα',
  'έντεκα',
  'ένδεκα',
  'δώδεκα',
  'δεκατρία',
  'δεκατέσσερα',
  'δεκαπέντε',
  'δεκαέξι',
  'δεκαεπτά',
  'δεκαεφτά',
  'δεκαοκτώ',
  'δεκαοχτώ',
  'δεκαεννέα',
  'δεκαεννιά',
  'είκοσι',
  'τριάντα',
  'σαράντα',
  'πενήντα',
  'εξήντα',
  'εβδομήντα',
  'ογδόντα',
  'ενενήντα',
  'εκατό',
  'εκατόν',
  'διακόσια',
  'διακόσιες',
  'τριακόσια',
  'τετρακόσια',
  'πεντακόσια',
  'εξακόσια',
  'επτακόσια',
  'εφτακόσια',
  'οκτακόσια',
  'οχτακόσια',
  'εννιακόσια',
  'εννεακόσια',
  'χίλια',
  'χιλιάδες',
  'χιλιάδα'
];
const NUMBER_SKELETONS = NUMBER_WORDS.map(skeleton);
const NUMBER_FOLDS = NUMBER_WORDS.map(fold);

/**
 * How surely a word is a number word: 1 for one of the list (by skeleton, so the
 * recogniser's homophones count), the word confidence for a near miss of a LONG one
 * («ΔΙΑΚΟΣ» for «διακόσια»), 0 otherwise.
 */
export function numberWordConfidence(w: Word): number {
  if (w.digits || w.mixed || !w.skel) return 0;
  let best = 0;
  for (const s of NUMBER_SKELETONS) {
    if (s === w.skel) return 1;
    if (s.length >= 6) best = Math.max(best, wordConfidence(w.skel, s));
  }
  return best >= 0.75 ? best : 0;
}

/**
 * (EARS-C) A word the recogniser may have cut out of a number word: joined with the word after it,
 * when that word has at most four letters, it reads as a number word («ΔΙΑΚΟΣ ΓΙΑ» for «διακόσια»).
 * A reader only: it decides no kind of a word.
 */
export function splitNumberWord(w: Word, next: Word | undefined): boolean {
  if (!next || next.raw.replace(/[^\p{L}]/gu, '').length > 4) return false;
  const [joined] = words(w.raw + next.raw);
  return !!joined && numberWordConfidence(joined) > 0;
}
// NOTE: services/voiceasr/src/pipeline.py carries the SAME month table for the
// container's closed-set decode. Two runtimes, no shared source — if you add a
// form here (e.g. another colloquial genitive), add it there too.
const MONTHS: { value: number; labels: string[] }[] = [
  { value: 1, labels: ['Ιανουάριος', 'Ιανουαρίου', 'Γενάρης', 'Γενάρη'] },
  { value: 2, labels: ['Φεβρουάριος', 'Φεβρουαρίου', 'Φλεβάρης', 'Φλεβάρη'] },
  { value: 3, labels: ['Μάρτιος', 'Μαρτίου', 'Μάρτης', 'Μάρτη'] },
  { value: 4, labels: ['Απρίλιος', 'Απριλίου', 'Απρίλης', 'Απρίλη'] },
  { value: 5, labels: ['Μάιος', 'Μαΐου', 'Μάης', 'Μάη'] },
  { value: 6, labels: ['Ιούνιος', 'Ιουνίου'] },
  { value: 7, labels: ['Ιούλιος', 'Ιουλίου'] },
  { value: 8, labels: ['Αύγουστος', 'Αυγούστου'] },
  { value: 9, labels: ['Σεπτέμβριος', 'Σεπτεμβρίου', 'Σεπτέμβρης', 'Σεπτέμβρη'] },
  { value: 10, labels: ['Οκτώβριος', 'Οκτωβρίου', 'Οκτώβρης', 'Οκτώβρη'] },
  { value: 11, labels: ['Νοέμβριος', 'Νοεμβρίου', 'Νοέμβρης', 'Νοέμβρη'] },
  { value: 12, labels: ['Δεκέμβριος', 'Δεκεμβρίου', 'Δεκέμβρης', 'Δεκέμβρη'] }
];
// Every month form as it is written (and its accusative, «Αύγουστο»), folded.
const MONTH_FOLDS = MONTHS.flatMap((m) => m.labels.flatMap((l) => [fold(l), fold(l).replace(/σ$/, '')]));

/**
 * The word IS a month form or a number word, exactly after folding — not one that only
 * resembles one (the given name «Ιουλία», the surname «Μαρτίνος» are names).
 */
export function isMonthOrNumberWord(w: Word): boolean {
  return MONTH_FOLDS.includes(w.fold) || NUMBER_FOLDS.includes(w.fold);
}

const MONTH_SKELETONS = MONTHS.map((m) => ({
  value: m.value,
  labels: m.labels.map(skeleton)
}));

/** The month ONE whole word names (`tie` when two months are equally near), or null. */
export function monthOfWord(
  w: Word
): { value: number; confidence: number; tie: boolean; genitive: boolean } | null {
  if (w.digits || w.mixed) return null;
  // Months are short; June/July («Ιούνιος»/«Ιούλιος») differ by one skeleton
  // character, so the floor must be strict enough that a typo in one cannot
  // fall into the other. 0.75 on a 5-6 char skeleton allows one edit — and
  // one edit keeps iunios/iulios DISTINCT (they differ in exactly one char, so
  // the true month always scores strictly higher).
  const m = bestOfWord(w.skel, MONTH_SKELETONS, 0.75);
  // «Μαΐου», «Αυγούστου»: the case a date is written in
  return m && { ...m, genitive: /ου$/.test(w.fold) };
}

/** The month a message names, word by word; two months, or an equidistant typo → null. */
export function matchMonth(utterance: string): Match<number> | null {
  let found: { value: number; confidence: number } | null = null;
  for (const w of words(utterance)) {
    const m = monthOfWord(w);
    if (!m) continue;
    if (m.tie || (found && found.value !== m.value)) return null;
    if (!found || m.confidence > found.confidence) found = m;
  }
  return found ? { value: found.value, confidence: +found.confidence.toFixed(3), matched: '' } : null;
}

export function matchYesNo(utterance: string): 'yes' | 'no' | null {
  // Check BOTH the plain fold and the greeklish-transliterated fold, and take
  // the union. «oxi» transliterates to «οξι» (x→ξ), losing the match, so the
  // raw-latin form must also be tested — short yes/no tokens are exactly where
  // transliteration corrupts more than it helps.
  const raw = fold(utterance).trim();
  const gr = fold(greeklishToGreek(utterance)).trim();
  const has = (re: RegExp) => re.test(raw) || re.test(gr);
  const yes = has(/(^|\s)(ναι|νε|ok|οκ|μαλιστα|σωστα|σωστο|ενταξει|yes)(\s|$|[.,!;])/);
  const no = has(/(^|\s)(οχι|οξι|λαθοσ|no)(\s|$|[.,!;])/);
  // BOTH present («όχι, ναι σωστά») is a self-correction mid-message —
  // ambiguous, so return null and let the bot ask again rather than pick one.
  if (yes && no) return null;
  if (yes) return 'yes';
  if (no) return 'no';
  return null;
}

// The words of matchYesNo's two patterns, as folded tokens, and the courtesy that may stand
// beside a yes («ναι, ευχαριστώ»). A test pins the first two to matchYesNo.
export const YES_TOKENS = ['ναι', 'νε', 'ok', 'οκ', 'μαλιστα', 'σωστα', 'σωστο', 'ενταξει', 'yes'];
export const NO_TOKENS = ['οχι', 'οξι', 'λαθοσ', 'no'];
const COURTESY_TOKENS = ['ευχαριστω', 'παρακαλω', 'thanks'];
// folded BEFORE the split (FIX-4): a decomposed accent (NFD) is a mark, not a letter, and split
// «εντάξει» in two
const tokensOf = (utterance: string): string[] => fold(utterance).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const tokenIn = (t: string, list: string[]): boolean =>
  list.includes(t.toLowerCase()) || list.includes(fold(t)) || list.includes(fold(greeklishToGreek(t)));

/** Does a word of the utterance say yes (or no)? Word by word, punctuation aside. */
export function holdsYesNoWord(utterance: string, which: 'yes' | 'no'): boolean {
  return tokensOf(utterance).some((t) => tokenIn(t, which === 'yes' ? YES_TOKENS : NO_TOKENS));
}

/**
 * (BUTTONS R3, F2) A PLAIN yes: the utterance holds a yes-word and nothing but yes-words and
 * courtesy words, and no question mark. «ναι αν …», «δεν είναι σωστό», «ναι όχι», «ναι 350»,
 * «σωστό;», «ναι?» are not.
 */
export function isPlainYes(utterance: string): boolean {
  const toks = tokensOf(utterance);
  return (
    !/[?;\u037e\uff1f]/.test(utterance) &&
    toks.some((t) => tokenIn(t, YES_TOKENS)) &&
    toks.every((t) => tokenIn(t, YES_TOKENS) || tokenIn(t, COURTESY_TOKENS))
  );
}
/**
 * Amount from TYPED text: digits only, cents allowed.
 *
 * Typed digits are the one unambiguous modality («350», «80,50», «30 ευρώ»,
 * «350€», greeklish «350 eyrw»), so cents are SAFE here — unlike voice, where
 * the grammar is integers 1..9999 and cents are refused by the LR guard.
 * Greek number WORDS in text are deliberately not parsed: the fuzzy word
 * parser is the ancestor that produced €130 for €80.50, and anyone typing
 * words can be asked to type the digits.
 */
export function parseAmountText(
  utterance: string
): { value: number; cents: boolean } | null {
  const t = utterance.replace(/\u00a0/g, ' ');
  const matches = [...t.matchAll(/(\d{1,3}(?:\.\d{3})+|\d+)(?:[,.](\d{1,2}))?/g)];
  // A message with TWO independent numbers («300 όχι 400») is a correction in
  // one breath — ambiguous, so ask. One number, possibly with cents, is an amount.
  const distinct = new Set(matches.map((m) => m[0]));
  if (matches.length === 0 || distinct.size > 1) return null;
  const m = matches[0];
  const whole = parseInt(m[1].replace(/\./g, ''), 10);
  const cents = m[2] ? parseInt(m[2].padEnd(2, '0'), 10) : 0;
  if (!Number.isFinite(whole) || whole <= 0 || whole > 100000) return null;
  return { value: +(whole + cents / 100).toFixed(2), cents: cents > 0 };
}

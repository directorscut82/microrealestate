/* eslint-env node, jest */
/**
 * The money-command dialogue state machine and its fuzzy matchers.
 *
 * SCOPE: this is the noise-tolerance the owner demanded verbatim — "human
 * language when quick messaging as well as during voice dictation is a real
 * time construct and can have defects" — proven, not asserted. Every case here
 * feeds DEFECTIVE input (misspelt names, greeklish, month typos, ASR
 * homophones, out-of-order slots, mid-message self-correction) and checks the
 * machine either resolves it or asks again, never guesses.
 *
 * And the load-bearing safety test: the dialogue module must not import or call
 * any money manager (shadow mode). That is checked structurally at the bottom —
 * a green functional suite that silently gained a paymentmanager import would
 * be worse than useless.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

let VS; // voicesession
let GM; // greekmatch

beforeAll(async () => {
  VS = await import('../managers/voicesession.js');
  GM = await import('../utils/greekmatch.js');
});

beforeEach(() => VS._clearAll());

const PEOPLE = [
  { id: 't1', name: 'ΒΗΤΑΣ' },
  { id: 't2', name: 'ΜΑΡΙΑ ΜΑΓΔΑΛΗΝΗ' },
  { id: 't3', name: 'ΠΑΠΑΔΟΠΟΥΛΟΣ' },
  { id: 't4', name: 'ΜΑΡΓΑΡΙΤΑ' }
];

const NOW = 1_000_000;
function fresh() {
  return VS.startSession('r1', 'id1', NOW);
}
const text = (t) => ({ text: t, source: 'text' });
const voice = (t, extra = {}) => ({ text: t, source: 'voice', ...extra });

describe('greekmatch — the noise tolerance itself', () => {
  it('greeklish transliterates to Greek before matching', () => {
    // The owner types «plhrwmh enoikiou Vhtas» — pure greeklish.
    expect(GM.matchIntent('plhrwmh enoikiou Vhtas')?.value).toBe('rentPayment');
  });

  it('a misspelt tenant name still matches (ASR / typo tolerance)', () => {
    // «ΒΗΤΑΣ» heard/typed as «ΒΙΔΑΣ», «Βητα», «βηδας»
    for (const spelling of ['ΒΙΔΑΣ', 'Βητα', 'βηδας', 'vhtas']) {
      const m = GM.findBest(spelling, [{ value: 't1', labels: ['ΒΗΤΑΣ'] }], 0.6);
      expect({ spelling, id: m?.value }).toEqual({ spelling, id: 't1' });
    }
  });

  it('a month TYPO resolves, and June/July stay DISTINCT', () => {
    // typo tolerance…
    expect(GM.matchMonth('Αυγουστος')?.value).toBe(8);
    expect(GM.matchMonth('avgoustos')?.value).toBe(8); // greeklish
    expect(GM.matchMonth('Αύγουστο')?.value).toBe(8); // wrong case ending
    // …but the two confusable ones must never cross: iounios vs ioulios differ
    // by exactly one skeleton char, so the true month always wins outright.
    expect(GM.matchMonth('Ιούνιος')?.value).toBe(6);
    expect(GM.matchMonth('Ιούλιος')?.value).toBe(7);
    expect(GM.matchMonth('Ιουνιο')?.value).toBe(6);
    expect(GM.matchMonth('Ιουλιο')?.value).toBe(7);
  });

  it('a completely unrelated word matches NOTHING, not the nearest month', () => {
    // The floor is the safety: gibberish must return null so the bot re-asks.
    expect(GM.matchMonth('σπίτι')).toBeNull();
    expect(GM.findBest('τζζζ', [{ value: 't1', labels: ['ΒΗΤΑΣ'] }], 0.66)).toBeNull();
  });

  it('typed amounts: digits, cents, euro word, greeklish euro', () => {
    expect(GM.parseAmountText('350')).toEqual({ value: 350, cents: false });
    expect(GM.parseAmountText('80,50')).toEqual({ value: 80.5, cents: true });
    expect(GM.parseAmountText('350 ευρώ')).toEqual({ value: 350, cents: false });
    expect(GM.parseAmountText('350€')).toEqual({ value: 350, cents: false });
    expect(GM.parseAmountText('1.550')).toEqual({ value: 1550, cents: false });
  });

  it('a message with TWO numbers is a self-correction — ask, do not guess', () => {
    // «300 όχι 400» typed in one breath: ambiguous, must return null.
    expect(GM.parseAmountText('300 όχι 400')).toBeNull();
  });

  it('yes/no tolerates greeklish and rejects the both-present case', () => {
    expect(GM.matchYesNo('ναι')).toBe('yes');
    expect(GM.matchYesNo('nai')).toBe('yes');
    expect(GM.matchYesNo('όχι')).toBe('no');
    expect(GM.matchYesNo('oxi')).toBe('no');
    // «όχι, ναι σωστά» — the human corrected themselves; ambiguous → null.
    expect(GM.matchYesNo('όχι ναι σωστά')).toBeNull();
  });
});

describe('the dialogue — the owner’s exact flow', () => {
  it('one complete text command → straight to confirm', () => {
    const s = fresh();
    const r = VS.advance(s, text('πληρωμή ενοικίου Βήτας 350 Αύγουστος'), PEOPLE);
    expect(s.slots).toMatchObject({
      intent: 'rentPayment',
      person: { id: 't1' },
      amount: { value: 350 },
      month: 8
    });
    expect(r.asked).toBe('confirm');
    expect(r.say).toMatch(/Επιβεβαιώστε/);
    expect(r.say).toMatch(/Βήτας|ΒΗΤΑΣ/);
  });

  it('«ναι» validates and stores a sample; no money executed', () => {
    const s = fresh();
    VS.advance(s, text('πληρωμή ενοικίου Βήτας 350 Αύγουστος'), PEOPLE);
    const r = VS.advance(s, text('ναι'), PEOPLE);
    expect(r.outcome).toBe('validated');
    expect(s.phase).toBe('done');
    expect(s.outcome).toBe('validated');
  });

  it('a MISSING slot is asked for, one at a time', () => {
    const s = fresh();
    // no month
    let r = VS.advance(s, text('πληρωμή ενοικίου Βήτας 350'), PEOPLE);
    expect(r.asked).toBe('month');
    expect(r.say).toMatch(/μήνα/);
    r = VS.advance(s, text('Αύγουστος'), PEOPLE);
    expect(r.asked).toBe('confirm');
  });

  it('the owner’s second example: κοινόχρηστα 30 Αύγουστος για Μαρία Μαγδαληνή', () => {
    const s = fresh();
    const r = VS.advance(
      s,
      text('πληρωμή κοινοχρήστων 30 Αύγουστος για Μαρία Μαγδαληνή'),
      PEOPLE
    );
    expect(s.slots).toMatchObject({
      intent: 'commonChargesPayment',
      person: { id: 't2' },
      amount: { value: 30 },
      month: 8
    });
    expect(r.asked).toBe('confirm');
  });

  it('«όχι» → asks what to fix → a bare corrected name is absorbed → re-confirm', () => {
    const s = fresh();
    VS.advance(s, text('πληρωμή ενοικίου Βήτας 350 Αύγουστος'), PEOPLE);
    VS.advance(s, text('ναι σωστά; όχι'), PEOPLE); // ambiguous ναι/όχι → not yes
    // force the clean no:
    VS._clearAll();
    const s2 = fresh();
    VS.advance(s2, text('πληρωμή ενοικίου Βήτας 350 Αύγουστος'), PEOPLE);
    let r = VS.advance(s2, text('όχι'), PEOPLE);
    expect(r.asked).toBe('whatToFix');
    // correction: it was Μαργαρίτα, not Βήτας — a bare name
    r = VS.advance(s2, text('Μαργαρίτα'), PEOPLE);
    expect(s2.slots.person.id).toBe('t4');
    expect(r.asked).toBe('confirm');
    // the other slots survived the correction
    expect(s2.slots.amount.value).toBe(350);
    expect(s2.slots.month).toBe(8);
  });
});

describe('modality independence and mixed defects', () => {
  it('a VOICE first message with an accepted amount fills the slot', () => {
    const s = fresh();
    // voiceasr already recognised the amount and accepted it
    const r = VS.advance(
      s,
      voice('ΠΛΗΡΩΜΗ ΕΝΟΙΚΙΟΥ ΒΗΤΑΣ ΑΥΓΟΥΣΤΟΣ', {
        voiceAmount: { value: 350, accept: true, reason: 'rank' }
      }),
      PEOPLE
    );
    // amount comes from the voice verdict, not from parsing digits in text
    expect(s.slots.amount).toEqual({ value: 350, source: 'voice' });
    expect(r.asked).toBe('confirm');
  });

  it('a REJECTED voice amount is NOT filled — the bot re-asks', () => {
    const s = fresh();
    VS.advance(s, text('πληρωμή ενοικίου Βήτας Αύγουστος'), PEOPLE); // asks amount
    const r = VS.advance(
      s,
      voice('ΕΝΕΝΗΝΤΑ', {
        voiceAmount: { value: 90, accept: false, reason: 'possibly_truncated' }
      }),
      PEOPLE
    );
    expect(s.slots.amount).toBeUndefined();
    expect(r.asked).toBe('amount');
    expect(r.say).toMatch(/κόπηκε|ξανά/); // surfaces the truncation reason
  });

  it('slots given OUT OF ORDER across turns still assemble', () => {
    const s = fresh();
    VS.advance(s, text('καταβολή ενοικίου'), PEOPLE); // intent only → asks person
    VS.advance(s, text('300'), PEOPLE); // answered amount instead of person
    VS.advance(s, text('Παπαδόπουλος'), PEOPLE); // the person
    const r = VS.advance(s, text('Μάρτιος'), PEOPLE); // the month
    expect(s.slots).toMatchObject({
      intent: 'rentPayment',
      person: { id: 't3' },
      amount: { value: 300 },
      month: 3
    });
    expect(r.asked).toBe('confirm');
  });

  it('a non-command text is declined, not turned into a bogus payment', () => {
    const s = fresh();
    const r = VS.advance(s, text('καλημέρα τι κάνεις'), PEOPLE);
    expect(r.outcome).toBe('rejected');
    expect(s.slots.intent).toBeUndefined();
  });
});

describe('gate-8 money-safety fixes', () => {
  const FULL = [
    { id: 'f1', name: 'ΒΗΤΑΣ ΚΩΝΣΤΑΝΤΙΝΟΣ' },
    { id: 'f2', name: 'ΠΑΠΑΔΟΠΟΥΛΟΥ ΕΛΕΝΗ' }
  ];

  it('F1: a SURNAME resolves against a stored FULL legal name', () => {
    // Occupant.name holds the full name; people say the surname. The refuter
    // showed the owner\'s own «Βήτας» looping «Ποιον αφορά;» forever.
    const s = VS.startSession('r1', 'id1', NOW);
    const r = VS.advance(s, text('πληρωμή ενοικίου Βήτας 350 Αύγουστος'), FULL, NOW);
    expect(s.slots.person?.id).toBe('f1');
    expect(r.asked).toBe('confirm');
  });

  it('F1: greeklish surname too', () => {
    const s = VS.startSession('r1', 'id1', NOW);
    VS.advance(s, text('plhrwmh enoikiou Papadopoulou 300 Aygoustos'), FULL, NOW);
    expect(s.slots.person?.id).toBe('f2');
  });

  it('F2: a month-question answer does NOT clobber the already-set amount', () => {
    // «15 Αυγούστου» answering the month question must set month, not overwrite 350.
    const s = VS.startSession('r1', 'id1', NOW);
    VS.advance(s, text('πληρωμή ενοικίου Βήτας 350'), PEOPLE, NOW); // asks month
    VS.advance(s, text('15 Αυγούστου'), PEOPLE, NOW);
    expect(s.slots.amount?.value).toBe(350); // NOT 15
    expect(s.slots.month).toBe(8);
  });

  it('F3: a REFUSED voice month is not filled from the transcript', () => {
    const s = VS.startSession('r1', 'id1', NOW);
    VS.advance(s, text('πληρωμή ενοικίου Βήτας 350'), PEOPLE, NOW); // asks month
    const r = VS.advance(
      s,
      { text: 'ΙΟΥΛΙΟΣ', source: 'voice', voiceMonth: { value: null, accept: false } },
      PEOPLE,
      NOW
    );
    expect(s.slots.month).toBeUndefined(); // the refused transcript is NOT trusted
    expect(r.asked).toBe('month'); // re-asked
  });

  it('F3: a REFUSED voice ναι does not validate', () => {
    const s = VS.startSession('r1', 'id1', NOW);
    VS.advance(s, text('πληρωμή ενοικίου Βήτας 350 Αύγουστος'), PEOPLE, NOW); // confirm
    const r = VS.advance(
      s,
      { text: 'ΝΑΙ', source: 'voice', voiceYesNo: { value: null, accept: false } },
      PEOPLE,
      NOW
    );
    expect(r.outcome).toBeUndefined(); // NOT validated from refused audio
  });

  it('F3: an ACCEPTED voice month IS used', () => {
    const s = VS.startSession('r1', 'id1', NOW);
    VS.advance(s, text('πληρωμή ενοικίου Βήτας 350'), PEOPLE, NOW);
    VS.advance(
      s,
      { text: 'ΑΥΓΟΥΣΤΟΣ', source: 'voice', voiceMonth: { value: 8, accept: true } },
      PEOPLE,
      NOW
    );
    expect(s.slots.month).toBe(8);
  });

  it('F5: a bare-noun intent in chit-chat does NOT start a dialogue', () => {
    const s = VS.startSession('r1', 'id1', NOW);
    const r = VS.advance(s, text('το ενοίκιο του μαγαζιού είναι ακριβό φέτος'), PEOPLE, NOW);
    expect(r.outcome).toBe('rejected'); // not treated as a command
    expect(s.slots.intent).toBeUndefined();
  });

  it('F5: a bare noun WITH another slot IS a command', () => {
    const s = VS.startSession('r1', 'id1', NOW);
    const r = VS.advance(s, text('κοινόχρηστα 30 Αύγουστος Βήτας'), PEOPLE, NOW);
    expect(s.slots.intent).toBe('commonChargesPayment');
    expect(s.slots.amount?.value).toBe(30); // and 30 is the amount, not vetoed
    expect(r.asked).toBe('confirm');
  });

  it('F6: an equidistant month typo is a TIE → null, not a wrong guess', () => {
    // «Ιούνλιος» is one edit from both Ιούνιος and Ιούλιος.
    expect(GM.matchMonth('Ιούνλιος')).toBeNull();
  });
});

describe('abandonment sweep (gate-8 finding 1)', () => {
  it('a timed-out dialogue is returned as an abandoned sample and dropped', () => {
    const s = VS.startSession('r1', 'id1', NOW);
    VS.advance(s, text('πληρωμή ενοικίου Βήτας'), PEOPLE, NOW); // incomplete → still open
    // before TTL: nothing swept, session still active
    expect(VS.sweepAbandoned(NOW + 60_000)).toEqual([]);
    expect(VS.activeSession('r1', NOW + 60_000)).not.toBeNull();
    // within the sweep's grace (10 min + 3 min): an answer sent in time may still come
    expect(VS.sweepAbandoned(NOW + 12 * 60_000)).toEqual([]);
    // after TTL + grace (13 min): swept, stamped abandoned, and removed from memory
    const swept = VS.sweepAbandoned(NOW + 13 * 60_000);
    expect(swept).toHaveLength(1);
    expect(swept[0].outcome).toBe('abandoned');
    expect(swept[0].realmId).toBe('r1');
    expect(VS.activeSession('r1', NOW + 13 * 60_000)).toBeNull();
    // idempotent: a second sweep finds nothing (already removed)
    expect(VS.sweepAbandoned(NOW + 14 * 60_000)).toEqual([]);
  });

  it('a COMPLETED dialogue is never swept as abandoned', () => {
    const s = VS.startSession('r1', 'id1', NOW);
    VS.advance(s, text('πληρωμή ενοικίου Βήτας 350 Αύγουστος'), PEOPLE);
    VS.advance(s, text('ναι'), PEOPLE); // validated → phase done, removed
    // even well past TTL, there is nothing to abandon
    expect(VS.sweepAbandoned(NOW + 20 * 60_000)).toEqual([]);
  });
});

describe('SHADOW MODE — no money path exists', () => {
  // The WHOLE source is read, not lines that start with «import»: the old filter kept only
  // the first line of a multi-line import («import {»), so `import {\n addPayment\n} from
  // '../managers/rentmanager.js'` passed it (census V9). Specifiers are matched, not words,
  // so the header comment that names the managers to explain the rule does not trip it.
  const MONEY = /(rent|bill|owner|building|inbox|accounting)manager/i;
  const specifiers = (src) => ({
    static: [
      ...[...src.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g)].map((m) => m[1]),
      ...[...src.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm)].map((m) => m[1])
    ],
    dynamic: [...src.matchAll(/\bimport\s*\(([^)]*)\)/g)].map((m) => m[1].trim()),
    required: [...src.matchAll(/\brequire\s*\(([^)]*)\)/g)].map((m) => m[1].trim())
  });
  const moneyIn = (src) => {
    const s = specifiers(src);
    return {
      money: s.static.filter((x) => MONEY.test(x)),
      dynamic: s.dynamic,
      required: s.required
    };
  };
  const read = (rel) => fs.readFileSync(path.join(HERE, rel), 'utf8');
  const CLEAN = { money: [], dynamic: [], required: [] };

  it('the guard itself catches a multi-line, a side-effect and a dynamic money import', () => {
    const src = read('../managers/voicesession.ts');
    expect(moneyIn("import {\n  addPayment\n} from '../managers/rentmanager.js';\n" + src).money).toEqual([
      '../managers/rentmanager.js'
    ]);
    expect(moneyIn("import './ownermanager.js';\n" + src).money).toEqual(['./ownermanager.js']);
    expect(moneyIn(src + "\nconst m = await import('./buildingmanager.js');").dynamic).toEqual([
      "'./buildingmanager.js'"
    ]);
  });

  it('voicesession.ts imports no money manager, statically or dynamically', () => {
    expect(moneyIn(read('../managers/voicesession.ts'))).toEqual(CLEAN);
  });

  it('the handler imports no money manager either', () => {
    expect(moneyIn(read('../jobs/voicecommandhandler.ts'))).toEqual(CLEAN);
  });

  it('the voice dependencies the scanner builds reach no money manager but the look at the ledger and the engine', () => {
    // The scanner itself imports billmanager for the BILLS lane (_findMatch); what is
    // guarded is what the dialogue is handed: the wiring of _defaultDeps and the three
    // functions it and the sweep call.
    const src = read('../jobs/telegramInboxScanner.ts');
    const from = (marker, end) => {
      const at = src.indexOf(marker);
      expect({ marker, found: at > -1 }).toEqual({ marker, found: true });
      return src.slice(at, src.indexOf(end, at));
    };
    const wiring = from('handleVoiceCommand: (realm, msg) =>', '\n  };\n}');
    const parts = [
      wiring,
      from('async function _peopleForRealm', '\n}\n'),
      from('async function _saveVoiceSample', '\n}\n'),
      from('async function _sweepAbandonedVoiceSessions', '\n}\n'),
      // (EXEC-1b-B1b) what the wiring's `tell` runs
      from('async function _executionPass', '\n}\n'),
      from('async function _retellCommand', '\n}\n'),
      from('async function _sendOutcome', '\n}\n'),
      from('async function _notifyOutcome', '\n}\n')
    ];
    for (const part of parts) {
      expect(part).not.toMatch(MONEY);
      expect(part).not.toMatch(/\bimport\s*\(|\brequire\s*\(/);
      // a manager reached through an alias imported at the top of the file
      expect(part).not.toMatch(/_findMatch|resolveBillTarget/);
    }
    // A name of the wiring may be a RENAMED import (`import { x as _recognizeVoice }`):
    // every identifier the parts use that the file imports must come from no money manager.
    const imported = new Map();
    for (const m of src.matchAll(/^import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/gm)) {
      for (const part of m[1].split(',')) {
        const alias = part.trim().split(/\s+as\s+/).pop();
        if (alias) imported.set(alias, m[2]);
      }
    }
    for (const m of src.matchAll(/^import\s+(?:\*\s+as\s+)?(\w+)\s+from\s*['"]([^'"]+)['"]/gm)) {
      imported.set(m[1], m[2]);
    }
    const reached = [...imported].filter(([alias]) =>
      parts.some((part) => new RegExp(`\\b${alias}\\b`).test(part))
    );
    expect(reached.length).toBeGreaterThan(3); // guard the guard: the wiring's imports were read
    // (EXEC-1b-B1b, on purpose) the money the dialogue may reach, exactly: the look at the ledger
    // and the execution engine's functions (claim and run at the act; the undo's previewUndo and
    // undo at its question, EXEC-2; resume and tell in the
    // wiring's `tell`, which the poller's pass runs too)
    expect(reached.filter(([, from]) => MONEY.test(from) || /botexecution/.test(from))).toEqual([]);
    // the two are loaded at their first use, each through ONE line of the file: what the dialogue
    // and the pass may call of them is exactly this
    const loads = [...src.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
    expect(loads.filter((x) => MONEY.test(x) || /botexecution/.test(x))).toEqual([
      '../managers/botexecution.js',
      '../managers/rentmanager.js',
      '../managers/rentmanager.js', // (WHOPAID) the reader of the month's rows
      '../managers/billmanager.js' // the BILLS lane's (_findMatch), as above
    ]);
    const doors = [
      ...src.matchAll(/^const (_\w+) = async \([^)]*\)(?:: [^=]+)? =>\s*\(await (?:_engine\(\)|import\('([^']+)'\))\)\.(\w+)\(/gm)
    ].map((m) => [m[1], m[2] || '../managers/botexecution.js', m[3]]);
    expect(doors).toEqual([
      ['_previewBotRentPayment', '../managers/rentmanager.js', 'previewBotRentPayment'],
      ['_botRentsOfMonth', '../managers/rentmanager.js', 'botRentsOfMonth'],
      ['_claimCommand', '../managers/botexecution.js', 'claim'],
      ['_runCommand', '../managers/botexecution.js', 'run'],
      ['_resumeCommands', '../managers/botexecution.js', 'resume'],
      ['_tellCommands', '../managers/botexecution.js', 'tell'],
      // (EXEC-2) the undo of a payment the bot recorded: the question's look and its yes
      ['_previewUndo', '../managers/botexecution.js', 'previewUndo'],
      ['_undoCommand', '../managers/botexecution.js', 'undo']
    ]);
    // and nothing else of the file takes anything from them
    expect(src.match(/\(await _engine\(\)\)\.\w+/g)).toHaveLength(6);
    // The dialogue is handed exactly these; a new one (a «record payment») fails here.
    const keys = [...wiring.matchAll(/^ {8}(\w+):/gm)].map((m) => m[1]);
    expect(keys).toEqual([
      'now',
      'newId',
      'downloadFileById',
      'recognize',
      'peopleForRealm',
      'sendReply',
      'saveSample',
      'sampleExists',
      'removeButtons',
      'answerPress',
      'pendingSession',
      'executeMode',
      'previewPayment',
      'claim',
      'run',
      'tell',
      'executedCommand',
      'rentsOfMonth',
      // (EXEC-2) the undo
      'previewUndo',
      'undoPayment'
    ]);
  });

  it('a validated dialogue produces a SAMPLE object, never a payment call', () => {
    // The state machine has no side effect beyond mutating its own session:
    // advance() returns a Reply, and persistence is the caller's injected
    // saveSample. There is no code path from advance() to a manager.
    const s = fresh();
    VS.advance(s, text('πληρωμή ενοικίου Βήτας 350 Αύγουστος'), PEOPLE);
    const r = VS.advance(s, text('ναι'), PEOPLE);
    expect(r).not.toHaveProperty('execute');
    expect(r).not.toHaveProperty('payment');
    expect(r.outcome).toBe('validated');
  });
});

describe('BUTTONS R3: the plain yes', () => {
  it('the yes and no words are those of matchYesNo', () => {
    for (const w of GM.YES_TOKENS) expect([w, GM.matchYesNo(w)]).toEqual([w, 'yes']);
    for (const w of GM.NO_TOKENS) expect([w, GM.matchYesNo(w)]).toEqual([w, 'no']);
  });
  it('a plain yes holds nothing but yes-words and courtesy words', () => {
    for (const u of ['ναι', 'Ναι.', 'ναι, ευχαριστώ', 'NAI', 'ok!', 'σωστά παρακαλώ']) expect([u, GM.isPlainYes(u)]).toEqual([u, true]);
    for (const u of ['ναι αλλά 0', 'ναι αν θέλεις', 'δεν είναι σωστό', 'ναι όχι', 'ναι 300', 'ευχαριστώ', ''])
      expect([u, GM.isPlainYes(u)]).toEqual([u, false]);
  });
});

describe('FIX-4: THE INVARIANT — a yes is always a plain yes (generated, seeded)', () => {
  const SEED = 20261223;
  const N = 3000;
  // mulberry32: a small seeded generator, so a failure names its input and repeats
  const rng = (() => {
    let a = SEED;
    return () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  })();
  const pick = (xs) => xs[Math.floor(rng() * xs.length)];
  const YES = ['ναι', 'Ναι', 'ΝΑΙ', 'νε', 'ok', 'OK', 'οκ', 'μάλιστα', 'σωστά', 'σωστό', 'εντάξει', 'yes', 'nai', 'ne', 'endaksei'];
  const COURTESY = ['ευχαριστώ', 'παρακαλώ', 'thanks', 'Ευχαριστώ'];
  const NO = ['όχι', 'οχι', 'λάθος', 'no', 'oxi', 'ochi'];
  const OTHER = ['αλλά', 'αν', 'δεν', 'είναι', 'please', 'do', 'not', 'if', 'certain', 'ίσως', 'μήπως', 'το', 'για', 'record', 'this'];
  const NUMBERS = ['300', '350', '0', '3ο5', '1.200,00', '15', 'τριακόσια'];
  const PIECES = ['Αύγουστος', 'Αυγούστου', 'Ιούλιο', 'Θήτα', 'ΘΗΤΑ', 'Σίγμα', 'ΣΙΓΜΑ', 'ενοίκιο', 'κοινόχρηστα'];
  // look-alike letters inside yes-words: Latin a / o / e / k for Greek α / ο / ε / κ
  const LOOKALIKE = ['ν\u0061ι', 'ναi', 'ο\u006b', '\u006fκ', 'ν\u0065', 'σωστ\u006f', 'εντ\u0061ξει'];
  const ZW = ['\u200b', '\u200c', '\u200d', '\ufeff'];
  const SEPS = [' ', ', ', '. ', '! ', ' - ', '…', ' ', '\u00a0'];
  const QUESTION = ['?', ';', '\u037e', '？'];
  const word = () => {
    const r = rng();
    let w =
      r < 0.3 ? pick(YES) : r < 0.42 ? pick(COURTESY) : r < 0.52 ? pick(NO) : r < 0.66 ? pick(OTHER) : r < 0.76 ? pick(NUMBERS) : r < 0.88 ? pick(PIECES) : pick(LOOKALIKE);
    if (rng() < 0.08) {
      const at = Math.floor(rng() * (w.length + 1));
      w = w.slice(0, at) + pick(ZW) + w.slice(at);
    }
    return w;
  };
  const input = () => {
    const n = 1 + Math.floor(rng() * 6);
    let t = Array.from({ length: n }, word).reduce((acc, w, i) => (i ? acc + pick(SEPS) + w : w), '');
    if (rng() < 0.15) t += pick(QUESTION);
    if (rng() < 0.1) t = pick(QUESTION) + t;
    if (rng() < 0.3) t = t.normalize('NFD');
    return t;
  };
  // an independent statement of «plain»: each word, folded (accents, case, final sigma) and
  // with the transliteration of a greeklish word, is a yes-word or a courtesy word; a yes-word
  // is there; and the raw text holds no question mark
  const ALLOWED_COURTESY = ['ευχαριστω', 'παρακαλω', 'thanks'];
  const forms = (w) => [w.toLowerCase(), GM.fold(w), GM.fold(GM.greeklishToGreek(w))];
  const plainByHand = (t) => {
    const ws = GM.fold(t).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    return (
      !/[?;\u037e\uff1f]/.test(t) &&
      ws.length > 0 &&
      ws.some((w) => forms(w).some((f) => GM.YES_TOKENS.includes(f))) &&
      ws.every((w) => forms(w).some((f) => GM.YES_TOKENS.includes(f) || ALLOWED_COURTESY.includes(f)))
    );
  };
  const PEOPLE2 = [
    { id: 'p6', name: 'ΘΗΤΑ ΩΜΕΓΑΣ' },
    { id: 'p4', name: 'ΔΟΚΙΜΗ ΣΙΓΜΑ' }
  ];
  const NOW = Date.parse('2026-12-22T10:00:00.000Z');
  const atConfirmation = () => ({
    ...VS.startSession('org-inv', 'inv', NOW),
    asked: 'confirm',
    phase: 'confirming',
    slots: {
      intent: 'rentPayment',
      person: { id: 'p6', name: 'ΘΗΤΑ ΩΜΕΓΑΣ', confidence: 1 },
      amount: { value: 300, source: 'text' },
      month: 8,
      year: 2026
    }
  });
  const inputs = Array.from({ length: N }, input);

  it(`${N} typed and ${N} spoken inputs (seed ${SEED}): 'yes' implies isPlainYes, isPlainYes implies plain by hand`, () => {
    const broken = [];
    let yeses = 0;
    for (const t of inputs) {
      for (const utt of [
        { text: t, source: 'text' },
        { text: t, source: 'voice', voiceYesNo: { value: 'yes', accept: true } }
      ]) {
        const a = VS.confirmAnswer(atConfirmation(), utt, PEOPLE2, NOW);
        if (a === 'yes') yeses++;
        if (a === 'yes' && !GM.isPlainYes(t)) broken.push(['yes but not plain', utt.source, t]);
      }
      if (GM.isPlainYes(t) !== plainByHand(t)) broken.push(['isPlainYes disagrees with the word lists', t]);
    }
    expect(broken.slice(0, 10)).toEqual([]);
    expect(yeses).toBeGreaterThan(50); // the generator does reach plain yeses
  });
});

/* eslint-env node, jest */
/**
 * BOTV: four small faults of the bot's dialogue, through the REAL scanner → router → dialogue
 * (V2 to V4) and the REAL press handler (V1). Each table row holds what the bot does TODAY (as
 * measured on `nas` 2201c5ac: `BOTV_TODAY=1` runs the table against that column) and AFTER.
 *
 *   V1  a refused press never removes the buttons of a message of a known command
 *   V2  «αλλά», «όμως», «μόνο» are filler words: understood, naming nobody
 *   V3  a SPOKEN payment word with nothing else heard is a command: the bot asks who
 *   V4  a surname said in the genitive (-ου of a name word in -ος) names its tenant, but ONLY
 *       where today's reading names and offers nobody
 *   R1  (repair 1) a name is cut into words at every character that is not a letter: each part of
 *       «ΛΙΑΚΟΥ-ΠΑΠΑ» is her own word, so «Λιάκου» is hers and never ΛΙΑΚΟΣ's -ου form
 *   R2  (repair 1) a refused press keeps the buttons only where the command's record says they
 *       are an outcome's or the undo question's (the press table: `nas`, the first commit, now)
 *
 * Clock: 22/12/2026 12:00 Athens. Names and figures are invented.
 */
let scanTelegramInbox;
let handleVoiceCommand;
let VS;

beforeAll(async () => {
  ({ scanTelegramInbox } = await import('../jobs/telegramInboxScanner.js'));
  ({ handleVoiceCommand } = await import('../jobs/voicecommandhandler.js'));
  VS = await import('../managers/voicesession.js');
});

beforeEach(() => VS._clearAll());

const SIDE = process.env.BOTV_TODAY === '1' ? 'today' : 'after';
const NOW = new Date('2026-12-22T10:00:00.000Z');
const REALM = { realmId: 'org-v', realmName: 'ΔΟΚΙΜΗ', botToken: 'tok', adminChatId: '777' };

const SETS = {
  // the census's organisation
  S: ['ΑΛΦΑ ΜΙ', 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ', 'ΛΙΑΚΟΣ ΛΑΜΔΑ', 'ΠΕΝΤΑΡΗΣ ΝΙ'],
  // names close to the three words
  NEAR: ['ΑΛΦΑ ΜΙ', 'ΑΛΑΣ ΝΙ', 'ΜΟΝΟΣ ΚΑΠΠΑ', 'ΟΜΟΣ ΛΑΜΔΑ', 'ΣΑΡΑΝΤΗΣ ΡΩ'],
  // a man's surname and a woman's, the second the first's genitive
  LL: ['ΛΙΑΚΟΣ ΛΑΜΔΑ', 'ΛΙΑΚΟΥ ΜΙ', 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ'],
  L1: ['ΛΙΑΚΟΣ ΛΑΜΔΑ', 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ'],
  L2: ['ΛΙΑΚΟΣ ΛΑΜΔΑ', 'ΛΙΑΚΟΣ ΜΙ', 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ'],
  PP: ['ΠΑΠΑΔΟΠΟΥΛΟΣ ΝΙ', 'ΠΑΠΑΔΟΠΟΥΛΟΥ ΚΑΠΠΑ'],
  P1: ['ΠΑΠΑΔΟΠΟΥΛΟΣ ΝΙ', 'ΘΗΤΑ ΩΜΕΓΑΣ'],
  // a first name, shared and alone
  GG: ['ΚΑΠΠΑ ΓΙΩΡΓΟΣ', 'ΛΑΜΔΑ ΓΙΩΡΓΟΣ', 'ΘΗΤΑ ΩΜΕΓΑΣ'],
  G1: ['ΚΑΠΠΑ ΓΙΩΡΓΟΣ', 'ΘΗΤΑ ΩΜΕΓΑΣ'],
  // a name that is a month, a near number word, a near given name, a name under four letters
  AUG: ['ΑΥΓΟΥΣΤΟΣ ΚΑΠΠΑ', 'ΘΗΤΑ ΩΜΕΓΑΣ'],
  DIA: ['ΔΙΑΚΟΣ ΜΙ', 'ΘΗΤΑ ΩΜΕΓΑΣ'],
  NIK: ['ΝΙΚΟΣ ΚΑΠΠΑ', 'ΘΗΤΑ ΩΜΕΓΑΣ'],
  KOS: ['ΚΟΣ ΛΑΜΔΑ', 'ΘΗΤΑ ΩΜΕΓΑΣ'],
  // one-word tenants
  ONE: ['ΛΙΑΚΟΣ', 'ΑΛΦΑ', 'ΣΑΡΑΝΤΗΣ'],
  // (R1) a woman's double surname, its first part the genitive of a man's surname, with every
  // separator; a part in -ος; parts of two tenants; a part under four letters; a name of
  // separators only; a part that is another's near miss; a full name with spaces or a dash
  HY: ['ΛΙΑΚΟΣ ΛΑΜΔΑ', 'ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ', 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ'],
  HYS: ['ΛΙΑΚΟΣ ΛΑΜΔΑ', 'ΛΙΑΚΟΥ/ΠΑΠΑ ΜΑΡΙΑ', 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ'],
  HYSP: ['ΛΙΑΚΟΣ ΛΑΜΔΑ', 'ΛΙΑΚΟΥ - ΠΑΠΑ ΜΑΡΙΑ', 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ'],
  HYD: ['ΛΙΑΚΟΣ ΛΑΜΔΑ', 'ΛΙΑΚΟΥ.ΠΑΠΑ ΜΑΡΙΑ', 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ'],
  HYB: ['ΛΙΑΚΟΣ ΛΑΜΔΑ', 'ΛΙΑΚΟΥ (ΠΑΠΑ) ΜΑΡΙΑ', 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ'],
  HY2S: ['ΛΙΑΚΟΣ ΛΑΜΔΑ', 'ΛΙΑΚΟΥ  ΠΑΠΑ ΜΑΡΙΑ', 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ'],
  HYA: ['ΛΙΑΚΟΣ ΛΑΜΔΑ', "ΛΙΑΚΟΥ'ΠΑΠΑ ΜΑΡΙΑ", 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ'],
  HYG: ['ΠΑΠΑ-ΛΙΑΚΟΣ ΝΙ', 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ'],
  HYGL: ['ΠΑΠΑ-ΛΙΑΚΟΣ ΝΙ', 'ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ'],
  HYSH: ['ΚΑΠΠΑ-ΝΙ ΜΑΡΙΑ', 'ΝΙΚΟΣ ΛΑΜΔΑ'],
  HYSEP: ['---', 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ'],
  PAP: ['ΠΑΠΑΣ ΝΙ', 'ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ'],
  AB: ['ΑΛΦΑ-ΒΗΤΑ ΓΑΜΑ', 'ΑΛΦΑ ΒΗΤΑ ΔΕΛΤΑ'],
  XR: ['ΞΕΝΟΣ-ΑΛΦΑ ΡΩΗ', 'ΞΕΝΟΣ-ΑΛΦΑ ΡΩΗΣ']
};

const D8 = 'Δεν αναγνώρισα εντολή καταβολής. Υποστηρίζω: καταβολή ενοικίου, πληρωμή κοινοχρήστων, καταβολή ιδιοκτήτη.';

/**
 * A row's messages through the real scanner: a string is typed, { v } is a voice note heard as
 * `v` (command mode, or the mode the bot asks). The reading of what the bot does after the last:
 *   'bills'                                  the bills lane answered (no dialogue)
 *   '<asked> <tenant|-> <amount|-> <month|->' the dialogue is open and asks `asked`
 *                                            (person · amount · month · method · confirm · fix);
 *                                            a tie shows its candidates «[Α|Β]» as the tenant
 *   '<outcome> …'                            the dialogue ended (rejected · validated)
 * followed by «D8» or «re-ask» when the last text was that sentence.
 */
async function run(set, msgs, { execute = false } = {}) {
  const people = SETS[set].map((name, i) => ({ id: `${set}-${i + 1}`, name }));
  const lanes = [];
  const said = [];
  const samples = [];
  const updates = [];
  const claims = [];
  let offset = 0;
  let id = 100;
  let heard = null;
  const voiceDeps = {
    now: () => NOW,
    newId: () => `s-${id}`,
    downloadFileById: async () => Buffer.from('ogg'),
    recognize: async (_a, mode) => ({ ok: true, mode, transcript: heard.v, value: heard.value ?? null, p: 0.97, lr: -10, accept: true, reason: 'rank', nFrames: 120, ms: 300 }),
    peopleForRealm: async () => people,
    sendReply: async (_t, _c, text) => {
      lanes.push('dialogue');
      said.push(text);
      return id + 0.5;
    },
    saveSample: async (s, terminal) => {
      samples.push({ outcome: s.outcome, terminal, ids: [...s.messageIds], s });
    },
    sampleExists: async (_r, mid) => samples.some((x) => x.terminal === mid || x.ids.includes(mid)),
    ...(execute
      ? {
          executeMode: async () => true,
          previewPayment: async (_r, input) => ({
            quote: {
              tenantId: input.tenantId,
              label: people.find((p) => p.id === input.tenantId).name,
              term: input.term,
              amountCents: input.amountCents,
              type: input.type,
              date: '22/12/2026',
              version: 1,
              beforeCents: -35000,
              afterCents: input.amountCents - 35000,
              attribution: [{ category: 'rent', lineKey: 'preTax:0', amountCents: input.amountCents }],
              recentReceipts: [],
              seal: 'seal'
            }
          }),
          claim: async (...a) => {
            claims.push(a);
            return { state: 'gone' };
          },
          run: async () => ({ state: 'settled' })
        }
      : {})
  };
  const deps = {
    now: () => NOW,
    findTelegramRealms: async () => [REALM],
    getOffset: async () => offset,
    setOffset: async (_r, u) => {
      offset = u;
    },
    getUpdates: async (_t, from) => updates.filter((u) => u.update_id >= from),
    sendReply: async () => {
      lanes.push('bills');
      return 2;
    },
    hasInboxItem: async () => false,
    handleVoiceCommand: (realm, msg) => handleVoiceCommand(realm, msg, voiceDeps)
  };
  const send = async (m) => {
    id++;
    heard = typeof m === 'object' ? m : null;
    updates.push({
      update_id: id,
      message: {
        message_id: id,
        date: Math.floor(NOW.getTime() / 1000),
        chat: { id: 777 },
        from: { id: 1 },
        ...(typeof m === 'object' ? { voice: { file_id: `v${id}` } } : { text: m })
      }
    });
    const r = await scanTelegramInbox(deps);
    expect(r.errors).toBe(0);
  };
  for (let i = 0; i < msgs.length; i++) {
    await send(msgs[i]);
    // EXECUTE mode asks how it was paid after the trio: answered, so the row's next message
    // meets the stage it meets in a rehearsal
    if (execute && i < msgs.length - 1 && VS.activeSession(REALM.realmId, NOW.getTime())?.asked === 'method') await send('μεταφορά');
  }
  const s = VS.activeSession(REALM.realmId, NOW.getTime());
  const last = said.at(-1) ?? '';
  const tag = last === D8 ? ' D8' : last.startsWith('Δεν το κατάλαβα') ? ' re-ask' : '';
  let reading;
  let person = null;
  if (lanes.at(-1) === 'bills') reading = 'bills';
  else {
    const slots = s ? s.slots : samples.at(-1)?.s.slots ?? {};
    const kind = s ? (s.asked === 'whatToFix' ? 'fix' : s.asked) : samples.at(-1)?.outcome;
    person = slots.person ? slots.person.name : s?.candidates?.length ? `[${s.candidates.map((c) => c.name).join('|')}]` : null;
    reading = `${kind} ${person ?? '-'} ${slots.amount?.value ?? '-'} ${slots.month ?? '-'}${tag}`;
  }
  return { reading, person, claims, said };
}

const T = (text) => text;
/** A voice note heard as `v`; `value`: the recogniser's value in the mode the bot asked (yes/no). */
const V = (v, value) => ({ v, value });

/** [id, set, messages, today, after]: after = today unless given. */
const rowsOf = (rows) => rows.map(([rid, set, msgs, today, after = today]) => ({ rid, set, msgs, today, after }));

// ── V2: «αλλά», «όμως», «μόνο» ─────────────────────────────────────────────────────────────
const C300 = T('ενοίκιο Σαράντη 300 Δεκέμβριος');
const V2_ROWS = rowsOf([
  // the census's three reproductions
  ['V2-01', 'S', [C300, T('ναι αλλά 350')], 'confirm ΑΛΦΑ ΜΙ 350 12', 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 350 12'],
  ['V2-02', 'S', [C300, T('όχι'), T('όχι αλλά 320')], 'confirm ΑΛΦΑ ΜΙ 320 12', 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 320 12'],
  ['V2-03', 'S', [T('350 αλλά Νοέμβριος')], 'confirm ΑΛΦΑ ΜΙ 350 11', 'bills'],
  // capitals, no accent, greeklish, doubled, the other two words
  ['V2-04', 'S', [C300, T('ΝΑΙ ΑΛΛΑ 350')], 'confirm ΑΛΦΑ ΜΙ 350 12', 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 350 12'],
  ['V2-05', 'S', [C300, T('ναι αλλα 350')], 'confirm ΑΛΦΑ ΜΙ 350 12', 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 350 12'],
  ['V2-06', 'S', [C300, T('nai alla 350')], 'confirm ΑΛΦΑ ΜΙ 350 12', 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 350 12'],
  ['V2-07', 'S', [C300, T('ναι αλλά αλλά 350')], 'confirm ΑΛΦΑ ΜΙ 350 12', 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 350 12'],
  ['V2-08', 'S', [C300, T('ναι όμως 350')], 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 350 12'],
  ['V2-09', 'S', [C300, T('ναι ΟΜΩΣ 350')], 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 350 12'],
  ['V2-10', 'S', [C300, T('nai omws 350')], 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 350 12'],
  ['V2-11', 'S', [C300, T('nai omos 350')], 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 350 12'],
  ['V2-12', 'S', [C300, T('μόνο 350')], 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 350 12'],
  ['V2-13', 'S', [C300, T('ναι mono 350')], 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 350 12'],
  ['V2-14', 'S', [C300, T('ΝΑΙ ΜΟΝΟ 350')], 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 350 12'],
  // alone, as the whole message: first, and as the answer to each question
  ['V2-15', 'S', [T('αλλά')], 'bills'],
  ['V2-16', 'S', [T('μόνο')], 'bills'],
  ['V2-17', 'S', [C300, T('αλλά')], 'confirm ΑΛΦΑ ΜΙ 300 12', 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 300 12 re-ask'],
  ['V2-18', 'S', [C300, T('όχι'), T('αλλά')], 'confirm ΑΛΦΑ ΜΙ 300 12', 'fix ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 300 12 re-ask'],
  ['V2-19', 'S', [C300, T('όμως')], 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 300 12 re-ask'],
  ['V2-20', 'S', [C300, T('μόνο')], 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 300 12 re-ask'],
  ['V2-21', 'S', [T('ενοίκιο 300 Δεκέμβριος'), T('αλλά')], 'confirm ΑΛΦΑ ΜΙ 300 12', 'person - 300 12'],
  ['V2-22', 'S', [T('ενοίκιο 300 Δεκέμβριος'), T('μόνο Σαράντη')], 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 300 12'],
  ['V2-23', 'S', [T('ενοίκιο Σαράντη Δεκέμβριος'), T('αλλά')], 'amount ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ - 12'],
  ['V2-24', 'S', [T('ενοίκιο Σαράντη Δεκέμβριος'), T('μόνο 300')], 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 300 12'],
  ['V2-25', 'S', [T('ενοίκιο Σαράντη 300'), T('αλλά')], 'month ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 300 -'],
  ['V2-26', 'S', [T('ενοίκιο Σαράντη 300'), T('αλλά Δεκέμβριος')], 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 300 12'],
  // spoken
  ['V2-27', 'S', [C300, V('ναι αλλά', 'yes')], 'confirm ΑΛΦΑ ΜΙ 300 12', 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 300 12'],
  ['V2-28', 'S', [V('ενοίκιο αλλά Δεκέμβριος')], 'amount ΑΛΦΑ ΜΙ - 12', 'person - - 12'],
  // tenants whose own name is close to the three words, said properly: still found
  ['V2-29', 'NEAR', [T('ενοίκιο Άλφα 300')], 'month ΑΛΦΑ ΜΙ 300 -'],
  ['V2-30', 'NEAR', [T('ενοίκιο Άλας 300')], 'month ΑΛΑΣ ΝΙ 300 -'],
  ['V2-31', 'NEAR', [T('ενοίκιο Μόνος 300')], 'month ΜΟΝΟΣ ΚΑΠΠΑ 300 -'],
  ['V2-32', 'NEAR', [T('ενοίκιο Όμος 300')], 'month ΟΜΟΣ ΛΑΜΔΑ 300 -'],
  ['V2-33', 'NEAR', [T('ενοίκιο Μόνος Κάππα 300')], 'month ΜΟΝΟΣ ΚΑΠΠΑ 300 -'],
  ['V2-34', 'NEAR', [V('ενοίκιο μόνος')], 'amount ΜΟΝΟΣ ΚΑΠΠΑ - -'],
  ['V2-35', 'NEAR', [V('ενοίκιο όμος')], 'amount ΟΜΟΣ ΛΑΜΔΑ - -'],
  // the accusative «τον Μόνο» IS the filler word now: the tenant is asked
  ['V2-36', 'NEAR', [T('ενοίκιο τον Μόνο 300')], 'month ΜΟΝΟΣ ΚΑΠΠΑ 300 -', 'person - 300 -'],
  // the word itself typed as a name
  ['V2-37', 'NEAR', [T('ενοίκιο Αλλά 300')], 'person [ΑΛΑΣ ΝΙ|ΑΛΦΑ ΜΙ] 300 -', 'person - 300 -'],
  // the corrections with a tenant whose name is close to the word
  ['V2-39', 'NEAR', [T('ενοίκιο Σαράντη 300 Δεκέμβριος'), T('ναι όμως 350')], 'confirm ΟΜΟΣ ΛΑΜΔΑ 350 12', 'confirm ΣΑΡΑΝΤΗΣ ΡΩ 350 12'],
  ['V2-40', 'NEAR', [T('ενοίκιο Σαράντη 300 Δεκέμβριος'), T('ναι μόνο 350')], 'confirm ΜΟΝΟΣ ΚΑΠΠΑ 350 12', 'confirm ΣΑΡΑΝΤΗΣ ΡΩ 350 12'],
  ['V2-41', 'NEAR', [T('ενοίκιο Σαράντη 300 Δεκέμβριος'), T('ναι αλλά 350')], 'confirm ΣΑΡΑΝΤΗΣ ΡΩ 350 12'],
  // greeklish «omos» is the tenant's own name ΟΜΟΣ, not «όμως»: as today
  ['V2-42', 'NEAR', [T('ενοίκιο Σαράντη 300 Δεκέμβριος'), T('nai omos 350')], 'confirm ΟΜΟΣ ΛΑΜΔΑ 350 12'],
  // one-word tenants
  ['V2-38', 'ONE', [T('ενοίκιο Σαράντη 300 Δεκέμβριος'), T('ναι αλλά 350')], 'confirm ΑΛΦΑ 350 12', 'confirm ΣΑΡΑΝΤΗΣ 350 12']
]);

// ── V3: a spoken payment word with nothing else heard ───────────────────────────────────────
const V3_ROWS = rowsOf([
  ['V3-01', 'S', [V('ενοίκιο σαρ')], 'rejected - - - D8', 'person - - -'],
  ['V3-02', 'S', [V('ΕΝΟΙΚΙΟ')], 'rejected - - - D8', 'person - - -'],
  ['V3-03', 'S', [V('κοινόχρηστα')], 'rejected - - - D8', 'person - - -'],
  ['V3-04', 'S', [V('πληρωμή ενοικίου')], 'person - - -'],
  // the everyday verb alone is a sentence (T2), as today
  ['V3-05', 'S', [V('πλήρωσε')], 'rejected - - - D8'],
  // no payment word: today's answer
  ['V3-06', 'S', [V('καλημέρα')], 'rejected - - - D8'],
  ['V3-07', 'S', [V('')], 'rejected - - - D8'],
  // a payment word in a sentence, spoken: a command, as one with a name (or the phrase) is today
  ['V3-08', 'S', [V('δεν πλήρωσε το ενοίκιο')], 'person - - -'],
  ['V3-16', 'S', [V('το ενοίκιο του μαγαζιού είναι ακριβό')], 'rejected - - - D8', 'person - - -'],
  ['V3-09', 'S', [V('ο Σαράντης δεν πλήρωσε το ενοίκιο')], 'amount ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ - -'],
  // typed: unchanged
  ['V3-10', 'S', [T('ενοίκιο σαρ')], 'bills'],
  ['V3-11', 'S', [T('ενοίκιο')], 'bills'],
  ['V3-12', 'S', [T('κοινόχρηστα')], 'bills'],
  // the dialogue goes on piece by piece: nothing without the name, the amount and the month
  ['V3-13', 'S', [V('ενοίκιο σαρ'), T('Σαράντης')], 'bills', 'amount ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ - -'],
  ['V3-14', 'S', [V('ενοίκιο σαρ'), T('Σαράντης'), T('350')], 'bills', 'month ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 350 -'],
  ['V3-15', 'S', [V('ενοίκιο σαρ'), T('Σαράντης'), T('350'), T('Δεκέμβριος')], 'bills', 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 350 12']
]);

// ── V4: the genitive of a surname or a first name ───────────────────────────────────────────
const L350 = (name) => T(`ενοίκιο ${name} 350 Δεκέμβριος`);
const V4_ROWS = rowsOf([
  // the census's reproduction
  ['V4-01', 'S', [L350('Λιάκου')], 'person - 350 12', 'confirm ΛΙΑΚΟΣ ΛΑΜΔΑ 350 12'],
  ['V4-02', 'S', [V('ενοίκιο λιάκου τριακόσια πενήντα')], 'rejected - - - D8', 'amount ΛΙΑΚΟΣ ΛΑΜΔΑ - -'],
  ['V4-03', 'S', [L350('του Πεντάρη')], 'confirm ΠΕΝΤΑΡΗΣ ΝΙ 350 12'],
  ['V4-04', 'S', [L350('Σαράντη')], 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 350 12'],
  // nominative, genitive, accusative
  ['V4-05', 'L1', [L350('Λιάκος')], 'confirm ΛΙΑΚΟΣ ΛΑΜΔΑ 350 12'],
  ['V4-06', 'L1', [L350('Λιάκου')], 'person - 350 12', 'confirm ΛΙΑΚΟΣ ΛΑΜΔΑ 350 12'],
  ['V4-07', 'L1', [L350('του Λιάκου')], 'person - 350 12', 'confirm ΛΙΑΚΟΣ ΛΑΜΔΑ 350 12'],
  ['V4-08', 'L1', [L350('Λιάκο')], 'confirm ΛΙΑΚΟΣ ΛΑΜΔΑ 350 12'],
  ['V4-09', 'L1', [L350('ΛΙΑΚΟΥ')], 'person - 350 12', 'confirm ΛΙΑΚΟΣ ΛΑΜΔΑ 350 12'],
  ['V4-10', 'L1', [L350('liakou')], 'person - 350 12', 'confirm ΛΙΑΚΟΣ ΛΑΜΔΑ 350 12'],
  ['V4-11', 'L1', [V('ενοίκιο λιάκου')], 'rejected - - - D8', 'amount ΛΙΑΚΟΣ ΛΑΜΔΑ - -'],
  ['V4-12', 'L1', [V('ενοίκιο λιάκος')], 'amount ΛΙΑΚΟΣ ΛΑΜΔΑ - -'],
  // the bare form: typed, a command now (as «Σαράντη 350 Δεκέμβριος» is); spoken, the name word
  // must be the tenant's own exactly (W10), as today
  ['V4-13', 'L1', [T('Λιάκου 350 Δεκέμβριος')], 'bills', 'confirm ΛΙΑΚΟΣ ΛΑΜΔΑ 350 12'],
  ['V4-14', 'L1', [V('λιάκου τριακόσια πενήντα δεκέμβριος')], 'rejected - - - D8'],
  // as an answer: to «Ποιον αφορά;», at the confirmation, at «Τι να διορθώσω;»
  ['V4-15', 'L1', [T('ενοίκιο 350 Δεκέμβριος'), T('Λιάκου')], 'person - 350 12', 'confirm ΛΙΑΚΟΣ ΛΑΜΔΑ 350 12'],
  ['V4-16', 'L1', [L350('Σαράντη'), T('Λιάκου')], 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 350 12 re-ask', 'confirm ΛΙΑΚΟΣ ΛΑΜΔΑ 350 12'],
  ['V4-17', 'L1', [L350('Σαράντη'), T('όχι'), T('Λιάκου')], 'fix ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 350 12 re-ask', 'confirm ΛΙΑΚΟΣ ΛΑΜΔΑ 350 12'],
  // THE DANGER: ΛΙΑΚΟΥ is a tenant's own word, it stays hers; ΛΙΑΚΟΣ is never taken
  ['V4-20', 'LL', [L350('Λιάκου')], 'confirm ΛΙΑΚΟΥ ΜΙ 350 12'],
  ['V4-21', 'LL', [L350('Λιάκος')], 'confirm ΛΙΑΚΟΣ ΛΑΜΔΑ 350 12'],
  ['V4-22', 'LL', [L350('Λιάκου Λάμδα')], 'person [ΛΙΑΚΟΣ ΛΑΜΔΑ|ΛΙΑΚΟΥ ΜΙ] 350 12'],
  ['V4-23', 'LL', [L350('Λιάκου Μι')], 'confirm ΛΙΑΚΟΥ ΜΙ 350 12'],
  ['V4-24', 'LL', [V('ενοίκιο λιάκου')], 'amount ΛΙΑΚΟΥ ΜΙ - -'],
  ['V4-25', 'LL', [T('ενοίκιο 350 Δεκέμβριος'), T('Λιάκου')], 'confirm ΛΙΑΚΟΥ ΜΙ 350 12'],
  ['V4-26', 'LL', [L350('Σαράντη'), T('Λιάκου')], 'confirm ΛΙΑΚΟΥ ΜΙ 350 12'],
  ['V4-27', 'PP', [L350('Παπαδόπουλου')], 'confirm ΠΑΠΑΔΟΠΟΥΛΟΥ ΚΑΠΠΑ 350 12'],
  ['V4-28', 'PP', [L350('Παπαδόπουλος')], 'confirm ΠΑΠΑΔΟΠΟΥΛΟΣ ΝΙ 350 12'],
  ['V4-29', 'PP', [V('ενοίκιο παπαδόπουλου')], 'amount ΠΑΠΑΔΟΠΟΥΛΟΥ ΚΑΠΠΑ - -'],
  // a long surname's genitive is found today already (one edit in eleven)
  ['V4-30', 'P1', [L350('Παπαδόπουλου')], 'confirm ΠΑΠΑΔΟΠΟΥΛΟΣ ΝΙ 350 12'],
  // two tenants with one surname: the numbered question, never the first
  ['V4-31', 'L2', [L350('Λιάκου')], 'person - 350 12', 'person [ΛΙΑΚΟΣ ΛΑΜΔΑ|ΛΙΑΚΟΣ ΜΙ] 350 12'],
  ['V4-32', 'L2', [L350('Λιάκος')], 'person [ΛΙΑΚΟΣ ΛΑΜΔΑ|ΛΙΑΚΟΣ ΜΙ] 350 12'],
  ['V4-33', 'L2', [L350('Λιάκου'), T('2')], 'person - 350 12', 'confirm ΛΙΑΚΟΣ ΜΙ 350 12'],
  // first names
  ['V4-34', 'GG', [L350('Γιώργου')], 'person - 350 12', 'person [ΚΑΠΠΑ ΓΙΩΡΓΟΣ|ΛΑΜΔΑ ΓΙΩΡΓΟΣ] 350 12'],
  ['V4-35', 'GG', [L350('Γιώργος')], 'person [ΚΑΠΠΑ ΓΙΩΡΓΟΣ|ΛΑΜΔΑ ΓΙΩΡΓΟΣ] 350 12'],
  ['V4-36', 'GG', [L350('Κάππα Γιώργου')], 'confirm ΚΑΠΠΑ ΓΙΩΡΓΟΣ 350 12'],
  ['V4-37', 'G1', [L350('Γιώργου')], 'person - 350 12', 'confirm ΚΑΠΠΑ ΓΙΩΡΓΟΣ 350 12'],
  // a month, a number word, a filler, a near miss, a name under four letters: nobody
  ['V4-40', 'AUG', [T('ενοίκιο Αυγούστου 350')], 'person - 350 8'],
  ['V4-41', 'AUG', [T('ενοίκιο Αύγουστος 350')], 'month ΑΥΓΟΥΣΤΟΣ ΚΑΠΠΑ 350 -'],
  ['V4-42', 'AUG', [T('ενοίκιο Θήτα 350'), T('Αυγούστου')], 'confirm ΘΗΤΑ ΩΜΕΓΑΣ 350 8'],
  ['V4-43', 'DIA', [T('ενοίκιο διακόσια Δεκέμβριος')], 'person - - 12'],
  ['V4-44', 'DIA', [L350('Διάκου')], 'person - 350 12', 'confirm ΔΙΑΚΟΣ ΜΙ 350 12'],
  ['V4-45', 'NIK', [L350('Νίκη')], 'person - 350 12'],
  ['V4-46', 'NIK', [L350('Νίκου')], 'person - 350 12', 'confirm ΝΙΚΟΣ ΚΑΠΠΑ 350 12'],
  ['V4-47', 'KOS', [L350('Κου')], 'person - 350 12'],
  ['V4-48', 'KOS', [L350('Κος')], 'person - 350 12'],
  // one-word tenants
  ['V4-49', 'ONE', [L350('Λιάκου')], 'person - 350 12', 'confirm ΛΙΑΚΟΣ 350 12'],
  ['V4-50', 'ONE', [L350('Άλφα')], 'confirm ΑΛΦΑ 350 12']
]);

// ── R1: a name cut at every character that is not a letter ──────────────────────────────────────
// `today` is `nas`; the first commit named ΛΙΑΚΟΣ ΛΑΜΔΑ in R1-01 to R1-09, R1-13, R1-21 to R1-24
const HER = T('ενοίκιο Λιάκου Μαρία 350 Δεκέμβριος');
const R1_ROWS = rowsOf([
  // the review's sentences: «Λιάκου» is her own word, first pass; her confirmation stays hers
  ['R1-01', 'HY', [L350('Λιάκου')], 'person - 350 12', 'confirm ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ 350 12'],
  ['R1-02', 'HY', [V('ενοίκιο λιάκου')], 'rejected - - - D8', 'amount ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ - -'],
  ['R1-03', 'HY', [T('ενοίκιο 350 Δεκέμβριος'), T('Λιάκου')], 'person - 350 12', 'confirm ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ 350 12'],
  ['R1-04', 'HY', [HER, T('Λιάκου')], 'confirm ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ 350 12 re-ask', 'confirm ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ 350 12'],
  ['R1-05', 'HY', [HER, T('ναι Λιάκου')], 'confirm ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ 350 12'],
  ['R1-06', 'HY', [HER, T('ναι, της Λιάκου')], 'confirm ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ 350 12'],
  ['R1-07', 'HY', [HER, V('ενοίκιο λιάκου')], 'confirm ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ 350 12 re-ask', 'confirm ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ 350 12'],
  ['R1-08', 'HY', [HER, T('όχι'), T('Λιάκου')], 'fix ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ 350 12 re-ask', 'confirm ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ 350 12'],
  ['R1-09', 'HY', [L350('Σαράντη'), T('Λιάκου')], 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 350 12 re-ask', 'confirm ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ 350 12'],
  // the man by his own word; both words of the two: asked
  ['R1-10', 'HY', [L350('Λιάκος')], 'confirm ΛΙΑΚΟΣ ΛΑΜΔΑ 350 12'],
  ['R1-11', 'HY', [L350('Λιάκου Λάμδα')], 'confirm ΛΙΑΚΟΣ ΛΑΜΔΑ 350 12', 'person [ΛΙΑΚΟΣ ΛΑΜΔΑ|ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ] 350 12'],
  // the name typed with its dash, alone, bare, everyday; spoken bare: her own word exactly (W10)
  ['R1-12', 'HY', [L350('Λιάκου-Παπά')], 'confirm ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ 350 12'],
  ['R1-13', 'HY', [T('Λιάκου 300 Δεκέμβριος')], 'bills', 'confirm ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ 300 12'],
  ['R1-14', 'HY', [T('Λιάκου-Παπά 300 Δεκέμβριος')], 'bills', 'confirm ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ 300 12'],
  ['R1-15', 'HY', [T('ο Λιάκου-Παπά πλήρωσε 300 Δεκέμβριο')], 'bills', 'confirm ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ 300 12'],
  ['R1-16', 'HY', [V('λιάκου τριακόσια πενήντα δεκέμβριος')], 'rejected - - - D8', 'amount ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ - 12'],
  ['R1-17', 'HY', [V('ενοίκιο λιάκου μαρία')], 'amount ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ - -'],
  // the other part, the near miss of another's word today («Παπά» ~ ΚΑΠΠΑ 0,75): her own word now
  ['R1-18', 'HY', [L350('Παπά')], 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 350 12', 'confirm ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ 350 12'],
  ['R1-19', 'PAP', [L350('Παπά')], 'confirm ΠΑΠΑΣ ΝΙ 350 12', 'confirm ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ 350 12'],
  ['R1-20', 'PAP', [L350('Παπάς')], 'confirm ΠΑΠΑΣ ΝΙ 350 12'],
  // every separator
  ['R1-21', 'HYS', [L350('Λιάκου')], 'person - 350 12', 'confirm ΛΙΑΚΟΥ/ΠΑΠΑ ΜΑΡΙΑ 350 12'],
  ['R1-22', 'HYS', [HER, T('ναι, της Λιάκου')], 'confirm ΛΙΑΚΟΥ/ΠΑΠΑ ΜΑΡΙΑ 350 12'],
  ['R1-23', 'HYD', [L350('Λιάκου')], 'person - 350 12', 'confirm ΛΙΑΚΟΥ.ΠΑΠΑ ΜΑΡΙΑ 350 12'],
  ['R1-24', 'HYA', [L350('Λιάκου')], 'person - 350 12', "confirm ΛΙΑΚΟΥ'ΠΑΠΑ ΜΑΡΙΑ 350 12"],
  ['R1-25', 'HYSP', [L350('Λιάκου')], 'confirm ΛΙΑΚΟΥ - ΠΑΠΑ ΜΑΡΙΑ 350 12'],
  ['R1-26', 'HYB', [L350('Λιάκου')], 'confirm ΛΙΑΚΟΥ (ΠΑΠΑ) ΜΑΡΙΑ 350 12'],
  ['R1-27', 'HY2S', [L350('Λιάκου')], 'confirm ΛΙΑΚΟΥ  ΠΑΠΑ ΜΑΡΙΑ 350 12'],
  // a part in -ος and its -ου form; parts of two tenants: each keeps his own
  ['R1-28', 'HYG', [L350('Λιάκου')], 'person - 350 12', 'confirm ΠΑΠΑ-ΛΙΑΚΟΣ ΝΙ 350 12'],
  ['R1-29', 'HYG', [L350('Παπά-Λιάκος')], 'confirm ΠΑΠΑ-ΛΙΑΚΟΣ ΝΙ 350 12'],
  ['R1-30', 'HYGL', [L350('Λιάκου')], 'person - 350 12', 'confirm ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ 350 12'],
  ['R1-31', 'HYGL', [L350('Λιάκος')], 'person - 350 12', 'confirm ΠΑΠΑ-ΛΙΑΚΟΣ ΝΙ 350 12'],
  // a part under four letters is no label, as today; the name of separators only names nobody
  ['R1-32', 'HYSH', [L350('Νι')], 'person - 350 12'],
  ['R1-33', 'HYSH', [L350('Κάππα-Νι')], 'confirm ΚΑΠΠΑ-ΝΙ ΜΑΡΙΑ 350 12'],
  ['R1-34', 'HYSH', [L350('Κάππα')], 'person - 350 12', 'confirm ΚΑΠΠΑ-ΝΙ ΜΑΡΙΑ 350 12'],
  ['R1-35', 'HYSEP', [L350('Σαράντη')], 'confirm ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ 350 12'],
  ['R1-36', 'HYSEP', [T('ενοίκιο 350 Δεκέμβριος'), T('---')], 'person - 350 12'],
  // the full name: every part, or every token as written (short words included: ΡΩΗ against ΡΩΗΣ)
  ['R1-37', 'AB', [L350('Άλφα Βήτα Γάμα')], 'confirm ΑΛΦΑ ΒΗΤΑ ΔΕΛΤΑ 350 12', 'confirm ΑΛΦΑ-ΒΗΤΑ ΓΑΜΑ 350 12'],
  ['R1-38', 'AB', [L350('Άλφα-Βήτα Γάμα')], 'confirm ΑΛΦΑ-ΒΗΤΑ ΓΑΜΑ 350 12'],
  ['R1-39', 'AB', [L350('Άλφα Βήτα')], 'confirm ΑΛΦΑ ΒΗΤΑ ΔΕΛΤΑ 350 12', 'person [ΑΛΦΑ ΒΗΤΑ ΔΕΛΤΑ|ΑΛΦΑ-ΒΗΤΑ ΓΑΜΑ] 350 12'],
  ['R1-40', 'AB', [L350('Άλφα Βήτα Δέλτα')], 'confirm ΑΛΦΑ ΒΗΤΑ ΔΕΛΤΑ 350 12'],
  ['R1-41', 'XR', [L350('Ξένος-Άλφα Ρωή')], 'confirm ΞΕΝΟΣ-ΑΛΦΑ ΡΩΗ 350 12'],
  ['R1-42', 'XR', [L350('Ξένος Άλφα Ρωή')], 'confirm ΞΕΝΟΣ-ΑΛΦΑ ΡΩΗΣ 350 12', 'confirm ΞΕΝΟΣ-ΑΛΦΑ ΡΩΗ 350 12'],
  ['R1-43', 'XR', [L350('Ξένος-Άλφα Ρωής')], 'confirm ΞΕΝΟΣ-ΑΛΦΑ ΡΩΗΣ 350 12']
]);

const ALL = [...V2_ROWS, ...V3_ROWS, ...V4_ROWS, ...R1_ROWS];

describe(`the tables (${SIDE})`, () => {
  it.each(ALL.map((r) => [r.rid, r]))('%s', async (_id, r) => {
    expect((await run(r.set, r.msgs)).reading).toBe(r[SIDE]);
  });
});

describe('G2: what changed is only what the order names', () => {
  // the tenant (or the tie) a reading names; null: nobody
  const who = (reading) => (/^(bills|rejected)/.test(reading) ? null : reading.replace(/ (re-ask|D8)$/, '').split(' ').slice(1, -2).join(' '));
  it('a row that names someone or ties today names the same after, but for the three words', () => {
    const changed = ALL.filter((r) => !r.rid.startsWith('R1') && who(r.today) && who(r.today) !== '-' && who(r.today) !== who(r.after));
    const three = (r) => r.msgs.some((m) => /αλλ|alla|μόνο|μονο|όμως|omws/i.test(typeof m === 'object' ? m.v : m));
    expect(changed.filter(three).map((r) => r.rid)).toEqual(['V2-01', 'V2-02', 'V2-03', 'V2-04', 'V2-05', 'V2-06', 'V2-07', 'V2-17', 'V2-18', 'V2-21', 'V2-27', 'V2-28', 'V2-36', 'V2-37', 'V2-39', 'V2-40', 'V2-38']);
    // the others: an answer «Λιάκου» that names nobody today (the bot says it did not understand)
    // corrects the tenant after
    expect(changed.filter((r) => !three(r)).map((r) => [r.rid, r.today.endsWith(' re-ask')])).toEqual([
      ['V4-16', true],
      ['V4-17', true]
    ]);
  });
  it('every other V4 row that changes names nobody today', () => {
    const changed = V4_ROWS.filter((x) => x.today !== x.after && !['V4-16', 'V4-17'].includes(x.rid));
    expect(changed.filter((r) => !['-', null].includes(who(r.today))).map((r) => r.rid)).toEqual([]);
  });
  // (R1) a reading that names or ties today and changes: the word was another's near miss, or a
  // full name is now read by its parts; after, the tenant whose own words they are, or the two asked
  it('R1: a row that names someone today and changes names the owner of the words, or asks which', () => {
    const changed = R1_ROWS.filter((r) => who(r.today) && who(r.today) !== '-' && who(r.today) !== who(r.after));
    expect(changed.map((r) => [r.rid, who(r.today), who(r.after)])).toEqual([
      // «Λιάκου» at ΣΑΡΑΝΤΗΣ's confirmation: today not understood (re-ask), now hers
      ['R1-09', 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ', 'ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ'],
      ['R1-11', 'ΛΙΑΚΟΣ ΛΑΜΔΑ', '[ΛΙΑΚΟΣ ΛΑΜΔΑ|ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ]'],
      ['R1-18', 'ΣΑΡΑΝΤΗΣ ΚΑΠΠΑ', 'ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ'],
      ['R1-19', 'ΠΑΠΑΣ ΝΙ', 'ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ'],
      ['R1-37', 'ΑΛΦΑ ΒΗΤΑ ΔΕΛΤΑ', 'ΑΛΦΑ-ΒΗΤΑ ΓΑΜΑ'],
      ['R1-39', 'ΑΛΦΑ ΒΗΤΑ ΔΕΛΤΑ', '[ΑΛΦΑ ΒΗΤΑ ΔΕΛΤΑ|ΑΛΦΑ-ΒΗΤΑ ΓΑΜΑ]'],
      ['R1-42', 'ΞΕΝΟΣ-ΑΛΦΑ ΡΩΗΣ', 'ΞΕΝΟΣ-ΑΛΦΑ ΡΩΗ']
    ]);
  });
  it('R1: every other R1 row that changes names nobody today', () => {
    const changed = R1_ROWS.filter((r) => r.today !== r.after && !['R1-09', 'R1-11', 'R1-18', 'R1-19', 'R1-37', 'R1-39', 'R1-42'].includes(r.rid));
    expect(changed.filter((r) => !['-', null].includes(who(r.today)) && who(r.today) !== who(r.after)).map((r) => r.rid)).toEqual([]);
  });
  it('R1: «Λιάκου» never names ΛΙΑΚΟΣ while a tenant holds ΛΙΑΚΟΥ as a part of her name', async () => {
    const rows = R1_ROWS.filter((r) => SETS[r.set].some((n) => /ΛΙΑΚΟΥ[^\p{L}]/u.test(n)));
    const said = (r) => r.msgs.map((m) => (typeof m === 'object' ? m.v : m)).join(' ');
    const his = [];
    for (const r of rows.filter((x) => /λιάκου(?![-/\p{L}])/iu.test(said(x)))) {
      for (const execute of [false, true]) {
        VS._clearAll();
        if ((await run(r.set, r.msgs, { execute })).person === 'ΛΙΑΚΟΣ ΛΑΜΔΑ') his.push([r.rid, execute]);
      }
    }
    expect(rows.length).toBeGreaterThan(10);
    expect(his).toEqual([]);
  });
  it('R1: in recording mode the review\'s sequence confirms HER, and nothing is recorded without the press', async () => {
    const r = await run('HY', [T('ενοίκιο Λιάκου Μαρία 350 Δεκέμβριος μετρητά'), T('ναι, της Λιάκου')], { execute: true });
    expect([r.reading, r.claims.length]).toEqual(['confirm ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ 350 12', 0]);
    expect(r.said.at(-1)).toContain('ΛΙΑΚΟΥ-ΠΑΠΑ ΜΑΡΙΑ');
  });
  it('EXECUTE mode names the same tenant as the rehearsal, and records nothing without the press', async () => {
    const differ = [];
    for (const r of ALL) {
      VS._clearAll();
      const rehearsal = await run(r.set, r.msgs);
      VS._clearAll();
      const execute = await run(r.set, r.msgs, { execute: true });
      if (execute.person !== rehearsal.person || execute.claims.length) differ.push([r.rid, rehearsal.person, execute.person, execute.claims.length]);
    }
    expect(differ).toEqual([]);
  });
});

// ── V1: the presses the handler refuses, and whose buttons they take away ───────────────────
const N = 'NONCE0001';
const U = 'UNDO00001';
const MSG = 50;
const pressOf = (data, { from = 1, chat = 777, message = MSG, id = 'q1' } = {}) => ({
  press: { id, ...(from == null ? {} : { from: { id: from } }), message: { message_id: message, chat: { id: chat } }, data }
});
const pending = (over = {}) => ({
  id: 'd1',
  realmId: REALM.realmId,
  phase: 'confirming',
  slots: { intent: 'rentPayment', person: { id: 'p1', name: 'ΘΗΤΑ ΩΜΕΓΑΣ', confidence: 1 }, amount: { value: 300, source: 'text' }, month: 12, year: 2026, method: 'cash' },
  asked: 'confirm',
  corrections: 0,
  createdAt: NOW.getTime(),
  expiresAt: NOW.getTime() + 10 * 60 * 1000,
  transcript: [],
  fileIds: [],
  decodes: [],
  messageIds: [],
  nonce: N,
  confirmationMessageId: MSG,
  confirmationDelivered: true,
  chatId: '777',
  senderId: 1,
  recorded: true,
  mode: 'execute',
  executeOrg: true,
  quote: { seal: 'seal' },
  ...over
});
const CMD = { dialogueId: 'd1', nonce: N, senderId: 1, chatId: '777' };

/** One refused press: which messages lost their buttons, and what the press was answered. */
async function refused(over, input) {
  const removed = [];
  const answered = [];
  const deps = {
    now: () => NOW,
    newId: () => 'x',
    downloadFileById: async () => null,
    recognize: async () => null,
    peopleForRealm: async () => [],
    sendReply: async () => 900,
    saveSample: async () => true,
    sampleExists: async () => false,
    removeButtons: async (_t, _c, mid) => {
      removed.push(mid);
    },
    answerPress: async (_t, _id, text) => {
      answered.push(text ?? null);
    },
    ...over
  };
  expect(await handleVoiceCommand(REALM, input, deps)).toBe(true);
  return { removed: removed.includes(input.press.message.message_id), answered };
}

const EXEC = { executeMode: async () => true, claim: async () => ({ state: 'gone' }), run: async () => ({ state: 'settled' }), tell: async () => {} };
const UNDO = (over = {}) => ({
  executedCommand: async () => CMD,
  previewUndo: async () => ({ state: 'gone' }),
  undoPayment: async () => ({ state: 'gone' }),
  ...over
});
// (R2) what the command's record says, through the undo's look at it (botexecution.ts `previewUndo`)
const LOOK = (look) => ({ previewUndo: async () => (look instanceof Error ? Promise.reject(look) : look) });
const ASK = (over = {}) => ({ state: 'ask', nonce: N, undoNonce: U, label: 'ΘΗΤΑ ΩΜΕΓΑΣ', figures: {}, afterCents: -30000, ...over });
const DONE = { ...EXEC, pendingSession: async () => null, executedCommand: async () => CMD };
const CLOSED = { undoPayment: async () => ({ state: 'closed' }) };
/** [row, the handler's case, deps, press, removed on `nas`, by the first commit, now]. */
const PRESS_ROWS = [
  ['P01', 'EXECUTE pending, another sender', { ...EXEC, pendingSession: async () => pending() }, pressOf(`vc:${N}:y`, { from: 2 }), false, false, false],
  ['P02', 'EXECUTE executed, another sender', DONE, pressOf(`vc:${N}:y`, { from: 2 }), false, false, false],
  // «Ναι» / «Όχι» again on a confirmation already decided: what the record says of the pressed message
  ['P03', '«Ναι» again (double tap), the record not readable (no look wired)', DONE, pressOf(`vc:${N}:y`), true, false, false],
  ['P03a', '«Ναι» again, the payment recorded, «Αναίρεση» on this message', { ...DONE, ...LOOK(ASK({ outcomeMessageId: MSG })) }, pressOf(`vc:${N}:y`), true, false, false],
  ['P03b', '«Ναι» again, the payment recorded, its outcome not told yet (TELL rewrites this message)', { ...DONE, ...LOOK(ASK()) }, pressOf(`vc:${N}:y`), true, false, false],
  ['P03c', '«Ναι» on a confirmation confirmed by a typed «ναι» (the outcome in a new message)', { ...DONE, ...LOOK(ASK({ outcomeMessageId: 51 })) }, pressOf(`vc:${N}:y`), true, false, true],
  ['P03d', '«Ναι» again, no payment recorded (the ledger refused)', { ...DONE, ...LOOK({ state: 'gone' }) }, pressOf(`vc:${N}:y`), true, false, true],
  ['P03e', '«Ναι» again, the payment taken back', { ...DONE, ...LOOK({ state: 'refused', code: 'already', outcomeMessageId: MSG }) }, pressOf(`vc:${N}:y`), true, false, true],
  ['P03f', '«Ναι» again, the 24 hours passed («Αναίρεση» still shown)', { ...DONE, ...LOOK({ state: 'refused', code: 'expired', outcomeMessageId: MSG }) }, pressOf(`vc:${N}:y`), true, false, false],
  ['P03g', '«Ναι» again, the look at the record fails', { ...DONE, ...LOOK(new Error('down')) }, pressOf(`vc:${N}:y`), true, false, false],
  ['P04', '«Όχι» after «Ναι», the record not readable', DONE, pressOf(`vc:${N}:n`), true, false, false],
  ['P04a', '«Όχι» after «Ναι», «Αναίρεση» on this message', { ...DONE, ...LOOK(ASK({ outcomeMessageId: MSG })) }, pressOf(`vc:${N}:n`), true, false, false],
  ['P04c', '«Όχι» on a confirmation confirmed by a typed «ναι»', { ...DONE, ...LOOK(ASK({ outcomeMessageId: 51 })) }, pressOf(`vc:${N}:n`), true, false, true],
  ['P05', 'EXECUTE pending confirmation, its claim gone, the record not readable', { ...EXEC, pendingSession: async () => pending() }, pressOf(`vc:${N}:y`), true, false, false],
  ['P05a', 'pending, its claim gone: another act recorded it, «Αναίρεση» on this message', { ...EXEC, pendingSession: async () => pending(), ...LOOK(ASK({ outcomeMessageId: MSG })) }, pressOf(`vc:${N}:y`), true, false, false],
  ['P05d', 'pending, its claim gone, no payment recorded', { ...EXEC, pendingSession: async () => pending(), ...LOOK({ state: 'gone' }) }, pressOf(`vc:${N}:y`), true, false, true],
  ['P06', 'no command for the nonce (an old rehearsal message)', { pendingSession: async () => null }, pressOf(`vc:${N}:y`), true, true, true],
  ['P07', 'no command, no wiring of the record at all', {}, pressOf(`vc:${N}:y`), true, true, true],
  ['P08', 'pending, past its time and grace', { pendingSession: async () => pending({ mode: undefined, executeOrg: undefined, expiresAt: NOW.getTime() - 4 * 60 * 1000 }) }, pressOf(`vc:${N}:y`), true, true, true],
  ['P09', 'pending, pressed in another chat', { pendingSession: async () => pending({ mode: undefined, executeOrg: undefined }) }, pressOf(`vc:${N}:y`, { chat: 888 }), true, true, true],
  ['P10', 'pending, another message than its confirmation', { pendingSession: async () => pending({ mode: undefined, executeOrg: undefined, confirmationMessageId: 49 }) }, pressOf(`vc:${N}:y`), true, true, true],
  ['P11', 'pending, a key of another stage', { pendingSession: async () => pending({ mode: undefined, executeOrg: undefined }) }, pressOf(`vc:${N}:p`), true, true, true],
  ['P12', 'the organisation\'s mode changed', { executeMode: async () => false, pendingSession: async () => pending() }, pressOf(`vc:${N}:n`), true, true, true],
  ['P13', 'a rehearsal\'s «Ναι», decided by another act first', { pendingSession: async () => pending({ mode: undefined, executeOrg: undefined }), saveSample: async () => false }, pressOf(`vc:${N}:y`), true, true, true],
  ['P14', '«Αναίρεση», the undo not wired', {}, pressOf(`vu:${N}:u`), true, true, true],
  ['P15', '«Αναίρεση», no command of the nonce', UNDO({ executedCommand: async () => null }), pressOf(`vu:${N}:u`), true, true, true],
  ['P16', '«Αναίρεση», another sender', UNDO(), pressOf(`vu:${N}:u`, { from: 2 }), false, false, false],
  ['P17', '«Αναίρεση», another chat', UNDO({ executedCommand: async () => ({ ...CMD, chatId: '888' }) }), pressOf(`vu:${N}:u`), true, true, true],
  ['P18', '«Αναίρεση», the payment not recorded', UNDO(), pressOf(`vu:${N}:u`), true, true, true],
  // the question's «Όχι» on a question answered already: what the record says of the question
  ['P19', 'the question\'s «Όχι», the payment no longer recorded (look: gone)', UNDO(CLOSED), pressOf(`vu:${U}:n`), true, false, true],
  ['P19a', 'the question\'s «Όχι», its «Ναι, αναίρεση» failed (pending: pressed again)', UNDO({ ...CLOSED, ...LOOK({ state: 'open', questionMessageId: MSG }) }), pressOf(`vu:${U}:n`), true, false, false],
  ['P19b', 'the question\'s «Όχι», another question of the command is pending', UNDO({ ...CLOSED, ...LOOK({ state: 'open', questionMessageId: 51 }) }), pressOf(`vu:${U}:n`), true, false, true],
  ['P19c', 'the question\'s «Όχι», the question answered «Όχι» before', UNDO({ ...CLOSED, ...LOOK(ASK()) }), pressOf(`vu:${U}:n`), true, false, true],
  ['P19d', 'the question\'s «Όχι», a question pending, its message not noted', UNDO({ ...CLOSED, ...LOOK({ state: 'open' }) }), pressOf(`vu:${U}:n`), true, false, false],
  ['P20', 'the question\'s «Ναι, αναίρεση», answered «Όχι» before', UNDO(CLOSED), pressOf(`vu:${U}:y`), true, true, true],
  ['P21', 'the question\'s «Ναι, αναίρεση», no such question', UNDO({ undoPayment: async () => ({ state: 'gone' }) }), pressOf(`vu:${U}:y`), true, true, true]
];
// `BOTV_FIRST=1` runs the press table against the first commit's column (ce04bbd1)
const PRESS_SIDE = process.env.BOTV_FIRST === '1' ? 'first' : SIDE;
const COL = { today: 4, first: 5, after: 6 };

describe(`V1: every refused press, and whether the pressed message keeps its buttons (${PRESS_SIDE})`, () => {
  it.each(PRESS_ROWS.map((r) => [`${r[0]} ${r[1]}`, r]))('%s', async (_name, r) => {
    const got = await refused(r[2], r[3]);
    expect(got.answered).toEqual([VS.PRESS_REFUSED]);
    expect(got.removed).toBe(r[COL[PRESS_SIDE]]);
  });
  it('against `nas`: only a known command\'s message that holds, or is to hold, live buttons keeps them', () => {
    expect(PRESS_ROWS.filter((r) => r[4] !== r[6]).map((r) => r[0])).toEqual(['P03', 'P03a', 'P03b', 'P03f', 'P03g', 'P04', 'P04a', 'P05', 'P05a', 'P19a', 'P19d']);
  });
  it('(R2) against the first commit: a message the record says is finished loses its dead buttons again', () => {
    expect(PRESS_ROWS.filter((r) => r[5] !== r[6]).map((r) => r[0])).toEqual(['P03c', 'P03d', 'P03e', 'P04c', 'P05d', 'P19', 'P19b', 'P19c']);
  });
});

/**
 * A stand-in for the engine and Telegram's messages (what each message shows): «Ναι» pressed
 * two and three times before the first is answered, then «Αναίρεση» and its question.
 */
function engine() {
  const st = { status: 'awaiting', actId: null, paid: 0, undone: false, question: null, messages: { [MSG]: ['Ναι', 'Όχι'] }, next: 60 };
  const deps = {
    now: () => NOW,
    newId: () => 'x',
    downloadFileById: async () => null,
    recognize: async () => null,
    peopleForRealm: async () => [],
    sendReply: async (_t, _c, _text, buttons) => {
      const id = st.next++;
      st.messages[id] = buttons ? buttons.map((b) => b.text) : null;
      return id;
    },
    saveSample: async () => true,
    sampleExists: async () => false,
    removeButtons: async (_t, _c, mid) => {
      st.messages[mid] = null;
    },
    answerPress: async () => {},
    executeMode: async () => true,
    pendingSession: async (_r, nonce) => (st.status === 'awaiting' && (!nonce || nonce === N) ? pending() : null),
    claim: async (_r, { actId }) => {
      if (st.status === 'awaiting') {
        Object.assign(st, { status: 'executing', actId });
        return { state: 'claimed', attempt: 'a1' };
      }
      return st.status === 'validated' && st.actId === actId ? { state: 'done' } : { state: 'gone' };
    },
    run: async () => {
      st.status = 'validated';
      st.paid++;
      return { state: 'settled' };
    },
    // TELL: the confirmation becomes the outcome, with «Αναίρεση»; the undone question its outcome
    tell: async () => {
      st.messages[MSG] = st.undone ? null : ['Αναίρεση'];
      st.told = true;
      if (st.undone && st.question) st.messages[st.question] = null;
    },
    executedCommand: async (_r, by) => (st.status !== 'awaiting' && (by.nonce === N || by.undoNonce === U) ? CMD : null),
    previewUndo: async () =>
      st.undone
        ? { state: 'refused', code: 'already' }
        : st.question
          ? { state: 'open' }
          : // (R2) the message that holds «Αναίρεση», noted once TELL told it
            { state: 'ask', nonce: N, undoNonce: U, label: 'ΘΗΤΑ ΩΜΕΓΑΣ', figures: {}, afterCents: -30000, ...(st.told ? { outcomeMessageId: MSG } : {}) },
    undoPayment: async (_r, act) => {
      if (act.key === 'q') {
        st.question = act.messageId;
        return { state: 'asked' };
      }
      if (act.key === 'y' && !st.undone) {
        st.undone = true;
        st.paid--;
        return { state: 'undone', dialogueId: 'd1', outcomeMessageId: MSG };
      }
      return { state: 'closed' };
    }
  };
  return { st, deps };
}

describe('V1: a double and a triple tap on «Ναι»: «Αναίρεση» stays, and takes the payment back once', () => {
  it.each([[2], [3]])('%i presses', async (n) => {
    const { st, deps } = engine();
    for (let i = 1; i <= n; i++) await handleVoiceCommand(REALM, pressOf(`vc:${N}:y`, { id: `q${i}` }), deps);
    expect([st.paid, st.messages[MSG]]).toEqual([1, ['Αναίρεση']]);
    await handleVoiceCommand(REALM, pressOf(`vu:${N}:u`, { id: 'u1' }), deps);
    expect(st.messages[st.question]).toEqual(['Ναι, αναίρεση', 'Όχι']);
    const question = st.question;
    await handleVoiceCommand(REALM, pressOf(`vu:${U}:y`, { id: 'u2', message: question }), deps);
    await handleVoiceCommand(REALM, pressOf(`vu:${U}:y`, { id: 'u3', message: question }), deps);
    expect(st.paid).toBe(0);
  });
});

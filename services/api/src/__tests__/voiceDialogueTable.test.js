/* eslint-env node, jest */
/**
 * The forty typed inputs of the dialogue census (S01 to S40), driven the way the census
 * probe drove them: a fake Telegram update → the REAL scanner → the REAL router → the REAL
 * dialogue, with in-memory Telegram, people and sample store. Every row starts with no
 * dialogue open; «S15.3» is the third message of S15.
 *
 * Each row states the lane that answered (the dialogue, or the bills lane's text reply),
 * the EXACT text of the reply, and the samples the scenario left. The organisation's clock
 * is 22/12/2026 12:00 Athens time. A month without a year is December 2026 or one of the two
 * months after it when it is one of those (Ιανουάριος → 2027), otherwise its most recent past
 * occurrence (Μάιος → 2026, Αύγουστος → 2026).
 *
 * Names are invented.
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

// 22/12/2026 12:00 in Athens.
const NOW = new Date('2026-12-22T10:00:00.000Z');
const REALM = { realmId: 'org-t', realmName: 'ΔΟΚΙΜΗ', botToken: 'tok', adminChatId: '777' };
const PEOPLE = [
  { id: 'p1', name: 'ΚΑΠΠΑ ΓΕΩΡΓΙΟΣ' },
  { id: 'p2', name: 'ΚΑΠΠΑ ΜΑΡΙΑ' },
  { id: 'p3', name: 'ΛΑΜΔΑ ΙΟΥΛΙΑ' },
  { id: 'p4', name: 'ΔΟΚΙΜΗ ΣΙΓΜΑ' },
  { id: 'p5', name: 'ΖΗΤΑ ΜΑΡΤΙΝΟΣ' },
  { id: 'p6', name: 'ΘΗΤΑ ΩΜΕΓΑΣ' }
];

const NB = '\u00a0';
const RENT = 'καταβολή ενοικίου';
const COMMON = 'πληρωμή κοινοχρήστων';
const OWNER = 'καταβολή ιδιοκτήτη';
const D1 = (act, name, amount, month) =>
  `Επιβεβαιώστε: ${act} — ${name}, ${amount}${NB}€, ${month}. Πατήστε «Ναι» ή «Όχι», ή απαντήστε γραπτά ή φωνητικά. ` +
  'Δοκιμαστική λειτουργία: δεν θα καταχωρηθεί τίποτα αυτόματα.';
const D2 = 'Ποιον αφορά; Πείτε ή γράψτε το όνομα.';
const D3 =
  'Ποιο είναι το ποσό; Πείτε σκέτο το ποσό (π.χ. «τριακόσια πενήντα») ή γράψτε το με ψηφία (π.χ. 350 ή 80,50).';
const D4 = 'Για ποιον μήνα;';
const D5 =
  'Καταγράφηκε ως δείγμα επικύρωσης. (Δοκιμαστική λειτουργία — καμία καταβολή δεν καταχωρήθηκε στην εφαρμογή.)';
const D6 =
  'Τι να διορθώσω; Στείλτε το σωστό στοιχείο — όνομα, ποσό ή μήνα (γραπτά ή φωνητικά).';
const B1 =
  'Έλαβα το μήνυμα, αλλά δεν αναγνώρισα εντολή. Για καταβολή ενοικίου γράψτε ή πείτε π.χ. «ενοίκιο Βήτας 350 Αύγουστος». ' +
  'Για λογαριασμό, στείλτε τον ως ΑΡΧΕΙΟ ή φωτογραφία.';

const dlg = (text) => ['dialogue', text];
const bills = ['bills', B1];
const THETA_300_AUG = dlg(D1(RENT, 'ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Αύγουστος 2026'));

/** One organisation's chat: Telegram, the bills lane's replies and the sample store, in memory. */
function chat() {
  const replies = [];
  const samples = [];
  const updates = [];
  let offset = 0;
  let nextId = 101;
  const voiceDeps = {
    now: () => NOW,
    newId: () => `s-${nextId}`,
    downloadFileById: async () => {
      throw new Error('no audio in the typed table');
    },
    recognize: async () => {
      throw new Error('no audio in the typed table');
    },
    peopleForRealm: async () => PEOPLE,
    sendReply: async (_t, _c, text) => {
      replies.push(['dialogue', text]);
      // Telegram numbers the bot's message after every message it had received; the fixtures'
      // own numbers are fixed, so the fake's number sits between them (BUTTONS R1)
      return nextId - 0.5;
    },
    saveSample: async (s, terminal) => {
      samples.push({
        outcome: s.outcome,
        terminal,
        intent: s.slots.intent,
        person: s.slots.person?.name,
        amount: s.slots.amount?.value,
        month: s.slots.month,
        year: s.slots.year,
        messageIds: [...(s.messageIds || [])]
      });
    },
    sampleExists: async (_r, id) =>
      samples.some((x) => x.terminal === id || x.messageIds.includes(id))
  };
  const deps = {
    now: () => NOW,
    findTelegramRealms: async () => [REALM],
    getOffset: async () => offset,
    setOffset: async (_r, id) => {
      offset = id;
    },
    getUpdates: async (_t, from) => updates.filter((u) => u.update_id >= from),
    sendReply: async (_t, _c, text) => {
      replies.push(['bills', text]);
      return 8000 + replies.length;
    },
    editReply: async () => {
      throw new Error('a text message never edits an ack');
    },
    hasInboxItem: async () => false,
    createInboxItem: async () => {
      throw new Error('a text message never creates a bill item');
    },
    handleVoiceCommand: (realm, msg) => handleVoiceCommand(realm, msg, voiceDeps)
  };
  return {
    replies,
    samples,
    async say(text) {
      const id = nextId++;
      updates.push({
        update_id: id,
        message: {
          message_id: id,
          date: Math.floor(NOW.getTime() / 1000),
          chat: { id: 777 },
          from: { id: 1 },
          text
        }
      });
      const before = replies.length;
      const r = await scanTelegramInbox(deps);
      expect(r.errors).toBe(0);
      return replies.slice(before);
    }
  };
}

const sample = (outcome, intent, person, amount, month, year) => ({
  outcome,
  intent,
  person,
  amount,
  month,
  year
});

// [id, [messages], [reply per message], [samples left]]
const TABLE = [
  ['S01', ['ενοίκιο Δοκιμή 300 Αύγουστος'], [dlg(D1(RENT, 'ΔΟΚΙΜΗ ΣΙΓΜΑ', '300,00', 'Αύγουστος 2026'))], []],
  [
    'S02',
    ['πληρωμή ενοικίου Θήτα 450 Νοέμβριος', 'ναι'],
    [dlg(D1(RENT, 'ΘΗΤΑ ΩΜΕΓΑΣ', '450,00', 'Νοέμβριος 2026')), dlg(D5)],
    [sample('validated', 'rentPayment', 'ΘΗΤΑ ΩΜΕΓΑΣ', 450, 11, 2026)]
  ],
  ['S03', ['plhrwmh enoikiou Thita 450 Noemvrios'], [dlg(D1(RENT, 'ΘΗΤΑ ΩΜΕΓΑΣ', '450,00', 'Νοέμβριος 2026'))], []],
  ['S04', ['καταβολή ενοικίου Θήτα 80,50 Δεκέμβρη'], [dlg(D1(RENT, 'ΘΗΤΑ ΩΜΕΓΑΣ', '80,50', 'Δεκέμβριος 2026'))], []],
  // CHANGED: «1200 €» → the app's money format.
  ['S05', ['ενοίκιο Θήτα 1.200 Ιανουάριος'], [dlg(D1(RENT, 'ΘΗΤΑ ΩΜΕΓΑΣ', '1.200,00', 'Ιανουάριος 2027'))], []],
  ['S06', ['ενοίκιο Θήτα 100001 Μάιος'], [dlg(D3)], []],
  ['S07', ['ενοίκιο Θήτα τριακόσια Μάιος'], [dlg(D3)], []],
  // CHANGED S08-S12: the everyday forms are commands (were the bills lane's «use the app»).
  // S08 names no month, so the dialogue asks for it (lead's ruling: no month is invented).
  ['S08', ['ο Θήτα πλήρωσε 300'], [dlg(D4)], []],
  ['S09', ['πληρωμή Θήτα 300 Μάιος'], [dlg(D1(RENT, 'ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Μάιος 2026'))], []],
  ['S10', ['νοίκι Θήτα 300 Μάιος'], [dlg(D1(RENT, 'ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Μάιος 2026'))], []],
  ['S11', ['Θήτα 300 Αύγουστος'], [THETA_300_AUG], []],
  ['S12', ['/πληρωμή Θήτα 300 Μάιος'], [dlg(D1(RENT, 'ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Μάιος 2026'))], []],
  // CHANGED S13-S14: a payment word and nothing else is not taken (was D8 + a sample).
  ['S13', ['ενοίκιο'], [bills], []],
  ['S14', ['το ενοίκιο του μαγαζιού είναι ακριβό φέτος'], [bills], []],
  [
    'S15',
    ['ενοίκιο Θήτα', '350', 'Μάη', 'ναι'],
    [dlg(D3), dlg(D4), dlg(D1(RENT, 'ΘΗΤΑ ΩΜΕΓΑΣ', '350,00', 'Μάιος 2026')), dlg(D5)],
    [sample('validated', 'rentPayment', 'ΘΗΤΑ ΩΜΕΓΑΣ', 350, 5, 2026)]
  ],
  // CHANGED: «Μαρία» is the person, not March — the month is asked.
  ['S16', ['ενοίκιο Μαρία 300'], [dlg(D4)], []],
  ['S17', ['ενοίκιο Ζήτα 300'], [dlg(D4)], []],
  // CHANGED: the tie lists the candidates; the full name resolves.
  [
    'S18',
    ['ενοίκιο Κάππα 300 Μάιος', 'Κάππα Μαρία', 'Μαρία'],
    [
      dlg(`${D2}\n1. ΚΑΠΠΑ ΓΕΩΡΓΙΟΣ\n2. ΚΑΠΠΑ ΜΑΡΙΑ`),
      dlg(D1(RENT, 'ΚΑΠΠΑ ΜΑΡΙΑ', '300,00', 'Μάιος 2026')),
      dlg(D1(RENT, 'ΚΑΠΠΑ ΜΑΡΙΑ', '300,00', 'Μάιος 2026'))
    ],
    []
  ],
  // CHANGED (BUTTONS D2): a yes that carries a different piece is a correction: the piece
  // replaces and a new confirmation is sent (was validated with the old 300 / August).
  [
    'S19',
    ['ενοίκιο Θήτα 300 Αύγουστος', 'ναι αλλά 350'],
    [THETA_300_AUG, dlg(D1(RENT, 'ΘΗΤΑ ΩΜΕΓΑΣ', '350,00', 'Αύγουστος 2026'))],
    []
  ],
  [
    'S20',
    ['ενοίκιο Θήτα 300 Αύγουστος', 'ναι, για Ιούλιο'],
    [THETA_300_AUG, dlg(D1(RENT, 'ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Ιούλιος 2026'))],
    []
  ],
  [
    'S21',
    ['ενοίκιο Θήτα 300 Αύγουστος', 'όχι', '400', 'ναι'],
    [THETA_300_AUG, dlg(D6), dlg(D1(RENT, 'ΘΗΤΑ ΩΜΕΓΑΣ', '400,00', 'Αύγουστος 2026')), dlg(D5)],
    [sample('validated', 'rentPayment', 'ΘΗΤΑ ΩΜΕΓΑΣ', 400, 8, 2026)]
  ],
  // CHANGED: «Ιούλιος» changes the month and keeps the tenant (was ΛΑΜΔΑ ΙΟΥΛΙΑ).
  [
    'S22',
    ['ενοίκιο Θήτα 300 Αύγουστος', 'όχι', 'Ιούλιος'],
    [THETA_300_AUG, dlg(D6), dlg(D1(RENT, 'ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Ιούλιος 2026'))],
    []
  ],
  // CHANGED: a new command while the month is asked starts a new dialogue; the old one is
  // stored as abandoned (was merged into «ενοίκιο, ΘΗΤΑ, 300 €, Ιούλιος»).
  [
    'S23',
    ['ενοίκιο Θήτα 300', 'κοινόχρηστα Ζήτα 40 Ιούλιος'],
    [dlg(D4), dlg(D1(COMMON, 'ΖΗΤΑ ΜΑΡΤΙΝΟΣ', '40,00', 'Ιούλιος 2026'))],
    [sample('abandoned', 'rentPayment', 'ΘΗΤΑ ΩΜΕΓΑΣ', 300, undefined, undefined)]
  ],
  [
    'S24',
    ['ενοίκιο Θήτα 300 Αύγουστος', 'κοινόχρηστα Λάμδα 200 Μάρτιος'],
    [THETA_300_AUG, dlg(D1(COMMON, 'ΛΑΜΔΑ ΙΟΥΛΙΑ', '200,00', 'Μάρτιος 2026'))],
    // CHANGED (AMENDMENT 3, W5): another intent at the confirmation is a fresh command, so
    // the old dialogue is stored abandoned; the reply is the same.
    [sample('abandoned', 'rentPayment', 'ΘΗΤΑ ΩΜΕΓΑΣ', 300, 8, 2026)]
  ],
  ['S25', ['γεια σου'], [bills], []],
  ['S26', ['ενοίκιο Θήτα 300', 'γεια σου'], [dlg(D4), dlg(D4)], []],
  ['S27', ['ναι'], [bills], []],
  ['S28', ['ενοίκιο Θήτα Μάιος', '300 όχι 400'], [dlg(D3), dlg(D3)], []],
  // CHANGED: 2026 is the year of August, not the amount (was «2026 €»).
  [
    'S29',
    ['ενοίκιο Θήτα για τον Αύγουστο 2026', '300'],
    [dlg(D3), THETA_300_AUG],
    []
  ],
  ['S30', ['ενοίκιο Θήτα 300 Ιούλιος Αύγουστος'], [dlg(D4)], []],
  [
    'S31',
    ['ενοίκιο Θήτα 300 Αύγουστος', 'nai'],
    [THETA_300_AUG, dlg(D5)],
    [sample('validated', 'rentPayment', 'ΘΗΤΑ ΩΜΕΓΑΣ', 300, 8, 2026)]
  ],
  ['S32', ['καταβολή ιδιοκτήτη Θήτα 500 Μάιος'], [dlg(D1(OWNER, 'ΘΗΤΑ ΩΜΕΓΑΣ', '500,00', 'Μάιος 2026'))], []],
  [
    'S33',
    ['ενοίκιο Θήτα 300 Αύγουστος', 'οκ'],
    [THETA_300_AUG, dlg(D5)],
    [sample('validated', 'rentPayment', 'ΘΗΤΑ ΩΜΕΓΑΣ', 300, 8, 2026)]
  ],
  [
    'S34',
    ['ενοίκιο Θήτα 300 Αύγουστος', 'εντάξει'],
    [THETA_300_AUG, dlg(D5)],
    [sample('validated', 'rentPayment', 'ΘΗΤΑ ΩΜΕΓΑΣ', 300, 8, 2026)]
  ],
  [
    'S35',
    ['ενοίκιο Θήτα 300 Αύγουστος', 'yes'],
    [THETA_300_AUG, dlg(D5)],
    [sample('validated', 'rentPayment', 'ΘΗΤΑ ΩΜΕΓΑΣ', 300, 8, 2026)]
  ],
  ['S36', ['ενοίκιο Θήτα 300 Αύγουστος', 'όχι, λάθος'], [THETA_300_AUG, dlg(D6)], []],
  ['S37', ['ενοίκιο Θήτα 0 Μάιος'], [dlg(D3)], []],
  ['S38', ['ενοίκιο Θήτα 300€ Μάιος'], [dlg(D1(RENT, 'ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Μάιος 2026'))], []],
  ['S39', ['ενοίκιο Θήτα 300 15/5'], [dlg(D3)], []],
  ['S40', ['ενοίκιο Θήτα 300 για τον Μάιο'], [dlg(D1(RENT, 'ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Μάιος 2026'))], []]
];

describe('the forty inputs of the census, through scanner → router → dialogue', () => {
  it('covers S01 to S40', () => {
    expect(TABLE.map((r) => r[0])).toEqual(
      Array.from({ length: 40 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`)
    );
  });

  it.each(TABLE)('%s', async (_id, messages, expectedReplies, expectedSamples) => {
    const c = chat();
    const got = [];
    for (const m of messages) {
      // one reply per message, from the lane that took it
      got.push(...(await c.say(m)));
    }
    expect(got).toEqual(expectedReplies);
    expect(
      c.samples.map(({ outcome, intent, person, amount, month, year }) => ({
        outcome,
        intent,
        person,
        amount,
        month,
        year
      }))
    ).toEqual(expectedSamples);
  });
});

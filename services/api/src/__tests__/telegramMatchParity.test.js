/**
 * The Telegram ingest path and the upload dialog must resolve a bill IDENTICALLY.
 *
 * WHY THIS EXISTS: Slice 4 (`9dffa425`, 2026-07-25) gave the poller a hand-copied
 * reimplementation of `findExpenseByBillingId`, with a comment asserting "same
 * matching rule as parseBills". That was true the day it was written. It became
 * false when the upload path learned to compare the 9-digit body of a ΔΕΗ παροχή
 * (suffix-insensitive), and nothing went red — because the existing scanner suite
 * injects `findMatch` as a stub, so the real matcher was never executed by any
 * test. A bill photographed to the bot then failed to match an expense the SAME
 * bill matched when uploaded.
 *
 * These tests execute the REAL `_findMatch` (via the exported deps factory) so the
 * two surfaces cannot silently diverge again.
 */
import { jest } from '@jest/globals';

// Realm data both matchers read. The expense carries the παροχή with the ΔΕΗ
// check suffix; the incoming bill will normalise to the bare-plus-suffix form and
// a stored bare value must still match — that is the whole point.
// Swappable so one test can present an AMBIGUOUS realm to the same live matchers.
let BUILDINGS = [];
const DEFAULT_BUILDINGS = [
  {
    _id: 'bldg-1',
    name: 'ΟΔΟΣ ΗΤΑ 24',
    // Expense stores the παροχή WITHOUT the check suffix (how E9/manual entry
    // leaves it); the bill prints it WITH the suffix.
    expenses: [
      { _id: 'exp-1', name: 'Ρεύμα κοινοχρήστων', billingId: '999935585' }
    ],
    units: [],
    sharedMeters: []
  },
  {
    _id: 'bldg-2',
    name: 'ΟΔΟΣ ΒΗΤΑ 9',
    expenses: [],
    units: [],
    // A κοινόχρηστος meter — the copied matcher could not see these at all.
    sharedMeters: [
      { provider: 'deh', supplyNumber: '999000777', label: 'Κλιμακοστάσιο' }
    ]
  },
  {
    _id: 'bldg-4',
    name: 'ΟΔΟΣ ΔΕΛΤΑ 7',
    expenses: [],
    // A telecom line and a water supply recorded on APARTMENTS. The matcher used to
    // read `electricitySupplyNumber` alone, so a NOVA or ΕΥΔΑΠ bill for one flat was
    // unmatchable and telecom_private / water_private could never be reached by a
    // real bill — whatever the landlord typed on the apartment.
    units: [
      {
        _id: 'u-tel',
        propertyId: 'prop-tel',
        name: 'Δ1',
        telecomNumber: '999555111'
      },
      {
        _id: 'u-wat',
        propertyId: 'prop-wat',
        name: 'Δ2',
        eydapNumber: '999666222'
      }
    ],
    sharedMeters: []
  },
  {
    _id: 'bldg-3',
    name: 'ΟΔΟΣ ΓΑΜΑ 12',
    expenses: [],
    // An APARTMENT's own παροχή — the third tier. Stored bare, as the E9 import
    // writes it; the bill prints it with the check suffix.
    units: [
      {
        _id: 'u-1',
        propertyId: 'prop-1',
        name: 'Α2',
        electricitySupplyNumber: '999123456'
      }
    ],
    sharedMeters: []
  }
];

// TWO expenses claim one παροχή, and a THIRD building has it as a shared meter.
// The ambiguity must win: the operator decides, and no weaker source is proposed.
const AMBIGUOUS_BUILDINGS = [
  {
    _id: 'amb-X',
    name: 'ΟΔΟΣ ΑΛΦΑ 1',
    expenses: [{ _id: 'x1', name: 'Ρεύμα', billingId: '999935585' }],
    units: [],
    sharedMeters: []
  },
  {
    _id: 'amb-Y',
    name: 'ΟΔΟΣ ΒΗΤΑ 2',
    expenses: [{ _id: 'y1', name: 'Ρεύμα', billingId: '999935585' }],
    units: [],
    sharedMeters: []
  },
  {
    _id: 'amb-Z',
    name: 'ΟΔΟΣ ΓΑΜΑ 3',
    expenses: [],
    units: [],
    sharedMeters: [{ provider: 'deh', supplyNumber: '999935585' }]
  }
];

beforeEach(() => {
  BUILDINGS = DEFAULT_BUILDINGS;
});

let findMatch;
let findExpenseByBillingId;
let findSharedMeter;
let findExpenseMatch;

beforeAll(async () => {
  await jest.unstable_mockModule('@microrealestate/common', () => {
    class ServiceError extends Error {
      constructor(message, statusCode) {
        super(message);
        this.statusCode = statusCode;
      }
    }
    return {
      Collections: {
        Building: { find: () => ({ lean: async () => BUILDINGS }) },
        Realm: { find: () => ({ lean: async () => [] }) },
        TelegramOffset: {},
        InboxItem: {},
        Property: { find: () => ({ lean: async () => [] }) },
        Tenant: { find: () => ({ lean: async () => [] }) }
      },
      logger: { info() {}, warn() {}, error() {}, debug() {} },
      ServiceError,
      Crypto: { encrypt: (v) => v, decrypt: (v) => v },
      Service: {
        getInstance: () => ({
          envConfig: { getValues: () => ({}) },
          createServiceToken: async () => 't'
        })
      },
      Middlewares: {},
      OwnerStatement: { LOIPOI_LABEL: 'ΛΟΙΠΟΙ' },
      BuildingProjection: {},
      ShareBasis: {},
      // telegramInboxScanner now warns when a bill's month falls outside its
      // expense's active range, so this factory must provide that export too.
      // unstable_mockModule replaces the WHOLE module: an export the graph
      // consumes but the factory omits is `undefined` at call time, not a
      // resolution error, so the failure surfaces as a TypeError deep inside.
      BillTerm: { billTermFitsExpense: () => ({ fits: true }) }
    };
  });
  const scanner = await import('../jobs/telegramInboxScanner.js');
  findMatch = scanner._defaultDeps().findMatch;
  const bm = await import('../managers/billmanager.js');
  findExpenseByBillingId = bm.findExpenseByBillingId;
  findSharedMeter = bm.findSharedMeter;
  findExpenseMatch = bm.findExpenseMatch;
});

describe('Telegram ↔ upload match parity', () => {
  it('the bot matches a παροχή whose SUFFIX differs from the stored value', async () => {
    // The reported 2026-08-09 shape: bill prints «9 99935585-016», the expense
    // stores «999935585». Before the shared matcher this returned null on the bot
    // path while the upload path matched.
    const hit = await findMatch('r1', '999935585016');
    expect(hit).toMatchObject({
      buildingId: 'bldg-1',
      expenseId: 'exp-1',
      expenseName: 'Ρεύμα κοινοχρήστων'
    });
  });

  it('agrees with the upload path on the SAME input (one implementation)', async () => {
    const viaBot = await findMatch('r1', '999935585016');
    const viaUpload = await findExpenseByBillingId('r1', '999935585016');
    expect(viaUpload).toBeTruthy();
    // Same building + expense, whichever door the bill came through.
    expect(viaBot.buildingId).toBe(String(viaUpload.building._id));
    expect(viaBot.expenseId).toBe(String(viaUpload.expense._id));
  });

  it('recognises a κοινόχρηστος shared meter (the copy could not)', async () => {
    const hit = await findMatch('r1', '999000777');
    expect(hit).toMatchObject({ buildingId: 'bldg-2', buildingName: 'ΟΔΟΣ ΒΗΤΑ 9' });
    // No δαπάνη exists yet, so expenseId MUST stay empty — the bell renders the
    // create-expense card on that, and a green «Αντιστοιχεί» with a blank expense
    // name would be a lie.
    expect(hit.expenseId).toBe('');
    // …and the upload path sees the same meter.
    await expect(findSharedMeter('r1', '999000777')).resolves.toMatchObject({
      buildingId: 'bldg-2',
      provider: 'deh'
    });
  });

  it('identifies an APARTMENT by its own παροχή — suffix-tolerantly', async () => {
    // THE REPORTED BILL'S SHAPE. The bot had no unit tier at all, so this bill
    // arrived unmatched by Telegram while matching on upload.
    const hit = await findMatch('r1', '999123456016');
    expect(hit).toMatchObject({
      buildingId: 'bldg-3',
      buildingName: 'ΟΔΟΣ ΓΑΜΑ 12',
      unitPropertyId: 'prop-1',
      unitLabel: 'Α2'
    });
    // No δαπάνη yet → the create-expense card, not a green «Αντιστοιχεί».
    expect(hit.expenseId).toBe('');
    // And it must NOT be mistaken for a shared meter (that would split the flat's
    // own bill across the whole building).
    expect(hit.sharedProvider).toBeUndefined();
  });

  it('matches an apartment by its TELECOM number, not just the ΔΕΗ one', async () => {
    const hit = await findMatch('r1', '999555111');
    expect(hit).toMatchObject({
      buildingId: 'bldg-4',
      unitPropertyId: 'prop-tel',
      unitLabel: 'Δ1'
    });
  });

  it('matches an apartment by its ΕΥΔΑΠ number too', async () => {
    const hit = await findMatch('r1', '999666222');
    expect(hit).toMatchObject({
      buildingId: 'bldg-4',
      unitPropertyId: 'prop-wat',
      unitLabel: 'Δ2'
    });
  });

  it('a telecom number still matches suffix-tolerantly', async () => {
    // Same body-vs-suffix rule as ΔΕΗ: the printed number may carry a check suffix.
    await expect(findMatch('r1', '999555111004')).resolves.toMatchObject({
      unitPropertyId: 'prop-tel'
    });
  });

  it('prefers a configured expense over a shared meter', async () => {
    // bldg-1's expense wins for its own παροχή; nothing shared shadows it.
    const hit = await findMatch('r1', '999935585');
    expect(hit.expenseId).toBe('exp-1');
  });

  it('returns null for an unknown παροχή', async () => {
    await expect(findMatch('r1', '999111222')).resolves.toBeNull();
  });

  it('does not match on a PREFIX (only a suffix may differ)', async () => {
    // 8 digits is not a valid body — a truncated read must not match.
    await expect(findMatch('r1', '99993558')).resolves.toBeNull();
  });
});

describe('ambiguity must not fall through to weaker evidence', () => {
  beforeEach(() => {
    BUILDINGS = AMBIGUOUS_BUILDINGS;
  });

  it('proposes NO TARGET when two expenses claim the παροχή, and says why', async () => {
    // Before the fix, `findExpenseByBillingId` collapsed ambiguous into null, the
    // caller read that as "nothing matched", and the shared meter on ΓΑΜΑ 3 was
    // proposed instead — pre-attributing the bill to the WEAKEST candidate while
    // the two real ones were discarded.
    const hit = await findMatch('r1', '999935585');
    expect(hit).toEqual({ ambiguous: 'expense' });
    // No target of ANY kind: a buildingId here would pre-select a building the
    // evidence does not support.
    expect(hit.buildingId).toBeUndefined();
    expect(hit.expenseId).toBeUndefined();
    // The reason must reach the card, or it renders «δεν βρέθηκε δαπάνη» — the
    // opposite of the truth, whose obvious remedy (create another δαπάνη for the
    // same παροχή) makes the ambiguity permanent.
    expect(hit.ambiguous).toBe('expense');
  });

  it('reports the ambiguity distinctly from a genuine no-match', async () => {
    await expect(findExpenseMatch('r1', '999935585')).resolves.toEqual({
      status: 'ambiguous',
      hit: null
    });
    await expect(findExpenseMatch('r1', '999444333')).resolves.toEqual({
      status: 'none',
      hit: null
    });
    // The legacy wrapper still answers null for both — callers that don't care
    // about the distinction are unaffected.
    await expect(
      findExpenseByBillingId('r1', '999935585')
    ).resolves.toBeNull();
  });

  it('an AMBIGUOUS shared meter must not fall through to the apartment tier', async () => {
    // The worst shape in this file. Two buildings list the same κοινόχρηστος
    // meter AND an apartment carries the same παροχή. Collapsing ambiguous→null
    // let the unit tier win, which proposes `single_unit`: the building's ENTIRE
    // shared supply billed to one flat, every other unit paying zero — on a €500
    // bill over 400/300/200/100‰ that is €500 to one owner instead of
    // €200/150/100/50. The write-time collision guard cannot catch it, because it
    // is per-building and runs only when `sharedMeters` is submitted.
    BUILDINGS = [
      {
        _id: 'amb-1',
        name: 'ΟΔΟΣ ΑΛΦΑ 1',
        expenses: [],
        units: [],
        sharedMeters: [{ provider: 'deh', supplyNumber: '999777888' }]
      },
      {
        _id: 'amb-2',
        name: 'ΟΔΟΣ ΒΗΤΑ 2',
        expenses: [],
        // The same supply recorded on an APARTMENT — the fallthrough's target.
        units: [
          {
            _id: 'u9',
            propertyId: 'prop-9',
            name: 'Β1',
            electricitySupplyNumber: '999777888'
          }
        ],
        sharedMeters: [{ provider: 'deh', supplyNumber: '999777888' }]
      }
    ];
    const hit = await findMatch('r1', '999777888');
    // No target suggested: the operator chooses. NOT a single_unit proposal.
    expect(hit).toEqual({ ambiguous: 'sharedMeter' });
    expect(hit.unitPropertyId).toBeUndefined();
    // And the matcher reports WHY, so a caller can render it honestly.
    const bm = await import('../managers/billmanager.js');
    await expect(
      bm.findSharedMeterMatch('r1', '999777888')
    ).resolves.toEqual({ status: 'ambiguous', hit: null });
  });

  it('still finds the shared meter when the παροχή is NOT ambiguous', async () => {
    // Proof the guard is narrow: ΓΑΜΑ's meter is reachable on its own number.
    BUILDINGS = [AMBIGUOUS_BUILDINGS[2]];
    await expect(findMatch('r1', '999935585')).resolves.toMatchObject({
      buildingId: 'amb-Z',
      expenseId: '',
      sharedProvider: 'deh'
    });
  });
});

describe('a bill matches on ANY identifier it printed, not only the primary', () => {
  // ΕΥΔΑΠ prints three numbers: the ΑΡΙΘΜΟΣ ΜΕΤΡΗΤΗ (the physical meter — the right
  // key and the parser's primary), the ΑΡΙΘΜΟΣ ΛΟΓΑΡΙΑΣΜΟΥ and the ΑΡΙΘΜΟΣ ΜΗΤΡΩΟΥ.
  // Rows entered before the meter was settled on hold one of the latter two. Matching
  // only the primary told that landlord their own bill was unrecognised — a failure
  // with no visible cause, because every number on the screen looks correct.
  const METER = 'A99E90001';
  const ACCOUNT = '99900011122003';
  const REGISTRY = '999000133';

  it('resolves on an ALTERNATE when the primary matches nothing', async () => {
    BUILDINGS = [
      {
        _id: 'alt-1',
        name: 'ΟΔΟΣ ΑΛΦΑ 1',
        // The landlord recorded the ACCOUNT number, not the meter.
        expenses: [{ _id: 'e-alt', name: 'Νερό κοινοχρήστων', billingId: ACCOUNT }],
        units: [],
        sharedMeters: []
      }
    ];
    const bm = await import('../managers/billmanager.js');
    const r = await bm.resolveBillTarget('r1', [METER, ACCOUNT, REGISTRY]);
    expect(r.expenseStatus).toBe('match');
    expect(String(r.expenseHit.expense._id)).toBe('e-alt');
    // And it reports WHICH key resolved, so the card can say so.
    expect(r.matchedKey).toBe(ACCOUNT);
  });

  it('the PRIMARY wins over an alternate, across tiers', async () => {
    // The meter matches a configured δαπάνη; the account number matches a bare
    // shared meter. Tiers-within-key means the δαπάνη wins — resolving the alternate
    // first would attribute the bill to the weaker evidence.
    BUILDINGS = [
      {
        _id: 'p-1',
        name: 'ΟΔΟΣ ΒΗΤΑ 2',
        expenses: [{ _id: 'e-primary', name: 'Νερό', billingId: METER }],
        units: [],
        sharedMeters: []
      },
      {
        _id: 'p-2',
        name: 'ΟΔΟΣ ΓΑΜΑ 3',
        expenses: [],
        units: [],
        sharedMeters: [{ provider: 'eydap', supplyNumber: ACCOUNT }]
      }
    ];
    const bm = await import('../managers/billmanager.js');
    const r = await bm.resolveBillTarget('r1', [METER, ACCOUNT]);
    expect(String(r.expenseHit.expense._id)).toBe('e-primary');
    expect(r.matchedKey).toBe(METER);
    // The shared meter is never even consulted for the primary key.
    expect(r.sharedHit).toBeNull();
  });

  it('AMBIGUITY on one key stops the walk — no alternate is tried', async () => {
    // Two δαπάνες claim the meter, and the account number would resolve cleanly to a
    // third building. Continuing would answer a question only the operator can
    // answer, using evidence just refused for being unclear.
    BUILDINGS = [
      {
        _id: 'a-1',
        name: 'ΟΔΟΣ ΑΛΦΑ 1',
        expenses: [{ _id: 'x1', name: 'Νερό', billingId: METER }],
        units: [],
        sharedMeters: []
      },
      {
        _id: 'a-2',
        name: 'ΟΔΟΣ ΒΗΤΑ 2',
        expenses: [{ _id: 'x2', name: 'Νερό', billingId: METER }],
        units: [],
        sharedMeters: []
      },
      {
        _id: 'a-3',
        name: 'ΟΔΟΣ ΓΑΜΑ 3',
        expenses: [{ _id: 'x3', name: 'Νερό', billingId: ACCOUNT }],
        units: [],
        sharedMeters: []
      }
    ];
    const bm = await import('../managers/billmanager.js');
    const r = await bm.resolveBillTarget('r1', [METER, ACCOUNT]);
    expect(r.expenseStatus).toBe('ambiguous');
    expect(r.expenseHit).toBeNull();
    // x3 must NOT have been proposed.
    expect(r.sharedHit).toBeNull();
    expect(r.unitHit).toBeNull();
  });

  it('an alternate reaches the APARTMENT tier too', async () => {
    BUILDINGS = [
      {
        _id: 'u-b',
        name: 'ΟΔΟΣ ΔΕΛΤΑ 7',
        expenses: [],
        units: [{ _id: 'u1', propertyId: 'prop-1', name: 'Α2', eydapNumber: REGISTRY }],
        sharedMeters: []
      }
    ];
    const bm = await import('../managers/billmanager.js');
    const r = await bm.resolveBillTarget('r1', [METER, ACCOUNT, REGISTRY]);
    expect(r.unitHit).toMatchObject({ propertyId: 'prop-1', unitLabel: 'Α2' });
    expect(r.matchedKey).toBe(REGISTRY);
  });

  it('skips blanks and duplicates instead of re-querying', async () => {
    // The primary is often one of the alternates too; querying it twice doubles the
    // DB work for the same answer.
    BUILDINGS = [];
    const bm = await import('../managers/billmanager.js');
    const r = await bm.resolveBillTarget('r1', [METER, METER, '', null, undefined]);
    expect(r.expenseStatus).toBe('none');
    expect(r.matchedKey).toBeUndefined();
  });

  it('the BOT lane passes the alternates through', async () => {
    // The deps signature accepts them and the caller supplies them — otherwise the
    // resolver would only ever see the primary on the Telegram path.
    const fs = await import('fs');
    const path = await import('path');
    const { fileURLToPath } = await import('url');
    const here = path.dirname(fileURLToPath(import.meta.url));
    const src = fs.readFileSync(
      path.resolve(here, '../jobs/telegramInboxScanner.ts'),
      'utf8'
    );
    expect(src).toContain('bill.alternateBillingIds || []');
    expect(src).toContain('resolveBillTarget');
  });
});

describe('the Telegram IMAGE path', () => {
  let src = '';
  beforeAll(async () => {
    // ESM suite: `require` is not defined and process.cwd() depends on how jest was
    // launched. Anchor on this file's own URL, as the parity suites do.
    const fs = await import('fs');
    const path = await import('path');
    const { fileURLToPath } = await import('url');
    const here = path.dirname(fileURLToPath(import.meta.url));
    src = fs.readFileSync(
      path.resolve(here, '../jobs/telegramInboxScanner.ts'),
      'utf8'
    );
  });
  const read = () => src;

  it('picks the LARGEST photo size by declared bytes, not by array position', () => {
    // OCR quality depends entirely on getting the largest size. The code took
    // `photo[photo.length - 1]`, which relies on the array being ascending — the API
    // does not promise it, and picking a thumbnail fails SILENTLY: the parse just
    // fails and the landlord is told to take a better photo.
    const src = read();
    expect(src).toContain('(cur.file_size ?? -1) > (best.file_size ?? -1)');
    expect(src).not.toContain('msg.photo[msg.photo.length - 1].file_id');
    // …and still falls back to the last element when Telegram omits file_size.
    expect(src).toContain('sizes[sizes.length - 1]');
  });

  it('EVERY reply is coherent: none offers a photo as the remedy', () => {
    // THE DEFECT THIS EXISTS FOR. There are four reply sites. I changed two to say
    // «send it as a FILE» and left the third saying «Στείλτε φωτογραφία έως 6MB» —
    // which fires precisely when a FILE was refused. That closed a loop with no exit:
    //   parse fails -> "send a file" -> file over 6MB -> "send a photo"
    //   -> Telegram compresses to ~1280px -> parse fails -> repeat
    // And it let me report «both replies now say to send it as a file», which was true
    // of the two I touched and false of the bot.
    //
    // So this asserts the PROPERTY, not the presence of a string: no reply may
    // instruct the landlord to send a photograph, because photographs are the thing
    // that fails. Mentioning a photo as a lesser fallback WITH its downside is fine;
    // «Στείλτε φωτογραφία» as the instruction is not.
    const src = read();
    const replies = [...src.matchAll(/'([^']*(?:Στείλτε|στείλτε|Ελήφθη)[^']*)'/g)].map(
      (m) => m[1]
    );
    // Guard the guard: if the extraction finds nothing, the assertion below is
    // vacuous — which is how a source-reading test silently stops testing.
    expect(replies.length).toBeGreaterThanOrEqual(3);
    // THE PROPERTY, after two weaker attempts.
    //
    // Attempt 1 was /Στείλτε\s+φωτογραφ/ — adjacency, so «Στείλτε μια φωτογραφία»
    // restored the loop and passed. Attempt 2 pinned a reviewed SET by marker substring,
    // and a marker elsewhere in the same long reply vouched for a changed instruction:
    // mutating the opening clause left «πάνω από 6MB» intact further down and the test
    // stayed green. Both were verified by mutation, which is how they were caught.
    //
    // What actually holds: a reply may mention a photograph ONLY while also either
    // offering the FILE route («ως ΑΡΧΕΙΟ») or saying outright that a better photo will
    // not help («δεν θα βοηθήσει»). Those are the only two truthful framings — one is
    // the remedy, the other is the absence of one — and both are the phrase that makes
    // the sentence actionable, so removing either is exactly the regression.
    // REFINED once more, and for a reason worth recording. The property was "any reply
    // mentioning a photograph must offer the file route" — which was right while every
    // such reply was advice. It became wrong when the bot gained an ACK: «Ελήφθη η
    // φωτογραφία — τη διαβάζω τώρα…» names the medium without instructing anything, and
    // flagging it would have pushed me to reword a correct message to satisfy a test.
    //
    // What the rule is actually about: a reply must not TELL the landlord to send a
    // photograph without also offering the file route. So an offender needs all three —
    // a send verb, a photograph, and neither marker. An ack has no send verb; the
    // text-only reply has one but does offer «ως αρχείο», case-insensitively.
    // (ALBUM-1) the owner's line of 02/01/2027 (and the lead's plural of it) asks for THE SAME photo
    // again, alone, if it was another bill: no advice to photograph a bill instead of sending its
    // file. Only his WHOLE sentence is set aside: anything else in the same reply is judged as before.
    const OWNERS_LINES = [
      '1 φωτογραφία χωρίς στοιχεία λογαριασμού φυλάχτηκε ως σελίδα του. Αν ήταν άλλος λογαριασμός, στείλτε την ξανά μόνη της.',
      '${riders} φωτογραφίες χωρίς στοιχεία λογαριασμού φυλάχτηκαν ως σελίδες του. Αν κάποια ήταν άλλος λογαριασμός, στείλτε την ξανά μόνη της.'
    ];
    const withoutOwnersLines = (r) => OWNERS_LINES.reduce((text, line) => text.split(line).join(''), r);
    const mentioningPhotos = replies.map(withoutOwnersLines).filter((r) => /φωτογραφ/i.test(r));
    expect(mentioningPhotos.length).toBeGreaterThanOrEqual(3);
    // his lines are in the source as they are (else setting them aside would set nothing aside)
    for (const line of OWNERS_LINES) expect(src).toContain(line);
    const badFraming = mentioningPhotos.filter(
      (r) =>
        /(Στείλτε|στείλτε|στέλνετε)/.test(r) &&
        // BOTCARD C: «ως αρχείο PDF» offers the file route too — the accented lower case
        // is not the upper case's case-insensitive twin (Ί ≠ Ι) in a JS regex
        !/ως (ΑΡΧΕΙΟ|αρχείο)/i.test(r) &&
        !/δεν θα βοηθήσει/.test(r)
    );
    expect(badFraming).toEqual([]);
    // And the original defect's exact wording must never come back.
    expect(src).not.toMatch(/Στείλτε φωτογραφία έως/);
  });

  it('advises sending the bill as a FILE, not a closer photo', () => {
    // Telegram compresses a photo to ~1280px on its longest side — a hard ceiling no
    // re-shoot beats. The real ΕΥΔΑΠ bill arrived at exactly 854x1280, i.e. already
    // at the limit. «Try a closer photo» is therefore worse advice than «send it as a
    // file», which preserves full resolution.
    const src = read();
    expect(src).toContain('ως ΑΡΧΕΙΟ');
    expect(src).not.toContain('Δοκιμάστε πιο κοντινή φωτογραφία ή πληκτρολογήστε');
  });
});

describe('AMBIGUITY STOPS THE WALK — including at the apartment tier', () => {
  // The invariant resolveBillTarget's docstring claims. It held for the expense and
  // shared-meter tiers and NOT for the unit tier: findUnitBySupplyNumber detected two
  // apartments sharing a παροχή, logged it, and returned the same `null` as a clean
  // miss — so the walk continued to the next key and answered, with weaker evidence, a
  // question only the operator can. `single_unit` bills 100% of the amount to the
  // chosen flat, so an arbitrary pick is the entire bill in the wrong place.
  const METER = 'A99E90001';
  const ACCOUNT = '99900011122003';

  it('an ambiguous APARTMENT on key 1 does not fall through to key 2', async () => {
    BUILDINGS = [
      {
        _id: 'amb-a',
        name: 'ΟΔΟΣ ΑΛΦΑ 1',
        expenses: [],
        // Two apartments carry the SAME identifier — the live realm has such a pair.
        units: [
          { _id: 'u1', propertyId: 'p1', name: 'Α1', eydapNumber: METER },
          { _id: 'u2', propertyId: 'p2', name: 'Α2', eydapNumber: METER }
        ],
        sharedMeters: []
      },
      {
        _id: 'amb-b',
        name: 'ΟΔΟΣ ΒΗΤΑ 2',
        // Key 2 WOULD resolve cleanly here. It must not be consulted.
        expenses: [{ _id: 'e-b', name: 'Νερό', billingId: ACCOUNT }],
        units: [],
        sharedMeters: []
      }
    ];
    const bm = await import('../managers/billmanager.js');
    const r = await bm.resolveBillTarget('r1', [METER, ACCOUNT]);
    expect(r.unitStatus).toBe('ambiguous');
    expect(r.unitHit).toBeNull();
    // The clean match on the alternate must NOT have been taken.
    expect(r.expenseStatus).toBe('none');
    expect(r.expenseHit).toBeNull();
    expect(r.matchedKey).toBe(METER);
  });

  it('the unit matcher itself reports the three states distinctly', async () => {
    const bm = await import('../managers/billmanager.js');
    BUILDINGS = [
      {
        _id: 'b1',
        name: 'ΟΔΟΣ ΓΑΜΑ 3',
        expenses: [],
        units: [
          { _id: 'u1', propertyId: 'p1', name: 'Α1', eydapNumber: '999111000' },
          { _id: 'u2', propertyId: 'p2', name: 'Α2', eydapNumber: METER },
          { _id: 'u3', propertyId: 'p3', name: 'Α3', eydapNumber: METER }
        ],
        sharedMeters: []
      }
    ];
    await expect(bm.findUnitMatch('r1', '999111000')).resolves.toMatchObject({
      status: 'match'
    });
    await expect(bm.findUnitMatch('r1', METER)).resolves.toEqual({
      status: 'ambiguous',
      hit: null
    });
    await expect(bm.findUnitMatch('r1', '999999999')).resolves.toEqual({
      status: 'none',
      hit: null
    });
    // The legacy wrapper still collapses both to null, so callers that do not care are
    // unaffected.
    await expect(bm.findUnitBySupplyNumber('r1', METER)).resolves.toBeNull();
    await expect(bm.findUnitBySupplyNumber('r1', '999999999')).resolves.toBeNull();
  });

  it('BOTH lanes report an ambiguous apartment instead of proposing one', async () => {
    BUILDINGS = [
      {
        _id: 'amb-c',
        name: 'ΟΔΟΣ ΔΕΛΤΑ 4',
        expenses: [],
        units: [
          { _id: 'u1', propertyId: 'p1', name: 'Α1', eydapNumber: METER },
          { _id: 'u2', propertyId: 'p2', name: 'Α2', eydapNumber: METER }
        ],
        sharedMeters: []
      }
    ];
    // The bot lane.
    await expect(findMatch('r1', METER)).resolves.toEqual({ ambiguous: 'unit' });
    // And both UIs must have a sentence for it, or the state renders as nothing.
    const fs = await import('fs');
    const path = await import('path');
    const { fileURLToPath } = await import('url');
    const here = path.dirname(fileURLToPath(import.meta.url));
    for (const rel of [
      '../../../../webapps/landlord/src/components/InboxBell.js',
      '../../../../webapps/landlord/src/components/buildings/BillImportDialog.js'
    ]) {
      const src = fs.readFileSync(path.resolve(here, rel), 'utf8');
      expect({
        file: rel.split('/').pop(),
        handles: /=== 'unit'/.test(src)
      }).toEqual({ file: rel.split('/').pop(), handles: true });
    }
  });
});

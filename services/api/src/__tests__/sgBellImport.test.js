/* eslint-env node, jest */
/**
 * The bell and the bill import window say, in the Greek the owner approved (wording sheet 4,
 * rows 1-11), what they printed in English or as a raw server text: the notices, the
 * Telegram scanner's texts, the parser's refusals, the picture that is too big and the
 * file that is too large. Every expected text is the approved sentence, character for
 * character, with the example values of the order; an amount written by euro() has the
 * no-break space (U+00A0) before «€», the notices keep their own ordinary space.
 *
 * The bill manager, the inbox manager and the upload route have their own files:
 * sgBellImportBills, sgBellImportInbox, sgBellImportUpload.
 */
import { jest } from '@jest/globals';
import fs from 'fs';
import moment from 'moment';
import path from 'path';
import ts from 'typescript';
import { fileURLToPath } from 'url';

jest.unstable_mockModule('paddleocr', () => ({
  PaddleOcrService: { createInstance: async () => ({}) },
  Image: class {}
}));
jest.unstable_mockModule('onnxruntime-web', () => ({
  env: { wasm: {} }
}));

const { Collections, logger } = await import('@microrealestate/common');
const { euro, monthYear, monthYearAccusative } = await import(
  '../utils/greektext.js'
);
const noticeScanner = await import('../jobs/noticeScanner.js');
const scanner = await import('../jobs/telegramInboxScanner.js');
const { extractTextFromPdf } = await import('../managers/billparser/index.js');
const { ocrImage } = await import('../managers/billparser/ocr.js');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, '..');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');
const NBSP = '\u00a0';

describe('monthYearAccusative: the month a text says after «τον»', () => {
  it.each([
    [2026010100, 'Ιανουάριο 2026'],
    [2026020100, 'Φεβρουάριο 2026'],
    [2026030100, 'Μάρτιο 2026'],
    [2026040100, 'Απρίλιο 2026'],
    [2026050100, 'Μάιο 2026'],
    [2026060100, 'Ιούνιο 2026'],
    [2026070100, 'Ιούλιο 2026'],
    [2026080100, 'Αύγουστο 2026'],
    [2026090100, 'Σεπτέμβριο 2026'],
    [2026100100, 'Οκτώβριο 2026'],
    [2026110100, 'Νοέμβριο 2026'],
    [2026120100, 'Δεκέμβριο 2026']
  ])('%s → %s', (term, text) => {
    expect(monthYearAccusative(term)).toBe(text);
    expect(monthYearAccusative(String(term))).toBe(text);
  });

  it("is '' when the term cannot be read", () => {
    for (const bad of ['x', '', undefined, null, 'abcdefghij', 2026130100, 202]) {
      expect([bad, monthYearAccusative(bad)]).toEqual([bad, '']);
    }
  });

  it('monthYear is as it was: the nominative', () => {
    expect(monthYear(2026100100)).toBe('Οκτώβριος 2026');
    expect(monthYear('x')).toBe('');
  });
});

describe('nameForText lives in its own file, routes.ts still exports it', () => {
  it('the same function from both, and no import cycle through routes', async () => {
    const util = await import('../utils/nameForText.js');
    const routes = await import('../routes.js');
    expect(typeof util.nameForText).toBe('function');
    expect(routes.nameForText).toBe(util.nameForText);
    const bills = read('managers/billmanager.ts');
    expect(bills).toContain("from '../utils/nameForText.js'");
    expect(bills).not.toMatch(/from '\.\.\/routes\.js'/);
    expect(util.nameForText(Buffer.from('λογαριασμός.pdf', 'utf8').toString('latin1'))).toBe(
      'λογαριασμός.pdf'
    );
  });
});

describe('item 7 (2 α): a PDF that does not open', () => {
  it('is a marked 422 in Greek, and the library text stays in the log', async () => {
    const warn = jest.spyOn(logger, 'warn');
    let error;
    try {
      await extractTextFromPdf(Buffer.from('%PDF-1.4\nnot a pdf at all'));
    } catch (err) {
      error = err;
    }
    expect(error.message).toBe('Το αρχείο PDF δεν ανοίγει.');
    expect(error.statusCode).toBe(422);
    expect(error.el).toBe(true);
    expect(error.message).not.toMatch(/Could not parse|Invalid|structure/i);
    expect(warn.mock.calls.map((c) => c[0]).join('\n')).toContain(
      'Bill PDF parse failed:'
    );
    warn.mockRestore();
  });
});

describe('item 8 (2 β): a photograph that is too big to read', () => {
  async function pic(width, height, format) {
    const { default: sharp } = await import('sharp');
    const base = sharp({
      create: { width, height, channels: 3, background: '#ffffff' }
    });
    return format === 'png' ? base.png().toBuffer() : base.jpeg().toBuffer();
  }

  it('a 48 MP JPEG: the sentence of the sheet, marked, 422', async () => {
    const error = await ocrImage(await pic(8000, 6000, 'jpeg')).catch((e) => e);
    expect(error.message).toBe(
      'Η φωτογραφία είναι πολύ μεγάλη για ανάγνωση (48 MP, έως 30 MP). Μειώστε την ανάλυση και δοκιμάστε ξανά.'
    );
    expect(error.statusCode).toBe(422);
    expect(error.el).toBe(true);
  }, 60000);

  it('a PNG has the tighter limit (12 MP), and the sentence says so', async () => {
    const error = await ocrImage(await pic(4000, 4000, 'png')).catch((e) => e);
    expect(error.message).toBe(
      'Η φωτογραφία είναι πολύ μεγάλη για ανάγνωση (16 MP, έως 12 MP). Μειώστε την ανάλυση και δοκιμάστε ξανά.'
    );
    expect(error.statusCode).toBe(422);
    expect(error.el).toBe(true);
  }, 60000);

  it("the receipts' own reader keeps its English line (another screen)", () => {
    const ocr = read('managers/billparser/ocr.ts');
    expect(ocr.split('Image too large to OCR').length - 1).toBe(1);
    expect(ocr).toMatch(/refusal\(\s*`Η φωτογραφία είναι πολύ μεγάλη/);
  });
});

describe('item 9 (2, 6): every text a parser returns is a Greek text of the api', () => {
  const dir = path.join(SRC, 'managers/billparser');
  const failures = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.ts'))
    .flatMap((file) => {
      const code = fs.readFileSync(path.join(dir, file), 'utf8');
      const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
      const found = [];
      const visit = (node) => {
        if (
          ts.isObjectLiteralExpression(node) &&
          node.properties.some(
            (p) =>
              ts.isPropertyAssignment(p) &&
              p.name.getText(source) === 'success' &&
              p.initializer.kind === ts.SyntaxKind.FalseKeyword
          )
        ) {
          for (const p of node.properties) {
            if (ts.isPropertyAssignment(p) && p.name.getText(source) === 'error') {
              found.push({ file, text: p.initializer.getText(source) });
            }
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      return found;
    });

  it('the check sees the ten returns of the order', () => {
    expect(failures.map(({ file }) => file).sort()).toEqual(
      [
        'deh.ts',
        'deh.ts',
        'deh.ts',
        'deh.ts',
        // AMOUNT-G: dehAmountNotRead / eydapAmountNotRead, the texts of today's «amount not read»
        'deh.ts',
        'eydap.ts',
        'eydap.ts',
        'eydap.ts',
        'index.ts',
        'index.ts',
        'index.ts',
        'nova.ts'
      ]
    );
  });

  it('each holds a Greek letter and no caught error text', () => {
    for (const { file, text } of failures) {
      expect([file, text, /[\u0370-\u03FF]/.test(text)]).toEqual([file, text, true]);
      expect([file, text, /\.message\b|\berr\b|\berror\b|\$\{e\}/.test(text)]).toEqual([
        file,
        text,
        false
      ]);
    }
  });
});

// ---------------------------------------------------------------- the notices

describe('item 15 (10): the notices the bell and Telegram show', () => {
  const NOW = new Date('2026-11-30T12:00:00.000Z');
  function deps(extra = {}) {
    const pushed = [];
    return {
      pushed,
      deps: {
        emailerUrl: 'http://test/emailer',
        mintToken: jest.fn(async () => 'tok'),
        now: () => NOW,
        pushNotice: jest.fn(async (input) => {
          pushed.push(input);
          return { created: true, telegramDelivered: true };
        }),
        ...extra
      }
    };
  }

  it('(α) a bill that is overdue: «πριν από», «εκκρεμούν», a colon, the ordinary space of _eur', async () => {
    const { deps: d, pushed } = deps({
      findBills: async () => [
        {
          _id: 'od',
          realmId: 'r1',
          buildingId: 'b1',
          provider: 'deh',
          billingId: 'BID',
          totalAmount: 120,
          status: 'pending',
          dueDate: moment.utc(NOW).startOf('day').subtract(3, 'days').toDate()
        }
      ],
      findBuildings: async () => [{ _id: 'b1', name: 'ΟΔΟΣ ΑΛΦΑ 1' }]
    });
    await noticeScanner.checkBillsDue(d);
    expect(pushed[0].message).toBe(
      '🔴 Λογαριασμός ΔΕΗ έληξε πριν από 3 ημέρες: εκκρεμούν 120,00 € (ΟΔΟΣ ΑΛΦΑ 1)'
    );
  });

  it('(α) the «λήγει» notice stays as it was', async () => {
    const { deps: d, pushed } = deps({
      findBills: async () => [
        {
          _id: 'w7',
          realmId: 'r1',
          buildingId: 'b1',
          provider: 'deh',
          billingId: 'BID',
          totalAmount: 120,
          status: 'pending',
          dueDate: moment.utc(NOW).startOf('day').add(7, 'days').toDate()
        }
      ],
      findBuildings: async () => [{ _id: 'b1', name: 'ΟΔΟΣ ΑΛΦΑ 1' }]
    });
    await noticeScanner.checkBillsDue(d);
    expect(pushed[0].message).toBe(
      '💶 Λογαριασμός ΔΕΗ λήγει σε 7 ημέρες: 120,00 € (ΟΔΟΣ ΑΛΦΑ 1)'
    );
  });

  const rentOf = (_id, name, grandTotal) => ({
    _id,
    name,
    realmId: 'r1',
    rents: [
      {
        term: 2026110100,
        total: {
          grandTotal,
          payment: 0,
          balance: 0,
          preTaxAmount: grandTotal,
          charges: 0,
          vat: 0,
          discount: 0,
          debts: 0,
          payments: 0
        },
        payments: [],
        preTaxAmounts: [],
        charges: [],
        debts: [],
        discounts: [],
        vats: []
      }
    ]
  });

  it('(β) the digest: the count in brackets with its noun, then the list', async () => {
    const { deps: d, pushed } = deps({
      findTenants: async () => [
        rentOf('t1', 'ΔΟΚΙΜΗ ΑΛΦΑ', 450),
        rentOf('t2', 'ΔΟΚΙΜΗ ΒΗΤΑ', 300),
        rentOf('t3', 'ΔΟΚΙΜΗ ΓΑΜΑ', 120)
      ]
    });
    await noticeScanner.checkUnpaidRentsMonthly(d);
    expect(pushed[0].message).toBe(
      '⏱ Απλήρωτα ενοίκια Νοεμβρίου 2026 (3 ενοικιαστές): ΔΟΚΙΜΗ ΑΛΦΑ (450,00 €), ΔΟΚΙΜΗ ΒΗΤΑ (300,00 €), ΔΟΚΙΜΗ ΓΑΜΑ (120,00 €)'
    );
  });

  it('(β) one tenant is «1 ενοικιαστής»; more than ten keep the tail', async () => {
    const one = deps({ findTenants: async () => [rentOf('t1', 'ΔΟΚΙΜΗ ΑΛΦΑ', 450)] });
    await noticeScanner.checkUnpaidRentsMonthly(one.deps);
    expect(one.pushed[0].message).toBe(
      '⏱ Απλήρωτα ενοίκια Νοεμβρίου 2026 (1 ενοικιαστής): ΔΟΚΙΜΗ ΑΛΦΑ (450,00 €)'
    );
    const many = deps({
      findTenants: async () =>
        Array.from({ length: 13 }, (_, i) => rentOf(`t${i}`, `ΔΟΚΙΜΗ ${i}`, 100 + i))
    });
    await noticeScanner.checkUnpaidRentsMonthly(many.deps);
    expect(many.pushed[0].message).toContain('Νοεμβρίου 2026 (13 ενοικιαστές): ');
    expect(many.pushed[0].message.endsWith(' … και άλλοι 3')).toBe(true);
  });

  it('(γ) the deposit: «Η εγγύηση», a comma, the date as a sentence of its own', async () => {
    const { deps: d, pushed } = deps({
      findTenants: async () => [
        {
          _id: 't1',
          name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
          realmId: 'r1',
          guaranty: 500,
          guarantyPayback: 0,
          endDate: new Date('2026-10-31T00:00:00.000Z')
        }
      ],
      now: () => new Date('2026-11-14T12:00:00.000Z')
    });
    await noticeScanner.checkDepositsUnreturned(d);
    expect(pushed[0].message).toBe(
      '💰 Η εγγύηση δεν έχει επιστραφεί: ΔΟΚΙΜΗ ΑΛΦΑ, 500,00 €. Η μίσθωση έληξε στις 31/10/2026.'
    );
  });

  it('(δ) the lease that ran out with no action', async () => {
    const { deps: d, pushed } = deps({
      findTenants: async () => [
        {
          _id: 't1',
          name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
          realmId: 'r1',
          endDate: moment.utc(NOW).startOf('day').subtract(7, 'days').toDate()
        }
      ]
    });
    await noticeScanner.checkHoldoverLeases(d);
    expect(pushed[0].message).toBe(
      '⚠️ Η μίσθωση του ενοικιαστή ΔΟΚΙΜΗ ΑΛΦΑ έληξε πριν από 7 ημέρες, χωρίς τερματισμό ή επέκταση.'
    );
  });

  it('(στ) the notice that a bill will be removed: the document, then a date with its year', async () => {
    const created = moment
      .utc(NOW)
      .subtract(noticeScanner.INBOX_TTL_WARN_AGE_DAYS, 'days')
      .startOf('day')
      .toDate();
    const { deps: d, pushed } = deps({
      findInboxItems: async () => [
        { _id: 'bill', realmId: 'r1', status: 'pending', kind: 'bill', createdDate: created },
        { _id: 'lease', realmId: 'r1', status: 'pending', kind: 'leaseImport', createdDate: created },
        { _id: 'e9', realmId: 'r1', status: 'pending', kind: 'e9Import', createdDate: created }
      ]
    });
    await noticeScanner.checkInboxTtl(d);
    const date = moment.utc(created).format('DD/MM/YYYY');
    const by = Object.fromEntries(pushed.map((p) => [p.dedupeKey, p.message]));
    expect(by['inbox-ttl:bill']).toBe(
      `🗑 Ο λογαριασμός θα διαγραφεί αυτόματα από τις ειδοποιήσεις σε περίπου 5 ημέρες (εκκρεμεί από ${date}).`
    );
    expect(by['inbox-ttl:lease']).toBe(
      `🗑 Το μισθωτήριο θα διαγραφεί αυτόματα από τις ειδοποιήσεις σε περίπου 5 ημέρες (εκκρεμεί από ${date}).`
    );
    expect(by['inbox-ttl:e9']).toBe(
      `🗑 Το Ε9 θα διαγραφεί αυτόματα από τις ειδοποιήσεις σε περίπου 5 ημέρες (εκκρεμεί από ${date}).`
    );
  });

  it('(στ) the date is the full DD/MM/YYYY, the key and the link are as they were', async () => {
    const created = new Date('2026-11-05T00:00:00.000Z');
    const { deps: d, pushed } = deps({
      findInboxItems: async () => [
        { _id: 'bill', realmId: 'r1', status: 'pending', kind: 'bill', createdDate: created }
      ]
    });
    await noticeScanner.checkInboxTtl(d);
    expect(pushed[0].message).toContain('(εκκρεμεί από 05/11/2026).');
    expect(pushed[0].dedupeKey).toBe('inbox-ttl:bill');
    expect(pushed[0].link).toBe('');
  });

  it('(ε) the vacant unit: the sentence is in occupantmanager, with a full stop between the two', () => {
    const code = read('managers/occupantmanager.ts');
    expect(code).toContain(
      "`🏠 Η μονάδα ${unit.name || unit.unitLabel || unit.atakNumber}${building.name ? ` (${building.name})` : ''} έμεινε κενή. Τα κοινόχρηστα βαρύνουν τον ιδιοκτήτη.`"
    );
    expect(code).not.toContain('έμεινε κενή —');
  });

  it('the dedupe keys, links and the windows are as they were (source)', () => {
    const code = read('jobs/noticeScanner.ts');
    for (const kept of [
      'dedupeKey: `bill-due:${bill._id}:${days}`',
      'dedupeKey: `unpaid-rents:${realmId}:${term}`',
      "link: `/rents/${utcNow.format('YYYY.MM')}`",
      'dedupeKey: `inbox-ttl:${item._id}`'
    ]) {
      expect(code).toContain(kept);
    }
  });
});

// ------------------------------------------------- the Telegram scanner's texts

describe('the scanner: the month warnings, the parser warnings, the documents', () => {
  const NOW = new Date('2026-11-05T12:00:00.000Z');
  const REALM = {
    realmId: 'realm-1',
    realmName: 'ΔΟΚΙΜΗ',
    botToken: 'TESTTOKEN',
    adminChatId: '111'
  };
  const photo = (id) => ({
    update_id: id,
    message: {
      message_id: id,
      chat: { id: 111 },
      photo: [{ file_id: `small-${id}` }, { file_id: `big-${id}` }]
    }
  });
  const pdf = (id) => ({
    update_id: id,
    message: {
      message_id: id,
      chat: { id: 111 },
      document: { file_id: `doc-${id}`, file_name: 'x.pdf', mime_type: 'application/pdf' }
    }
  });

  function makeDeps({ updates, parseBill, ...extra }) {
    const state = { created: [], rows: {}, edits: [], updates: [] };
    const deps = {
      now: () => NOW,
      findTelegramRealms: async () => [REALM],
      getOffset: async () => 0,
      setOffset: async () => {},
      getUpdates: async () => updates,
      downloadFile: async () => ({ buffer: Buffer.from('%PDF-fake'), fileName: 'x.pdf' }),
      parseBill,
      findMatch: async () => null,
      hasInboxItem: async () => false,
      createInboxItem: async (doc) => {
        const id = `item-${state.created.length + 1}`;
        const row = { _id: id, ...doc };
        state.created.push(row);
        state.rows[id] = row;
        return id;
      },
      updateInboxItem: async (id, patch) => {
        state.updates.push({ id, patch });
        Object.assign(state.rows[id], patch);
        return true;
      },
      sendReply: async () => 9001,
      editReply: async (_b, _c, messageId, text) => {
        state.edits.push({ messageId, text });
      },
      archiveSource: async () => null,
      tryRecapture: async () => false,
      ...extra
    };
    return { deps, state };
  }

  const bill = {
    provider: 'deh',
    billingId: '999935585032',
    billingIdNormalized: '999935585032',
    totalAmount: 100,
    periodStart: new Date('2026-09-25T00:00:00.000Z'),
    periodEnd: new Date('2026-10-23T00:00:00.000Z'),
    issueDate: new Date('2026-10-25T00:00:00.000Z'),
    rfCode: 'RF33999000000000000000001'
  };

  async function run(deps) {
    scanner._clearRetries();
    await scanner.scanTelegramInbox(deps);
    await scanner._awaitParseQueue();
  }

  async function withExpense(expense, parsedBill = bill) {
    const spy = jest.spyOn(Collections.Building, 'findOne').mockReturnValue({
      lean: async () => ({ _id: 'b1', expenses: [{ _id: 'e1', ...expense }] })
    });
    const { deps, state } = makeDeps({
      updates: [photo(7)],
      parseBill: async () => ({ success: true, bill: parsedBill }),
      findMatch: async () => ({ buildingId: 'b1', expenseId: 'e1', expenseName: expense.name })
    });
    await run(deps);
    spy.mockRestore();
    return state.created[0];
  }

  // OUTOFRANGE-B1 (O1, 26/12/2026): the ending «, γι' αυτό δεν θα χρεωθεί σε κανέναν» was
  // false (a recorded bill IS charged to its month's tenants) and goes; the true half stays.
  it('item 12: an expense that starts after the bill — the true half only (OUTOFRANGE-B1)', async () => {
    const row = await withExpense({ name: 'ΔΕΗ κοινοχρήστων', startTerm: 2026110100 });
    expect(row.warnings.map((w) => [w.code, w.message])).toEqual([
      [
        'bill-term-before-expense-start',
        'Η δαπάνη «ΔΕΗ κοινοχρήστων» ξεκινά τον Νοέμβριο 2026, ενώ ο λογαριασμός αφορά τον Οκτώβριο 2026.'
      ]
    ]);
  });

  it('item 12: an expense that ended before the bill — the true half only (OUTOFRANGE-B1)', async () => {
    const row = await withExpense({
      name: 'ΔΕΗ κοινοχρήστων',
      startTerm: 2026010100,
      endTerm: 2026090100
    });
    expect(row.warnings.map((w) => [w.code, w.message])).toEqual([
      [
        'bill-term-after-expense-end',
        'Η δαπάνη «ΔΕΗ κοινοχρήστων» έληξε τον Σεπτέμβριο 2026, ενώ ο λογαριασμός αφορά τον Οκτώβριο 2026.'
      ]
    ]);
  });

  it('OUTOFRANGE-B1: a one-off of another month — the new sentence, its own stable code', async () => {
    const row = await withExpense({
      name: 'ΔΕΗ κοινοχρήστων',
      isRecurring: false,
      startTerm: 2026090100
    });
    expect(row.warnings.map((w) => [w.code, w.message])).toEqual([
      [
        'bill-term-not-the-one-off-month',
        'Η δαπάνη «ΔΕΗ κοινοχρήστων» αφορά τον Σεπτέμβριο 2026, ενώ ο λογαριασμός αφορά τον Οκτώβριο 2026.'
      ]
    ]);
  });

  it("OUTOFRANGE-B1: a one-off of the bill's month, and a start in the middle of it — no warning", async () => {
    const oneOff = await withExpense({
      name: 'ΔΕΗ κοινοχρήστων',
      isRecurring: false,
      startTerm: 2026101500
    });
    expect(oneOff.warnings).toEqual([]);
    const midMonth = await withExpense({ name: 'ΔΕΗ κοινοχρήστων', startTerm: 2026101500 });
    expect(midMonth.warnings).toEqual([]);
  });

  it('item 12: an expense with no start month keeps its sentence', async () => {
    const row = await withExpense({ name: 'ΔΕΗ κοινοχρήστων' });
    expect(row.warnings.map((w) => [w.code, w.message])).toEqual([
      [
        'expense-has-no-start-term',
        'Η δαπάνη «ΔΕΗ κοινοχρήστων» δεν έχει μήνα έναρξης — δεν χρεώνεται σε κανέναν μήνα.'
      ]
    ]);
  });

  it('item 13: the money of the three parser sentences is written as the app writes it', () => {
    const f = scanner._parserWarningMessage;
    expect(
      f('prior-balance-included-in-payable', {
        totalAmount: 275.87,
        chargeableAmount: 75.87,
        priorBalance: 200
      })
    ).toBe(
      `Ο λογαριασμός περιλαμβάνει 200,00${NBSP}€ από προηγούμενη περίοδο. Οι ενοικιαστές χρεώνονται μόνο τα 75,87${NBSP}€ της τρέχουσας.`
    );
    expect(
      f('subtotal-label-overridden-by-breakdown-sum', { totalAmount: 95.87, chargeableAmount: 75.87 })
    ).toBe(
      `Το τυπωμένο μερικό σύνολο διαφωνεί με τις αναλυτικές γραμμές, οπότε οι ενοικιαστές χρεώνονται το άθροισμα των γραμμών, 75,87${NBSP}€. Ελέγξτε το στο έντυπο.`
    );
    expect(
      f('subtotal-derived-from-breakdown', { totalAmount: 95.87, chargeableAmount: 75.87 })
    ).toBe(
      `Ο λογαριασμός δεν αναγράφει μερικό σύνολο για την περίοδο, οπότε οι ενοικιαστές χρεώνονται 75,87${NBSP}€, από το άθροισμα των αναλυτικών γραμμών.`
    );
    expect(euro(75.87)).toBe(`75,87${NBSP}€`);
  });

  it('item 13: the other parser sentences are untouched (an em dash stays)', () => {
    expect(scanner._parserWarningMessage('breakdown-does-not-sum-to-subtotal', {})).toBe(
      'Η ανάλυση του λογαριασμού δεν αθροίζει στο μερικό σύνολο — ελέγξτε το ποσό στο έντυπο.'
    );
  });

  const LEASE_TEXT_EMPTY = 'ΔΗΛΩΣΗ ΠΛΗΡΟΦΟΡΙΑΚΩΝ ΣΤΟΙΧΕΙΩΝ ΜΙΣΘΩΣΗΣ και τίποτα άλλο';
  const E9_TEXT =
    'ΒΕΒΑΙΩΣΗ ΥΠΟΒΟΛΗΣ ΔΗΛΩΣΗΣ ΣΤΟΙΧΕΙΩΝ ΑΚΙΝΗΤΩΝ ΕΤΟΥΣ 2026 (Ε9) ΠΙΝΑΚΑΣ 1';

  async function document({ text, ...extra }) {
    const { deps, state } = makeDeps({
      updates: [pdf(11)],
      parseBill: async () => ({ success: false, error: 'not a bill' }),
      extractPdfText: async () => text,
      parseLeaseText: () => ({ tenants: [], properties: [] }),
      parseE9Text: () => ({ owner: null, buildings: [] }),
      classifyLease: async () => ({ kind: 'new' }),
      ...extra
    });
    await run(deps);
    return state;
  }

  it('item 14: a lease with its header and nothing read', async () => {
    const state = await document({ text: LEASE_TEXT_EMPTY });
    expect(state.created[0].kind).toBe('leaseImport');
    expect(state.created[0].parseError).toBe(
      'Το PDF μοιάζει με μισθωτήριο, αλλά δεν διαβάστηκαν στοιχεία ενοικιαστή ή ακινήτου. Εισαγάγετέ το από τους Ενοικιαστές, με «Εισαγωγή μισθωτηρίου από TAXIS».'
    );
    expect(state.edits[state.edits.length - 1].text).toContain(
      state.created[0].parseError
    );
  });

  it('item 14: an Ε9 with no owner read', async () => {
    const state = await document({ text: E9_TEXT });
    expect(state.created[0].kind).toBe('e9Import');
    expect(state.created[0].parseError).toBe(
      'Το PDF μοιάζει με Ε9, αλλά δεν διαβάστηκαν τα στοιχεία του ιδιοκτήτη. Εισαγάγετέ το από τα Κτίρια, με «Εισαγωγή από Ε9».'
    );
  });

  it('item 14: an Ε9 with land plots only; «Δεν βρέθηκαν κτίρια στο Ε9.» stays', async () => {
    const land = await document({
      text: E9_TEXT,
      parseE9Text: () => ({ owner: { taxId: '999000018' }, buildings: [], skippedLandPlots: 3 })
    });
    expect(land.created[0].parseError).toBe(
      'Το Ε9 έχει μόνο γήπεδα ή οικόπεδα (ΠΙΝΑΚΑΣ 2) και κανένα κτίριο, οπότε δεν υπάρχει τίποτα για εισαγωγή.'
    );
    const none = await document({
      text: E9_TEXT,
      parseE9Text: () => ({ owner: { taxId: '999000018' }, buildings: [], skippedLandPlots: 0 })
    });
    expect(none.created[0].parseError).toBe('Δεν βρέθηκαν κτίρια στο Ε9.');
  });

  // The unexpected failure, per kind: the recovery instruction says WHERE to import.
  const FAIL = 'Η ανάλυση απέτυχε απρόσμενα. ';
  const AFTER_ERROR = {
    bill: 'Καταχωρήστε τον λογαριασμό χειροκίνητα ή στείλτε τον ξανά.',
    lease:
      'Εισαγάγετε το μισθωτήριο από τους Ενοικιαστές, με «Εισαγωγή μισθωτηρίου από TAXIS», ή στείλτε το ξανά.',
    e9: 'Εισαγάγετε το Ε9 από τα Κτίρια, με «Εισαγωγή από Ε9», ή στείλτε το ξανά.'
  };

  it('item 14: the instruction after an unexpected failure, per kind', async () => {
    const boom = async () => {
      throw new Error('storage exploded');
    };
    const lease = await document({ text: LEASE_TEXT_EMPTY, archiveSource: boom });
    expect(lease.rows['item-1'].parseError).toBe(FAIL + AFTER_ERROR.lease);
    const e9 = await document({ text: E9_TEXT, archiveSource: boom });
    expect(e9.rows['item-1'].parseError).toBe(FAIL + AFTER_ERROR.e9);
    const { deps, state } = makeDeps({
      updates: [photo(12)],
      parseBill: async () => ({ success: false, error: 'x' }),
      archiveSource: boom
    });
    await run(deps);
    expect(state.rows['item-1'].parseError).toBe(FAIL + AFTER_ERROR.bill);
  });

  describe('R1: a caught error\'s text is never stored where the bell prints it', () => {
    let errorLog;
    beforeEach(() => {
      errorLog = jest.spyOn(logger, 'error');
    });
    afterEach(() => errorLog.mockRestore());
    const logged = () => errorLog.mock.calls.map((c) => String(c[0])).join('\n');

    class OcrFault extends Error {}

    it('a photo whose reading throws: the approved fallback, the class name in the log', async () => {
      const { deps, state } = makeDeps({
        updates: [photo(21)],
        parseBill: async () => {
          throw new OcrFault('OCR busy (queue full); retry shortly ΔΟΚΙΜΗ ΑΛΦΑ');
        }
      });
      await run(deps);
      expect(state.created[0].parseError).toBe(FAIL + AFTER_ERROR.bill);
      expect(state.created[0].parseError).not.toMatch(/OCR|busy|ΔΟΚΙΜΗ/);
      expect(state.edits[state.edits.length - 1].text).not.toMatch(/OCR|busy|ΔΟΚΙΜΗ/);
      expect(logged()).toContain('OcrFault');
      expect(logged()).not.toMatch(/queue full|ΔΟΚΙΜΗ ΑΛΦΑ/);
    });

    it('a document whose reading throws: the fallback of ITS kind, nothing of the error', async () => {
      const lease = await document({
        text: LEASE_TEXT_EMPTY,
        parseLeaseText: () => {
          throw new OcrFault('pdfjs exploded ΔΟΚΙΜΗ ΑΛΦΑ');
        }
      });
      expect(lease.created[0].parseError).toBe(FAIL + AFTER_ERROR.lease);
      const e9 = await document({
        text: E9_TEXT,
        parseE9Text: () => {
          throw new TypeError('Cannot read properties of undefined ΔΟΚΙΜΗ ΑΛΦΑ');
        }
      });
      expect(e9.created[0].parseError).toBe(FAIL + AFTER_ERROR.e9);
      expect(JSON.stringify([lease.edits, e9.edits])).not.toMatch(/pdfjs|Cannot read|ΔΟΚΙΜΗ/);
      expect(logged()).toContain('OcrFault');
      expect(logged()).toContain('TypeError');
      expect(logged()).not.toMatch(/pdfjs exploded|Cannot read properties|ΔΟΚΙΜΗ ΑΛΦΑ/);
    });

    it('a parser that REFUSES stores its own Greek text, as before', async () => {
      const { deps, state } = makeDeps({
        updates: [photo(22)],
        parseBill: async () => ({ success: false, error: 'Δεν βρέθηκε αριθμός παροχής' })
      });
      await run(deps);
      expect(state.created[0].parseError).toBe('Δεν βρέθηκε αριθμός παροχής');
    });

    it('every write of parseError in the scanner stores a sentence of the api, never an error', () => {
      const code = read('jobs/telegramInboxScanner.ts');
      const source = ts.createSourceFile('t.ts', code, ts.ScriptTarget.Latest, true);
      const writes = [];
      const visit = (node) => {
        if (
          ts.isBinaryExpression(node) &&
          node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          node.left.getText(source) === 'parseError'
        ) {
          writes.push(node.right.getText(source));
        }
        if (
          ts.isPropertyAssignment(node) &&
          node.name.getText(source) === 'parseError'
        ) {
          writes.push(node.initializer.getText(source));
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      expect(writes.length).toBe(9);
      for (const text of writes) {
        expect([text, /\berr\b|\berror\b|\.message\b|String\(/.test(text.replace(/parseResult\??\.error/g, ''))]).toEqual([text, false]);
      }
    });
  });

  it('the old Greek of the documents and of the month warnings is gone from the scanner', () => {
    const code = read('jobs/telegramInboxScanner.ts');
    for (const old of [
      'επικεφαλίδα μισθωτηρίου',
      'στοιχεία ιδιοκτήτη. Εισάγετέ',
      'γήπεδα/οικόπεδα',
      'Εισάγετε το μισθωτήριο από την εφαρμογή',
      'Εισάγετε το Ε9 από την εφαρμογή',
      'Η ανάλυση απέτυχε: ${',
      'toFixed(2)}€',
      '— δεν θα χρεωθεί σε κανέναν'
    ]) {
      expect([old, code.includes(old)]).toEqual([old, false]);
    }
  });
});

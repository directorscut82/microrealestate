/* eslint-env node, jest */
/**
 * AMOUNT-G-2: «a bill whose amount is typed on its card» is ONE rule on two sides, the server's
 * (billparser/amounttotype.ts `amountToType`, `typedAmountsOf`) and the screens' (webapps/landlord
 * utils/inboxReason.js `amountToTypeOf`, utils/billExpensePrefill.js `typedBill`), held to ONE case
 * table (fixtures/amountToType.cases.json, read by the landlord's amountToTypeBothSides.test.js too).
 * The server decides on the STORED reading, never on what the screen says; the figures a ready
 * card sends are recorded as the card shows them, and anything else is refused.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const { amountToType, centsOfText, typedAmountsOf } = await import(
  '../managers/billparser/amounttotype.js'
);
const scanner = await import('../jobs/telegramInboxScanner.js');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CASES = JSON.parse(
  fs.readFileSync(path.join(HERE, 'fixtures/amountToType.cases.json'), 'utf8')
);
const shapeOf = (p) => {
  const out = { ...CASES.base, ...p };
  for (const k of Object.keys(out)) if (out[k] === '<absent>') delete out[k];
  return out;
};

describe('the rule, on the stored shapes of the table (server)', () => {
  for (const c of CASES.rule) {
    it(`${c.name}: ${c.expected ? 'typed on its card' : 'not'}`, () => {
      expect(amountToType(shapeOf(c.p))).toBe(c.expected);
    });
  }
  it('the table says both yes and no, and every field the rule reads is varied', () => {
    expect(CASES.rule.filter((c) => c.expected).length).toBeGreaterThan(2);
    expect(CASES.rule.filter((c) => !c.expected).length).toBeGreaterThan(30);
    for (const k of Object.keys(CASES.base)) {
      expect(CASES.rule.some((c) => c.p[k] === '<absent>')).toBe(true);
      expect(CASES.rule.some((c) => c.p[k] === null)).toBe(true);
    }
  });
  it('nothing is no bill to type', () => {
    for (const p of [undefined, null, {}, 'deh', 0]) expect(amountToType(p)).toBe(false);
  });
});

describe('the typed figures (server): what a ready card sends is recorded as the card says', () => {
  for (const c of CASES.typed.filter((x) => x.sent)) {
    it(`${c.name}: recorded as typed`, () => {
      const got = typedAmountsOf(c.provider, c.sent.typedAmount, c.sent.typedPriorBalance);
      const want = { totalAmount: c.expected.totalAmount };
      if (c.provider === 'eydap') want.chargeableAmount = c.expected.chargeableAmount;
      expect(got).toEqual(want);
    });
  }
  for (const c of CASES.server) {
    it(`${c.name}: refused`, () => {
      expect(typedAmountsOf(c.provider, c.sent.typedAmount, c.sent.typedPriorBalance)).toBeNull();
    });
  }
  it('every typed text the card refuses or does not take is refused here, whatever number it is read as', () => {
    // the numbers a box that is not ready could be taken for: none of them is recorded
    for (const [provider, total, prior] of [
      ['deh', 0, undefined],
      ['deh', 1000000.01, undefined],
      ['deh', 110.005, undefined],
      ['deh', -50, undefined],
      ['eydap', 192.17, 192.17],
      ['eydap', 192.17, 250],
      ['eydap', 192.17, -1],
      ['eydap', 0, 0],
      ['eydap', 192.17, undefined]
    ]) {
      expect(typedAmountsOf(provider, total, prior)).toBeNull();
    }
  });
});

// R4 (review of AMOUNT-G-2): the ONE reading of a typed box's text (the screens' typedAmountText
// reads the same table); the bell sends the text as typed and the server reads it by this rule.
describe('R4: the text of a box, as an amount is written in Greek (server)', () => {
  for (const c of CASES.text) {
    it(`«${c.text}»: ${c.cents === 'invalid' ? 'no amount' : c.cents === null ? 'nothing typed' : c.cents}`, () => {
      const got = centsOfText(c.text);
      if (c.cents === 'invalid') expect(got).toBeNaN();
      else expect(got).toBe(c.cents);
    });
  }
  it('the table holds every case the review named', () => {
    const named = ['1e2', '12abc34', '1.23', '1.234', '1,234', '12,3,4', '-5', '5€', ' 110,00 '];
    for (const t of named) expect(CASES.text.some((c) => c.text === t)).toBe(true);
  });
  it('a ready card\'s TEXT, as the bell sends it, is recorded with the card\'s figures; any other is refused', () => {
    for (const c of CASES.typed) {
      const eydap = c.provider === 'eydap';
      const got = typedAmountsOf(c.provider, c.amount, eydap ? c.prior : undefined);
      if (!c.expected.ready) {
        expect([c.name, got]).toEqual([c.name, null]);
        continue;
      }
      expect([c.name, got]).toEqual([
        c.name,
        eydap
          ? { totalAmount: c.expected.totalAmount, chargeableAmount: c.expected.chargeableAmount }
          : { totalAmount: c.expected.totalAmount }
      ]);
    }
  });
  it('a number is taken only when finite with at most two decimals', () => {
    // (R13: a number equal to itself rounded to cents, no tolerance: 1.230000001 is no 1,23)
    for (const v of [110.005, 0.001, 1e-7, NaN, Infinity, -0.01, 1.230000001, 19.123, 110.0000001]) {
      expect(typedAmountsOf('deh', v, undefined)).toBeNull();
    }
    expect(typedAmountsOf('deh', 110.5, undefined)).toEqual({ totalAmount: 110.5 });
    expect(typedAmountsOf('deh', 1.23, undefined)).toEqual({ totalAmount: 1.23 });
    expect(typedAmountsOf('deh', 0.29, undefined)).toEqual({ totalAmount: 0.29 });
  });
});

// R5 (review of AMOUNT-G-2): every door asks the ONE rule. The bot, through its real poller, on the
// stored shapes of the table read as the parser returns them: the card to type exactly when the
// window gives it (billmanager parseBills asks amountToType of the same reading).
describe('R5: the bot\'s path, the same table', () => {
  const AMOUNT_NOT_READ =
    'Ελήφθη ο λογαριασμός, αλλά δεν διαβάστηκε το ποσό. Εκκρεμεί επιβεβαίωση στις ειδοποιήσεις της εφαρμογής.';
  const NOW = new Date('2026-07-20T10:00:00.000Z');
  async function botOf(result) {
    const state = { created: [], edits: [] };
    const message = { message_id: 1, date: Math.floor(NOW.getTime() / 1000), chat: { id: 55 }, photo: [{ file_id: 'p1', file_size: 10 }] };
    await scanner.scanTelegramInbox({
      now: () => NOW,
      findTelegramRealms: async () => [{ realmId: 'r1', realmName: 'ΔΟΚΙΜΗ', botToken: 'tok', adminChatId: '55' }],
      getOffset: async () => 0,
      setOffset: async () => {},
      getUpdates: async () => [{ update_id: 1, message }],
      downloadFile: async () => ({ buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]), fileName: 'bill.png' }),
      parseBill: async () => structuredClone(result),
      findMatch: async () => null,
      findRecordedCopy: async () => null,
      hasInboxItem: async () => false,
      createInboxItem: async (doc) => {
        state.created.push({ _id: 'item-1', ...doc });
        return 'item-1';
      },
      updateInboxItem: async (_id, patch) => {
        Object.assign(state.created[0], patch);
        return true;
      },
      tryRecapture: async () => false,
      extractPdfText: async () => '',
      parseLeaseText: () => null,
      parseE9Text: () => null,
      classifyLease: async () => ({ kind: 'new', matchedTenantId: null }),
      archiveSource: async () => null,
      sendReply: async () => 9001,
      editReply: async (_t, _c, _id, text) => {
        state.edits.push(text);
      }
    });
    await scanner._awaitParseQueue();
    return { row: state.created[0], chat: state.edits[state.edits.length - 1] };
  }
  for (const c of CASES.rule) {
    it(`${c.name}: the bot ${c.expected ? 'waits for the amount under the bell' : 'does not'}, as the window`, async () => {
      const shape = shapeOf(c.p);
      // as the parser returns a reading without its amount (no `amountNotKept`: the first reader did
      // not read it), short of the length of a whole page
      const { row, chat } = await botOf({
        success: false,
        error: 'Δεν βρέθηκε ποσό πληρωμής',
        detectedProvider: shape.provider,
        textSource: shape.textSource,
        rawText: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        partial: shape
      });
      const window = amountToType({ ...shape, provider: shape.provider, textSource: shape.textSource });
      expect(window).toBe(c.expected);
      expect(row.readReason === 'partial' && chat === AMOUNT_NOT_READ).toBe(c.expected);
      if (c.expected) {
        expect(row.parsed.missingFields).toEqual(['totalAmount']);
        expect(row.parsed.totalAmount).toBeUndefined();
        expect(row.parsed.provider).toBe(shape.provider);
      }
    });
  }
});

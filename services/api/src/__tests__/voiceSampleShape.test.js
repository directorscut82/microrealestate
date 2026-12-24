/* eslint-env node, jest */
/**
 * The voiceCommand sample row must carry createdDate (declared) — NOT
 * receivedDate (undeclared, silently dropped by mongoose strict, the
 * chargeableAmount incident). Verified against the REAL InboxItem schema:
 * a doc built the way _saveVoiceSample builds it must keep createdDate after
 * casting, and receivedDate must not survive.
 *
 * Same stakes for `decodes`: the per-call recognizer scores (p/lr/nFrames) ARE
 * the calibration dataset the shadow phase exists to collect. An undeclared
 * sub-path would be silently dropped at write — every sample a label with no
 * score — so the declaration is proven live from both sides: the writer sends
 * it (source anchor) and a schema shaped like the real one both keeps it and
 * demonstrably drops an undeclared sibling.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';

const HERE = path.dirname(fileURLToPath(import.meta.url));

it('_saveVoiceSample writes createdDate, not the strict-dropped receivedDate', () => {
  // Source-level: the scanner's writer uses createdDate and no longer references
  // receivedDate for the voice sample.
  const scanner = fs.readFileSync(path.join(HERE, '../jobs/telegramInboxScanner.ts'), 'utf8');
  // Scope to the _saveVoiceSample function body — an earlier version anchored on
  // the first "kind: 'voiceCommand'", which is the sampleExists QUERY, not the
  // create().
  const fnAt = scanner.indexOf('async function _saveVoiceSample');
  expect(fnAt).toBeGreaterThan(-1);
  const body = scanner.slice(fnAt, scanner.indexOf('\n}', fnAt));
  expect(body).toContain("kind: 'voiceCommand'");
  expect(body).toContain('createdDate: new Date()');
  // The bill lane uses receivedDate; the voice sample must NOT (undeclared path).
  expect(body).not.toMatch(/receivedDate:/);
});

it('the InboxItem schema declares createdDate but NOT receivedDate', () => {
  const schema = fs.readFileSync(
    path.join(HERE, '../../../common/src/collections/inboxItem.ts'),
    'utf8'
  );
  expect(schema).toMatch(/createdDate/);
  expect(schema).not.toMatch(/receivedDate:/);
});

describe('decodes — the calibration scores must actually reach the database', () => {
  it('the writer persists session.decodes and the REAL schema declares every field', () => {
    const scanner = fs.readFileSync(
      path.join(HERE, '../jobs/telegramInboxScanner.ts'),
      'utf8'
    );
    const fnAt = scanner.indexOf('async function _saveVoiceSample');
    const body = scanner.slice(fnAt, scanner.indexOf('\n}', fnAt));
    expect(body).toContain('decodes: session.decodes');

    const schema = fs.readFileSync(
      path.join(HERE, '../../../common/src/collections/inboxItem.ts'),
      'utf8'
    );
    // Scope to the voiceCommand block so a `decodes` elsewhere can't satisfy this.
    const vcAt = schema.indexOf('voiceCommand: {');
    const vcBlock = schema.slice(vcAt, schema.indexOf('notice: {', vcAt));
    expect(vcBlock).toMatch(/decodes:\s*\[/);
    for (const field of [
      'mode', 'value', 'p', 'lr', 'nFrames', 'truncMargin', 'truncAlt',
      'accept', 'reason', 'ms'
    ]) {
      expect(vcBlock).toMatch(new RegExp(`${field}:\\s*(String|Number|Boolean)`));
    }
  });

  it('a schema shaped like the declaration KEEPS the scores — and drops an undeclared sibling', () => {
    // Probe pattern (inboxWarningShape.test.js): the real collection file pulls the
    // whole common package in through its Realm import, so the sub-schema is rebuilt
    // exactly as declared; the source anchor above pins the two together.
    const Probe =
      mongoose.models.VoiceDecodesProbe ||
      mongoose.model(
        'VoiceDecodesProbe',
        new mongoose.Schema({
          realmId: String,
          voiceCommand: {
            type: {
              intent: String,
              decodes: [
                {
                  mode: String,
                  value: String,
                  p: Number,
                  lr: Number,
                  nFrames: Number,
                  truncMargin: Number,
                  truncAlt: Number,
                  accept: Boolean,
                  reason: String,
                  ms: Number
                }
              ],
              outcome: String
            },
            default: null
          }
        })
      );
    const doc = new Probe({
      realmId: 'r1',
      voiceCommand: {
        intent: 'rentPayment',
        decodes: [
          {
            mode: 'amount',
            value: '96',
            p: 0.8786,
            lr: -6.1,
            nFrames: 142,
            truncMargin: -0.44,
            truncAlt: 88,
            accept: true,
            reason: 'rank',
            ms: 2711,
            // UNDECLARED — must vanish silently, proving strict-drop is live
            // and therefore that every kept field above is kept only because
            // it is declared.
            spanSec: 1.9
          }
        ],
        outcome: 'validated'
      }
    });
    const out = doc.toObject().voiceCommand.decodes[0];
    expect(out.mode).toBe('amount');
    expect(out.value).toBe('96');
    expect(out.p).toBe(0.8786);
    expect(out.lr).toBe(-6.1);
    expect(out.nFrames).toBe(142);
    expect(out.truncMargin).toBe(-0.44);
    expect(out.truncAlt).toBe(88);
    expect(out.accept).toBe(true);
    expect(out.reason).toBe('rank');
    expect(out.ms).toBe(2711);
    expect(out.spanSec).toBeUndefined();
  });
});

describe('the year and the consumed message ids reach the database (VOICE0 B2, A2)', () => {
  const read = (rel) => fs.readFileSync(path.join(HERE, rel), 'utf8');
  it('the writer persists the year and every message id the dialogue consumed', () => {
    const scanner = read('../jobs/telegramInboxScanner.ts');
    const fnAt = scanner.indexOf('async function _saveVoiceSample');
    const body = scanner.slice(fnAt, scanner.indexOf('\n}', fnAt));
    expect(body).toContain('year: s.year');
    expect(body).toContain('telegramMessageIds: session.messageIds');
  });

  it('the schema, the index and the shared type declare both', () => {
    const schema = read('../../../common/src/collections/inboxItem.ts');
    const vcAt = schema.indexOf('voiceCommand: {');
    const vcBlock = schema.slice(vcAt, schema.indexOf('notice: {', vcAt));
    expect(vcBlock).toMatch(/\byear:\s*Number/);
    expect(vcBlock).toMatch(/\btelegramMessageIds:\s*\[Number\]/);
    // the replay guard looks a message up by this field
    expect(schema).toMatch(/'voiceCommand\.telegramMessageIds':\s*1/);
    const types = read('../../../../types/src/common/collections.ts');
    const tAt = types.indexOf('export type InboxItemVoiceCommand');
    const tBlock = types.slice(tAt, types.indexOf('};', tAt));
    expect(tBlock).toMatch(/\byear\?:\s*number;/);
    expect(tBlock).toMatch(/\btelegramMessageIds\?:\s*number\[\];/);
  });

  it('a schema shaped like the declaration keeps them', () => {
    const Probe =
      mongoose.models.VoiceYearProbe ||
      mongoose.model(
        'VoiceYearProbe',
        new mongoose.Schema({
          voiceCommand: {
            type: { month: Number, year: Number, telegramMessageIds: [Number] },
            default: null
          }
        })
      );
    const out = new Probe({
      voiceCommand: { month: 8, year: 2026, telegramMessageIds: [101, 102] }
    }).toObject().voiceCommand;
    expect(out.year).toBe(2026);
    expect(out.telegramMessageIds).toEqual([101, 102]);
  });
});

describe('the pending command is a record (BUTTONS C1)', () => {
  const read = (rel) => fs.readFileSync(path.join(HERE, rel), 'utf8');
  const FIELDS = [
    ['dialogueId', 'String', 'string'],
    ['asked', 'String', "'confirm' \\|"],
    ['nonce', 'String', 'string'],
    ['confirmationMessageId', 'Number', 'number'],
    ['senderId', 'Number', 'number'],
    ['expiresAt', 'Date', 'Date'],
    ['confirmationDelivered', 'Boolean', 'boolean'],
    ['chatId', 'String', 'string']
  ];
  it('the writer writes the status awaiting_confirmation and the record\'s fields', () => {
    const scanner = read('../jobs/telegramInboxScanner.ts');
    const fnAt = scanner.indexOf('async function _saveVoiceSample');
    const body = scanner.slice(fnAt, scanner.indexOf('\n}', fnAt));
    expect(body).toContain("'awaiting_confirmation'");
    for (const [field] of FIELDS) expect(body).toMatch(new RegExp(`\\b${field}:`));
  });
  it('the schema and the shared type declare every field; the dialogue is the record\'s unique key', () => {
    const schema = read('../../../common/src/collections/inboxItem.ts');
    const vcAt = schema.indexOf('voiceCommand: {');
    const vcBlock = schema.slice(vcAt, schema.indexOf('notice: {', vcAt));
    const types = read('../../../../types/src/common/collections.ts');
    const tAt = types.indexOf('export type InboxItemVoiceCommand');
    const tBlock = types.slice(tAt, types.indexOf('};', tAt));
    for (const [field, mongoType, tsType] of FIELDS) {
      expect(vcBlock).toMatch(new RegExp(`\\b${field}:\\s*${mongoType}\\b`));
      expect(tBlock).toMatch(new RegExp(`\\b${field}\\?:\\s*${tsType}`));
    }
    expect(schema).toMatch(/\{\s*realmId:\s*1,\s*'voiceCommand\.dialogueId':\s*1\s*\},\s*\{\s*unique:\s*true/);
  });
});

describe('EXECUTE mode (EXEC-1b): its fields are declared, and written for an EXECUTE record only', () => {
  const read = (rel) => fs.readFileSync(path.join(HERE, rel), 'utf8');
  const FIELDS = [
    ['mode', 'String', "'execute'"],
    ['method', 'String', "'cash' \\| 'transfer' \\| 'cheque'"],
    ['spoken', 'Boolean', 'boolean'],
    ['executeOrg', 'Boolean', 'boolean'],
    ['candidates', '\\{ type: \\[VoiceCandidateSchema\\], default: undefined \\}', '\\{ id: string; name: string \\}\\[\\]'],
    ['quote', '\\{ type: BotQuoteSchema, default: undefined \\}', 'InboxItemBotQuote']
  ];
  it('the schema and the shared type declare every field', () => {
    const schema = read('../../../common/src/collections/inboxItem.ts');
    const vcAt = schema.indexOf('voiceCommand: {');
    const vcBlock = schema.slice(vcAt, schema.indexOf('notice: {', vcAt));
    const types = read('../../../../types/src/common/collections.ts');
    const tAt = types.indexOf('export type InboxItemVoiceCommand');
    const tBlock = types.slice(tAt, types.indexOf('};', tAt));
    for (const [field, mongoType, tsType] of FIELDS) {
      expect([field, new RegExp(`\\b${field}:\\s*${mongoType}`).test(vcBlock)]).toEqual([field, true]);
      expect([field, new RegExp(`\\b${field}\\?:\\s*${tsType}`).test(tBlock)]).toEqual([field, true]);
    }
    // a tie's tenant is { id, name } and nothing else (no _id per entry)
    expect(schema).toMatch(/const VoiceCandidateSchema = new mongoose\.Schema\(\{ id: String, name: String \}, \{ _id: false \}\);/);
  });
  it('the writer writes them inside the EXECUTE condition only: a rehearsal\'s record is as it was', () => {
    const scanner = read('../jobs/telegramInboxScanner.ts');
    const fnAt = scanner.indexOf('async function _saveVoiceSample');
    const body = scanner.slice(fnAt, scanner.indexOf('\n}', fnAt));
    const literal = body.slice(body.indexOf('const voiceCommand = {'), body.indexOf('\n  };', body.indexOf('const voiceCommand = {')));
    // the spoken flag: in an organisation whose mode function answered true (X5); the rest:
    // an EXECUTE record only
    const orgAt = literal.indexOf('...(session.executeOrg ? { executeOrg: true, spoken: session.spoken } : {}),');
    const at = literal.indexOf("...(session.mode === 'execute'");
    expect([orgAt > -1, at > orgAt]).toEqual([true, true]);
    const before = literal.slice(0, orgAt);
    const inside = literal.slice(at);
    for (const [field] of FIELDS) {
      expect([field, new RegExp(`\\b${field}:`).test(before)]).toEqual([field, false]);
      expect([field, new RegExp(`\\b${field}:`).test(field === 'spoken' || field === 'executeOrg' ? literal.slice(orgAt, at) : inside)]).toEqual([field, true]);
    }
    expect(inside).toMatch(/:\s*\{\}\)\s*$/);
  });
  it('a schema shaped like the declaration keeps them, and leaves a rehearsal record without them', () => {
    const Candidate = new mongoose.Schema({ id: String, name: String }, { _id: false });
    const Probe =
      mongoose.models.VoiceExecuteProbe ||
      mongoose.model(
        'VoiceExecuteProbe',
        new mongoose.Schema({
          voiceCommand: {
            type: {
              intent: String,
              mode: String,
              method: String,
              spoken: Boolean,
              candidates: { type: [Candidate], default: undefined }
            },
            default: null
          }
        })
      );
    const execute = new Probe({
      voiceCommand: { intent: 'rentPayment', mode: 'execute', method: 'cash', spoken: true, candidates: [{ id: 'p1', name: 'ΔΟΚΙΜΗ ΑΛΦΑ' }] }
    }).toObject().voiceCommand;
    // (the sub-document's own _id is mongoose's, as on every voiceCommand)
    const own = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== '_id'));
    expect(own(execute)).toEqual({ intent: 'rentPayment', mode: 'execute', method: 'cash', spoken: true, candidates: [{ id: 'p1', name: 'ΔΟΚΙΜΗ ΑΛΦΑ' }] });
    const rehearsal = new Probe({ voiceCommand: { intent: 'rentPayment' } }).toObject().voiceCommand;
    expect(own(rehearsal)).toEqual({ intent: 'rentPayment' });
  });
});

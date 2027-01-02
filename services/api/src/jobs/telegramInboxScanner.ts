/**
 * Telegram inbox poller — Slice 4 of the bill-OCR plan (§6.1).
 *
 * In a loop of long polls (FAST: Telegram answers the moment an update arrives; D10: NOT
 * the lease scanner's hourly/once-per-day cadence — that would defeat an inbox), for each
 * realm with Telegram configured:
 *   1. getUpdates?offset=<lastUpdateId+1> with the realm's bot token.
 *   2. For each photo/document message from the realm's adminChatId:
 *      download the file (getFile → file API), run it through the SAME
 *      parseBillPdf pipeline as the import dialog, and write an InboxItem.
 *   3. Persist the new offset (TelegramOffset, one doc per realm) so an api
 *      restart resumes instead of re-ingesting.
 *
 * Single-replica assumption: api has no `replicas:` in the prod compose, so
 * one poller instance owns getUpdates. (Two replicas would race the offset —
 * Telegram long-polling is consume-once.)
 *
 * Structure mirrors jobs/leaseExpiryScanner.ts: dependency-injection hooks so
 * unit tests drive the routing/offset logic without network or mongo,
 * a loop of passes with an unref'd pause + re-entrancy guard, start/stop exports wired in
 * index.ts.
 */
import { BillTerm, Collections, Crypto, logger } from '@microrealestate/common';
import axios from 'axios';
import * as billStorage from '../managers/billstorage.js';
import { classifyDocumentText, DocClass } from '../utils/docclassify.js';
import { euro, monthYear } from '../utils/greektext.js';
import { billIdentityKey } from '../managers/billidentity.js';
import {
  redactTelegramToken,
  telegramApiBase,
  telegramAxiosOptions,
  telegramBotUrl,
  telegramFileUrl
} from '../utils/telegramurl.js';
import * as recapture from '../managers/recapturesession.js';
import {
  parseBillPdf,
  paymentCodeOf,
  looksLikeFullBillText
} from '../managers/billparser/index.js';
import { amountToType, copyAmong } from '../managers/billparser/amounttotype.js';
import { handleVoiceCommand as _routeVoiceCommand } from './voicecommandhandler.js';
import { extractTextFromPdf as _extractPdfText } from '../managers/pdfimportmanager.js';
import { parseGreekLease as _parseGreekLease } from '../managers/greekleaseparser.js';
import { parseE9 as _parseE9 } from '../managers/e9parser.js';
import { classifyAgainstExisting as _classifyLease } from '../managers/pdfimportmanager.js';
import { recognize as _recognizeVoice } from '../managers/voiceasrclient.js';
import { createNotice as _createNotice } from './noticeHelpers.js';
import { botIdOf, isCurrentBot, notePoll as _notePoll, pollOutcomeOf, takeOver, type PollOutcome } from '../managers/telegramstatus.js';
import type { VoiceSession } from '../managers/voicesession.js';
import {
  outcomeText as _outcomeText,
  UNDO_BUTTON as _UNDO_BUTTON,
  unknownText as _unknownText,
  sessionFromRecord as _sessionFromRecord,
  sweepAbandoned as _sweepAbandonedVoice
} from '../managers/voicesession.js';
import { createHash, randomUUID } from 'crypto';
import { picturesPdf } from '../managers/picturespdf.js';
import sanitizeFileName from 'sanitize-filename';
import type * as BotExecution from '../managers/botexecution.js';

// (EXEC-1b-B1b) The confirming act: the look at the ledger and the execution engine, handed to
// the dialogue; RESUME and TELL on every pass. Loaded at their first use: theirs is the rent
// engine's module graph, not the poller's, and an organisation that never records by the bot
// never loads it (see `_executionPass`).
let engineLoaded = false;
const _engine = async () => {
  const engine = await import('../managers/botexecution.js');
  engineLoaded = true;
  return engine;
};
const _previewBotRentPayment = async (realmId: string, input: { tenantId: string; term: number; amountCents: number; type: string }) =>
  (await import('../managers/rentmanager.js')).previewBotRentPayment(realmId, input);
// (WHOPAID) «ποιοι πλήρωσαν;»: the month's rows as the Rents list computes them (a reader)
const _botRentsOfMonth = async (realmId: string, year: number, month: number) =>
  (await import('../managers/rentmanager.js')).botRentsOfMonth(realmId, year, month);
const _claimCommand = async (...a: Parameters<typeof BotExecution.claim>) => (await _engine()).claim(...a);
const _runCommand = async (...a: Parameters<typeof BotExecution.run>) => (await _engine()).run(...a);
const _resumeCommands = async (...a: Parameters<typeof BotExecution.resume>) => (await _engine()).resume(...a);
const _tellCommands = async (...a: Parameters<typeof BotExecution.tell>) => (await _engine()).tell(...a);
// (EXEC-2) the undo of a payment the bot recorded: the question's look, and its yes
const _previewUndo = async (...a: Parameters<typeof BotExecution.previewUndo>) => (await _engine()).previewUndo(...a);
const _undoCommand = async (...a: Parameters<typeof BotExecution.undo>) => (await _engine()).undo(...a);

// The work that is not the poll (the stalled-item sweep, the voice records' sweep) runs on
// this minute; the poll itself is a loop of long polls (FAST).
const POLL_MS = 60_000;
// Seconds Telegram holds one getUpdates open, shared by the organisations of a pass
// (polled one after the other): T bounds how long one of them makes the others wait.
const LONG_POLL_S = 25;
// The pause after a clean pass, and the growing pauses after passes with an error: a pass
// can end at once (401, 409 while an old container still polls, the network down), and
// without these the loop would hammer Telegram with the real token.
const PASS_PAUSE_MS = 500;
const ERROR_PAUSES_MS = [5_000, 15_000, 30_000, 60_000];
const RETRY_AFTER_CAP_MS = 10 * 60_000;
// A Telegram photo of a bill is a few MB. This bound is now DELIBERATELY
// INDEPENDENT of the upload route's per-file cap (routes.ts raised that to 15MB to
// admit a multi-page CamScanner bundle) — the two are different risks: an upload
// is one operator action the landlord is waiting on, whereas the poller ingests
// unattended, one file per message, into a 384MiB container that also holds the
// ~239MB warm OCR session. 6MB comfortably covers a phone photo of a bill and
// keeps a single stray Telegram document from squeezing the OCR heap.
//
// The comment this replaces claimed parity with the upload route ("the same 6MB
// cap"), which stopped being true the moment that cap moved — the same drift that
// let the duplicated matcher below rot. Asserted parity needs a shared constant,
// not a sentence.
const MAX_TG_FILE_BYTES = 6 * 1024 * 1024;
// Pages the TICK extracts to decide which parser owns a PDF. The AADE lease
// header and the Ε9 markers are both in the document header; the full text is
// extracted again in the worker, where a slow document costs one landlord's
// wait instead of every realm's ingest.
const CLASSIFICATION_PAGES = 2;

// How many consecutive ticks an update may fail before we declare it poison and
// skip past it. A transient failure (mongo blip, Telegram file API hiccup) gets
// this many retries (passes, at the loop's error pauses) to recover WITHOUT losing the bill; a genuinely poison
// update (e.g. a permanently-bad file_id → getFile 400) is skipped after the
// budget so it can't wedge the queue forever.
const MAX_UPDATE_RETRIES = 5;
// (realmId:update_id) → consecutive failure count. Because the scan stops at the
// first failed update (contiguous-prefix advance), at most one entry per realm
// is ever live; cleared on success or on poison-skip.
const _updateRetries = new Map<string, number>();
function _retryKey(realmId: string, updateId: number): string {
  return `${realmId}:${updateId}`;
}

export interface TelegramRealmConfig {
  realmId: string;
  realmName: string;
  botToken: string;
  adminChatId: string;
}

export interface InboxScanDeps {
  now: () => Date;
  /** Realms with telegram.selected + botToken + adminChatId set (decrypted). */
  findTelegramRealms: () => Promise<TelegramRealmConfig[]>;
  /** Last consumed update_id for the realm (0 if none). */
  getOffset: (realmId: string, botId?: string | null) => Promise<number>;
  /** Persist the new last-consumed update_id. */
  // (ALIVE A7b) `botId`: the bot the pass polled (the number before «:» of its token)
  setOffset: (realmId: string, lastUpdateId: number, botId?: string | null) => Promise<void>;
  /** Telegram Bot API getUpdates: a long poll of `pollSeconds`, aborted by `signal`. */
  getUpdates: (
    botToken: string,
    offset: number,
    pollSeconds?: number,
    signal?: AbortSignal
  ) => Promise<TgUpdate[]>;
  /**
   * (ALIVE) The record of one getUpdates (the bot's state in Settings and the bell). The pass
   * does not wait for it, and nothing it does (a throw, a rejection, no answer) reaches the poll.
   */
  notePoll?: (realmId: string, outcome: PollOutcome, at: Date, botId?: string | null) => Promise<void>;
  /** Download a Telegram file by file_id; null when refused (too big, gone). */
  downloadFile: (
    botToken: string,
    fileId: string
  ) => Promise<{ buffer: Buffer; fileName: string } | null>;
  /** The bill parse pipeline (parseBillPdf) — injected for tests. */
  parseBill: (buffer: Buffer) => Promise<any>;
  /**
   * Find where the bill belongs (→ InboxItem.suggestedMatch). Three shapes:
   *  · a full hit (expense configured): buildingId + expenseId set.
   *  · a partial hit (κοινόχρηστος meter or apartment meter): the building is
   *    known, expenseId is '' so the UI offers «Νέα δαπάνη»; the shared- and
   *    unit-prefixed fields say which kind, so the prefill picks the right
   *    allocation.
   *  · `{ambiguous}`: several candidates claim this παροχή. No target is proposed,
   *    but the card must say THAT rather than «δεν βρέθηκε δαπάνη».
   */
  findMatch: (
    realmId: string,
    billingIdNormalized: string,
    /**
     * Every OTHER identifier the bill printed. Optional so the existing test stubs
     * (`async () => matchResult`) keep type-checking, and because a ΔΕΗ bill has
     * only one number — but a ΕΥΔΑΠ bill prints three and the landlord may have
     * recorded any of them.
     */
    alternateBillingIds?: string[],
    /** The bill's provider: only recorded bills of that provider are asked (KNOWN). */
    provider?: string
  ) => Promise<{
    buildingId?: string;
    buildingName?: string;
    expenseId?: string;
    expenseName?: string;
    /** KNOWN: the target came from the recorded bills; the numbers asked (the bell asks again). */
    recordedBillKeys?: string[];
    sharedProvider?: string;
    sharedLabel?: string;
    unitPropertyId?: string;
    unitLabel?: string;
    ambiguous?: string;
  } | null>;
  /** True if this telegramMessageId was already ingested for the realm. */
  hasInboxItem: (
    realmId: string,
    telegramMessageId: number
  ) => Promise<boolean>;
  createInboxItem: (doc: Record<string, unknown>) => Promise<string>;
  /**
   * Tier-2 re-capture (Slice 6 §15). If a recapture session is WAITING for this
   * realm, the next admin-chat photo MAY be a zoomed re-shot of a failed
   * RF/IBAN — NOT a new bill. tryRecapture OCRs the crop, extracts+validates
   * the target field, and resolves the session. Returns:
   *   - false        → no active session, OR the photo is NOT the re-shot
   *                    (predates the session, or parses to a DIFFERENT bill) →
   *                    NOT consumed → normal ingest (the bill is preserved).
   *   - 'recovered'  → consumed AND a checksum-valid key was recovered.
   *   - 'failed'     → consumed (it WAS the re-shot for THIS bill) but no valid
   *                    key was read; the session stays open to retry / type it.
   * `msgDate` (unix seconds, when Telegram provided it) gates out a backlog
   * bill photo sent BEFORE the session opened. Injected for tests.
   */
  tryRecapture?: (
    realm: TelegramRealmConfig,
    buffer: Buffer,
    msgDate?: number
  ) => Promise<false | 'recovered' | 'failed'>;
  /**
   * Archive the source bytes to B2 at ingest (Slice 5). Returns the object key
   * or null when B2 is not configured / upload failed — archival is
   * best-effort and never blocks ingest. Injected so unit tests skip S3.
   */
  archiveSource?: (
    realm: TelegramRealmConfig,
    billLikeId: string,
    fileName: string,
    buffer: Buffer,
    contentType?: string
  ) => Promise<string | null>;
  /** Acknowledge a message we won't ingest (wrong chat, no file, too big). */
  /** Returns the sent message's id so the ack can later be edited into the result. */
  sendReply?: (
    botToken: string,
    chatId: string | number,
    text: string
  ) => Promise<number | null>;
  /** Rewrite an earlier message; falls back to sending a new one. */
  editReply?: (
    botToken: string,
    chatId: string | number,
    messageId: number | null | undefined,
    text: string
  ) => Promise<void>;
  /**
   * Update an InboxItem in place — used to move it out of 'processing'.
   *
   * Resolves to whether the row was still 'processing' and therefore actually took the
   * patch. The caller MUST NOT assume it did: a discarded update means the landlord
   * dismissed the item, or the sweep released it, and telling them «εκκρεμεί
   * επιβεβαίωση» about a row that no longer says so leaves two surfaces disagreeing.
   */
  updateInboxItem?: (
    id: string,
    patch: Record<string, unknown>
  ) => Promise<boolean>;
  /**
   * Money-command dialogue router (shadow mode). Returns true when the message
   * WAS a voice command and is fully handled — the scanner then stops. Optional
   * so the existing test suite (which never sets it) simply skips the branch.
   * The real implementation is wired in _defaultDeps.
   */
  handleVoiceCommand?: (
    realm: TelegramRealmConfig,
    msg: NonNullable<TgUpdate['message']> | { press: NonNullable<TgUpdate['callback_query']> } | { expire: true }
  ) => Promise<boolean>;
  /** Persist a swept (abandoned) dialogue; the real writer when omitted. Injected for tests. */
  saveVoiceSample?: (session: VoiceSession) => Promise<unknown>;
  /**
   * Document-orchestrator seams. Optional in the TYPE only — `scanTelegramInbox`
   * merges `{..._defaultDeps(), ...overrides}`, so an omitted seam is the REAL
   * implementation, not a no-op. A test that sends a `.pdf` document and does
   * not inject `extractPdfText` therefore loads pdfjs and runs getDocument on
   * its fixture buffer. (An earlier version of this comment claimed the
   * opposite — "optional so the existing bill-lane tests skip them" — and that
   * false claim is what let the real extractor leak into the ack-protocol
   * suite until it timed out under load.)
   *
   * extractPdfText is the SAME extraction the upload lanes run, called at
   * RECEIPT with CLASSIFICATION_PAGES to route the document, and again in the
   * worker without a cap for the full parse. parseLeaseText / parseE9Text /
   * classifyLease run in the WORKER — pure functions injected so the
   * orchestrator tests need neither pdfjs nor mongo.
   */
  extractPdfText?: (buffer: Buffer, maxPages?: number) => Promise<string>;
  parseLeaseText?: (text: string) => any;
  parseE9Text?: (text: string) => any;
  classifyLease?: (
    parsed: any,
    realmId: string
  ) => Promise<{ kind: string; matchedTenantId: string | null }>;
  /**
   * BOTCARD C: the bill already RECORDED that a bill read in full is a copy of — in its
   * month (`storedCopyOf`, the rule of the confirm) or under another month — so the chat does not
   * tell the landlord «εκκρεμεί επιβεβαίωση» about a bill he has recorded. Null: none.
   */
  findRecordedCopy?: (
    realmId: string,
    match: { buildingId: string; expenseId: string },
    parsed: any
  ) => Promise<{ totalAmount: number; term: number } | null>;
  /**
   * (ALBUM) A later photo of an album joins the row its album's first photo made, in ONE write and
   * only while that row gathers (status 'processing', its reading not begun, fewer than
   * ALBUM_MAX_PAGES pages): the row as it now is, or null (this photo starts a row of its own).
   */
  joinAlbum?: (
    realmId: string,
    mediaGroupId: string,
    page: { messageId: number; fileId: string }
  ) => Promise<any | null>;
  /** (ALBUM) Its reading begins (a compare-and-set): the pages as stored, or null when it no longer gathers. */
  startAlbumRead?: (itemId: string) => Promise<{ messageIds: number[]; fileIds: string[] } | null>;
}

export interface TgUpdate {
  update_id: number;
  // A press on an inline button of the dialogue (BUTTONS). `message` is the message that
  // carried the button; Telegram omits it for an old one.
  callback_query?: {
    id: string;
    from: { id: number };
    message?: { message_id: number; chat: { id: number } };
    data?: string;
  };
  message?: {
    message_id: number;
    chat: { id: number };
    // The sender; the dialogue takes a typed or spoken yes only from the one who gave the command.
    from?: { id: number };
    // The message this one is a Telegram «reply» to: a yes replying to another is not bound.
    reply_to_message?: { message_id: number };
    // Unix seconds the message was sent. Used by the recapture correlation to
    // reject a bill photo that predates the open re-capture session (a genuine
    // re-shot is sent AFTER the user presses «send another photo»).
    date?: number;
    // Telegram sends multiple sizes; we take the largest (last).
    photo?: { file_id: string; file_size?: number }[];
    document?: {
      file_id: string;
      file_name?: string;
      mime_type?: string;
      file_size?: number;
    };
    // Voice note (OGG/Opus) and audio file — the money-command modality.
    voice?: { file_id: string; duration?: number; file_size?: number };
    audio?: { file_id: string; duration?: number; file_size?: number };
    // Plain typed text. A money command may arrive typed, and a dialogue reply
    // (a name, an amount, ναι/όχι) is usually typed even when it started as voice.
    text?: string;
    caption?: string;
    // (ALBUM) the messages of one album (photos or files sent together) share it
    media_group_id?: string;
  };
}

export interface InboxScanResult {
  realms: number;
  updates: number;
  ingested: number;
  skipped: number;
  errors: number;
  // Organisations that received updates and whose stored offset did not move: the same
  // updates would come back at once. The loop pauses as after an error (FAST H).
  stalled?: number;
  // The largest `retry_after` of a 429 in the pass (seconds).
  retryAfterS?: number;
}

// --- Default (production) deps ---------------------------------------------

async function _findTelegramRealms(): Promise<TelegramRealmConfig[]> {
  const realms = await Collections.Realm.find({
    'thirdParties.telegram.selected': true
  }).lean();
  const out: TelegramRealmConfig[] = [];
  for (const realm of realms as any[]) {
    const tg = realm?.thirdParties?.telegram;
    if (!tg?.botToken || !tg?.adminChatId) continue;
    try {
      out.push({
        realmId: String(realm._id),
        realmName: String(realm.name || ''),
        botToken: Crypto.decrypt(tg.botToken),
        adminChatId: String(tg.adminChatId).trim()
      });
    } catch (err: any) {
      logger.error(
        `telegram-inbox: realm ${realm._id} botToken decrypt failed: ${err?.message || err}`
      );
    }
  }
  return out;
}

// (ALIVE A7b) An offset is a position in ONE bot's sequence of update ids: it carries that bot
// (`botId`), and is only read and written for the bot the organisation has now. A document
// from before has no bot: it is taken as the current bot's, and its first write adds it.
async function _getOffset(realmId: string, botId?: string | null): Promise<number> {
  const doc: any = await Collections.TelegramOffset.findOne({
    realmId
  }).lean();
  // another bot's position: this bot starts from its beginning
  if (botId && doc?.botId !== undefined && doc.botId !== botId) return 0;
  return doc?.lastUpdateId || 0;
}

async function _setOffset(
  realmId: string,
  lastUpdateId: number,
  botId?: string | null
): Promise<void> {
  const $set = { lastUpdateId, updatedDate: new Date(), ...(botId ? { botId } : {}) };
  if (!botId) {
    await Collections.TelegramOffset.updateOne({ realmId }, { $set }, { upsert: true });
    return;
  }
  try {
    await Collections.TelegramOffset.updateOne(
      { realmId, $or: [{ botId }, { botId: { $exists: false } }] },
      { $set },
      { upsert: true }
    );
  } catch (err: any) {
    // the stored offset is another bot's (the unique realmId refused the upsert): a pass of the
    // OLD bot, in flight when the token was changed, writes nothing; the bot of the
    // organisation now takes the document over (a backup restored, a token changed by hand):
    // its number, 0 and a fresh status in one write (A7c), then this bot's own position
    if (err?.code !== 11000) throw err;
    if (await isCurrentBot(realmId, botId)) {
      await takeOver(realmId, botId);
      await Collections.TelegramOffset.updateOne({ realmId, botId }, { $set });
    }
  }
}

async function _getUpdates(
  botToken: string,
  offset: number,
  pollSeconds: number = LONG_POLL_S,
  signal?: AbortSignal
): Promise<TgUpdate[]> {
  // The poll's OWN deadline: axios' `timeout` stops counting once the headers have come,
  // so a body that trickles would hold the one request open, and the loop silent, for ever.
  const limitMs = (pollSeconds + 10) * 1000;
  const cut = new AbortController();
  const onStop = () => cut.abort();
  if (signal?.aborted) cut.abort();
  else signal?.addEventListener('abort', onStop, { once: true });
  let late = false;
  const deadline = setTimeout(() => {
    late = true;
    cut.abort();
  }, limitMs);
  deadline.unref?.();
  try {
    const resp = await axios.get(
      telegramBotUrl(botToken, 'getUpdates'),
      {
        params: {
          offset,
          allowed_updates: JSON.stringify(['message', 'callback_query']),
          timeout: pollSeconds // long poll: Telegram answers the moment an update arrives
        },
        timeout: limitMs,
        signal: cut.signal,
        ...telegramAxiosOptions()
      }
    );
    // Only Telegram's own answer is an answer. A 200 with ok:false, no list, not JSON, a
    // proxy's HTML page after a redirect, a 204: an error of this poll, never a clean pass.
    const body = resp.data;
    if (!body || typeof body !== 'object' || body.ok !== true || !Array.isArray(body.result)) {
      throw new Error(
        `getUpdates: not a Telegram answer (HTTP ${resp.status}${body && typeof body === 'object' ? `, ok=${body.ok}` : ''})`
      );
    }
    return body.result;
  } catch (err) {
    if (late) throw new Error(`getUpdates: no complete answer within ${pollSeconds + 10}s`);
    throw err;
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener('abort', onStop);
  }
}

async function _downloadFile(
  botToken: string,
  fileId: string
): Promise<{ buffer: Buffer; fileName: string } | null> {
  const meta = await axios.get(
    telegramBotUrl(botToken, 'getFile'),
    { params: { file_id: fileId }, timeout: 15_000, ...telegramAxiosOptions() }
  );
  const filePath = meta.data?.result?.file_path;
  const fileSize = meta.data?.result?.file_size || 0;
  if (!filePath) return null;
  if (fileSize > MAX_TG_FILE_BYTES) {
    logger.warn(
      redactTelegramToken(`telegram-inbox: file ${fileId} too big (${fileSize} bytes) — skipped`, botToken)
    );
    return null;
  }
  const resp = await axios.get(
    telegramFileUrl(botToken, filePath),
    {
      responseType: 'arraybuffer',
      timeout: 60_000,
      maxContentLength: MAX_TG_FILE_BYTES,
      ...telegramAxiosOptions()
    }
  );
  return {
    buffer: Buffer.from(resp.data),
    fileName: filePath.split('/').pop() || 'telegram-file'
  };
}

/**
 * Suggest where an ingested bill belongs, by CALLING the canonical matchers
 * rather than reimplementing them.
 *
 * This function used to hold a hand-copied reimplementation of
 * `findExpenseByBillingId`, carrying a comment that asserted "same matching rule
 * as parseBills". That was true on the day it was written (2026-07-25, Slice 4)
 * and silently became false when the upload path learned to compare the 9-digit
 * body of a ΔΕΗ παροχή: a bill photographed to the bot then failed to match an
 * expense the SAME bill matched when uploaded. Duplicated money-routing logic
 * drifts, and a comment claiming parity is what stops the next reader from
 * checking. Both surfaces now share one implementation.
 *
 * Also gains what the copy never had: κοινόχρηστοι (shared) meters. A shared
 * supply is looked up FIRST — as on the upload path — because a shared bill and
 * an apartment's own bill mean opposite things for allocation, and it returns the
 * building WITHOUT an expenseId so the UI offers the create-expense path instead
 * of asserting a match that does not exist yet.
 */
async function _findMatch(
  realmId: string,
  billingIdNormalized: string,
  // Every OTHER identifier the bill printed. ΕΥΔΑΠ prints three and the landlord
  // may have recorded any of them; matching only the primary tells them their own
  // bill is unrecognised, with no visible cause.
  alternateBillingIds: string[] = [],
  provider?: string
) {
  const { resolveBillTarget } = await import('../managers/billmanager.js');
  const resolution = await resolveBillTarget(
    realmId,
    [billingIdNormalized, ...alternateBillingIds],
    provider
  );
  const status = resolution.expenseStatus;
  const expenseHit = resolution.expenseHit;
  if (expenseHit) {
    return {
      buildingId: String(expenseHit.building._id),
      buildingName: expenseHit.building.name,
      expenseId: String(expenseHit.expense._id),
      expenseName: expenseHit.expense.name,
      // KNOWN: marked, so the bell asks the recorded bills again before it shows or records it
      ...(resolution.recordedBillKeys
        ? { recordedBillKeys: resolution.recordedBillKeys }
        : {})
    };
  }
  // AMBIGUOUS ≠ unmatched. Several expenses claim this παροχή, so the operator
  // must decide; proposing a shared meter here would pre-attribute the bill to
  // weaker evidence than the candidates just refused. Suggest no target — but SAY
  // SO, because the card's only other message is «δεν βρέθηκε δαπάνη», the exact
  // opposite of the truth. A landlord reading that reasonably creates ANOTHER
  // δαπάνη for the same παροχή, which deepens the ambiguity permanently.
  if (status === 'ambiguous') return { ambiguous: 'expense' };
  // No configured δαπάνη. A shared meter still tells us the BUILDING, which is
  // the slow half of what the landlord would otherwise pick by hand. `expenseId`
  // stays empty: InboxBell renders the no-match card (building/expense selects +
  // «Νέα δαπάνη») whenever expenseId is absent, which is exactly the right
  // affordance here. `provider`/`label` ride along so the create-expense prefill
  // can pick the χιλιοστά split a κοινόχρηστο needs (see sharedExpensePrefill).
  const shared = { status: resolution.sharedStatus, hit: resolution.sharedHit };
  if (shared.hit) {
    return {
      buildingId: shared.hit.buildingId,
      buildingName: shared.hit.buildingName,
      expenseId: '',
      expenseName: '',
      sharedProvider: shared.hit.provider,
      sharedLabel: shared.hit.label || ''
    };
  }
  // Two meters claim this παροχή — suggest no target rather than fall through to
  // the unit tier below, which would propose `single_unit` and bill the building's
  // whole shared supply to one apartment. Reported, not silent (see above).
  if (shared.status === 'ambiguous') return { ambiguous: 'sharedMeter' };
  // THIRD TIER, same order as the upload path (parseBills): a παροχή recorded on
  // an APARTMENT identifies that unit. This is the commonest case — it is how the
  // reported ΔΕΗ bill resolves — and the bot lacked it entirely, so that bill
  // arrived unmatched by Telegram while matching on upload. Tried LAST because a
  // shared meter and a unit meter mean opposite things for allocation, and shared
  // must win.
  // Two apartments claim this παροχή — say so rather than propose one of them.
  // `single_unit` bills 100% of the amount to the chosen flat, so an arbitrary pick is
  // the entire bill in the wrong place.
  if (resolution.unitStatus === 'ambiguous') return { ambiguous: 'unit' };
  const unit = resolution.unitHit;
  if (unit) {
    return {
      buildingId: unit.buildingId,
      buildingName: unit.buildingName,
      expenseId: '',
      expenseName: '',
      unitPropertyId: unit.propertyId,
      unitLabel: unit.unitLabel
    };
  }
  return null;
}

async function _hasInboxItem(
  realmId: string,
  telegramMessageId: number
): Promise<boolean> {
  const existing = await Collections.InboxItem.findOne({
    realmId,
    // (ALBUM) or a later page of an album, kept among its row's pages
    $or: [
      { telegramMessageId },
      { mediaGroupId: { $type: 'string' }, 'albumPages.messageId': telegramMessageId }
    ]
  }).lean();
  return !!existing;
}

/** Returns the new row's id: the background parse needs it to finish the row. */
async function _createInboxItem(doc: Record<string, unknown>): Promise<string> {
  const created: any = await Collections.InboxItem.create(doc);
  return String(created?._id || '');
}

/**
 * (ALBUM) A page joins its album's row in ONE write, only while the row gathers: nothing else (its
 * reading, a dismiss, the sweep) has taken it, and it holds fewer than ALBUM_MAX_PAGES pages.
 * `$addToSet`: a page given again adds nothing.
 */
async function _joinAlbum(
  realmId: string,
  mediaGroupId: string,
  page: { messageId: number; fileId: string }
): Promise<any | null> {
  return Collections.InboxItem.findOneAndUpdate(
    {
      realmId,
      mediaGroupId,
      status: 'processing',
      readStartedAt: { $exists: false },
      [`albumPages.${ALBUM_MAX_PAGES - 1}`]: { $exists: false }
    },
    {
      $addToSet: { albumPages: { messageId: page.messageId, fileId: page.fileId } },
      $set: { updatedDate: new Date() }
    },
    { new: true }
  ).lean();
}

/** (ALBUM) The album's reading begins (a compare-and-set): its pages as stored, or null. */
async function _startAlbumRead(itemId: string): Promise<{ messageIds: number[]; fileIds: string[] } | null> {
  const row: any = await Collections.InboxItem.findOneAndUpdate(
    { _id: itemId, status: 'processing', readStartedAt: { $exists: false } },
    { $set: { readStartedAt: new Date(), updatedDate: new Date() } },
    { new: true }
  ).lean();
  return row ? _pagesOf(row) : null;
}

/** (ALBUM) A row's pages in the order of their messages (the order the landlord sent them). */
function _pagesOf(row: any): { messageIds: number[]; fileIds: string[] } {
  const pages = [...(Array.isArray(row?.albumPages) ? row.albumPages : [])].sort(
    (a: any, b: any) => a.messageId - b.messageId
  );
  return { messageIds: pages.map((p: any) => p.messageId), fileIds: pages.map((p: any) => p.fileId) };
}

/**
 * Finish a row ONLY while it is still 'processing'.
 *
 * The parse runs off the tick, so the landlord can dismiss the item from the bell while it
 * is in flight. An unconditional update would then set it back to 'pending' and resurrect
 * something they explicitly dismissed. Guarding on the current status makes the dismiss
 * win, which is the right precedence: it is the human's decision against a background job.
 */
async function _updateInboxItem(
  id: string,
  patch: Record<string, unknown>
): Promise<boolean> {
  const res = await Collections.InboxItem.updateOne(
    { _id: id, status: 'processing' },
    { $set: { ...patch, updatedDate: new Date() } }
  );
  if (!res.matchedCount) {
    logger.info(
      `telegram-inbox: item ${id} was no longer 'processing' (dismissed while parsing?) — parse result discarded`
    );
    return false;
  }
  return true;
}

// Tier-2: consume a re-shot photo for an active recapture session. OCR the
// (already-zoomed) image, pull the target RF/IBAN, checksum-validate, resolve
// the session so the polling dialog picks it up. Returns true when consumed.
async function _tryRecapture(
  realm: TelegramRealmConfig,
  buffer: Buffer,
  msgDate?: number
): Promise<false | 'recovered' | 'failed'> {
  const now = Date.now();
  const session = recapture.activeSessionForRealm(realm.realmId, now);
  if (!session) return false;

  // GATES (recapture-hijack HIGH + Step-7 unbound-session follow-up): only
  // consume this photo as the re-shot when
  //   (1) its Telegram timestamp is AFTER the session opened (not a backlog
  //       bill), and
  //   (2) if the session is BOUND to a bill, the photo does not parse to a
  //       DIFFERENT billingId, and
  //   (3) if the session is UNBOUND (the receipt-recapture dialog sends no
  //       billingId — the common case), the photo does NOT parse as a full bill.
  //       A genuine re-shot is a ZOOM of one RF/IBAN line and yields no full
  //       bill; a photo that parses as a whole bill is a NEW bill the user sent
  //       while the dialog was open, which must be INGESTED, not swallowed.
  // A photo failing any gate → return false → normal ingest PRESERVES it (never
  // consumed, its RF never injected). We ALWAYS parse now (both to feed gate 2
  // and to detect the full-bill case for gate 3); the parse result's OCR text
  // is reused for the RF/IBAN extraction below so there is no double-OCR.
  //
  // "Is this a full bill?" (gate-3 signal) is provider-honest (Step-7 rounds 2+3
  // reconciled two opposite regressions):
  //   - DEH is the ONLY provider the app fully parses, and it is what the receipt
  //     dialog corrects. A DEH bill parses to success:true ONLY with a period —
  //     a DEH payment SLIP / RF-line zoom (which prints "ΔΕΗ" next to the code)
  //     has no period → success:false. So use pr.success for DEH: a full DEH
  //     bill is flagged (ingested), a slip/zoom is NOT (correctly treated as the
  //     re-shot — this preserves the recapture happy path, round-3 fix).
  //   - EYDAP/EPA never parse to success (unsupported) but carry an RF, so
  //     pr.success can't protect them; and the app never matches an EYDAP/EPA
  //     RECEIPT (only DEH bills exist), so ANY EYDAP/EPA photo in a DEH-receipt
  //     window is definitionally not the re-shot → flag it via its marker so it
  //     is ingested, not swallowed (round-2 fix).
  // A garbled-OCR DEH bill (no parseable period) or an UNLISTED provider
  // (Elpedison/Protergia/… not in PROVIDER_MARKERS) is neither success nor a
  // known marker — the named-provider gates above miss it. The text-VOLUME
  // backstop (looksLikeFullBillText) catches it provider-agnostically: a full
  // A4 bill OCRs to hundreds of chars, a genuine single-code re-shot to a
  // handful, so a document-sized photo is flagged as a full bill regardless of
  // provider (Step-7 round-4 residual C closed). This makes the gate robust to
  // provider coverage instead of depending on it.
  let parsedBillingId: string | undefined;
  let parsedAsFullBill = false;
  let parsedText: string | undefined;
  try {
    const pr: any = await parseBillPdf(buffer);
    if (typeof pr?.rawText === 'string') parsedText = pr.rawText;
    if (pr?.success && pr.bill?.billingIdNormalized) {
      parsedBillingId = String(pr.bill.billingIdNormalized);
    } else if (pr?.amountNotKept && pr.partial?.billingIdNormalized) {
      // AMOUNT-G (D3): a bill read whole whose amount was not kept is that bill, as when accepted
      parsedBillingId = String(pr.partial.billingIdNormalized);
    }
    if (
      pr?.success ||
      pr?.amountNotKept ||
      pr?.detectedProvider === 'eydap' ||
      pr?.detectedProvider === 'epa' ||
      looksLikeFullBillText(pr?.rawText)
    ) {
      parsedAsFullBill = true;
    }
  } catch {
    // parse failed → likely a pure RF-line zoom (no full bill) → leave
    // parsedAsFullBill false so the gates let the RF/IBAN extraction proceed.
  }
  if (
    !recapture.isRecaptureCandidate(
      session,
      msgDate,
      parsedBillingId,
      parsedAsFullBill
    )
  ) {
    logger.info(
      `telegram-inbox: photo is NOT the re-shot for realm ${realm.realmId} (older than session, a different bill ${parsedBillingId}, or a full bill on an unbound session) — ingesting normally`
    );
    return false;
  }

  try {
    const { extractRFs, extractIBANs } = await import(
      '../managers/billparser/matching.js'
    );
    // Reuse the OCR text from the parse above when present; only OCR again if
    // the parse yielded no text (e.g. it threw before producing rawText).
    let text = parsedText;
    if (text === undefined) {
      const { ocrImage } = await import('../managers/billparser/ocr.js');
      text = await ocrImage(buffer);
    }
    const found =
      session.target === 'rf' ? extractRFs(text) : extractIBANs(text);
    if (found.length) {
      recapture.resolveSession(realm.realmId, found[0], now);
      logger.info(
        `telegram-inbox: recapture recovered ${session.target} for realm ${realm.realmId}`
      );
      return 'recovered';
    }
    // A photo arrived for THIS bill but still no valid key — consume it (it WAS
    // the re-shot, even if it failed) so it isn't mis-ingested as a bill; the
    // session stays waiting until timeout so the user can retry or type it.
    return 'failed';
  } catch (err: any) {
    logger.warn(`telegram-inbox: recapture OCR failed: ${err?.message || err}`);
    return 'failed';
  }
}

// Archive the source bytes to B2 at ingest (best-effort). Uses a synthetic
// pre-Bill id (the telegram message id) for the key path — the confirmed Bill
// later carries this key on pdfUrl, so it need not match the Bill _id.
async function _archiveSource(
  realm: TelegramRealmConfig,
  billLikeId: string,
  fileName: string,
  buffer: Buffer,
  /** Telegram's own mime type. Falling back to a filename sniff stored a PDF
   *  whose name lacked the extension as image/jpeg. */
  contentType?: string
): Promise<string | null> {
  // The realm lookup is INSIDE the try. Outside it, a mongo blip here threw out
  // of a function whose whole contract is "best-effort, never blocks ingest" —
  // and the throw propagated into the caller's catch, which discards an ALREADY
  // SUCCESSFUL parse and tells the landlord the analysis failed. Archival must
  // not be able to lose a parse. (Pre-existing on the bill lane; the two import
  // kinds inherited it.)
  try {
    const b2Config = await _b2ConfigForRealm(realm.realmId);
    if (!b2Config) return null;
    const key = billStorage.billObjectKey(
      realm.realmName,
      realm.realmId,
      billLikeId,
      fileName
    );
    const ct =
      contentType ||
      (/\.pdf$/i.test(fileName) ? 'application/pdf' : 'image/jpeg');
    const res = await billStorage.uploadBuffer(b2Config, key, buffer, ct);
    return res.key;
  } catch (err: any) {
    logger.error(
      `telegram-inbox: source archive failed (realm ${realm.realmId}): ${err?.message || err}`
    );
    return null;
  }
}

async function _b2ConfigForRealm(
  realmId: string
): Promise<billStorage.B2Config | null> {
  const realm: any = await Collections.Realm.findOne({ _id: realmId }).lean();
  const b2 = realm?.thirdParties?.b2;
  return billStorage.isEnabled(b2) ? (b2 as billStorage.B2Config) : null;
}

/**
 * BOTCARD E: no tax number in a text sent to Telegram. A 9-digit run, and «ΑΦΜ» / «Α.Φ.Μ»
 * with what follows it, are taken out of every text the bot sends — also out of a name a
 * reader got wrong (a lease with two tenants read the first one's «Α.Φ.Μ: …» into his name:
 * review of BOTCARD). RF codes and supply numbers hold no run of exactly nine digits.
 */
export function _withoutTaxNumbers(text: string): string {
  const raw = String(text ?? '');
  const out = raw
    .replace(/\(?[ \t]*Α\.?[ \t]?Φ\.?[ \t]?Μ\.?[^\d()\n]{0,24}\d*[ \t]*\)?/gi, ' ')
    .replace(/(?<!\d)\d{9}(?!\d)/g, '');
  return out === raw
    ? raw
    : out
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/ ([).,])/g, '$1')
        .replace(/\( /g, '(')
        .replace(/[ \t]+(\n|$)/g, '$1');
}

/**
 * Send a reply and return the sent message's id.
 *
 * The id is what lets the immediate ACK later become the RESULT — one message that
 * changes, rather than an ack the landlord has to scroll past to find the outcome. It
 * returns null on failure because a reply is never worth failing an ingest over: the bill
 * is already recorded and the app's own bell is the durable surface.
 */
async function _sendReply(
  botToken: string,
  chatId: string | number,
  text: string,
  // one row of inline buttons (the dialogue's confirmation and correction)
  buttons?: { text: string; data: string }[]
): Promise<number | null> {
  try {
    const res = await axios.post(
      telegramBotUrl(botToken, 'sendMessage'),
      {
        chat_id: chatId,
        text: _withoutTaxNumbers(text),
        disable_web_page_preview: true,
        ...(buttons?.length
          ? { reply_markup: { inline_keyboard: [buttons.map((b) => ({ text: b.text, callback_data: b.data }))] } }
          : {})
      },
      { timeout: 15_000, ...telegramAxiosOptions() }
    );
    return res?.data?.result?.message_id ?? null;
  } catch (err: any) {
    logger.warn(redactTelegramToken(`telegram-inbox: reply failed: ${err?.message || err}`, botToken));
    return null;
  }
}

/**
 * Rewrite a message already sent — used to turn «επεξεργάζομαι…» into the outcome.
 *
 * Falls back to a NEW message when the edit fails (the ack may be too old to edit, or
 * never sent because Telegram was briefly unreachable). Silence is the one thing that is
 * not acceptable here: the landlord is waiting on this specific message to change.
 */
async function _editReply(
  botToken: string,
  chatId: string | number,
  messageId: number | null | undefined,
  text: string
): Promise<void> {
  if (messageId) {
    try {
      await axios.post(
        telegramBotUrl(botToken, 'editMessageText'),
        {
          chat_id: chatId,
          message_id: messageId,
          text: _withoutTaxNumbers(text),
          disable_web_page_preview: true
        },
        { timeout: 15_000, ...telegramAxiosOptions() }
      );
      return;
    } catch (err: any) {
      logger.warn(
        redactTelegramToken(`telegram-inbox: edit of message ${messageId} failed, sending a new one: ${err?.message || err}`, botToken)
      );
    }
  }
  await _sendReply(botToken, chatId, text);
}

/** The buttons of a dialogue message go and its text stays (editMessageReplyMarkup); a refusal is logged. */
async function _removeButtons(botToken: string, chatId: string | number, messageId: number): Promise<void> {
  try {
    await axios.post(
      telegramBotUrl(botToken, 'editMessageReplyMarkup'),
      { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } },
      { timeout: 15_000, ...telegramAxiosOptions() }
    );
  } catch (err: any) {
    logger.warn(redactTelegramToken(`telegram-inbox: buttons of message ${messageId} not removed: ${err?.message || err}`, botToken));
  }
}

/**
 * (EXEC-1b-B1b, F) TELL's `send`: the outcome of a settled act, in the record's own chat, by the
 * bot of the record's organisation as it is NOW (no Telegram settings any more: false). After a
 * PRESS the confirmation message is edited into the outcome (its buttons go with the edit);
 * «not modified» is told; «not found» / «can't be edited»: one new message instead. After a YES
 * (its act id is the message after the confirmation, the only one a yes can claim): a new
 * message, then the confirmation's buttons go. True only when Telegram accepted.
 */
async function _sendOutcome(rec: any): Promise<boolean> {
  const vc = rec?.voiceCommand;
  if (!vc?.chatId) return false;
  const token = await _botTokenForRealm(String(rec.realmId), new Map());
  if (!token) return false;
  const text = _outcomeText(rec);
  const ex = vc.execution || {};
  // (EXEC-2) a payment taken back: its question becomes the outcome, «Αναίρεση» goes from the
  // message that told the payment
  if (ex.state === 'undone') {
    const question = typeof ex.undoMessageId === 'number' ? ex.undoMessageId : null;
    if (!(await _editOutcome(token, vc, question, text))) return false;
    if (typeof ex.outcomeMessageId === 'number' && ex.outcomeMessageId !== question) {
      await _removeButtons(token, vc.chatId, ex.outcomeMessageId);
    }
    return true;
  }
  // (EXEC-2) a recorded payment's message carries ONE button: «Αναίρεση»
  const buttons =
    ex.state === 'recorded' && vc.nonce ? [{ text: _UNDO_BUTTON, data: `vu:${vc.nonce}:u` }] : undefined;
  const confirmation = typeof vc.confirmationMessageId === 'number' ? vc.confirmationMessageId : null;
  const byYes = confirmation != null && ex.actId === String(confirmation + 1);
  const told = await _editOutcome(token, vc, byYes ? null : confirmation, text, buttons);
  if (!told) return false;
  if (byYes && vc.buttonsDelivered !== false) await _removeButtons(token, vc.chatId, confirmation!);
  if (buttons && typeof told === 'number') {
    // which message holds «Αναίρεση», for the undo to take it off (a failure: it stays there)
    await Collections.InboxItem.updateOne(
      { _id: rec._id, realmId: rec.realmId },
      { $set: { 'voiceCommand.execution.outcomeMessageId': told } }
    ).catch((err: any) => logger.warn(`telegram-inbox: the message of ${vc.dialogueId} not noted: ${err?.message || err}`));
  }
  return true;
}

/**
 * The outcome in the message `messageId` (edited; «not modified» is told; «not found» / «can't
 * be edited»: one new message instead), or a new message when there is none. The message that
 * holds it, true when Telegram did not say, false when it was not told.
 */
async function _editOutcome(
  token: string,
  vc: any,
  messageId: number | null,
  text: string,
  buttons?: { text: string; data: string }[]
): Promise<number | boolean> {
  if (messageId != null) {
    try {
      await axios.post(
        telegramBotUrl(token, 'editMessageText'),
        {
          chat_id: vc.chatId,
          message_id: messageId,
          text: _withoutTaxNumbers(text),
          disable_web_page_preview: true,
          ...(buttons
            ? { reply_markup: { inline_keyboard: [buttons.map((b) => ({ text: b.text, callback_data: b.data }))] } }
            : {})
        },
        { timeout: 15_000, ...telegramAxiosOptions() }
      );
      return messageId;
    } catch (err: any) {
      const said = String(err?.response?.data?.description || '');
      if (/message is not modified/i.test(said)) return messageId;
      if (!/message to edit not found|message can't be edited/i.test(said)) {
        logger.warn(redactTelegramToken(`telegram-inbox: outcome of ${vc.dialogueId} not told: ${err?.message || err}`, token));
        return false;
      }
    }
  }
  const sent = await _sendReply(token, vc.chatId, text, buttons);
  return sent == null ? false : sent;
}

/**
 * (EXEC-1b-B1b, F) TELL's `notify`: a row in the bell (not a Telegram message: the engine tells
 * the chat itself), one per dialogue and kind; a write that failed is thrown (asked again).
 */
async function _notifyOutcome(rec: any, kind: 'unknown' | 'undeliverable'): Promise<void> {
  const vc = rec.voiceCommand || {};
  const term = String(vc.quote?.term ?? '');
  let failure: unknown = null;
  await _createNotice(
    {
      realmId: String(rec.realmId),
      code: kind === 'unknown' ? 'bot-payment-unknown' : 'bot-payment-undeliverable',
      message: kind === 'unknown' ? _unknownText(vc.quote || {}) : _outcomeText(rec),
      link: /^\d{6}/.test(term) ? `/rents/${term.slice(0, 4)}.${term.slice(4, 6)}` : '',
      dedupeKey: `bot-payment-${kind}:${vc.dialogueId}`
    },
    {
      insertNotice: async (doc) => {
        try {
          return await Collections.InboxItem.create(doc);
        } catch (err: any) {
          if (err?.code !== 11000) failure = err;
          throw err;
        }
      }
    }
  );
  if (failure) throw failure;
}

/** (EXEC-1b-B1b) The outcome of a settled act told once more (the same act delivered again). */
async function _retellCommand({ realmId, dialogueId }: { realmId: string; dialogueId: string }): Promise<void> {
  const rec = await Collections.InboxItem.findOne({
    realmId,
    kind: 'voiceCommand',
    'voiceCommand.dialogueId': dialogueId,
    status: 'validated'
  }).lean();
  if ((rec as any)?.voiceCommand?.execution?.state) await _sendOutcome(rec);
}

// one RESUME / TELL at a time in this process (the pass, the start, an act's settle)
let executionRunning = false;

/**
 * (EXEC-1b-B1b, G) The engine's work from the records alone: RESUME what a failure or a crash
 * left, then TELL every settled outcome not told yet. A failure of either is logged and stops
 * nothing else; one already running is not waited for.
 */
async function _executionPass(now: Date = new Date(), { resume = true }: { resume?: boolean } = {}): Promise<void> {
  if (executionRunning) return;
  executionRunning = true;
  try {
    // nothing for the engine while no command of any organisation was ever in EXECUTE mode (a
    // failed look: the next pass looks again)
    if (!engineLoaded) {
      const any = await Promise.resolve()
        .then(() => Collections.InboxItem.exists({ kind: 'voiceCommand', 'voiceCommand.mode': 'execute' }))
        .catch(() => null);
      if (!any) return;
    }
    if (resume) {
      await _resumeCommands(now).catch((err: any) =>
        logger.error(`telegram-inbox: the confirmed commands were not resumed: ${err?.message || err}`)
      );
    }
    await _tellCommands(now, { send: _sendOutcome, notify: _notifyOutcome }).catch((err: any) =>
      logger.error(`telegram-inbox: the outcomes of the confirmed commands were not told: ${err?.message || err}`)
    );
  } finally {
    executionRunning = false;
  }
}

/**
 * EXPORTED so the REAL implementations can be tested, not just the injected
 * stubs. The existing suite passes `findMatch: async () => matchResult`, which
 * exercises the plumbing and is blind to the matcher itself — exactly how this
 * file's hand-copied matcher was free to drift out of step with the upload path
 * for weeks without a single test going red.
 */
/**
 * A parser warning CODE → the Greek sentence the bell shows.
 *
 * The parser emits codes, not prose, so the wording lives with the surface that
 * displays it. Only the codes worth interrupting the landlord for are mapped; an
 * unmapped code returns null and is not rendered, because a warning nobody can act on
 * trains them to dismiss the ones they can.
 */
export function _parserWarningMessage(
  code: string,
  bill: {
    totalAmount?: number;
    chargeableAmount?: number;
    priorBalance?: number;
  }
): string | null {
  const owed = Number(bill?.totalAmount) || 0;
  const chargeable = Number(bill?.chargeableAmount) || 0;
  switch (code) {
    case 'prior-balance-included-in-payable': {
      // The figure the DOCUMENT states. `owed - chargeable` is a different quantity and
      // disagrees with it whenever the subtotal was also overridden. See
      // BillFields.priorBalance.
      const arrears =
        bill?.priorBalance ?? Math.round((owed - chargeable) * 100) / 100;
      return `Ο λογαριασμός περιλαμβάνει ${euro(arrears)} από προηγούμενη περίοδο. Οι ενοικιαστές χρεώνονται μόνο τα ${euro(chargeable)} της τρέχουσας.`;
    }
    case 'breakdown-does-not-sum-to-subtotal':
      return 'Η ανάλυση του λογαριασμού δεν αθροίζει στο μερικό σύνολο — ελέγξτε το ποσό στο έντυπο.';
    // THE TWO THAT CHANGE THE FIGURE. The parser substitutes the itemised sum for the
    // printed ΜΕΡΙΚΟ ΣΥΝΟΛΟ when they disagree, or derives it when the bill prints none, so
    // the amount the tenants are charged is not the number on the paper. Neither code
    // reached any surface — and on THIS lane the amount is rendered read-only, so the
    // landlord could not even have corrected it. Found by a source-derived census of the
    // codes the parsers emit; a hand-maintained list had simply never heard of them.
    case 'subtotal-label-overridden-by-breakdown-sum':
      return `Το τυπωμένο μερικό σύνολο διαφωνεί με τις αναλυτικές γραμμές, οπότε οι ενοικιαστές χρεώνονται το άθροισμα των γραμμών, ${euro(chargeable)}. Ελέγξτε το στο έντυπο.`;
    case 'subtotal-derived-from-breakdown':
      return `Ο λογαριασμός δεν αναγράφει μερικό σύνολο για την περίοδο, οπότε οι ενοικιαστές χρεώνονται ${euro(chargeable)}, από το άθροισμα των αναλυτικών γραμμών.`;
    case 'breakdown-exceeds-subtotal':
      return 'Μέρος των αναλυτικών γραμμών υπερβαίνει ήδη το αναγραφόμενο μερικό σύνολο — πιθανή λάθος ανάγνωση του ποσού.';
    // The one that costs money if ignored, and on THIS lane the amount is read-only, so
    // the instruction has to be «do it in the app», not «check the figure».
    case 'subtotal-not-read-payable-charged':
      return 'Δεν διαβάστηκε το μερικό σύνολο της περιόδου, οπότε οι ενοικιαστές θα χρεωθούν το συνολικό οφειλόμενο — μαζί με τυχόν προηγούμενες οφειλές. Διορθώστε το ποσό στη δαπάνη πριν το επιβεβαιώσετε.';
    case 'payment-string-does-not-corroborate':
      return 'Ο κωδικός πληρωμής δεν συμφωνεί με τα υπόλοιπα στοιχεία — μην τον σαρώσετε, πληρώστε από το έντυπο.';
    case 'tiers-do-not-sum-to-consumption':
    case 'tier-amounts-do-not-sum-to-charges':
      return 'Η ανάλυση κατανάλωσης δεν συμφωνεί με το σύνολο — πιθανή λάθος ανάγνωση.';
    case 'registry-number-disagrees':
    case 'period-disagrees':
      return 'Δύο σημεία του λογαριασμού δίνουν διαφορετική τιμή για το ίδιο στοιχείο — ελέγξτε το έντυπο.';
    default:
      return null;
  }
}

/**
 * BOTCARD C: why a bill was refused, as ONE code that the chat (here) and the bell
 * (InboxBell, through its locale keys) both turn into a sentence, so the two cannot give
 * opposite advice. Read from what crosses the boundary of the parser: its provider, its error
 * text (the coverage refusal is a sentence, billparser/index.ts) and its `partial`.
 *  - notSupported: a provider the app does not read (gas): a better file will not help; its
 *    code kept when the app writes its name (CARD C1);
 *  - partial: the text of a ΔΕΗ BILL (it prints its consumption period: a payment receipt
 *    never does) with only amount / period / supply unread, and the supply read or else the
 *    amount and the period: what was read is shown, and the landlord records it from the
 *    building (ΔΕΗ only — a ΕΥΔΑΠ / NOVA partial holds only what is OWED, a previous balance
 *    included);
 *  - partialNotCompletable: a ΕΥΔΑΠ / NOVA bill read in part;
 *  - otherProvider: a PDF's own text, 300 characters or more, of no provider read (CARD C3);
 *  - noText: a picture in which not one letter or digit was read (CARD C4);
 *  - notRecognised: anything else (a letter, a receipt, a blurred photo, a file that is neither
 *    a PDF nor a picture: CARD C6).
 * (The start-up sweep stores a fifth code of its own, 'interrupted': CARD C2.)
 */
export type BillRefusal =
  | { reason: 'notSupported'; provider?: string }
  | { reason: 'notRecognised' | 'otherProvider' | 'noText' }
  | { reason: 'partialNotCompletable'; provider: 'eydap' | 'nova' }
  | { reason: 'partial'; missing: string[] };

// the parts a partly read bill may lack, in the order they are named
const COMPLETABLE = ['billingId', 'totalAmount', 'period'];
// CARD C1: the unsupported providers the app writes the name of (as PROVIDER_LABEL in the bell)
const NOT_SUPPORTED_NAME: Record<string, string> = { epa: 'ΕΠΑ' };

export function _refusalOf(parseResult: any): BillRefusal {
  const provider = parseResult?.detectedProvider;
  if (
    provider === 'epa' ||
    /δεν υποστηρίζεται|Μη υποστηριζόμενος/i.test(String(parseResult?.error || ''))
  ) {
    // CARD C1: named only by a name the app writes (an own-property look: «constructor» is none)
    return Object.prototype.hasOwnProperty.call(NOT_SUPPORTED_NAME, provider)
      ? { reason: 'notSupported', provider }
      : { reason: 'notSupported' };
  }
  // CARD C4: a picture in which the reader found not one letter or digit
  if (
    parseResult?.textSource === 'image-ocr' &&
    !/[\p{L}\p{N}]/u.test(String(parseResult?.rawText ?? ''))
  ) {
    return { reason: 'noText' };
  }
  // CARD C3: a PDF's own text, a whole document's worth, of no provider the app reads: a
  // better file will not help (a scanned PDF is OCR'd like a photo: «send it as a PDF» stays)
  if (
    parseResult?.textSource === 'pdf-text' &&
    looksLikeFullBillText(parseResult?.rawText) &&
    !['deh', 'eydap', 'nova'].includes(provider)
  ) {
    return { reason: 'otherProvider' };
  }
  // AMOUNT-G (D3): a bill read whole whose amount was not kept is a bill of its provider, of
  // any length: only its amount was not read (the card of a bill read in part)
  // R5 (review of AMOUNT-G-2): and every bill of the ONE rule of the card to type (amounttotype.ts
  // `amountToType`, the window's): asked of the reading as the window asks it, before any other
  // test of a partial reading (its length, its provider)
  if (
    parseResult?.amountNotKept ||
    amountToType({
      ...(parseResult?.partial || {}),
      provider: parseResult?.partial?.provider || provider,
      textSource: parseResult?.textSource
    })
  ) {
    return { reason: 'partial', missing: ['totalAmount'] };
  }
  const p = parseResult?.partial;
  if (!p || !looksLikeFullBillText(parseResult?.rawText)) return { reason: 'notRecognised' };
  if (provider === 'eydap' || provider === 'nova') {
    return { reason: 'partialNotCompletable', provider };
  }
  if (provider !== 'deh') return { reason: 'notRecognised' };
  // a BILL, not a receipt that names a supply and an amount: the label of the consumption
  // period, as the ΔΕΗ reader looks for it (deh.ts), is on every ΔΕΗ bill and on no receipt
  if (!/Περ[ίι]οδος[ \t]+Καταν[άα]λωσης/i.test(parseResult?.rawText || '')) {
    return { reason: 'notRecognised' };
  }
  const codes = new Set<string>(p.missingFields || []);
  const read = {
    billingId: !codes.has('billingId') && !!p.billingIdNormalized,
    totalAmount: !codes.has('totalAmount') && Number(p.totalAmount) > 0,
    // ΔΕΗ refuses an inverted period without naming it among the missing fields
    period:
      !codes.has('period') &&
      !!p.periodStart &&
      !!p.periodEnd &&
      new Date(p.periodEnd).getTime() >= new Date(p.periodStart).getTime()
  } as Record<string, boolean>;
  const missing = COMPLETABLE.filter((f) => !read[f]);
  if (
    !missing.length ||
    [...codes].some((c) => !COMPLETABLE.includes(c)) ||
    !(read.billingId || (read.totalAmount && read.period))
  ) {
    return { reason: 'notRecognised' };
  }
  return { reason: 'partial', missing };
}

/** What a partly read ΔΕΗ bill stores: what was read, never a part it did not read. */
function _partialParsed(parseResult: any, missing: string[]): Record<string, unknown> {
  const p = parseResult.partial;
  const parsed: Record<string, unknown> = {
    // (AMOUNT-G: a bill read whole whose amount was not kept carries its own provider)
    provider: p.provider || parseResult.detectedProvider || 'deh',
    ocrText: (parseResult.rawText || '').slice(0, 4000),
    textSource: parseResult.textSource,
    missingFields: missing
  };
  if (!missing.includes('billingId')) {
    parsed.billingId = p.billingId;
    parsed.billingIdNormalized = p.billingIdNormalized;
  }
  if (!missing.includes('totalAmount')) parsed.totalAmount = p.totalAmount;
  if (!missing.includes('period')) {
    parsed.periodStart = p.periodStart;
    parsed.periodEnd = p.periodEnd;
  }
  for (const k of ['issueDate', 'dueDate', 'rfCode', 'paymentCode']) {
    if (p[k]) parsed[k] = p[k];
  }
  // the month as a full read anchors it (the issue month, else the end of the period)
  parsed.proposedTerm = BillTerm.computeChargeTerm(parsed as any);
  return parsed;
}

const PART_NAME: Record<string, string> = {
  billingId: 'ο αριθμός παροχής',
  totalAmount: 'το ποσό',
  period: 'η περίοδος κατανάλωσης'
};
const PROVIDER_NAME: Record<string, string> = { eydap: 'ΕΥΔΑΠ', nova: 'NOVA' };
const PHOTO_HINT =
  ' Το Telegram συμπιέζει τις φωτογραφίες — στείλτε το ίδιο αρχείο ως ΑΡΧΕΙΟ (συνημμένο) για πλήρη ανάλυση.';

const NOT_READ = { one: 'δεν διαβάστηκε', many: 'δεν διαβάστηκαν' };
// AMOUNT-G-2: the owner's words (28/12/2026), letter for letter
const AMOUNT_TO_TYPE =
  'Ελήφθη ο λογαριασμός, αλλά δεν διαβάστηκε το ποσό. Εκκρεμεί επιβεβαίωση στις ειδοποιήσεις της εφαρμογής.';
const NOT_SUPPORTED =
  'Ελήφθη, αλλά ο πάροχος δεν υποστηρίζεται ακόμα. Καταχωρήστε τον λογαριασμό χειροκίνητα στη δαπάνη.';
const NOT_RECOGNISED =
  'Ελήφθη, αλλά δεν αναγνωρίστηκε ως λογαριασμός ΔΕΗ, ΕΥΔΑΠ ή NOVA. Αν είναι λογαριασμός, στείλτε τον ως αρχείο PDF ή καθαρότερη φωτογραφία.';
// CARD: the owner's words (26/12/2026, W3), letter for letter
const OTHER_PROVIDER =
  'Ελήφθη, αλλά δεν είναι λογαριασμός ΔΕΗ, ΕΥΔΑΠ ή NOVA, τους οποίους διαβάζει η εφαρμογή. Αν είναι λογαριασμός άλλου παρόχου, καταχωρήστε τον χειροκίνητα στη δαπάνη.';
const NO_TEXT =
  'Ελήφθη, αλλά δεν διαβάστηκε κανένα κείμενο στη φωτογραφία. Στείλτε τον λογαριασμό ως αρχείο PDF ή μια καθαρότερη φωτογραφία.';

/** A PDF or a picture, by its first bytes (CARD C6): only those can be a bill the reader failed on. */
function _isPdfOrPicture(buffer: Buffer | undefined): boolean {
  const b = buffer && buffer.length ? buffer : Buffer.alloc(0);
  const at = (offset: number, sig: string) =>
    b.length >= offset + sig.length && b.subarray(offset, offset + sig.length).toString('latin1') === sig;
  return (
    at(0, '%PDF') ||
    at(0, '\xff\xd8\xff') || // JPEG
    at(0, '\x89PNG') ||
    at(0, 'GIF8') ||
    (at(0, 'RIFF') && at(8, 'WEBP')) ||
    at(0, 'II*\x00') || // TIFF
    at(0, 'MM\x00*') ||
    // ISO media is a picture only by a still-picture brand: a video or a sound shares `ftyp`
    (at(4, 'ftyp') &&
      ['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1', 'avif', 'avis'].some((brand) => at(8, brand)))
  );
}

/** The sentence of the chat for a refused bill: the bell says the same reason (BOTCARD C). */
export function _refusalChatText(
  refusal: BillRefusal,
  { amount, photo, toType }: { amount?: number; photo?: boolean; toType?: boolean }
): string {
  // the sentence about Telegram compressing photos follows advice to send a better file
  const forPhoto = (text: string) => (photo ? text + PHOTO_HINT : text);
  switch (refusal.reason) {
    case 'notSupported':
      return refusal.provider &&
        Object.prototype.hasOwnProperty.call(NOT_SUPPORTED_NAME, refusal.provider)
        ? `Ελήφθη, αλλά ο πάροχος ${NOT_SUPPORTED_NAME[refusal.provider]} δεν υποστηρίζεται ακόμα. Καταχωρήστε τον λογαριασμό χειροκίνητα στη δαπάνη.`
        : NOT_SUPPORTED;
    case 'otherProvider':
      return OTHER_PROVIDER;
    case 'noText':
      return forPhoto(NO_TEXT);
    case 'partialNotCompletable':
      return forPhoto(
        `Ελήφθη ο λογαριασμός ${PROVIDER_NAME[refusal.provider]}, αλλά διαβάστηκε μόνο εν μέρει. Στείλτε τον ως αρχείο PDF ή καθαρότερη φωτογραφία, ή καταχωρήστε τον χειροκίνητα στη δαπάνη.`
      );
    case 'partial': {
      const names = refusal.missing.map((f) => PART_NAME[f]);
      const parts =
        names.length > 1
          ? `${names.slice(0, -1).join(', ')} και ${names[names.length - 1]}`
          : names[0];
      const figure =
        amount && !refusal.missing.includes('totalAmount') ? ` (${euro(amount)})` : '';
      const verb = names.length > 1 ? NOT_READ.many : NOT_READ.one;
      // AMOUNT-G-2: a photographed bill whose amount alone was not read waits under the bell, its
      // amount typed on its card (billparser/amounttotype.ts): the owner's sentence (28/12/2026)
      if (toType) return AMOUNT_TO_TYPE;
      return `Ελήφθη ο λογαριασμός${figure}, αλλά ${verb} ${parts}. Καταχωρήστε τον από το κτίριο, στην Εισαγωγή λογαριασμών.`;
    }
    default:
      return forPhoto(NOT_RECOGNISED);
  }
}

/**
 * BOTCARD C: the bill of its own month this one is a copy of, by the rule of the copy line of
 * the card (`storedCopyOf`). Only that is a proof: the cross-month look (findDuplicateBillByIdentity)
 * is an advisory, and a distinct bill a day apart matched it (review of BOTCARD).
 */
async function _findRecordedCopy(
  realmId: string,
  match: { buildingId: string; expenseId: string },
  parsed: any
): Promise<{ totalAmount: number; term: number } | null> {
  const stored: any[] = await Collections.Bill.find({
    realmId,
    buildingId: String(match.buildingId),
    expenseId: String(match.expenseId),
    term: Number(parsed.proposedTerm)
  }).lean();
  // R1, R2: the copy check of every door (billparser/amounttotype.ts `copyAmong`): a reading to
  // type (no amount) by everything but the total; an accepted one also of a bill typed then
  const key = billIdentityKey(parsed);
  const same: any = copyAmong(parsed, !key && amountToType(parsed), stored, key || undefined);
  return same ? { totalAmount: same.totalAmount, term: Number(same.term) } : null;
}

const _GREEK_MONTHS = [
  'Ιανουάριο',
  'Φεβρουάριο',
  'Μάρτιο',
  'Απρίλιο',
  'Μάιο',
  'Ιούνιο',
  'Ιούλιο',
  'Αύγουστο',
  'Σεπτέμβριο',
  'Οκτώβριο',
  'Νοέμβριο',
  'Δεκέμβριο'
];

/** «2026080100» → «Αύγουστο 2026» (accusative — it follows «τον»). */
function _termLabel(term: number): string {
  const s = String(term ?? '');
  const year = s.slice(0, 4);
  const month = Number(s.slice(4, 6));
  const name = _GREEK_MONTHS[month - 1];
  return name ? `${name} ${year}` : s;
}

export function _defaultDeps(): InboxScanDeps {
  return {
    now: () => new Date(),
    findTelegramRealms: _findTelegramRealms,
    getOffset: _getOffset,
    setOffset: _setOffset,
    getUpdates: _getUpdates,
    notePoll: _notePoll,
    downloadFile: _downloadFile,
    parseBill: parseBillPdf,
    joinAlbum: _joinAlbum,
    startAlbumRead: _startAlbumRead,
    findRecordedCopy: _findRecordedCopy,
    findMatch: _findMatch,
    hasInboxItem: _hasInboxItem,
    createInboxItem: _createInboxItem,
    tryRecapture: _tryRecapture,
    archiveSource: _archiveSource,
    sendReply: _sendReply,
    editReply: _editReply,
    updateInboxItem: _updateInboxItem,
    extractPdfText: _extractPdfText,
    parseLeaseText: _parseGreekLease,
    parseE9Text: _parseE9,
    classifyLease: _classifyLease,
    handleVoiceCommand: (realm, msg) =>
      _routeVoiceCommand(realm, msg, {
        now: () => new Date(),
        newId: () => randomUUID(),
        downloadFileById: async (botToken, fileId) => {
          const f = await _downloadFile(botToken, fileId);
          return f ? f.buffer : null;
        },
        recognize: _recognizeVoice,
        peopleForRealm: _peopleForRealm,
        sendReply: _sendReply,
        saveSample: _saveVoiceSample,
        sampleExists: async (realmId, messageId) =>
          !!(await Collections.InboxItem.exists({
            realmId,
            kind: 'voiceCommand',
            // the terminal message, or any other message the dialogue consumed
            $or: [
              { telegramMessageId: messageId },
              { 'voiceCommand.telegramMessageIds': messageId },
              // (EXEC-1b-B1b) the yes that claimed an EXECUTE command (it is in no list of the record)
              { 'voiceCommand.mode': 'execute', 'voiceCommand.execution.actId': String(messageId) }
            ]
          })),
        removeButtons: _removeButtons,
        // stops the button's spinner; Telegram refuses a late answer, which changes nothing
        answerPress: async (botToken, callbackQueryId, text) => {
          try {
            await axios.post(
              telegramBotUrl(botToken, 'answerCallbackQuery'),
              { callback_query_id: callbackQueryId, ...(text ? { text } : {}) },
              { timeout: 15_000, ...telegramAxiosOptions() }
            );
          } catch (err: any) {
            logger.warn(redactTelegramToken(`telegram-inbox: press ${callbackQueryId} not answered: ${err?.message || err}`, botToken));
          }
        },
        // the pending command's record (status awaiting_confirmation): by its buttons' nonce,
        // or the oldest of the realm
        pendingSession: async (realmId, nonce) =>
          _sessionFromRecord(
            await Collections.InboxItem.findOne({
              realmId,
              kind: 'voiceCommand',
              status: 'awaiting_confirmation',
              ...(nonce ? { 'voiceCommand.nonce': nonce } : {})
            })
              .sort({ 'voiceCommand.expiresAt': 1 })
              .lean()
          ),
        // (EXEC-1b-B1b) EXECUTE mode: the organisation's switch, the look at the ledger and the
        // engine; TELL at once after an act's settle (and once more for an act delivered again).
        // (EXEC-1b-B2b) The switch as STORED when the dialogue asks (every message and press), not
        // as the pass loaded it before its long poll; through the model, as GET /realms and so the
        // Settings screen read it. A read that fails throws: the dialogue takes that as not EXECUTE.
        executeMode: async (realmId) => {
          const stored: any = await Collections.Realm.findOne(
            { _id: realmId },
            { 'thirdParties.telegram.recordRentPayments': 1 }
          );
          return stored?.thirdParties?.telegram?.recordRentPayments === true;
        },
        previewPayment: (realmId, input) => _previewBotRentPayment(realmId, input),
        claim: _claimCommand,
        run: _runCommand,
        tell: (again) => (again ? _retellCommand(again) : _executionPass(new Date(), { resume: false })),
        executedCommand: async (realmId, by) => {
          const row: any = await Collections.InboxItem.findOne({
            realmId,
            kind: 'voiceCommand',
            'voiceCommand.mode': 'execute',
            status: { $in: ['executing', 'validated'] },
            ...('nonce' in by
              ? { 'voiceCommand.nonce': by.nonce }
              : 'undoNonce' in by
                ? { 'voiceCommand.execution.undoQuestion.nonce': by.undoNonce }
                : { 'voiceCommand.execution.actId': String(by.actId) })
          }).lean();
          const vc = row?.voiceCommand;
          return vc?.dialogueId && vc.nonce
            ? {
                dialogueId: vc.dialogueId,
                nonce: vc.nonce,
                ...(vc.senderId != null ? { senderId: vc.senderId } : {}),
                ...(vc.chatId != null ? { chatId: String(vc.chatId) } : {})
              }
            : null;
        },
        // (WHOPAID) «ποιοι πλήρωσαν;»: a reader of the month's rows, nothing else
        rentsOfMonth: (realmId, year, month) => _botRentsOfMonth(realmId, year, month),
        // (EXEC-2) the undo of a payment the bot recorded, through the engine
        previewUndo: (realmId, by, now) => _previewUndo(realmId, by, now),
        undoPayment: (realmId, act, now) => _undoCommand(realmId, act, now)
      })
  };
}

/**
 * Persist every timed-out voice dialogue as an 'abandoned' sample. Called on
 * every pass (the records: once a minute). sweepAbandoned removes the sessions from memory as it returns
 * them, so a persist failure loses only that one sample, never loops.
 */
async function _sweepAbandonedVoiceSessions(
  now: number,
  save: (session: VoiceSession) => Promise<unknown> = _saveVoiceSample,
  // (BUTTONS C4) the pending commands' records, swept through the dialogue's own wiring
  voice?: { realms: TelegramRealmConfig[]; handle: NonNullable<InboxScanDeps['handleVoiceCommand']> }
): Promise<void> {
  // Per-item catch: sweepAbandoned has ALREADY removed every returned session
  // from memory, so if the first persist threw and propagated, every later
  // realm's sample would be lost with it (they can never be swept again). One
  // failure logs and the loop continues — matching this function's own comment.
  for (const session of _sweepAbandonedVoice(now)) {
    // a dialogue with a record is abandoned by the record's sweep below, which removes its buttons
    if (session.recorded) continue;
    try {
      await save(session);
    } catch (err: any) {
      logger.error(
        `telegram-inbox: failed to persist abandoned voice sample for realm ${session.realmId}: ${err?.message || err}`
      );
    }
  }
  for (const realm of voice?.realms || []) {
    try {
      await voice!.handle(realm, { expire: true });
    } catch (err: any) {
      logger.error(`telegram-inbox: pending voice commands of realm ${realm.realmId} not swept: ${err?.message || err}`);
    }
  }
}

/** Tenants of a realm as {id, name}, for fuzzy person matching in the dialogue. */
async function _peopleForRealm(
  realmId: string
): Promise<{ id: string; name: string }[]> {
  const tenants: any[] = await Collections.Tenant.find({ realmId })
    .select('_id name')
    .lean();
  return tenants
    .filter((t) => t?.name)
    .map((t) => ({ id: String(t._id), name: String(t.name) }));
}

/**
 * Persist a completed dialogue as a validation SAMPLE — kind 'voiceCommand',
 * status mirrors the outcome. This is the ONLY thing a finished dialogue does;
 * there is deliberately no call into any money manager (shadow mode). The row
 * is the dataset that will decide whether voice is ever allowed to act.
 *
 * A dialogue with no outcome yet is the PENDING command (BUTTONS C1): from its first
 * confirmation on it is ONE record, status 'awaiting_confirmation', holding what a sample
 * holds plus what binds a press or a yes to it; every later turn, and the outcome, is written
 * INTO that record (C2), only while it is still pending. Answers false when it no longer was
 * (a press or the sweep decided it first).
 */
async function _saveVoiceSample(
  session: VoiceSession,
  terminalMessageId?: number
): Promise<boolean> {
  const s = session.slots;
  const statusOf: Record<string, string> = {
    validated: 'validated',
    rejected: 'dismissed',
    abandoned: 'abandoned'
  };
  const status = session.outcome ? statusOf[session.outcome] || 'abandoned' : 'awaiting_confirmation';
  // Keys the re-delivery dedup (finding 2). Absent for a swept-abandoned
  // dialogue (no single terminal message) — that row is written once by the
  // sweep and never re-delivered, so it needs no key.
  const key = terminalMessageId != null ? { telegramMessageId: terminalMessageId } : {};
  const voiceCommand = {
    intent: s.intent,
    personId: s.person?.id,
    personName: s.person?.name,
    personConfidence: s.person?.confidence,
    amount: s.amount?.value,
    amountSource: s.amount?.source,
    month: s.month,
    year: s.year,
    transcript: session.transcript,
    telegramFileIds: session.fileIds,
    telegramMessageIds: session.messageIds,
    decodes: session.decodes,
    corrections: session.corrections,
    outcome: session.outcome,
    // the pending command: the dialogue it is, where it stands, what binds a press or a yes
    dialogueId: session.id,
    asked: session.asked,
    nonce: session.nonce,
    confirmationMessageId: session.confirmationMessageId,
    senderId: session.senderId,
    expiresAt: new Date(session.expiresAt),
    confirmationDelivered: session.confirmationDelivered,
    chatId: session.chatId,
    // (EARS-A2) the amount held came from a note that may be cut (both modes)
    ...(session.cutAmount ? { cutAmount: true } : {}),
    // (EARS-B) the month held was heard in a spoken message's words (both modes)
    ...(session.heardMonth ? { heardMonth: true } : {}),
    // (EARS-B) the month question now open was put by the gate (both modes): written only while the
    // dialogue is open at that question, so the record of one that ended or left it holds none
    ...(session.monthGateAsked && !session.outcome && session.asked === 'month' ? { monthGateAsked: true } : {}),
    // (EARS-C) the tenant held was named by a word that sounds like a number (both modes); the person
    // question now open was put by the gate: written only while the dialogue is open at that question
    ...(session.numberName ? { numberName: true } : {}),
    ...(session.nameGateAsked && !session.outcome && session.asked === 'person' ? { nameGateAsked: true } : {}),
    // (EXEC-1b) the organisation's answer the dialogue began with and the spoken flag when it
    // was true, the rest for an EXECUTE record only: a rehearsal organisation's record is
    // written as it was
    ...(session.executeOrg ? { executeOrg: true, spoken: session.spoken } : {}),
    ...(session.mode === 'execute'
      ? {
          mode: session.mode,
          method: s.method,
          candidates: session.candidates,
          buttonsDelivered: session.buttonsDelivered,
          quote: session.quote
        }
      : {})
  };
  try {
    if (session.recorded) {
      const res = await Collections.InboxItem.updateOne(
        {
          realmId: session.realmId,
          kind: 'voiceCommand',
          'voiceCommand.dialogueId': session.id,
          status: 'awaiting_confirmation'
        },
        { $set: { status, ...key, voiceCommand, updatedDate: new Date() } }
      );
      return res.matchedCount > 0;
    }
    await Collections.InboxItem.create({
      realmId: session.realmId,
      source: 'telegram',
      kind: 'voiceCommand',
      status,
      ...key,
      voiceCommand,
      // Use createdDate — a DECLARED path that carries the TTL index. The bill
      // lane's "received" timestamp field is undeclared on this schema, so
      // mongoose strict would silently drop it (the chargeableAmount incident, in
      // this file's own schema comments) and the sample would have no creation
      // timestamp at all.
      createdDate: new Date(),
      updatedDate: new Date()
    });
    return true;
  } catch (err: any) {
    // A keyed sample written again (the first write committed, its answer was lost): the
    // unique {realmId, telegramMessageId} says it is stored; one row (Z3). The same for the
    // record of a dialogue (unique {realmId, voiceCommand.dialogueId}): it exists, the
    // dialogue's next writes go into it.
    if (err?.code === 11000 && !session.recorded) return true;
    throw err;
  }
}

// --- Core scan (exported for unit tests) ------------------------------------

// The charge month comes from the ONE shared rule (common/utils/billterm) — the
// month the bill was ISSUED, not the end of the period it measures. This file used
// to carry its own byte-identical copy, so the bot lane and the upload lane each
// decided the charge month independently.

export async function scanTelegramInbox(
  overrides: Partial<InboxScanDeps> = {},
  // The loop's: aborted by stopTelegramInboxCron, it ends the open long poll, and no
  // organisation after it is polled.
  signal?: AbortSignal
): Promise<InboxScanResult> {
  const given: InboxScanDeps = { ..._defaultDeps(), ...overrides };
  // (BOTCARD E: an injected sender, a test's, is held to the transport's rule too)
  const deps: InboxScanDeps = {
    ...given,
    sendReply:
      given.sendReply &&
      ((token, chat, text, ...rest: any[]) =>
        (given.sendReply as any)(token, chat, _withoutTaxNumbers(text), ...rest)),
    editReply:
      given.editReply &&
      ((token, chat, id, text) => given.editReply!(token, chat, id, _withoutTaxNumbers(text)))
  };
  const result: InboxScanResult = {
    realms: 0,
    updates: 0,
    ingested: 0,
    skipped: 0,
    errors: 0,
    stalled: 0
  };

  let realms: TelegramRealmConfig[];
  try {
    _step('the organisations');
    realms = await deps.findTelegramRealms();
  } catch (err: any) {
    logger.error(`telegram-inbox: realm lookup failed: ${err?.message || err}`);
    result.errors++;
    return result;
  }

  const pollSeconds = Math.max(1, Math.floor(LONG_POLL_S / realms.length));
  for (const realm of realms) {
    if (signal?.aborted) break;
    result.realms++;
    try {
      const bot = botIdOf(realm.botToken);
      _step(`realm ${realm.realmId}: its offset`);
      const last = await deps.getOffset(realm.realmId, bot);
      const asked = performance.now();
      let updates: TgUpdate[];
      try {
        _step(`realm ${realm.realmId}: getUpdates`);
        updates = await deps.getUpdates(realm.botToken, last + 1, pollSeconds, signal);
      } catch (err) {
        // a poll ended by the loop's stop is no failure of Telegram's
        if (!signal?.aborted) _recordPoll(deps, realm.realmId, pollOutcomeOf(err), bot);
        throw err;
      }
      _recordPoll(deps, realm.realmId, { ok: true }, bot);
      if (!updates.length) {
        // An empty list sooner than T − 3 s: the server did not hold the long poll, and
        // taking that as an idle pass would ask again every 0,5 s. Judged in the loop only
        // (a direct scan is not a long poll); the time is the monotonic clock's.
        const heldMs = performance.now() - asked;
        // With many organisations T is small: T / 2 is the floor (T = 1 → 0,5 s).
        if (signal && heldMs < Math.max(pollSeconds - 3, pollSeconds / 2) * 1000) {
          throw new Error(`getUpdates: an empty answer after ${(heldMs / 1000).toFixed(1)}s, not held ${pollSeconds}s`);
        }
        continue;
      }
      result.updates += updates.length;
      // Telegram returns updates ascending, but sort defensively — the
      // contiguous-prefix commit below relies on order.
      updates.sort((a, b) => a.update_id - b.update_id);

      // Contiguous-prefix commit: advance the offset only across the run of
      // updates handled successfully from the start. On a failure we STOP and
      // leave that update (and everything after it) for the next tick, so a
      // transient error (mongo blip, file API hiccup) NEVER loses a bill — it
      // retries. A genuinely poison update would otherwise wedge the queue, so
      // after MAX_UPDATE_RETRIES consecutive failures we skip past it.
      let committed = last;
      // The offset is STORED after every handled update, not once per batch: a failed
      // write (or a crash) can then repeat only the one update in flight, never a whole
      // batch whose dialogue turns were already answered. A failed write stops here.
      let stored = last;
      for (const u of updates) {
        if (committed > stored) {
          _step(`realm ${realm.realmId}: its offset`);
          await deps.setOffset(realm.realmId, committed, bot);
          stored = committed;
        }
        try {
          _step(`realm ${realm.realmId}: update ${u.update_id}`);
          const handled = await _handleUpdate(realm, u, deps);
          if (handled === 'ingested') result.ingested++;
          else result.skipped++;
          committed = u.update_id;
          _updateRetries.delete(_retryKey(realm.realmId, u.update_id));
        } catch (err: any) {
          result.errors++;
          const key = _retryKey(realm.realmId, u.update_id);
          const fails = (_updateRetries.get(key) || 0) + 1;
          logger.error(
            redactTelegramToken(
              `telegram-inbox: update ${u.update_id} (realm ${realm.realmId}) failed (attempt ${fails}/${MAX_UPDATE_RETRIES}): ${err?.message || err}`,
              realm.botToken
            )
          );
          if (fails >= MAX_UPDATE_RETRIES) {
            // Exhausted retries. Parse failures are already caught upstream and
            // turned into InboxItems, so a throw here is almost always TRANSIENT
            // infra (mongo/Telegram/B2 down), not a genuinely poison message.
            // Advancing the offset would permanently drop the bill after only
            // ~5min of outage (ingress+error-path audit 2026-07). So before we
            // skip, record a VISIBLE placeholder InboxItem — the landlord sees a
            // message arrived that couldn't be processed (matching the
            // parse-failure design), instead of silence. If the placeholder
            // write ALSO fails, mongo is down → transient → do NOT advance;
            // retry next tick. This ties "give up" to "we durably noted it",
            // which is exactly the transient-vs-permanent discriminator.
            const mid = u.message?.message_id;
            try {
              if (
                mid != null &&
                !(await deps.hasInboxItem(realm.realmId, mid))
              ) {
                const now = deps.now();
                await deps.createInboxItem({
                  realmId: realm.realmId,
                  source: 'telegram',
                  status: 'pending',
                  parsed: {},
                  parseError:
                    'Το μήνυμα ελήφθη αλλά δεν μπόρεσε να επεξεργαστεί μετά από επανειλημμένες προσπάθειες. Ελέγξτε τη συνομιλία.',
                  warnings: [],
                  telegramMessageId: mid,
                  createdDate: now,
                  updatedDate: now
                });
              }
              logger.error(
                redactTelegramToken(
                  `telegram-inbox: update ${u.update_id} (realm ${realm.realmId}) exhausted retries — recorded placeholder InboxItem and SKIPPING`,
                  realm.botToken
                )
              );
              _updateRetries.delete(key);
              committed = u.update_id;
              continue;
            } catch (persistErr: any) {
              // Could not persist the placeholder → infra down → transient.
              // Keep the retry count and stop WITHOUT advancing the offset so
              // the bill is preserved for the next tick.
              logger.error(
                redactTelegramToken(
                  `telegram-inbox: update ${u.update_id} placeholder persist failed — treating as transient, NOT skipping: ${persistErr?.message || persistErr}`,
                  realm.botToken
                )
              );
              _updateRetries.set(key, fails);
              break;
            }
          }
          // Transient — retry this + all later updates next tick.
          _updateRetries.set(key, fails);
          break;
        }
      }
      _step(`realm ${realm.realmId}: its offset`);
      if (committed > stored) {
        await deps.setOffset(realm.realmId, committed, bot);
      }
      // NO PROGRESS: read back what is STORED, not what was meant to be. A write that
      // resolved without saving would otherwise make every 0,5 s pass handle the same
      // updates again. (An update held on purpose for a retry is already an error.)
      const after = await deps.getOffset(realm.realmId, bot);
      if (after <= last) {
        result.stalled = (result.stalled || 0) + 1;
        logger.warn(
          `telegram-inbox: realm ${realm.realmId} received ${updates.length} update(s) but its stored offset stayed at ${after} — pausing as after an error`
        );
      }
    } catch (err: any) {
      // A realm-level failure (network, bad token) must not stop other realms,
      // and must NOT advance the offset — those updates retry next tick.
      result.errors++;
      // Whatever the failure carries (a getter, a conversion that throws), describing it
      // must not stop the next organisation from being polled in this pass.
      try {
        // Telegram's 429 says how long to wait (seconds): the loop's pause honours it.
        const retryAfter = _retryAfterOf(err);
        if (retryAfter > 0) {
          result.retryAfterS = Math.max(result.retryAfterS || 0, retryAfter);
        }
        logger.error(
          redactTelegramToken(`telegram-inbox: realm ${realm.realmId} poll failed: ${err?.message || err}`, realm.botToken)
        );
      } catch {
        logger.error(`telegram-inbox: realm ${realm.realmId} poll failed (an error that cannot be described)`);
      }
    }
  }
  return result;
}

/** (ALIVE) Hands a poll's outcome to `notePoll` without waiting for it or hearing from it. */
function _recordPoll(deps: InboxScanDeps, realmId: string, outcome: PollOutcome, botId: string | null): void {
  try {
    deps.notePoll?.(realmId, outcome, deps.now(), botId)?.catch?.(() => {});
  } catch {
    // a recorder that throws at once changes nothing of the poll
  }
}

/** A 429's `retry_after` (seconds): a finite number or a text of digits; anything else 0. */
function _retryAfterOf(err: any): number {
  if (err?.response?.status !== 429) return 0;
  const v = err.response.data?.parameters?.retry_after;
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : 0;
  if (typeof v === 'string' && /^\d+$/.test(v)) return Number(v);
  return 0;
}

async function _handleUpdate(
  realm: TelegramRealmConfig,
  u: TgUpdate,
  deps: InboxScanDeps
): Promise<'ingested' | 'skipped'> {
  // A press on a button of the dialogue (BUTTONS B1): handled before the «no message» line,
  // and passed by the offset like a message. A press from another chat is not answered.
  const cq = u.callback_query;
  if (cq) {
    if (cq.message && String(cq.message.chat.id) !== realm.adminChatId) return 'skipped';
    await deps.handleVoiceCommand?.(realm, { press: cq });
    return 'skipped';
  }
  const msg = u.message;
  if (!msg) return 'skipped';

  // Only the realm's configured admin chat may feed the inbox — anything else
  // (random people messaging a public bot) is ignored, not replied to.
  if (String(msg.chat.id) !== realm.adminChatId) return 'skipped';

  // MONEY-COMMAND DIALOGUE (shadow mode), before anything else. It claims a
  // message when: a dialogue is already open for this realm (any modality is
  // its reply), OR this is a voice/audio message, OR it is text matching a
  // money intent. Returning true means fully handled — do not also treat it as
  // a bill. Bills (document/photo) never match a money intent, so they fall
  // through untouched.
  if (deps.handleVoiceCommand) {
    const claimed = await deps.handleVoiceCommand(realm, msg);
    if (claimed) return 'skipped';
  }

  // Pick the file: document as-is; photo → the largest rendition (last entry).
  let fileId: string | undefined;
  let fileName: string | undefined;
  let mimeType: string | undefined;
  if (msg.document?.file_id) {
    fileId = msg.document.file_id;
    fileName = msg.document.file_name;
    mimeType = msg.document.mime_type;
  } else if (msg.photo?.length) {
    // Telegram sends several sizes of the same photo and OCR quality depends
    // entirely on getting the LARGEST. Taking the last element relies on the array
    // being ascending — which it conventionally is, but the API does not promise it,
    // and picking a thumbnail would produce an unreadable bill with no error: the
    // parse would simply fail and the landlord would be told to take a better photo.
    // Choose by declared size, falling back to the last element when Telegram omits
    // file_size.
    const sizes = msg.photo;
    const largest = sizes.reduce(
      (best, cur) =>
        (cur.file_size ?? -1) > (best.file_size ?? -1) ? cur : best,
      sizes[sizes.length - 1]
    );
    fileId = largest.file_id;
    fileName = `photo-${msg.message_id}.jpg`;
    mimeType = 'image/jpeg';
  }
  if (!fileId) {
    // TEXT-ONLY. Dropped in total silence until now, so a landlord who typed
    // «καταβολή 500 στον Παπαδόπουλο» got nothing back and had no way to learn the bot
    // does not read text yet. Answering costs one API call and tells the truth about the
    // boundary. This is also the seam for a future message KIND: when text becomes
    // actionable, it branches here rather than needing this gate unpicked.
    await deps.sendReply?.(
      realm.botToken,
      msg.chat.id,
      'Έλαβα το μήνυμα, αλλά δεν αναγνώρισα εντολή. Για καταβολή ενοικίου γράψτε ή πείτε π.χ. «ενοίκιο Βήτας 350 Αύγουστος». Για λογαριασμό, στείλτε τον ως ΑΡΧΕΙΟ ή φωτογραφία.'
    );
    return 'skipped';
  }

  // Dedup (unique index is the backstop; this avoids the duplicate-key noise).
  if (await deps.hasInboxItem(realm.realmId, msg.message_id)) return 'skipped';

  const file = await deps.downloadFile(realm.botToken, fileId);
  if (!file) {
    await deps.sendReply?.(
      realm.botToken,
      msg.chat.id,
      // MUST NOT say «send a photo». The other two replies tell the landlord to send
      // the bill as a FILE, because Telegram compresses photos to ~1280px and a
      // compressed bill often cannot be read. This reply fires when a FILE was
      // refused — so telling them to fall back to a photo closed a LOOP: parse fails
      // → "send a file" → file over 6MB → "send a photo" → compressed → parse fails.
      // State the limit and how to get under it, and be honest that the photo
      // fallback costs resolution instead of presenting it as the remedy.
      'Το αρχείο δεν μπόρεσε να ληφθεί (πάνω από 6MB ή μη διαθέσιμο). Στείλτε το ως ΑΡΧΕΙΟ έως 6MB — αν είναι μεγαλύτερο, σαρώστε το σε χαμηλότερη ποιότητα ή στείλτε μία σελίδα τη φορά. Φωτογραφία επίσης δουλεύει, αλλά το Telegram τη συμπιέζει και συχνά δεν διαβάζεται.'
    );
    return 'skipped';
  }

  // Tier-2 re-capture: if the open receipt dialog is WAITING for a re-shot of a
  // failed RF/IBAN for this realm, THIS photo is that re-shot — recover the
  // field and consume the message (do NOT ingest it as a new bill). Reply
  // ACCURATELY: only claim success when a checksum-valid key was actually read;
  // otherwise tell the user the re-shot wasn't legible so they can retry.
  if (deps.tryRecapture) {
    const outcome = await deps.tryRecapture(realm, file.buffer, msg.date);
    if (outcome === 'recovered') {
      await deps.sendReply?.(
        realm.botToken,
        msg.chat.id,
        'Ελήφθη — ο κωδικός ενημερώθηκε στην ανοιχτή φόρμα.'
      );
      return 'skipped';
    }
    if (outcome === 'failed') {
      await deps.sendReply?.(
        realm.botToken,
        msg.chat.id,
        // Same reason: a closer PHOTO still gets compressed to ~1280px. The file
        // route is the one that actually raises the resolution.
        'Ελήφθη, αλλά ο κωδικός δεν διαβάστηκε καθαρά. Στείλτε το ως ΑΡΧΕΙΟ (συνημμένο) αντί για φωτογραφία, ή πληκτρολογήστε τον κωδικό χειροκίνητα στη φόρμα.'
      );
      return 'skipped';
    }
  }

  // (ALBUM) A PHOTO of an album (a file is read on its own, as today): a later page joins the row its
  // album's first page made (no row, no message of its own), and the album is read when it is quiet.
  const album = msg.photo?.length && msg.media_group_id ? String(msg.media_group_id) : null;
  if (album && deps.joinAlbum) {
    const row = await deps.joinAlbum(realm.realmId, album, { messageId: msg.message_id, fileId });
    if (row) {
      _albumPage(realm, row, msg.message_id, file.buffer, deps);
      return 'ingested';
    }
  }

  // ── ACK NOW, PARSE LATER ───────────────────────────────────────────────────────
  // Everything above is fast (an in-memory session check, a file download). Everything
  // below — OCR at up to ~50s per page — used to run HERE, awaited inside the poll tick,
  // which had three consequences: the landlord waited up to 60s for the tick plus the
  // whole parse before hearing anything at all; the bell had nothing to show because the
  // row was created only afterwards; and the single-flight guard meant one multi-page PDF
  // blocked every other realm's messages behind it.
  //
  // So: acknowledge immediately, write the row as 'processing' so the bell can render it,
  // and let the parse finish on its own. The ack's message id is stored on the row and the
  // parse EDITS that same message into the outcome — one message that changes, rather than
  // an ack the landlord must scroll past to find the result.
  // Computed here now (it was declared inside the parse block, which has moved into the
  // worker and therefore no longer sees `fileName`).
  // (ALBUM-2) `tg-<N>/photos-<N>.pdf` is the place of an album's file and of nothing else (the landlord
  // app reads it as photographs: webapps/landlord/src/utils/billFileKind.js): a DOCUMENT sent under that
  // very name is kept under another
  const safeName = _notTheAlbumsName(fileName || 'telegram-file', msg.message_id);

  // ── DOCUMENT ORCHESTRATOR: classify a PDF before the row exists ─────────────────
  // A PDF sent to the bot is a bill, a μισθωτήριο, or an Ε9 — three lanes that already
  // exist. The routing decision happens HERE, at receipt, because the row's `kind` is
  // what the bell's processing card names («Διαβάζω τον λογαριασμό…» vs «…το
  // μισθωτήριο…»), and kind is immutable once written. Classification needs the text,
  // and pdfjs text-layer extraction is tick-cheap (~50ms/page for AADE PDFs; a SCANNED
  // bill PDF has no text layer, extracts to ~nothing in milliseconds, and falls through
  // to the bill lane — which is exactly where a scan belongs, its OCR runs in the
  // worker). Photos and non-PDF files never classify: bills are the only thing
  // photographed. Extraction failure = 'bill', never a dropped message.
  const isPdfDocument =
    !!msg.document &&
    (/\.pdf$/i.test(safeName) || msg.document.mime_type === 'application/pdf');
  let docClass: DocClass = 'bill';
  if (isPdfDocument && deps.extractPdfText) {
    try {
      // CLASSIFICATION_PAGES, not the whole document. This await sits on the
      // poll tick, ahead of the ack and the 'processing' row, so its cost is
      // paid before the landlord or the bell can see anything and — behind the
      // poller's re-entrancy guard — by every other realm too. The markers are
      // in the header, so two pages decide it; the worker re-extracts in full.
      const head = await deps.extractPdfText(file.buffer, CLASSIFICATION_PAGES);
      docClass = classifyDocumentText(head);
    } catch (err: any) {
      logger.warn(
        `telegram-inbox: pdf text extraction failed for ${safeName} (${err?.message || err}) — routing to the bill lane`
      );
    }
  }

  const ackText =
    docClass === 'lease'
      ? 'Ελήφθη το μισθωτήριο — το διαβάζω τώρα…'
      : docClass === 'e9'
        ? 'Ελήφθη το Ε9 — το διαβάζω τώρα…'
        : msg.document
          ? 'Ελήφθη το αρχείο — το διαβάζω τώρα…'
          : 'Ελήφθη η φωτογραφία — τη διαβάζω τώρα…';
  const ackMessageId =
    (await deps.sendReply?.(realm.botToken, msg.chat.id, ackText)) ?? null;

  const receivedAt = deps.now();
  const itemId = await deps.createInboxItem({
    realmId: realm.realmId,
    source: 'telegram',
    status: 'processing',
    kind:
      docClass === 'lease'
        ? 'leaseImport'
        : docClass === 'e9'
          ? 'e9Import'
          : 'bill',
    parsed: {},
    sourceFileName: safeName,
    // Stored so no downstream surface has to guess the type from the filename:
    // a PDF sent with no «.pdf» in its name was archived as image/jpeg and
    // served as octet-stream. For a classified PDF the type is known regardless
    // of what Telegram reported.
    sourceMimeType:
      docClass === 'bill' ? mimeType : mimeType || 'application/pdf',
    telegramMessageId: msg.message_id,
    telegramFileId: fileId,
    ...(album ? { mediaGroupId: album, albumPages: [{ messageId: msg.message_id, fileId }] } : {}),
    ackMessageId: ackMessageId ?? undefined,
    ackChatId: String(msg.chat.id),
    createdDate: receivedAt,
    updatedDate: receivedAt
  });

  // Bounded, single-flight, in-process. A real queue would be a new dependency for one
  // producer; what matters here is that only ONE parse runs at a time (the OCR is the
  // documented OOM risk in this container) and that a full queue degrades visibly rather
  // than silently dropping or ballooning memory with held buffers.
  const job: ParseJob = {
    realm,
    file,
    msg,
    safeName,
    itemId,
    ackMessageId,
    docClass,
    deps
  };
  // (ALBUM) its reading begins when the album is quiet (`_albumQuiet`)
  if (album && deps.startAlbumRead) _albumOpen(job);
  else {
    // (BOTLIMIT) At the cap enqueueParse holds the pass until the queue drains: the watch says so,
    // so a full queue is told apart from a database that does not answer.
    if (passWatch && parseQueue.length >= QUEUE_CAP) _step(`${passWatch.step}, waiting for the bill-reading queue`);
    await enqueueParse(job);
  }
  return 'ingested';
}

// ── the parse worker ─────────────────────────────────────────────────────────────
/**
 * ONE parse at a time, at most QUEUE_CAP waiting.
 *
 * Why in-process rather than BullMQ: there is a single producer (this poller), the work is
 * idempotent per InboxItem, and a stalled item is recoverable from its own 'processing'
 * status by the sweep below. A queue server would add an operational dependency to buy
 * durability that the sweep already provides.
 *
 * Why the cap: each queued job holds the file's BUFFER in memory. Unbounded queueing of
 * 6MB buffers is how this container OOMs. At the cap the tick applies BACKPRESSURE — it
 * waits for the backlog to drain before queueing more. Slower under load, which is the
 * correct trade when memory is the constraint, and the bill is never lost.
 *
 * WHAT THIS MUST NOT DO, because the first version did: start the job with an un-awaited
 * `void _runParseJob(job)` at the cap. That is not "inline" — it runs CONCURRENTLY with the
 * draining job, so the single moment memory is under pressure was the single moment the
 * concurrency-1 guarantee broke, and a second OCR was launched. Exactly backwards.
 */
const QUEUE_CAP = 4;
/**
 * How long the tick will wait for the backlog before queueing anyway. Generous relative to
 * one parse (~50s/page) and far below the 15min stall sweep, so a genuinely slow queue
 * degrades to "one extra buffer" rather than to a lost bill or a wedged poller.
 */
const BACKPRESSURE_WAIT_MS = 180_000;
type ParseJob = {
  realm: TelegramRealmConfig;
  file: { buffer: Buffer };
  msg: NonNullable<TgUpdate['message']>;
  safeName: string;
  itemId: string;
  ackMessageId: number | null;
  /** Receipt-time routing decision; 'bill' runs the OCR lane unchanged. */
  docClass: DocClass;
  deps: InboxScanDeps;
  /** (ALBUM) the album's pictures, their messages and their files, in the order of their messages */
  pages?: Buffer[];
  pageMessageIds?: number[];
  pageFileIds?: string[];
  /** (ALBUM-2) a page of the album could not be given again (a restart): its bill's file is not built */
  pagesMissing?: boolean;
};
const parseQueue: ParseJob[] = [];
let parseRunning = false;

/**
 * The rows THIS process still owns: queued, or being parsed right now.
 *
 * A row is "stalled" precisely when no live worker owns it, and this is the set of live
 * owners — so the sweep consults it instead of inferring ownership from a timestamp.
 *
 * The timestamp inference was wrong. `updatedDate` is written once, at receipt, and never
 * heartbeated, so it measures how long ago the bill ARRIVED, not how long the work has
 * been silent. Four bills queued behind a 3-page PDF (~50s per page, plus download) can
 * sit for longer than STALE_PROCESSING_MS before their parse even starts, and the sweep
 * would then release a job that was still perfectly alive. The damage compounded: the
 * released row is no longer 'processing', so when the parse DID finish `_updateInboxItem`
 * matched nothing and threw the result away — the bill was read correctly and the landlord
 * was told to enter it by hand.
 *
 * Heartbeating would also work, but it means a write per row per interval to answer a
 * question this process can answer exactly. Note the deliberate asymmetry: after a restart
 * the set is empty, and that is correct, because a row left 'processing' by a dead process
 * genuinely IS stalled — which is what the startup sweep is for.
 */
const ownedItemIds = new Set<string>();

async function enqueueParse(job: ParseJob): Promise<void> {
  if (parseQueue.length >= QUEUE_CAP) {
    logger.warn(
      `telegram-inbox: parse queue at cap (${QUEUE_CAP}) — applying backpressure before queueing item ${job.itemId}`
    );
    // BACKPRESSURE. Waiting here blocks the poll tick, which is the point: it bounds
    // retained buffers at QUEUE_CAP and keeps exactly one parse running. If the wait times
    // out we queue anyway — one extra buffer beats losing the bill, and the row is already
    // 'processing' so the sweep is the backstop either way.
    await _awaitParseQueue(BACKPRESSURE_WAIT_MS).catch((err) =>
      logger.warn(
        `telegram-inbox: backpressure wait gave up (${err?.message || err}); queueing anyway`
      )
    );
  }
  // Claim the row BEFORE it can be seen waiting. Registering it after the push would leave
  // a window in which the sweep sees a 'processing' row that nothing owns.
  ownedItemIds.add(job.itemId);
  parseQueue.push(job);
  // Un-awaited on purpose — this is the handoff. _runParseJob catches everything, so the
  // drain cannot reject.
  void _drainParseQueue();
}

// ── (ALBUM) the pages of an album, gathered before it is read ──────────────────────────────────
/**
 * How long an album must be quiet (no page joining it) before its reading begins: every page that
 * joins waits this long again. Telegram delivers the messages of an album one by one, possibly
 * over two answers of getUpdates (not verified from its documentation: PREP-ALBUM.md).
 */
const ALBUM_QUIET_MS = 3_000;
let albumQuietMs = ALBUM_QUIET_MS;
/** Test seam: the quiet window (the real one when omitted). */
export function _setAlbumQuietMs(ms: number = ALBUM_QUIET_MS): void {
  albumQuietMs = ms;
}
/** (ALBUM) At most this many pages are one album (Telegram's albums: 2 to 10, not verified); a later photo starts its own row. */
const ALBUM_MAX_PAGES = 10;
// the owner's sentence of a reading cancelled meanwhile (as `_parseAndFinish` says it)
const CANCELLED_MEANWHILE =
  'Ελήφθη, αλλά η καταχώρηση ακυρώθηκε στο μεταξύ (απορρίφθηκε ή διακόπηκε). Στείλτε τον λογαριασμό ξανά αν τον χρειάζεστε.';
/** (ALBUM) The albums gathering in this process: the first page's job, the pictures held by message, the timer. */
const albums = new Map<string, { job: ParseJob; pages: Map<number, Buffer>; timer: NodeJS.Timeout | null }>();

/** (ALBUM) An album gathers from its row on (held like a queued row: the periodic sweep leaves it alone). */
function _albumOpen(job: ParseJob, pages?: Map<number, Buffer>): void {
  const held = albums.get(job.itemId);
  if (held) {
    for (const [messageId, buffer] of pages ?? [[job.msg.message_id, job.file.buffer]]) held.pages.set(messageId, buffer);
  } else {
    ownedItemIds.add(job.itemId);
    albums.set(job.itemId, { job, pages: pages ?? new Map([[job.msg.message_id, job.file.buffer]]), timer: null });
  }
  _albumArm(job.itemId);
}

/** (ALBUM) A page joined the album's row: held, and the album must be quiet again. */
function _albumPage(realm: TelegramRealmConfig, row: any, messageId: number, buffer: Buffer, deps: InboxScanDeps): void {
  const itemId = String(row._id);
  // a row this process does not hold (it gathered in the process before a restart, and the start-up
  // sweep has not opened it yet): held from here; its other pages are given again by their file ids
  if (!albums.has(itemId)) {
    // its reading began in this process while this page joined it (the join came first): the page is
    // among the stored pages the reading takes
    if (ownedItemIds.has(itemId)) return;
    _albumOpen(_jobFromRow(row, realm, { buffer }, deps), new Map());
  }
  albums.get(itemId)!.pages.set(messageId, buffer);
  _albumArm(itemId);
}

function _albumArm(itemId: string): void {
  const a = albums.get(itemId);
  if (!a) return;
  if (a.timer) clearTimeout(a.timer);
  a.timer = setTimeout(() => void _albumQuiet(itemId), albumQuietMs);
  a.timer.unref?.();
}

/** W1, the owner's words (26/12/2026), its count of 2 to 10 ruled on 01/01/2027. */
function _albumAckText(count: number): string {
  return `Ελήφθησαν ${count} φωτογραφίες. Τις διαβάζω ως έναν λογαριασμό…`;
}

/** (ALBUM) Quiet: its reading begins, on every page its row holds, each picture once, in the queue. */
async function _albumQuiet(itemId: string): Promise<void> {
  const a = albums.get(itemId);
  if (!a) return;
  albums.delete(itemId);
  const { job } = a;
  const { realm, msg, deps } = job;
  try {
    const stored = await deps.startAlbumRead!(itemId);
    if (!stored) {
      // dismissed while it gathered
      ownedItemIds.delete(itemId);
      await deps.editReply?.(realm.botToken, msg.chat.id, job.ackMessageId, CANCELLED_MEANWHILE);
      return;
    }
    const { pages, pageMessageIds, pageFileIds, missing } = await _albumPictures(
      stored,
      async (messageId, fileId) =>
        // a page this process does not hold (a restart): given again by its file id
        a.pages.get(messageId) ?? (await deps.downloadFile(realm.botToken, fileId).catch(() => null))?.buffer ?? null,
      itemId
    );
    a.pages.clear();
    // D6: the album's message says W1 ONCE, now; an album of one picture keeps today's ack
    if (pages.length > 1 && job.ackMessageId) {
      await Promise.resolve(
        deps.editReply?.(realm.botToken, msg.chat.id, job.ackMessageId, _albumAckText(pages.length))
      ).catch(() => {});
    }
    await enqueueParse({
      ...job,
      file: { buffer: pages[0] ?? job.file.buffer },
      pages,
      pageMessageIds,
      pageFileIds,
      pagesMissing: missing > 0
    });
  } catch (err: any) {
    // the row stays 'processing', unowned: the periodic sweep says it was not read
    ownedItemIds.delete(itemId);
    logger.error(`telegram-inbox: album ${itemId} was not read (${err?.constructor?.name ?? typeof err})`);
  }
}

/** (ALBUM) An album's pictures in the order of their messages, each picture once (sha256 of its bytes). */
async function _albumPictures(
  stored: { messageIds: number[]; fileIds: string[] },
  pictureOf: (messageId: number, fileId: string) => Promise<Buffer | null>,
  itemId: string
): Promise<{ pages: Buffer[]; pageMessageIds: number[]; pageFileIds: string[]; missing: number }> {
  const seen = new Set<string>();
  const out = { pages: [] as Buffer[], pageMessageIds: [] as number[], pageFileIds: [] as string[], missing: 0 };
  for (const [k, messageId] of stored.messageIds.entries()) {
    const buffer = await pictureOf(messageId, stored.fileIds[k]);
    if (!buffer) {
      logger.warn(`telegram-inbox: a page of album ${itemId} was not given again: read without it`);
      out.missing++;
      continue;
    }
    // the same picture twice in one album is one page
    const sum = createHash('sha256').update(buffer).digest('hex');
    if (seen.has(sum)) continue;
    seen.add(sum);
    out.pages.push(buffer);
    out.pageMessageIds.push(messageId);
    out.pageFileIds.push(stored.fileIds[k]);
  }
  return out;
}

async function _drainParseQueue(): Promise<void> {
  if (parseRunning) return;
  parseRunning = true;
  try {
    while (parseQueue.length) {
      const job = parseQueue.shift();
      if (job) await _runParseJob(job);
    }
  } finally {
    parseRunning = false;
  }
}

async function _runParseJob(job: ParseJob): Promise<void> {
  const { realm, file, msg, safeName, itemId, ackMessageId, deps } = job;
  try {
    if (job.docClass === 'lease' || job.docClass === 'e9') {
      await _parseImportDocAndFinish(job);
    } else {
      await _parseAndFinish(
        realm,
        file,
        msg,
        safeName,
        itemId,
        ackMessageId,
        deps,
        job
      );
    }
  } catch (err: any) {
    logger.error(
      `telegram-inbox: parse of item ${itemId} threw: ${err?.message || err}`
    );
    // Leave a row the landlord can see, and tell them. A 'processing' row that never
    // resolves is the absent-representation shape: it reads as "still working" forever.
    // `?? true`: when no updateInboxItem is injected there is no row to disagree with, so
    // the normal sentence is the honest one. A discarded update is the case that must not
    // claim a notification the landlord will not find.
    // Kind-aware: for a lease/Ε9 the remedy is the import dialog, not a δαπάνη.
    const failKind =
      job.docClass === 'lease'
        ? 'leaseImport'
        : job.docClass === 'e9'
          ? 'e9Import'
          : 'bill';
    const landed =
      (await deps
        .updateInboxItem?.(itemId, {
          status: 'pending',
          parseError: `Η ανάλυση απέτυχε απρόσμενα. ${_manualFallback(failKind)}`
        })
        .catch(() => true)) ?? true;
    await deps.editReply?.(
      realm.botToken,
      msg.chat.id,
      ackMessageId,
      landed
        ? `Ελήφθη, αλλά η ανάλυση απέτυχε. Θα το βρείτε στις ειδοποιήσεις. ${_manualFallback(failKind)}`
        : 'Ελήφθη, αλλά η ανάλυση απέτυχε και η καταχώρηση ακυρώθηκε στο μεταξύ. Στείλτε το ξανά αν το χρειάζεστε.'
    );
  } finally {
    // Release ownership on EVERY exit, including the throw above — a leaked id would make
    // the row permanently un-sweepable, which is the same «reading…» forever this whole
    // mechanism exists to prevent.
    ownedItemIds.delete(itemId);
  }
}

/**
 * The lease/Ε9 worker lane — the orchestrator's other half. Same contract as
 * _parseAndFinish: finish the row the tick created (never create a second one),
 * respect a dismiss-while-parsing (updateInboxItem returns false), edit the ack
 * into the outcome, and keep every failure VISIBLE as a parseError row rather
 * than silence.
 *
 * What it deliberately does NOT do: import anything. The row stores the parse
 * so the bell can open the SAME dialog the in-app upload opens (prefilled from
 * this payload); creating tenants/buildings stays behind those dialogs' own
 * endpoints with their own guards. A wrong classification therefore costs a
 * dismiss, never a wrong record.
 */
async function _parseImportDocAndFinish(job: ParseJob): Promise<void> {
  const { realm, file, msg, safeName, itemId, ackMessageId, deps } = job;
  const docKind = job.docClass as 'lease' | 'e9';

  let parsed: any = null;
  let parseError: string | undefined;
  let summary: { title?: string; subtitle?: string; classification?: string } =
    {};

  try {
    // FULL extraction here, not on the tick: a μισθωτήριο runs to several pages
    // and an Ε9 to dozens, and the tick only ever read the header to route.
    const text = deps.extractPdfText
      ? await deps.extractPdfText(file.buffer)
      : '';
    if (docKind === 'lease') {
      parsed = deps.parseLeaseText ? deps.parseLeaseText(text) : null;
      const hasContent =
        parsed &&
        ((parsed.tenants && parsed.tenants.length > 0) ||
          (parsed.properties && parsed.properties.length > 0));
      if (!hasContent) {
        // The receipt-time sniff saw the AADE header but the full parser found
        // neither tenants nor properties — same boundary the upload route 422s
        // on. Honest dead-end, not a silent re-route: a document carrying the
        // lease header IS a lease to a human, and pushing it through bill OCR
        // would produce a garbage «δεν αναγνωρίστηκε ο πάροχος» that misnames
        // the problem.
        parsed = null;
        parseError =
          'Το PDF μοιάζει με μισθωτήριο, αλλά δεν διαβάστηκαν στοιχεία ενοικιαστή ή ακινήτου. Εισαγάγετέ το από τους Ενοικιαστές, με «Εισαγωγή μισθωτηρίου από TAXIS».';
      } else {
        const t0 = parsed.tenants?.[0];
        const prop = parsed.properties?.[0];
        // Ingest-time classification is ADVISORY (shown on the card); the
        // dialog recomputes it fresh at open time because tenants change
        // between ingest and open.
        let classification: string | undefined;
        if (deps.classifyLease) {
          try {
            classification = (await deps.classifyLease(parsed, realm.realmId))
              ?.kind;
          } catch (cerr: any) {
            logger.warn(
              `telegram-inbox: lease classification failed (${cerr?.message || cerr}) — card shows no verdict`
            );
          }
        }
        summary = {
          title: [t0?.name, t0?.taxId ? `ΑΦΜ ${t0.taxId}` : '']
            .filter(Boolean)
            .join(' · '),
          subtitle: [
            prop?.address?.street1,
            parsed.totalMonthlyRent
              ? `${parsed.totalMonthlyRent} € / μήνα`
              : '',
            parsed.validityStart && parsed.validityEnd
              ? `${parsed.validityStart}–${parsed.validityEnd}`
              : ''
          ]
            .filter(Boolean)
            .join(' · '),
          classification
        };
      }
    } else {
      parsed = deps.parseE9Text ? deps.parseE9Text(text) : null;
      // Mirror importFromE9's own boundary guards, with its distinct messages —
      // «only land plots» must not read as «nothing found».
      if (!parsed?.owner?.taxId) {
        parsed = null;
        parseError =
          'Το PDF μοιάζει με Ε9, αλλά δεν διαβάστηκαν τα στοιχεία του ιδιοκτήτη. Εισαγάγετέ το από τα Κτίρια, με «Εισαγωγή από Ε9».';
      } else if (!parsed.buildings?.length) {
        const landOnly = (parsed.skippedLandPlots || 0) > 0;
        parsed = null;
        parseError = landOnly
          ? 'Το Ε9 έχει μόνο γήπεδα ή οικόπεδα (ΠΙΝΑΚΑΣ 2) και κανένα κτίριο, οπότε δεν υπάρχει τίποτα για εισαγωγή.'
          : 'Δεν βρέθηκαν κτίρια στο Ε9.';
      } else {
        const nUnits = parsed.buildings.reduce(
          (n: number, b: any) => n + (b.units?.length || 0),
          0
        );
        const firstAddr = parsed.buildings[0]?.address?.street1 || '';
        const more = parsed.buildings.length - 1;
        summary = {
          title: `${parsed.buildings.length} ${parsed.buildings.length === 1 ? 'κτίριο' : 'κτίρια'} · ${nUnits} ${nUnits === 1 ? 'μονάδα' : 'μονάδες'}`,
          subtitle: more > 0 ? `${firstAddr} + ${more} ακόμη` : firstAddr
        };
      }
    }
  } catch (err: any) {
    parsed = null;
    // The error's text may quote the document and is English: the log gets its class
    // only, the bell gets the sentence the api wrote.
    logger.error(
      `telegram-inbox: reading item ${itemId} failed (${err?.constructor?.name ?? typeof err})`
    );
    parseError = `Η ανάλυση απέτυχε απρόσμενα. ${_manualFallback(docKind === 'lease' ? 'leaseImport' : 'e9Import')}`;
  }

  // Archive the original — for these kinds it is LOAD-BEARING, not just an
  // audit copy: the dialogs re-use the file at confirm time (the lease dialog
  // persists it to the tenant's documents; the Ε9 confirm re-uploads it). Still
  // best-effort here because the fallback exists: the row keeps telegramFileId
  // and file_id does not expire, so /inbox/:id/original can re-fetch from
  // Telegram when B2 is off.
  const sourcePdfUrl = deps.archiveSource
    ? await deps.archiveSource(
        realm,
        `tg-${msg.message_id}`,
        safeName,
        file.buffer,
        'application/pdf'
      )
    : null;

  const landed = await deps.updateInboxItem?.(itemId, {
    status: 'pending',
    parseError,
    importDoc: parsed
      ? { docKind, parsed, summary }
      : { docKind, parsed: null, summary: {} },
    sourcePdfUrl: sourcePdfUrl || undefined
  });

  if (landed === false) {
    await deps.editReply?.(
      realm.botToken,
      msg.chat.id,
      ackMessageId,
      'Ελήφθη, αλλά η καταχώρηση ακυρώθηκε στο μεταξύ (απορρίφθηκε ή διακόπηκε). Στείλτε το έγγραφο ξανά αν το χρειάζεστε.'
    );
    return;
  }

  const docLabel = docKind === 'lease' ? 'το μισθωτήριο' : 'το Ε9';
  // BOTCARD E: a message to Telegram names the tenant, never his tax number (the title of
  // the bell keeps it: it is not sent anywhere)
  const chatTitle =
    docKind === 'lease' ? parsed?.tenants?.[0]?.name || '' : summary.title;
  await deps.editReply?.(
    realm.botToken,
    msg.chat.id,
    ackMessageId,
    parseError
      ? `Ελήφθη ${docLabel}, αλλά δεν διαβάστηκε: ${parseError} Θα το βρείτε στις ειδοποιήσεις.`
      : `Ελήφθη ${docLabel}${chatTitle ? ` (${chatTitle})` : ''} — ανοίξτε τις ειδοποιήσεις της εφαρμογής για έλεγχο και εισαγωγή. Δεν καταχωρήθηκε τίποτα αυτόματα.`
  );
}

/**
 * (ALBUM-2) The name a file sent to the bot is kept under: its own, unless it is, once made safe for
 * the archive as billstorage makes it, `photos-<its own message id>.pdf`, which with the folder
 * `tg-<message id>` is the album's place: then `document-photos-<id>.pdf`.
 */
export function _notTheAlbumsName(name: string, messageId: number): string {
  return sanitizeFileName(name, { replacement: '_' }) === `photos-${messageId}.pdf`
    ? `document-photos-${messageId}.pdf`
    : name;
}

/** (ALBUM) A bill of an album: its reading, its pages (indexes in message order), the page it is kept with. */
export type AlbumBill = { reading: any; pages: number[]; file: number };

/**
 * (ALBUM) The bills of an album, from each photo's own reading (read as a single photo is read),
 * in the order of their first page. NOTHING read is joined: the pages of an album cannot prove
 * that they are one bill, because every value two of them can share is shared by two months of
 * one meter too (the supply; ΔΕΗ's RF, the meter's: billidentity.ts; an amount an estimated bill
 * repeats). So:
 *  - a photo that carries anything of a bill is a bill of its own, with today's row, card and
 *    sentence (two photos that both read in full with the same identity key are one bill);
 *  - a photo that carries NOTHING of a bill rides with the album's bill (its picture one of the
 *    bill's pages, no row of its own) only when the album has exactly ONE bill, its provider, when
 *    its reading names one, is not another, and it reads as a document's text (a plain back of
 *    the bill); else it is read on its own, as it is today (a blurred photo keeps its card). It is
 *    not silent (the owner's answer, 02/01/2027): the bill's message and card say how many stayed;
 *  - a photo whose reading threw is its own outcome, as it is sent alone; nothing rides with it.
 * Every bill's reading is exactly the reading of ONE of its photos, the one it is kept with.
 */
export function _billsOfAlbum(readings: any[]): AlbumBill[] {
  const bills: AlbumBill[] = [];
  const byKey = new Map<string, number>();
  const empty: number[] = [];
  for (const [k, p] of readings.entries()) {
    // a photo whose reading failed is its own outcome, as it is when it is sent alone
    if (p?.readFailed) {
      bills.push({ reading: p, pages: [k], file: k });
      continue;
    }
    if (!_carries(p)) {
      empty.push(k);
      continue;
    }
    const key = p?.success && p.bill ? billIdentityKey(p.bill) : '';
    if (key && byKey.has(key)) {
      bills[byKey.get(key)!].pages.push(k);
      continue;
    }
    if (key) byKey.set(key, bills.length);
    bills.push({ reading: p, pages: [k], file: k });
  }
  const one = bills.length === 1 && !bills[0].reading?.readFailed ? bills[0] : null;
  for (const k of empty) {
    if (one && !_providerDiffers(one.reading, readings[k]) && looksLikeFullBillText(readings[k]?.rawText)) {
      one.pages.push(k);
      one.pages.sort((x, y) => x - y);
    } else bills.push({ reading: readings[k], pages: [k], file: k });
  }
  return bills.sort((a, b) => a.pages[0] - b.pages[0]);
}

// (ALBUM) what a reading carries of a bill: the supply, the RF, the payment code, a period date,
// the issue date, the amount. Absent, null and '' are nothing; anything else (0, a number as text) is.
const BILL_FIELDS = ['billingIdNormalized', 'rfCode', 'paymentCode', 'periodStart', 'periodEnd', 'issueDate', 'totalAmount'];
const _given = (v: unknown) => v != null && String(v).trim() !== '';

/** (ALBUM) Does a photo's own reading carry anything of a bill? */
function _carries(p: any): boolean {
  const b = p?.bill || p?.partial || {};
  return BILL_FIELDS.some((f) => _given(b[f]));
}

/** (ALBUM) How many photos that carry nothing of a bill ride with this bill (its pages, not its own photo). */
export function _ridersOf(bill: AlbumBill, readings: any[]): number {
  return bill.pages.filter((k) => k !== bill.file && !readings[k]?.readFailed && !_carries(readings[k])).length;
}

/** (ALBUM) The second line of a bill's message when photos with nothing of a bill ride with it: the owner's words (02/01/2027). */
function _withRiders(outcome: string, riders: number): string {
  if (!(riders > 0)) return outcome;
  return riders === 1
    ? `${outcome}\n1 φωτογραφία χωρίς στοιχεία λογαριασμού φυλάχτηκε ως σελίδα του. Αν ήταν άλλος λογαριασμός, στείλτε την ξανά μόνη της.`
    : `${outcome}\n${riders} φωτογραφίες χωρίς στοιχεία λογαριασμού φυλάχτηκαν ως σελίδες του. Αν κάποια ήταν άλλος λογαριασμός, στείλτε την ξανά μόνη της.`;
}

/** (ALBUM) A page's provider, when both readings name one, is not the bill's (an absent one is no difference). */
function _providerDiffers(bill: any, page: any): boolean {
  const a = bill?.detectedProvider;
  const b = page?.detectedProvider;
  return _given(a) && _given(b) && String(a).trim() !== String(b).trim();
}

/**
 * (ALBUM) Another bill of an album: its own row, keyed by its first page's message (the pages
 * joined into the album's row made none), and its own message, today's ack edited into today's
 * outcome. Its row exists already when the album is read again after a restart: that row is read
 * on its own.
 */
async function _finishAnotherBill(
  realm: TelegramRealmConfig,
  msg: NonNullable<TgUpdate['message']>,
  deps: InboxScanDeps,
  bill: AlbumBill,
  pages: Buffer[],
  ids: number[],
  fileIds: string[],
  riders = 0,
  pagesMissing = false
): Promise<void> {
  const messageId = ids[bill.pages[0]];
  const name = `photo-${messageId}.jpg`;
  const now = deps.now();
  let itemId: string;
  try {
    itemId = await deps.createInboxItem({
      realmId: realm.realmId,
      source: 'telegram',
      status: 'processing',
      kind: 'bill',
      parsed: {},
      sourceFileName: name,
      sourceMimeType: 'image/jpeg',
      telegramMessageId: messageId,
      telegramFileId: fileIds[bill.file],
      mediaGroupId: String(msg.media_group_id ?? ''),
      albumPages: bill.pages.map((k) => ({ messageId: ids[k], fileId: fileIds[k] })),
      readStartedAt: now,
      ackChatId: String(msg.chat.id),
      createdDate: now,
      updatedDate: now
    });
  } catch (err: any) {
    if (err?.code === 11000) return;
    throw err;
  }
  ownedItemIds.add(itemId);
  try {
    const ackMessageId =
      (await deps.sendReply?.(realm.botToken, msg.chat.id, 'Ελήφθη η φωτογραφία — τη διαβάζω τώρα…')) ?? null;
    if (ackMessageId) await deps.updateInboxItem?.(itemId, { ackMessageId });
    await _parseAndFinish(realm, { buffer: pages[bill.file] }, { ...msg, message_id: messageId }, name, itemId, ackMessageId, deps, {
      pages: bill.pages.map((k) => pages[k]),
      preread: bill.reading,
      riders,
      pagesMissing
    });
  } finally {
    ownedItemIds.delete(itemId);
  }
}

/** The OCR/parse/match/archive half — everything that was inline on the poll tick. */
async function _parseAndFinish(
  realm: TelegramRealmConfig,
  file: { buffer: Buffer },
  msg: NonNullable<TgUpdate['message']>,
  safeName: string,
  itemId: string,
  ackMessageId: number | null,
  deps: InboxScanDeps,
  // (ALBUM) the album's pictures; `preread`: another bill of the album, already read (no second reading)
  album: Pick<ParseJob, 'pages' | 'pageMessageIds' | 'pageFileIds' | 'pagesMissing'> & { preread?: any; riders?: number } = {}
): Promise<void> {
  // Same pipeline as the import dialog. A parse failure still creates an
  // InboxItem (with parseError) — the landlord must SEE that a bill arrived
  // and could not be read, rather than the message vanishing.
  let parsed: any = {};
  let parseError: string | undefined;
  // Warnings that must reach the bell card. Kept separate from parseError: a bill
  // that PARSED fine can still be attached to a month nobody is charged for, and
  // collapsing the two would make a warning look like a failure (or worse, a
  // failure look like a warning).
  const termWarnings: {
    level: 'warn' | 'block';
    code: string;
    message: string;
  }[] = [];
  let suggestedMatch: Awaited<ReturnType<InboxScanDeps['findMatch']>> = null;
  // BOTCARD: why a refused bill was refused, and the recorded bill a full read is a copy of
  let refusal: BillRefusal | null = null;
  let recordedCopy: { totalAmount: number; term: number } | null = null;
  let toType = false;
  let paymentCode: { irisCodeBase64?: string; paymentCodeKind?: 'qr' | 'barcode' } = {};
  // (ALBUM) the picture this row's bill is kept with, and what its row learns of its pages
  let kept: Buffer = file.buffer;
  let albumPatch: Record<string, unknown> = {};
  let riders = album.riders ?? 0;
  // (ALBUM-2) the pictures of a bill that has more than one, the photo it was read from first, then
  // the others in the order they were sent: its file is ONE PDF of them
  let filePictures: Buffer[] | null =
    album.preread && album.pages && album.pages.length > 1
      ? [file.buffer, ...album.pages.filter((b) => b !== file.buffer)]
      : null;
  try {
    const pages = album.pages && album.pages.length > 1 ? album.pages : null;
    let parseResult: any = album.preread;
    if (!parseResult && !pages) parseResult = await deps.parseBill(file.buffer);
    // (ALBUM) every photo read on its own, one after the other, exactly as a single photo is read;
    // this row keeps the bill of its own first page, every other bill gets a row and a message of
    // its own, with the sentences of today
    if (pages && !album.preread) {
      const ids = album.pageMessageIds || [];
      const fileIds = album.pageFileIds || [];
      const readings: any[] = [];
      for (const picture of pages) {
        // a photo whose reading throws is its own outcome (the others' readings are kept)
        try {
          readings.push(await deps.parseBill(picture));
        } catch (error) {
          readings.push({ readFailed: true, error });
        }
      }
      const bills = _billsOfAlbum(readings);
      const own = Math.max(0, bills.findIndex((b) => b.pages.some((k) => ids[k] === msg.message_id)));
      parseResult = bills[own].reading;
      kept = pages[bills[own].file] ?? file.buffer;
      // the file kept is the photo its bill was read from (a back sent first is not)
      if (ids[bills[own].file] !== msg.message_id && fileIds[bills[own].file]) {
        albumPatch = { telegramFileId: fileIds[bills[own].file] };
      }
      riders = _ridersOf(bills[own], readings);
      const others = bills[own].pages.filter((k) => k !== bills[own].file);
      filePictures = others.length ? [kept, ...others.map((k) => pages[k])] : null;
      for (const [i, other] of bills.entries()) {
        if (i !== own) {
          await _finishAnotherBill(realm, msg, deps, other, pages, ids, fileIds, _ridersOf(other, readings), album.pagesMissing);
        }
      }
    }
    // (ALBUM) its photo's reading threw: the outcome of a reading that threw, as for that photo alone
    if (parseResult?.readFailed) throw parseResult.error;
    if (parseResult?.success && parseResult.bill) {
      const bill = parseResult.bill;
      parsed = {
        provider: bill.provider,
        billingId: bill.billingId,
        billingIdNormalized: bill.billingIdNormalized,
        totalAmount: bill.totalAmount,
        // What tenants may be charged (ΜΕΡΙΚΟ ΣΥΝΟΛΟ), when the document states it
        // apart from what is OWED. Dropped here, so confirming from the bell split
        // ΠΛΗΡΩΤΕΟ and distributed the landlord's arrears across the tenants. This lane
        // is the WORSE of the two doors for it: the bell renders the amount read-only,
        // so there was not even a manual correction available.
        chargeableAmount: bill.chargeableAmount,
        periodStart: bill.periodStart,
        periodEnd: bill.periodEnd,
        issueDate: bill.issueDate,
        dueDate: bill.dueDate,
        rfCode: bill.rfCode,
        paymentCode: bill.paymentCode,
        // BOTCARD F: which route read it — the provenance label of the card, as in the window
        textSource: parseResult.textSource,
        // Same anchor as the upload lane: issue month, period end as the fallback.
        proposedTerm: BillTerm.computeChargeTerm(bill),
        // Carry the OCR text so the confirmed Bill stores it (capped, matching
        // the upload lane). WITHOUT this a Telegram-imported bill has empty
        // ocrText → parsePaymentReceipts rebuilds an empty token bag → the
        // soft-TF-IDF name/amount/date matching is DEAD for it (only its strong
        // billingId/RF keys would match). This closes that gap.
        ocrText: (parseResult.rawText || '').slice(0, 4000)
      };
      if (bill.billingIdNormalized) {
        suggestedMatch = await deps.findMatch(
          realm.realmId,
          bill.billingIdNormalized,
          bill.alternateBillingIds || [],
          bill.provider
        );
        // The bot lane hardcoded `warnings: []`, so the ONE warning the upload lane
        // gives — "this bill's month is outside its expense's active range" — was
        // absent here entirely. That is not cosmetic: when the term is outside the
        // range the rent engine charges the expense for no month at all, so the
        // amount is recorded and lands on NO surface. It happened in live data (a
        // June bill on an expense starting in August: €120 recorded, €0 charged,
        // nothing said). Same shared rule as the upload lane, so the two doors cannot
        // drift again.
        // The parser's own observations, as stable CODES, mapped into the schema shape
        // so the bell can render them. They were computed and dropped: the one that
        // matters most, 'prior-balance-included-in-payable', says ΠΛΗΡΩΤΕΟ carries a
        // balance from an earlier period — precisely the case where charging the wrong
        // figure costs the tenants money. The display surface already existed.
        // The override message states the disagreement AND what was done about it, so the
        // plainer «does not add up» row is a strictly weaker duplicate of it. Suppressed
        // here rather than in the message map, because it depends on the OTHER codes
        // present. Same rule as the upload dialog.
        const codes: string[] = bill.warnings || [];
        const superseded = codes.includes(
          'subtotal-label-overridden-by-breakdown-sum'
        )
          ? new Set(['breakdown-does-not-sum-to-subtotal'])
          : new Set<string>();
        for (const code of codes) {
          if (superseded.has(code)) continue;
          const message = _parserWarningMessage(code, bill);
          if (message) termWarnings.push({ level: 'warn', code, message });
        }
      }
    } else {
      parseError = parseResult?.error || 'Αποτυχία ανάλυσης λογαριασμού';
      // BOTCARD A: what a partly read bill DID read is kept, and matched as a full read is
      refusal = _refusalOf(parseResult);
      if (refusal.reason === 'partial') {
        parsed = _partialParsed(parseResult, refusal.missing);
        // AMOUNT-G-2: a photographed bill whose amount alone was not read: typed on the bell's card
        toType = amountToType(parsed);
        if (parsed.billingIdNormalized) {
          suggestedMatch = await deps.findMatch(
            realm.realmId,
            parsed.billingIdNormalized,
            // AMOUNT-G (D1): a bill read whole is matched by every number, as when accepted
            parseResult.partial?.alternateBillingIds || [],
            parsed.provider
          );
        }
      } else if (refusal.reason === 'partialNotCompletable') {
        parsed = { provider: refusal.provider };
      } else if (refusal.reason === 'notSupported' && refusal.provider) {
        // CARD C1: the provider's code, to name it in the bell; nothing it read (no reader
        // of that provider stands behind a figure)
        parsed = { provider: refusal.provider };
      }
    }
    const expenseId = (suggestedMatch as any)?.expenseId;
    const buildingId = (suggestedMatch as any)?.buildingId;
    if (expenseId && buildingId && parsed.proposedTerm) {
      const b: any = await Collections.Building.findOne(
        { _id: buildingId, realmId: realm.realmId },
        { expenses: 1 }
      ).lean();
      const exp = (b?.expenses || []).find(
        (e: any) => String(e._id) === String(expenseId)
      );
      if (exp) {
        const fit = BillTerm.billTermFitsExpense(exp, parsed.proposedTerm);
        if (!fit.fits) {
          // THE SCHEMA SHAPE, not a bare string. `InboxItem.warnings` is
          // `[{level, code, message}]` (collections/inboxItem.ts:85-91), and
          // pushing a string made mongoose throw «Cast to embedded failed» —
          // which rejects the WHOLE document, so every Telegram bill that earned
          // a warning was DESTROYED instead of merely un-warned. Strictly worse
          // than the defect the warning was added to fix.
          //
          // It survived my own e2e test because a direct mongo insert bypasses
          // mongoose validation, so the spec was green against a shape the
          // application can never produce.
          termWarnings.push({
            level: 'warn',
            code:
              fit.reason === 'before-start'
                ? 'bill-term-before-expense-start'
                : fit.reason === 'after-end'
                  ? 'bill-term-after-expense-end'
                  : fit.reason === 'one-off-other-month'
                    ? 'bill-term-not-the-one-off-month'
                    : 'expense-has-no-start-term',
            // OUTOFRANGE-B1 (O1): the month of the bill is outside the expense's dates, and
            // that is all it says: a recorded bill IS charged to the tenants of its month.
            message:
              fit.reason === 'before-start'
                ? `Η δαπάνη «${exp.name}» ξεκινά τον ${_termLabel(fit.startTerm)}, ενώ ο λογαριασμός αφορά τον ${_termLabel(Number(parsed.proposedTerm))}.`
                : fit.reason === 'after-end'
                  ? `Η δαπάνη «${exp.name}» έληξε τον ${_termLabel(fit.endTerm)}, ενώ ο λογαριασμός αφορά τον ${_termLabel(Number(parsed.proposedTerm))}.`
                  : fit.reason === 'one-off-other-month'
                    ? `Η δαπάνη «${exp.name}» αφορά τον ${_termLabel(fit.startTerm)}, ενώ ο λογαριασμός αφορά τον ${_termLabel(Number(parsed.proposedTerm))}.`
                    : `Η δαπάνη «${exp.name}» δεν έχει μήνα έναρξης — δεν χρεώνεται σε κανέναν μήνα.`
          });
        }
      }
      // BOTCARD C: a bill read in full that is already recorded is not «pending». A failed
      // look says nothing rather than losing the bill. (AMOUNT-G-2, F-a: nor one whose amount
      // alone was not read: the copy check runs for it as for an accepted bill.)
      if ((!parseError || toType) && deps.findRecordedCopy) {
        recordedCopy = await deps
          .findRecordedCopy(realm.realmId, { buildingId, expenseId }, parsed)
          .catch((err: any) => {
            logger.warn(
              `telegram-inbox: copy lookup for item ${itemId} failed (${err?.constructor?.name ?? typeof err})`
            );
            return null;
          });
      }
    }
    // BOTCARD F: the payment code's picture, drawn by the own function of the upload window from
    // the same read fields — for a bill read in full only (the window draws none for a
    // refused one). A failure draws none; it never loses the bill (as the window).
    // (AMOUNT-G-2: also for a bill whose amount alone was not read: it is recorded from the bell)
    if (!parseError || toType) {
      paymentCode = await paymentCodeOf(parsed).catch((e: any) => {
        logger.debug(`telegram-inbox: payment code of item ${itemId} not drawn: ${e}`);
        return {};
      });
    }
  } catch (err: any) {
    // As in the document lane: the class in the log, the api's own sentence in the row.
    logger.error(
      `telegram-inbox: reading item ${itemId} failed (${err?.constructor?.name ?? typeof err})`
    );
    parseError = `Η ανάλυση απέτυχε απρόσμενα. ${_manualFallback('bill')}`;
    // CARD C6: a file that is neither a PDF nor a picture is no bill the reader failed on
    if (!_isPdfOrPicture(kept)) refusal = { reason: 'notRecognised' };
  }

  // Archive the source bytes to B2 at ingest (best-effort — a failure returns
  // null and never blocks ingest). We have the buffer here; confirm carries
  // the key onto the Bill's pdfUrl without a re-upload.
  // (ALBUM-2) a bill of more than one picture: ONE PDF of them (their JPEG bytes as they are). A file
  // that cannot be built or stored keeps what was kept before: the photo it was read from.
  let filePdf: Buffer | null = null;
  if (filePictures && deps.archiveSource) {
    if (album.pagesMissing) {
      logger.warn(`telegram-inbox: a page of item ${itemId} was not given again: its file is its read photo`);
    } else {
      try {
        filePdf = picturesPdf(filePictures);
      } catch (err: any) {
        logger.warn(`telegram-inbox: the file of item ${itemId} was not built (${err?.message || err}): its file is its read photo`);
      }
    }
  }
  // THIS PLACE is how the file browser knows the pages are photographs (its pill «OCR»): the landlord
  // app's webapps/landlord/src/utils/billFileKind.js reads `tg-<N>/photos-<N>.pdf` (the folder is
  // `tg-${msg.message_id}` below; a document is never kept so: `_notTheAlbumsName`); both sides' tests pin it
  const fileName = `photos-${msg.message_id}.pdf`;
  let sourcePdfUrl = filePdf
    ? await deps.archiveSource!(realm, `tg-${msg.message_id}`, fileName, filePdf, 'application/pdf')
    : null;
  if (filePdf && sourcePdfUrl) {
    albumPatch = { ...albumPatch, sourceFileName: fileName, sourceMimeType: 'application/pdf' };
  } else {
    sourcePdfUrl = deps.archiveSource
      ? await deps.archiveSource(
          realm,
          `tg-${msg.message_id}`,
          safeName,
          kept
        )
      : null;
  }
  filePdf = null;

  // (No `now` here: the row's timestamps were set at receipt, and updateInboxItem stamps
  // updatedDate itself — a second clock read would only invite the two to disagree.)
  // FINISH the row the tick already created — do not create a second one. The tick wrote
  // it as 'processing' with the identifiers; this fills in what the parse learned and moves
  // it to 'pending' so the bell offers it for confirmation. Creating again here would also
  // be rejected outright: {realmId, telegramMessageId} is unique.
  const landed = await deps.updateInboxItem?.(itemId, {
    status: 'pending',
    parsed,
    parseError,
    // BOTCARD C: one reason, said by the chat below and by the bell's card
    ...(refusal ? { readReason: refusal.reason } : {}),
    // BOTCARD F: the payment code's picture; confirm carries it onto the bill (as the window)
    ...paymentCode,
    suggestedMatch,
    warnings: termWarnings,
    sourcePdfUrl: sourcePdfUrl || undefined,
    ...albumPatch,
    // (ALBUM) the photos with nothing of a bill kept as its pages (the chat and the card say so); absent: none
    ...(riders > 0 ? { photosWithoutBillDetails: riders } : {})
  });

  if (landed === false) {
    // The row is gone from under us — dismissed from the bell, or released by the sweep.
    // Editing the ack to «εκκρεμεί επιβεβαίωση» here would send the landlord to a
    // notification that either does not exist or says the opposite, and the figure in that
    // sentence would be one no surface in the app agrees with. Say what actually happened
    // and stop; the parse result has already been discarded by design.
    await deps.editReply?.(
      realm.botToken,
      msg.chat.id,
      ackMessageId,
      'Ελήφθη, αλλά η καταχώρηση ακυρώθηκε στο μεταξύ (απορρίφθηκε ή διακόπηκε). Στείλτε τον λογαριασμό ξανά αν τον χρειάζεστε.'
    );
    return;
  }

  // EDIT the ack rather than sending a second message: the landlord is watching the
  // «το διαβάζω τώρα…» line, and a new message below it leaves two states on screen with
  // no indication which is current.
  await deps.editReply?.(
    realm.botToken,
    msg.chat.id,
    ackMessageId,
    // (ALBUM) every outcome of a bill that photos with nothing of a bill ride with says so, once, below it
    _withRiders(
      // (AMOUNT-G-2, F-a: a bill whose amount alone was not read that is already recorded is said a
      // copy, as an accepted one, before any «amount not read»)
      recordedCopy && (!refusal || toType)
        ? `Ελήφθη. Ο λογαριασμός αυτός έχει ήδη καταχωρηθεί (${euro(recordedCopy.totalAmount)}, ${monthYear(recordedCopy.term)}).`
        : refusal
          ? _refusalChatText(refusal, {
              amount: parsed.totalAmount,
              photo: !!msg.photo?.length,
              toType
            })
          : parseError
            ? `Ελήφθη, αλλά δεν διαβάστηκε (${parseError}).${msg.photo?.length ? PHOTO_HINT : ''} Θα το βρείτε στις ειδοποιήσεις για χειροκίνητη καταχώρηση.`
            : `Ελήφθη ο λογαριασμός${parsed.totalAmount ? ` (${euro(parsed.totalAmount)})` : ''} — εκκρεμεί επιβεβαίωση στις ειδοποιήσεις της εφαρμογής.`,
      riders
    )
  );
}

// --- The loop of long polls, and the minute's work beside it ----------------

let pollTimer: NodeJS.Timeout | null = null; // the minute timer
let pollRunning = false;
let loopTimer: NodeJS.Timeout | null = null; // the pause before the next pass
let loopAbort: AbortController | null = null; // the running loop's; aborted by stop
let loopErrors = 0; // consecutive passes with an error
let voiceRecordsDue = true; // set by the minute timer, consumed by the next clean pass

// (BOTLIMIT) What the running pass is doing, in memory, for the watch below. A read that waits
// (a lock, a slow disk) has no time limit on purpose: a limit turns «slow» into «failed», and an
// update that fails MAX_UPDATE_RETRIES times is set aside. So the wait is not cut but SAID, by a
// timer that asks neither the database nor Telegram. At `error`: a pass held this long is an
// error state (and the lab runs the api at LOGGER_LEVEL=error).
const SLOW_PASS_MS = 120_000;
const WATCH_EVERY_MS = 15_000;
let passWatch: { since: number; step: string; warnedAt: number } | null = null;
let watchTimer: NodeJS.Timeout | null = null;
function _step(step: string): void {
  if (passWatch) passWatch.step = step;
}
/** One look of the watch: a pass running for SLOW_PASS_MS is logged, and again every SLOW_PASS_MS. */
function _watchPass(): void {
  const now = performance.now();
  if (!passWatch || now - passWatch.since < SLOW_PASS_MS) return;
  if (passWatch.warnedAt && now - passWatch.warnedAt < SLOW_PASS_MS) return;
  passWatch.warnedAt = now;
  try {
    logger.error(
      `telegram-inbox: the pass has been running for ${Math.round((now - passWatch.since) / 1000)} s, at ${passWatch.step}`
    );
  } catch {
    // a log line that throws must not escape a timer: that would end the process
  }
}

export async function runInboxPollOnce(
  overrides: Partial<InboxScanDeps> = {},
  // The loop's signal, and whether this pass also sweeps the voice records (the loop: once
  // a minute, asked when the sweep starts; a direct caller: every time, as before).
  loop: { signal?: AbortSignal; takeVoiceRecords?: () => boolean } = {}
): Promise<InboxScanResult | null> {
  // Re-entrancy guard only — deliberately NO once-per-day short-circuit (D10):
  // this is an inbox, every pass must poll. Two passes at once would open two getUpdates
  // for one token (Telegram answers 409 and may drop one).
  if (pollRunning) return null;
  pollRunning = true;
  passWatch = { since: performance.now(), step: 'its start', warnedAt: 0 };
  try {
    const r = await scanTelegramInbox(overrides, loop.signal);
    if (r.updates > 0 || r.errors > 0 || r.stalled) {
      logger.info(
        `telegram-inbox: realms=${r.realms} updates=${r.updates} ingested=${r.ingested} skipped=${r.skipped} errors=${r.errors} stalled=${r.stalled || 0}`
      );
    }
    // (EXEC-1b-B1b) the confirmed commands: after every scan, one that had errors too
    _step('the confirmed commands');
    await _executionPass(overrides.now ? overrides.now() : new Date());
    // Persist timed-out voice dialogues as 'abandoned' samples — the give-up signal the
    // validation dataset needs. AFTER the scan and inside this guard: an answer written
    // in time is handled before its dialogue is swept, and a sweep never runs in the
    // middle of a turn. Not after a scan with errors: an unprocessed answer may wait.
    if (!r.errors) {
      const deps = { ..._defaultDeps(), ...overrides };
      // The dialogues in memory after every pass (no read); the records (a realm lookup and
      // one read per organisation) only when due, not after every long poll.
      const records = loop.takeVoiceRecords ? loop.takeVoiceRecords() : true;
      _step('the voice sweep');
      const realms = records ? await deps.findTelegramRealms().catch(() => []) : [];
      await _sweepAbandonedVoiceSessions(
        (overrides.now ? overrides.now() : new Date()).getTime(),
        overrides.saveVoiceSample,
        records && deps.handleVoiceCommand ? { realms, handle: deps.handleVoiceCommand } : undefined
      ).catch((err) =>
        logger.error(`telegram-inbox: voice sweep failed: ${err?.message || err}`)
      );
    }
    return r;
  } catch (err: any) {
    logger.error(`telegram-inbox: top-level failure: ${err?.message || err}`);
    return null;
  } finally {
    pollRunning = false;
    const watched = passWatch;
    passWatch = null;
    if (watched?.warnedAt) {
      try {
        logger.error(`telegram-inbox: the pass ended after ${Math.round((performance.now() - watched.since) / 1000)} s`);
      } catch {
        // a log line that throws must not replace what the pass returns
      }
    }
  }
}

/**
 * A 'processing' row that never resolved.
 *
 * The parse runs off the poll tick, so a container restart (deploy, OOM, crash) can leave a
 * row mid-flight. That row is the WORST state to leave behind: it renders as «διαβάζω
 * τώρα…» forever, which reads as progress rather than as failure — the
 * absent-representation shape, where the landlord waits instead of acting.
 *
 * The PERIODIC sweep does not retry the parse: a reader may still be working there. The
 * START-UP sweep reads a bill again ONCE (REREAD, below): `file_path` expires after about an
 * hour, but `file_id` does not, and the row stores `telegramFileId`, so getFile mints a fresh
 * link. Everything else becomes 'pending' with an explicit reason — exactly how a parse
 * FAILURE already behaves — so the landlord can enter the bill by hand or re-send it.
 *
 * STALE_MS is generously above the worst observed parse (a 3-page PDF at ~50s/page plus
 * download) so a slow-but-live job is never mistaken for a dead one.
 */
const STALE_PROCESSING_MS = 15 * 60 * 1000;

/**
 * The bot token for a realm, memoised for the caller's batch. Returns null (and says so
 * once) when the realm no longer has Telegram configured — which is a normal state, not an
 * error: the landlord may have turned the channel off while a row was in flight.
 */
async function _botTokenForRealm(
  realmId: string,
  cache: Map<string, string | null>
): Promise<string | null> {
  if (cache.has(realmId)) return cache.get(realmId) ?? null;
  let token: string | null = null;
  try {
    const realm: any = await Collections.Realm.findOne({ _id: realmId }).lean();
    const tg = realm?.thirdParties?.telegram;
    if (tg?.selected && tg?.botToken) token = Crypto.decrypt(tg.botToken);
  } catch (err: any) {
    logger.warn(
      `telegram-inbox: no bot token for realm ${realmId}: ${err?.message || err}`
    );
  }
  cache.set(realmId, token);
  return token;
}

/**
 * Recovery wording BY KIND. Every failure sentence on this path used to say
 * «καταχωρήστε τον λογαριασμό χειροκίνητα» — record the BILL by hand — which is
 * the wrong instruction for a μισθωτήριο or an Ε9: those are not recorded on a
 * δαπάνη at all, they are imported from Ενοικιαστές / Κτίρια. Telling the
 * landlord to do the impossible is the same unachievable-advice defect as the
 * «send a closer photo» loop this file already documents.
 */
function _manualFallback(kind: string | undefined): string {
  if (kind === 'leaseImport') {
    return 'Εισαγάγετε το μισθωτήριο από τους Ενοικιαστές, με «Εισαγωγή μισθωτηρίου από TAXIS», ή στείλτε το ξανά.';
  }
  if (kind === 'e9Import') {
    return 'Εισαγάγετε το Ε9 από τα Κτίρια, με «Εισαγωγή από Ε9», ή στείλτε το ξανά.';
  }
  return 'Καταχωρήστε τον λογαριασμό χειροκίνητα ή στείλτε τον ξανά.';
}

/** (REREAD) The owner's sentence (W2, 26/12/2026): the message of a bill being read again. */
const REREAD_TEXT = 'Η ανάγνωση διακόπηκε από επανεκκίνηση. Τη διαβάζω ξανά…';

/**
 * (REREAD) A row the start-up sweep reads again: a bill (a row older than `kind` is one, by the
 * schema's default) holding what its job is rebuilt from, and never read again before. A
 * counter of any other value (1, a number as text, '') is not «never»: today's sentence.
 */
function _rereadable(item: any): boolean {
  return (
    (item.kind == null || item.kind === 'bill') &&
    typeof item.telegramFileId === 'string' &&
    item.telegramFileId !== '' &&
    typeof item.telegramMessageId === 'number' &&
    !!item.ackChatId &&
    (item.readAttempts == null || item.readAttempts === 0)
  );
}

/** (REREAD) The job of a first reading, rebuilt from the row the tick wrote (`_handleUpdate`). */
function _jobFromRow(
  item: any,
  realm: TelegramRealmConfig,
  file: { buffer: Buffer },
  deps: InboxScanDeps
): ParseJob {
  const safeName = item.sourceFileName || 'telegram-file';
  // The tick names a photo `photo-<message id>.jpg`; the outcome's photo hint reads msg.photo.
  const photo = safeName === `photo-${item.telegramMessageId}.jpg`;
  return {
    realm,
    file,
    msg: {
      message_id: item.telegramMessageId,
      chat: { id: Number(item.ackChatId) },
      ...(photo
        ? { photo: [{ file_id: item.telegramFileId }] }
        : {
            document: {
              file_id: item.telegramFileId,
              file_name: item.sourceFileName,
              mime_type: item.sourceMimeType
            }
          }),
      // (ALBUM) an album's row: its later pages join it again, and its other bills name the album
      ...(typeof item.mediaGroupId === 'string' ? { media_group_id: item.mediaGroupId } : {})
    },
    safeName,
    itemId: String(item._id),
    ackMessageId: item.ackMessageId ?? null,
    docClass: 'bill',
    deps
  };
}

/**
 * (REREAD) Read again, at start-up, a bill whose reading the restart cut, on the SAME row: true
 * when queued (the row stays 'processing' and ends as any reading ends), false when the caller
 * is to give today's sentence and card.
 *
 * ONCE, and the stored counter is the promise of it: it is written BEFORE anything else, so a
 * process killed after it (in the download, in the reading) leaves a row the next start does
 * not read a third time, and a counter that could not be stored means no reading again. What
 * cuts a reading is often the reading itself running the container out of memory: reading it
 * again without end would restart the app in a loop.
 */
async function _rereadAtStartup(
  item: any,
  realm: TelegramRealmConfig | undefined,
  deps: InboxScanDeps
): Promise<boolean> {
  // the bot switched off, its token gone, the organisation deleted
  if (!realm) return false;
  const itemId = String(item._id);
  try {
    // a compare-and-set on the counter as it was read: two sweeps never both win it
    const res = await Collections.InboxItem.updateOne(
      { _id: item._id, status: 'processing', readAttempts: item.readAttempts ?? null },
      { $set: { readAttempts: 1, updatedDate: new Date() } }
    );
    if (!res.matchedCount) return false;
    // the row as this sweep now holds it: if it is released below, the release matches it
    item.readAttempts = 1;
  } catch (err: any) {
    logger.warn(
      `telegram-inbox: the counter of item ${itemId} was not stored (${err?.message || err}) — not read again`
    );
    return false;
  }
  // Owned from here on, as a queued row is, so a sweep that finds it later leaves it to this
  // reader however long the download takes; a sweep whose find came before the counter is
  // held off by the counter its release filters on.
  ownedItemIds.add(itemId);
  if (item.ackMessageId) {
    try {
      await deps.editReply?.(realm.botToken, item.ackChatId, item.ackMessageId, REREAD_TEXT);
    } catch (err: any) {
      logger.warn(
        redactTelegramToken(`telegram-inbox: could not update the ack for ${itemId}: ${err?.message || err}`, realm.botToken)
      );
    }
  }
  let file: { buffer: Buffer } | null = null;
  try {
    file = await deps.downloadFile(realm.botToken, item.telegramFileId);
  } catch (err: any) {
    logger.warn(
      redactTelegramToken(`telegram-inbox: the file of item ${itemId} was not given again: ${err?.message || err}`, realm.botToken)
    );
  }
  if (!file) {
    ownedItemIds.delete(itemId);
    return false;
  }
  logger.info(`telegram-inbox: item ${itemId} is read again after the restart`);
  const job = _jobFromRow(item, realm, file, deps);
  // (ALBUM) an album cut while it gathered gathers again (the rest of it comes again: the offsets of
  // its pages not yet joined were not stored); one cut while it was read is read again on all its pages
  if (typeof item.mediaGroupId === 'string' && Array.isArray(item.albumPages) && item.albumPages.length) {
    if (!item.readStartedAt) {
      _albumOpen(job);
      return true;
    }
    const album = await _albumPictures(
      _pagesOf(item),
      async (_messageId, fileId) =>
        fileId === item.telegramFileId
          ? file!.buffer
          : ((await deps.downloadFile(realm.botToken, fileId).catch(() => null))?.buffer ?? null),
      itemId
    );
    await enqueueParse({
      ...job,
      file: { buffer: album.pages[0] ?? file.buffer },
      pages: album.pages,
      pageMessageIds: album.pageMessageIds,
      pageFileIds: album.pageFileIds,
      pagesMissing: album.missing > 0
    });
    return true;
  }
  await enqueueParse(job);
  return true;
}

export async function sweepStalledProcessing(
  now: Date = new Date(),
  // Startup passes 0: in a process that has just booted, `ownedItemIds` is empty, so any
  // row still 'processing' was left there by the process that died and is stalled by
  // definition — waiting out the age cutoff would only make the landlord stare at
  // «το διαβάζω τώρα…» for another quarter of an hour. The comment at the call site has
  // always claimed this; without the parameter the code did the opposite.
  staleMs: number = STALE_PROCESSING_MS,
  /**
   * Injected for tests, same reason the scanner takes its deps: without a seam here the
   * sweep reaches api.telegram.org from a unit test — a real outbound call to a third
   * party, on every run, whose only saving grace is that the failure is caught.
   */
  hooks: {
    editReply?: InboxScanDeps['editReply'];
    botTokenFor?: (realmId: string) => Promise<string | null>;
    // (REREAD) the reading again's deps: Telegram, the reader (the real ones when omitted)
    deps?: Partial<InboxScanDeps>;
  } = {}
): Promise<number> {
  const cutoff = new Date(now.getTime() - staleMs);
  const candidates: any[] = await Collections.InboxItem.find({
    status: 'processing',
    updatedDate: { $lt: cutoff }
  })
    .limit(50)
    .lean();
  // Never release a row this process is still working on. See `ownedItemIds`.
  const stalled = candidates.filter(
    (item) => !ownedItemIds.has(String(item._id))
  );
  const skipped = candidates.length - stalled.length;
  if (skipped) {
    logger.info(
      `telegram-inbox: sweep left ${skipped} item(s) alone — still queued or parsing here`
    );
  }
  let released = 0;
  // One realm lookup per realm per sweep, not per row: a batch of 50 stalled rows is
  // overwhelmingly one realm's backlog, and each miss costs a Realm read plus an AES
  // decrypt. `null` is cached too, so a realm whose token is gone is not retried 50 times.
  const tokenCache = new Map<string, string | null>();
  // (REREAD) At start-up ONLY — the staleMs 0 of the boot, see above: a row the periodic
  // sweep meets may still be held by a live reader. In their order of arrival, which the
  // find does not promise: the queue reads them one after the other.
  const atStartup = staleMs === 0;
  if (atStartup) {
    const arrival = (x: any) => new Date(x.createdDate ?? x.updatedDate ?? 0).getTime() || 0;
    stalled.sort((a, b) => arrival(a) - arrival(b));
  }
  let rereadDeps: InboxScanDeps | null = null;
  let realmsOn: Promise<TelegramRealmConfig[]> | null = null;
  let reread = 0;
  for (const item of stalled) {
    if (atStartup && _rereadable(item)) {
      if (!rereadDeps) {
        rereadDeps = {
          ..._defaultDeps(),
          ...(hooks.editReply ? { editReply: hooks.editReply } : {}),
          ...hooks.deps
        };
      }
      // the organisations whose bot is on, as the poller reads them: one look per sweep
      if (!realmsOn) realmsOn = rereadDeps.findTelegramRealms().catch(() => []);
      const realm = (await realmsOn).find((r) => r.realmId === String(item.realmId));
      if (await _rereadAtStartup(item, realm, rereadDeps)) {
        reread++;
        continue;
      }
    }
    // `status: 'processing'` in the FILTER, not just in the find. The find and this write
    // are separate round-trips, and the worker can finish in between: an unconditional
    // update then stamps «η ανάγνωση διακόπηκε» onto a row that parsed perfectly well, and
    // because the bell tests `parseError` before it renders the normal card, a correctly
    // read bill turns into an error card with no confirm button. Same predicate as
    // `_updateInboxItem`, for the same reason.
    // (REREAD) And the counter as this sweep saw it: a row another sweep has claimed since
    // (a second start-up sweep, or a periodic one whose find came before the claim) is
    // being read again, and is left to that reader. Only a counter that can still be claimed
    // (absent, null, 0) is guarded: any other value is never claimed, and a guard on it
    // (cast by the model) could miss a row nobody reads, which would then say «reading»
    // for ever.
    const res = await Collections.InboxItem.updateOne(
      {
        _id: item._id,
        status: 'processing',
        ...(item.readAttempts == null || item.readAttempts === 0
          ? { readAttempts: item.readAttempts ?? null }
          : {})
      },
      {
        $set: {
          status: 'pending',
          parseError: `Η ανάγνωση διακόπηκε (επανεκκίνηση υπηρεσίας). ${_manualFallback(item.kind)}`,
          // CARD C2: the bell's title knows the case by this code, never by the sentence
          readReason: 'interrupted',
          updatedDate: new Date()
        }
      }
    );
    if (!res.matchedCount) {
      logger.info(
        `telegram-inbox: item ${item._id} finished between the sweep's find and its write — left as it is`
      );
      continue;
    }
    released++;
    logger.warn(
      `telegram-inbox: item ${item._id} was stuck in 'processing' since ${item.updatedDate} — marked pending`
    );
    // TELL THE LANDLORD ON THE MESSAGE THEY ARE LOOKING AT.
    //
    // This is what `ackMessageId`/`ackChatId` are stored FOR, and until now nothing read
    // them back: the worker carried its own copy in memory, so the persisted pair was dead
    // data. The consequence was the same two-surfaces-disagree defect as an unchecked
    // update, just triggered by a restart instead of a dismiss — the row correctly said
    // «η ανάγνωση διακόπηκε», while the Telegram message the landlord was staring at still
    // said «το διαβάζω τώρα…», forever. The in-memory copy cannot help here by definition:
    // the process that held it is the one that died.
    //
    // Best-effort and last: a Telegram failure must not stop the sweep from releasing the
    // remaining rows, and the row is already correct without the edit.
    if (item.ackMessageId && item.ackChatId) {
      const token = hooks.botTokenFor
        ? await hooks.botTokenFor(String(item.realmId))
        : await _botTokenForRealm(String(item.realmId), tokenCache);
      const edit = hooks.editReply ?? _editReply;
      if (token) {
        await edit(
          token,
          item.ackChatId,
          item.ackMessageId,
          `Η ανάγνωση διακόπηκε (επανεκκίνηση υπηρεσίας). Θα το βρείτε στις ειδοποιήσεις. ${_manualFallback(item.kind)}`
        ).catch((err: any) =>
          logger.warn(
            redactTelegramToken(`telegram-inbox: could not update the ack for ${item._id}: ${err?.message || err}`, token)
          )
        );
      }
    }
  }
  if (released) {
    logger.info(`telegram-inbox: released ${released} stalled item(s)`);
  }
  if (reread) {
    logger.info(`telegram-inbox: ${reread} item(s) cut by the restart are read again`);
  }
  // The COUNT RELEASED, not the count considered. The two differ exactly when a row was
  // skipped or won the race, and reporting the larger number would claim work that did
  // not happen.
  return released;
}

/** The pause before the next pass (PASS_PAUSE_MS, ERROR_PAUSES_MS). */
function _pauseAfter(r: InboxScanResult | null): number {
  // null: the pass threw (or found one running); stalled: no progress (H) — errors all
  if (!r || r.errors || r.stalled) {
    loopErrors++;
    const step = ERROR_PAUSES_MS[Math.min(loopErrors, ERROR_PAUSES_MS.length) - 1];
    // a 429's retry_after + 1 s when it is longer, at most 10 minutes
    return r?.retryAfterS ? Math.min(Math.max(step, (r.retryAfterS + 1) * 1000), RETRY_AFTER_CAP_MS) : step;
  }
  loopErrors = 0;
  return r.realms ? PASS_PAUSE_MS : POLL_MS; // no organisation: nothing to poll
}

/** One pass, then the next one after its pause: never two at once, never without a pause. */
async function _loopPass(abort: AbortController): Promise<void> {
  loopTimer = null;
  // The flag is taken (and cleared) when the records' sweep STARTS: a minute that comes
  // during the sweep stays for the next clean pass.
  const takeVoiceRecords = () => {
    const due = voiceRecordsDue;
    voiceRecordsDue = false;
    return due;
  };
  // runInboxPollOnce catches everything; it rejects only if its own error log throws.
  const r = await runInboxPollOnce({}, { signal: abort.signal, takeVoiceRecords }).catch(() => null);
  // Stopped meanwhile (and maybe started again: that loop runs its own passes).
  if (abort.signal.aborted || loopAbort !== abort) return;
  loopTimer = setTimeout(() => void _loopPass(abort), _pauseAfter(r));
  loopTimer.unref();
}

export function startTelegramInboxCron(): void {
  if (pollTimer) return;
  // TELEGRAM_API_URL is decided (and a refused value logged) at the start, not at the first request
  telegramApiBase();
  // At startup: anything left 'processing' by the previous process is stalled by
  // definition, so release it before the first poll rather than after 15 minutes. Hence
  // staleMs 0 — with the age cutoff this released nothing for the first quarter of an hour
  // and the sentence above was simply untrue of the code beneath it.
  sweepStalledProcessing(new Date(), 0).catch((err) =>
    logger.error(`telegram-inbox: startup sweep failed: ${err?.message || err}`)
  );
  pollTimer = setInterval(() => {
    sweepStalledProcessing().catch((err) =>
      logger.error(`telegram-inbox: sweep failed: ${err?.message || err}`)
    );
    // The voice sweep runs inside runInboxPollOnce, after the scan (VOICE0 A5): the
    // dialogues in memory after every pass, the records at the next clean pass after this.
    voiceRecordsDue = true;
  }, POLL_MS);
  pollTimer.unref();
  watchTimer = setInterval(_watchPass, WATCH_EVERY_MS);
  watchTimer.unref();
  loopErrors = 0;
  voiceRecordsDue = true;
  // (EXEC-1b-B1b) what the previous process left of the confirmed commands, at the start
  void _executionPass();
  loopAbort = new AbortController();
  void _loopPass(loopAbort);
  logger.info(
    `telegram-inbox: long-poll loop started (getUpdates held ${LONG_POLL_S}s, shared between organisations; stalled-item sweep every 60s)`
  );
}

/**
 * TEST SEAM. The parse is deliberately fire-and-forget, so a test that asserts the finished
 * row has nothing to await. Rather than have every test sleep — a guess that is either
 * flaky or slow — this resolves when the queue is empty and no job is running.
 *
 * Exported for tests only; nothing in production needs it, because production's whole point
 * is not to wait.
 */
export async function _awaitParseQueue(timeoutMs = 30_000): Promise<void> {
  const started = Date.now();
  while (parseQueue.length || parseRunning) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(
        `parse queue did not drain within ${timeoutMs}ms (queued=${parseQueue.length}, running=${parseRunning})`
      );
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

export function stopTelegramInboxCron(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (watchTimer) {
    clearInterval(watchTimer);
    watchTimer = null;
  }
  if (loopTimer) {
    clearTimeout(loopTimer);
    loopTimer = null;
  }
  // Ends the open long poll now; the pass then polls no other organisation. The guard is
  // not reset here: the pass keeps it until it has ended, so a start right after this
  // cannot open a second getUpdates beside it.
  loopAbort?.abort();
  loopAbort = null;
}

// test-only: reset the poison-retry counters between cases.
export function _clearRetries(): void {
  _updateRetries.clear();
}

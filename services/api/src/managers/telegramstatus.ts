// A namespace import: the poller loads this module, and a test's stand-in of the shared
// library need not declare every export for it to load.
import * as common from '@microrealestate/common';
import { createHash } from 'crypto';
import type { ServiceRequest, ServiceResponse } from '@microrealestate/types';
import { createNotice } from '../jobs/noticeHelpers.js';
import { orgNow } from '../utils/orgclock.js';
import {
  redactTelegramToken,
  telegramBotUrl,
  telegramFetchOptions
} from '../utils/telegramurl.js';

/**
 * (ALIVE) Whether the landlord's bot is alive, and the two refusals of a token when it is saved.
 *
 * The poller records on the organisation's `telegramoffsets` document the outcome of its
 * `getUpdates` (`notePoll`): `lastPollAt` for a success; `pollError`, `pollErrorStatus` and
 * `pollFailingSince` (when THIS run of failures began) for a failure. Settings reads them back
 * through `GET /telegram/status` (`status`), and a run that lasts DOWN_NOTICE_AFTER_MS gives
 * one bell notice. Nothing here ever holds, returns or logs a bot token.
 */

// a state that does not change is written at most this often per organisation
export const POLL_STATUS_EVERY_MS = 60_000;
// «working»: a successful poll within this
export const WORKING_WITHIN_MS = 5 * 60_000;
// the bell's notice, once a run of failures has lasted this
export const DOWN_NOTICE_AFTER_MS = 10 * 60_000;
// the check of a token being saved: a save waits at most this for Telegram
export const TOKEN_CHECK_MS = 5_000;

export const NOTICE_CODE = 'telegram-bot-down' as const;
export const TOKEN_REFUSED = 'Το Telegram δεν αναγνωρίζει αυτό το token bot.';
export const BOT_SHARED =
  'Αυτό το bot Telegram χρησιμοποιείται ήδη από άλλον οργανισμό. Κάθε οργανισμός χρειάζεται δικό του bot. Δημιουργήστε ένα με το @BotFather.';

// 'token': Telegram refused the token (401, 404) · 'http': another answer of Telegram (its
// status kept) · 'network': no answer of Telegram (unreachable, too late, not Telegram's answer)
export type PollError = 'token' | 'http' | 'network';
export type PollOutcome = { ok: true } | { ok: false; kind: PollError; status?: number };

/** Telegram's word that a token is not one: 401 or 404 with its own `{ ok: false }`. */
const _refusesToken = (status: unknown, body: any) =>
  (status === 401 || status === 404) && body?.ok === false;

/** What a failed `getUpdates` says (an axios error, or the poller's own). */
export function pollOutcomeOf(err: any): PollOutcome {
  const status = err?.response?.status;
  if (!Number.isInteger(status)) return { ok: false, kind: 'network' };
  if (_refusesToken(status, err.response.data)) return { ok: false, kind: 'token', status };
  return { ok: false, kind: 'http', status };
}

/** A stored instant, or null for anything else (null, '', 0, a text: written by hand). */
function _dateOf(v: unknown): Date | null {
  // by its tag, not `instanceof`: a Date of another realm (a vm, a worker) is a Date too
  return Object.prototype.toString.call(v) === '[object Date]' && Number.isFinite((v as Date).getTime())
    ? (v as Date)
    : null;
}

/** The format the app prints a date with a time in (Settings › database), in the organisation's clock. */
export const orgDateTime = (at: Date): string => orgNow(at).format('DD/MM/YYYY HH:mm');

// per organisation and bot, the state last written and when (memory: an api start writes at once)
const _written = new Map<string, { key: string; at: number }>();
const _writtenKey = (realmId: string, botId?: string | null) => `${realmId}:${botId || ''}`;
// the runs whose notice exists (created, or already there)
const _noticed = new Set<string>();

/** A state written by someone else (a save that changed the token): the next poll writes at once. */
export function forgetPollState(realmId: string): void {
  for (const key of [..._written.keys()]) if (key.startsWith(`${realmId}:`)) _written.delete(key);
}
export function _clearPollState(): void {
  _written.clear();
  _noticed.clear();
}

/** (A7b) Whether `botId` is the bot the organisation has NOW: the number of its stored token. */
export async function isCurrentBot(realmId: string, botId: string): Promise<boolean> {
  const realm: any = await common.Collections.Realm.findOne(
    { _id: realmId },
    { 'thirdParties.telegram.botToken': 1 }
  ).lean();
  const stored = realm?.thirdParties?.telegram?.botToken;
  if (!stored) return false;
  try {
    return botIdOf(common.Crypto.decrypt(stored)) === botId;
  } catch {
    return false;
  }
}

/**
 * (A7c) The document of ANOTHER bot taken over for `botId`, the organisation's bot now, in ONE
 * write: its number, `lastUpdateId` 0 (the other bot's position would make Telegram drop this
 * bot's messages below it) and a fresh poll status. Nothing ever sets `botId` alone with an
 * id kept; a document with no bot (one from before) is not touched here: it is this bot's.
 */
export async function takeOver(realmId: string, botId: string, now: Date = new Date()): Promise<void> {
  await common.Collections.TelegramOffset.updateOne(
    { realmId, botId: { $exists: true, $ne: botId } },
    { $set: { botId, lastUpdateId: 0, updatedDate: now }, $unset: STATUS_FIELDS }
  );
}

const SKIPPED = Symbol('another bot');
/**
 * (A7b) A write of the offsets document for the bot `botId` polled: applied when the document is
 * that bot's or has no bot yet (one from before: the first write adds it); when it is another
 * bot's, only when `botId` is the organisation's bot now; else nothing (SKIPPED). No `botId`:
 * written as before.
 */
async function _forBot<T>(
  realmId: string,
  botId: string | null | undefined,
  write: (filter: Record<string, unknown>) => Promise<T>
): Promise<T | typeof SKIPPED> {
  if (!botId) return write({ realmId });
  const ofThisBot = { realmId, $or: [{ botId }, { botId: { $exists: false } }] };
  try {
    return await write(ofThisBot);
  } catch (err: any) {
    // the upsert refused by the unique realmId: the document is another bot's
    if (err?.code !== 11000) throw err;
    if (!(await isCurrentBot(realmId, botId))) return SKIPPED;
    await takeOver(realmId, botId);
    return write(ofThisBot);
  }
}

const STATUS_FIELDS = { lastPollAt: 1, pollError: 1, pollErrorStatus: 1, pollFailingSince: 1 };

async function _endDownNotices(realmId: string, now: Date): Promise<void> {
  // as noticeScanner.resolveResolvedConditions ends a notice whose condition is over
  await common.Collections.InboxItem.updateMany(
    { realmId, kind: 'notice', status: 'pending', 'notice.code': NOTICE_CODE },
    {
      $set: { status: 'dismissed', updatedDate: now, autoResolved: true },
      $rename: { dedupeKey: 'resolvedKey' }
    }
  );
}

async function _noticeDown(realmId: string, since: Date, now: Date): Promise<void> {
  const run = `${realmId}:${since.getTime()}`;
  if (_noticed.has(run)) return;
  let failed = false;
  await createNotice(
    {
      realmId,
      code: NOTICE_CODE,
      message: `Το bot Telegram δεν λαμβάνει μηνύματα από ${orgDateTime(since)}. Όσα στέλνετε περιμένουν στο Telegram έως 24 ώρες. Ελέγξτε τις Ρυθμίσεις, ενότητα «Τρίτοι».`,
      link: '/settings/thirdparties',
      // one per run: dismissed, it stays dismissed for this run; a later run is another key
      dedupeKey: `${NOTICE_CODE}:${run}`
    },
    {
      now: () => now,
      insertNotice: async (doc) => {
        try {
          return await common.Collections.InboxItem.create(doc);
        } catch (err: any) {
          if (err?.code !== 11000) failed = true;
          throw err;
        }
      }
    }
  );
  if (!failed) _noticed.add(run);
}

/**
 * The poller's record of one `getUpdates` of an organisation. Never throws, never touches
 * `lastUpdateId`; the poller does not wait for it. A state that does not change is written at
 * most once a POLL_STATUS_EVERY_MS; a failed write is logged and the next one tries again.
 */
export async function notePoll(
  realmId: string,
  outcome: PollOutcome,
  now: Date = new Date(),
  botId?: string | null
): Promise<void> {
  const key = outcome.ok ? 'ok' : `${outcome.kind}:${outcome.status ?? ''}`;
  const last = _written.get(_writtenKey(realmId, botId));
  if (last && last.key === key && now.getTime() - last.at < POLL_STATUS_EVERY_MS) return;
  _written.set(_writtenKey(realmId, botId), { key, at: now.getTime() });
  const bot = botId ? { botId } : {};
  try {
    if (outcome.ok) {
      const written = await _forBot(realmId, botId, async (filter) =>
        await common.Collections.TelegramOffset.findOneAndUpdate(
          filter,
          { $set: { lastPollAt: now, ...bot }, $unset: { pollError: 1, pollErrorStatus: 1, pollFailingSince: 1 } },
          { upsert: true }
        ).lean()
      );
      // back (or not known to have been down since the api started): the run's notice ends
      if (written !== SKIPPED && (!last || last.key !== 'ok')) await _endDownNotices(realmId, now);
      return;
    }
    const failure: Record<string, unknown> = {
      $set: { pollError: outcome.kind, ...(outcome.status !== undefined ? { pollErrorStatus: outcome.status } : {}), ...bot },
      ...(outcome.status === undefined ? { $unset: { pollErrorStatus: 1 } } : {})
    };
    const doc: any = await _forBot(realmId, botId, async (filter) => {
      // the run goes on: its start is kept; else (none, or not an instant) it begins now
      const going = await common.Collections.TelegramOffset.findOneAndUpdate(
        { ...filter, pollFailingSince: { $type: 'date' } },
        failure,
        { new: true }
      ).lean();
      if (going) return going;
      const set = { ...(failure.$set as object), pollFailingSince: now };
      return await common.Collections.TelegramOffset.findOneAndUpdate(
        filter,
        { ...failure, $set: set },
        { upsert: true, new: true }
      ).lean();
    });
    const since = doc === SKIPPED ? null : _dateOf(doc?.pollFailingSince);
    if (since && now.getTime() - since.getTime() >= DOWN_NOTICE_AFTER_MS) await _noticeDown(realmId, since, now);
  } catch (err: any) {
    common.logger.warn(`telegram-status: realm ${realmId}: the bot's state was not recorded: ${err?.message || err}`);
  }
}

/**
 * After a save that changed the token or switched Telegram on: what was recorded is of before.
 * `offset` (A7: a token of ANOTHER bot): the stored update id goes with the old bot too. Every bot
 * numbers its updates in its own sequence, and an offset above an update's id confirms (drops) it
 * at Telegram: kept, the new bot's messages would be dropped for ever. 0, as the scanner's
 * `_setOffset` writes it: the next poll asks from the new bot's beginning.
 */
export async function resetPollStatus(
  realmId: string,
  { offset = false, botId = null }: { offset?: boolean; botId?: string | null } = {},
  now: Date = new Date()
): Promise<void> {
  forgetPollState(realmId);
  try {
    // A7b: the new bot's number stored with its offset (upserted: a pass of the old bot still
    // in flight then finds the document another bot's and writes nothing)
    await common.Collections.TelegramOffset.updateOne(
      { realmId },
      { $unset: STATUS_FIELDS, ...(offset ? { $set: { lastUpdateId: 0, updatedDate: now, ...(botId ? { botId } : {}) } } : {}) },
      offset ? { upsert: true } : {}
    );
    await _endDownNotices(realmId, now);
  } catch (err: any) {
    common.logger.warn(`telegram-status: realm ${realmId}: the bot's state was not reset: ${err?.message || err}`);
  }
}

export type BotState = 'off' | 'working' | 'refused' | 'failing' | 'never' | 'silent';
export type BotStatus = { state: BotState; lastPollAt?: string; since?: string };

/** The answer for Settings, from the organisation as stored and its offsets document (or none). */
export function botStatusOf(realm: any, doc: any, now: Date = new Date()): BotStatus {
  const tg = realm?.thirdParties?.telegram;
  if (tg?.selected !== true || !tg?.botToken) return { state: 'off' };
  const failingSince = _dateOf(doc?.pollFailingSince);
  if (failingSince) {
    return { state: doc.pollError === 'token' ? 'refused' : 'failing', since: orgDateTime(failingSince) };
  }
  const lastPollAt = _dateOf(doc?.lastPollAt);
  if (!lastPollAt) return { state: 'never' };
  if (now.getTime() - lastPollAt.getTime() <= WORKING_WITHIN_MS) {
    return { state: 'working', lastPollAt: lastPollAt.toISOString() };
  }
  return { state: 'silent', since: orgDateTime(lastPollAt) };
}

/** GET /telegram/status: the state of the organisation of the request, for its administrators. */
export async function status(req: ServiceRequest<any, any, any>, res: ServiceResponse) {
  if ((req.user as any)?.role !== 'administrator') {
    throw new common.ServiceError('only an administrator may read the state of the bot', 403);
  }
  const realm: any = req.realm;
  const doc = realm
    ? await common.Collections.TelegramOffset.findOne({ realmId: String(realm._id) }).lean()
    : null;
  res.json(botStatusOf(realm, doc));
}

// ── a token being saved ──────────────────────────────────────────────────────────────────

/**
 * The bot a token belongs to, as it is stored (`telegramoffsets.botId`) and compared (A5, A7):
 * for a token of Telegram's shape (digits, «:», the rest) its number, kept when the token is
 * regenerated; for anything else (no «:», nothing after it, letters before it) a one-way mark,
 * «h» and the first 12 hex characters of its SHA-256: never a character of what was typed,
 * which may be a secret. Null for no token.
 */
export function botIdOf(token: unknown): string | null {
  const t = typeof token === 'string' ? token.trim() : '';
  if (!t) return null;
  const shaped = /^(\d+):\S+$/.exec(t);
  return shaped ? shaped[1] : `h${createHash('sha256').update(t).digest('hex').slice(0, 12)}`;
}

/**
 * Asks Telegram (`getMe`, at the address the poller uses) whether a token is one. 'refused'
 * only on Telegram's own 401 / 404; anything else (no answer within TOKEN_CHECK_MS, another
 * status, a page that is not Telegram's) is 'unknown': the token is saved as it always was.
 * fetch, not axios: the axios interceptor logs every address, and a token of an unusual shape
 * would pass its redaction.
 */
export async function checkBotToken(token: string): Promise<'accepted' | 'refused' | 'unknown'> {
  try {
    const res = await fetch(telegramBotUrl(token, 'getMe'), {
      signal: AbortSignal.timeout(TOKEN_CHECK_MS),
      ...telegramFetchOptions()
    });
    let body: any = null;
    try {
      body = await res.json();
    } catch {
      // not Telegram's answer
    }
    if (_refusesToken(res.status, body)) return 'refused';
    if (res.status === 200 && body?.ok === true) return 'accepted';
    common.logger.warn(`telegram: a bot token was saved unchecked: Telegram answered HTTP ${res.status}`);
  } catch (err: any) {
    // the name and the code only: a message of fetch may quote the address, token included
    common.logger.warn(
      redactTelegramToken(
        `telegram: a bot token was saved unchecked: ${err?.name || 'error'}${err?.cause?.code ? ` (${err.cause.code})` : ''}`,
        token
      )
    );
  }
  return 'unknown';
}

/** Another organisation with Telegram on and a token of the same bot (never which one). */
async function _botTakenElsewhere(realmId: unknown, token: string, decrypt: (v: string) => string): Promise<boolean> {
  const bot = botIdOf(token);
  if (!bot) return false;
  const others: any[] = await common.Collections.Realm.find(
    { _id: { $ne: realmId }, 'thirdParties.telegram.selected': true },
    { 'thirdParties.telegram.botToken': 1 }
  ).lean();
  for (const other of others) {
    const stored = other?.thirdParties?.telegram?.botToken;
    if (!stored) continue;
    let theirs: string;
    try {
      theirs = decrypt(stored);
    } catch {
      continue; // unreadable: that organisation's poller cannot use it either
    }
    if (botIdOf(theirs) === bot) return true;
  }
  return false;
}

/**
 * The two refusals of a save, asked before anything of it is stored: the bot of another
 * organisation (A5, first, when the token is new or changed or Telegram is switched on, and the
 * saved state is on with a token), then a token Telegram says is not one (A4, a new or changed
 * token only). The refusal's Greek and status, or null when the save may go on.
 */
export async function vetTelegramSave({
  realmId,
  token,
  tokenChanged,
  on,
  switchedOn,
  decrypt
}: {
  realmId: unknown;
  token: string;
  tokenChanged: boolean;
  on: boolean;
  switchedOn: boolean;
  decrypt: (v: string) => string;
}): Promise<{ text: string; status: number } | null> {
  if (on && token && (tokenChanged || switchedOn) && (await _botTakenElsewhere(realmId, token, decrypt))) {
    return { text: BOT_SHARED, status: 409 };
  }
  if (tokenChanged && token && (await checkBotToken(token)) === 'refused') {
    // 409 as the shared bot: the screens show a marked 403 / 409 of this save (ThirdPartiesForm)
    return { text: TOKEN_REFUSED, status: 409 };
  }
  return null;
}

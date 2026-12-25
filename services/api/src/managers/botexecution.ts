/**
 * THE EXECUTION ENGINE of a confirmed bot command (EXEC-1b-A): the life of ONE command
 * confirmed in EXECUTE mode, from the act that confirmed it to its told outcome.
 *
 *   CLAIM  one compare-and-set on the command's record: pending → `executing`, with the
 *          act's id and a fresh ATTEMPT token (only the holder of the token may go on);
 *   RECORD the ledger's `recordBotRentPayment` with the record's sealed quote (one append
 *          per dialogue whatever repeats: its write carries the receipt);
 *   CLOSE  before anything that is not a payment is settled (a refusal, ten failed tries),
 *          the ledger's `closeBotDialogue`: the dialogue's fate is decided on the TENANT,
 *          whichever is written first, its receipt or its closed entry; a worker still
 *          inside RECORD then cannot pay any more;
 *   SETTLE a compare-and-set by the attempt: → `validated`, the outcome frozen;
 *   TELL   through the function handed to it, and a notice when the outcome is unknown or
 *          could not be told (AT LEAST once: again after a failure, or when two passes
 *          overlap; the notifier is the one to be idempotent by dialogue and kind).
 * RESUME finishes, from the records alone, what a crash or a failure left: nothing is kept
 * in memory between calls, every wait is computed from the record and from `now`.
 *
 * `unknown` means: the tenant's document could not be written, so a payment may or may not
 * exist. It does not stay: RESUME closes the dialogue as soon as the tenant can be written,
 * and the outcome becomes `recorded` (the payment was there first) or `refused` (closed).
 * No ledger call is made for a record that was not `executing` under the worker's attempt at
 * its last read; a worker held between that read and the ledger call can still complete its
 * call, and then the tenant's closed entry, or its version, decides what that call writes.
 *
 * UNDO (EXEC-2): a recorded command's payment taken back, for 24 hours: `previewUndo` (the
 * question's figures) and `undo` (the ledger's `undoBotRentPayment`, then the record follows:
 * `undone`, to be told by TELL).
 *
 * It reads and writes only the command's record, and calls RECORD, CLOSE and UNDO. It holds no
 * sentence for a person and sends nothing itself.
 */
import { randomBytes, randomUUID } from 'crypto';
import { Collections } from '@microrealestate/common';
import { closeBotDialogue, previewBotUndo, recordBotRentPayment, undoBotRentPayment } from './rentmanager.js';

type AnyRecord = Record<string, any>;

const KIND = 'voiceCommand';
// A job is gone on with (by RESUME or by the act that claimed it) this long after its
// claim, and after a try that failed, after these waits in turn (the last one repeats)
const CLAIM_WAIT_MS = 15_000;
const TRY_WAITS_MS = [5_000, 15_000, 30_000, 60_000];
// failed tries before nothing more is RECORDed
const MAX_TRIES = 10;
// an `unknown` outcome is resolved by a close tried every minute for a day after its
// settle, then every hour, without end
const UNKNOWN_FAST_MS = 24 * 60 * 60 * 1000;
const UNKNOWN_EVERY_MS = 60_000;
const UNKNOWN_SLOW_MS = 60 * 60_000;
// TELL: the waits after a failed try (the last one repeats), and the tries before giving up
const TELL_WAITS_MS = [10_000, 30_000, 60_000];
const MAX_TELL_TRIES = 10;

const P = 'voiceCommand.execution';

export type ClaimAnswer =
  | { state: 'claimed'; attempt: string }
  | { state: 'busy' }
  | { state: 'done'; execution: AnyRecord }
  | { state: 'gone' };

export type RunAnswer =
  | { state: 'settled'; execution: AnyRecord }
  | { state: 'retry' }
  | { state: 'lost' };

type Outcome = { state: string; code?: string; text?: string; figures?: AnyRecord };

const _wait = (steps: number[], n: number) => steps[Math.min(n, steps.length) - 1];
const _ms = (d: unknown) => new Date(d as Date).getTime();

/** ONE rule for going on with a job, whoever asks: its wait since its last step has passed. */
function _due(ex: AnyRecord, now: Date): boolean {
  const tries = Number(ex.tries) || 0;
  const wait = tries === 0 ? CLAIM_WAIT_MS : _wait(TRY_WAITS_MS, tries);
  return now.getTime() - _ms(ex.triedAt ?? ex.claimedAt) >= wait;
}

/** The record of the dialogue, by the organisation (every write below is scoped the same way). */
const _of = (rec: AnyRecord) => ({
  realmId: rec.realmId,
  kind: KIND,
  'voiceCommand.dialogueId': rec.voiceCommand.dialogueId
});

async function _record(realmId: string, dialogueId: string): Promise<AnyRecord | null> {
  return (await Collections.InboxItem.findOne({
    realmId,
    kind: KIND,
    'voiceCommand.dialogueId': dialogueId
  }).lean()) as AnyRecord | null;
}

/** The record as it is now, if it is still `executing` under `attempt`. */
async function _mine(realmId: string, dialogueId: string, attempt: string): Promise<AnyRecord | null> {
  return (await Collections.InboxItem.findOne({
    realmId,
    kind: KIND,
    'voiceCommand.dialogueId': dialogueId,
    status: 'executing',
    [`${P}.attempt`]: attempt
  }).lean()) as AnyRecord | null;
}

const _figures = (receipt: AnyRecord) => ({
  term: receipt.term,
  amountCents: receipt.amountCents,
  type: receipt.type,
  date: receipt.date,
  at: receipt.at,
  beforeCents: receipt.beforeCents,
  afterCents: receipt.afterCents,
  attribution: (receipt.attribution || []).map((a: AnyRecord) => ({
    category: a.category,
    lineKey: a.lineKey,
    amountCents: a.amountCents
  }))
});

/**
 * E1. The confirming act takes the command. `claimed` with the attempt that may RECORD it;
 * `busy` (another act holds it, or this act's job is not due yet), `done` (this act settled
 * it: its outcome can be told again) and `gone` (not this organisation's pending command in
 * EXECUTE mode with a quote and this nonce) write nothing. A throw: the outcome of the write
 * is not known; the same act again.
 */
export async function claim(
  realmId: string,
  { dialogueId, nonce, actId }: { dialogueId: string; nonce: string; actId: string | number },
  now: Date
): Promise<ClaimAnswer> {
  if (
    typeof dialogueId !== 'string' ||
    !dialogueId ||
    typeof nonce !== 'string' ||
    !nonce ||
    actId === undefined ||
    actId === null ||
    actId === ''
  ) {
    return { state: 'gone' };
  }
  const act = String(actId);
  // what a command must be for an act to take it, the first time and every time after
  const held = {
    'voiceCommand.nonce': nonce,
    'voiceCommand.mode': 'execute',
    'voiceCommand.quote.seal': { $type: 'string' }
  };
  const attempt = randomUUID();
  const taken = await Collections.InboxItem.updateOne(
    {
      realmId,
      kind: KIND,
      'voiceCommand.dialogueId': dialogueId,
      status: 'awaiting_confirmation',
      ...held
    },
    {
      $set: {
        status: 'executing',
        [P]: { actId: act, attempt, claimedAt: now, tries: 0 },
        updatedDate: now
      }
    }
  );
  if (taken.matchedCount) return { state: 'claimed', attempt };

  // a write that raced this read is decided by reading again
  for (let i = 0; i < 3; i++) {
    const rec = await _record(realmId, dialogueId);
    const vc = rec?.voiceCommand;
    const ex = vc?.execution;
    if (rec?.status === 'executing' && ex) {
      if (ex.actId !== act) return { state: 'busy' };
      // the same act, held to the same conditions as its first claim
      if (vc.nonce !== nonce || vc.mode !== 'execute' || typeof vc.quote?.seal !== 'string') {
        return { state: 'gone' };
      }
      // its claim landed and the answer was lost, or Telegram delivered the act again: it
      // goes on as RESUME would, when the job is due, under a new attempt (a worker under
      // the old one is stopped); before that it is a job in progress
      if (!_due(ex, now)) return { state: 'busy' };
      const again = randomUUID();
      const res = await Collections.InboxItem.updateOne(
        {
          ..._of(rec),
          status: 'executing',
          ...held,
          [`${P}.actId`]: act,
          [`${P}.attempt`]: ex.attempt,
          [`${P}.tries`]: ex.tries
        },
        { $set: { [`${P}.attempt`]: again, [`${P}.triedAt`]: now, updatedDate: now } }
      );
      if (res.matchedCount) return { state: 'claimed', attempt: again };
      continue;
    }
    if (rec?.status === 'validated' && ex?.state && ex.actId === act) {
      return { state: 'done', execution: ex };
    }
    return { state: 'gone' };
  }
  return { state: 'busy' };
}

/**
 * E2. RECORD and SETTLE under `attempt`. `settled` with the execution as stored; `retry`
 * (a try failed, or the settle's write did: the record stays `executing` and RESUME goes
 * on); `lost` (the attempt is not this command's any more: this worker writes nothing more).
 */
export async function run(
  realmId: string,
  dialogueId: string,
  attempt: string,
  now: Date
): Promise<RunAnswer> {
  // read just before the ledger call: the record is still this worker's
  const rec = await _mine(realmId, dialogueId, attempt);
  if (!rec) return { state: 'lost' };
  return _work(rec, attempt, now);
}

/** The job from `rec`, read under `attempt` just before. */
async function _work(rec: AnyRecord, attempt: string, now: Date): Promise<RunAnswer> {
  const tries = Number(rec.voiceCommand.execution.tries) || 0;
  // ten tries failed: never RECORD again
  if (tries >= MAX_TRIES) return _exhausted(rec, attempt, now);
  let answer: AnyRecord;
  try {
    answer = await recordBotRentPayment(String(rec.realmId), {
      dialogueId: rec.voiceCommand.dialogueId,
      quote: rec.voiceCommand.quote
    });
  } catch {
    // the outcome is not known: one try counted
    const counted = await _countTry(rec, attempt, tries, now);
    return counted === 'tenth' ? _exhausted(rec, attempt, now) : { state: counted };
  }
  if (answer.state !== 'refused') {
    return _settle(rec, attempt, { state: answer.state, figures: _figures(answer.receipt) }, now);
  }
  // a refusal (`changed` too is an END, not a new question): the dialogue is closed on the
  // tenant first, so that no worker still inside RECORD can pay it any more
  if (!(await _mine(String(rec.realmId), rec.voiceCommand.dialogueId, attempt))) {
    return { state: 'lost' };
  }
  let closed: AnyRecord;
  try {
    closed = await closeBotDialogue(String(rec.realmId), {
      dialogueId: rec.voiceCommand.dialogueId,
      quote: rec.voiceCommand.quote
    });
  } catch {
    // RECORD again is safe: one try counted; the tenth: the tenant could not be written
    const counted = await _countTry(rec, attempt, tries, now);
    return counted === 'tenth' ? _settle(rec, attempt, { state: 'unknown' }, now) : { state: counted };
  }
  if (closed.state === 'paid') {
    return _settle(rec, attempt, { state: 'already', figures: _figures(closed.receipt) }, now);
  }
  return _settle(rec, attempt, { state: 'refused', code: answer.code, text: answer.text }, now);
}

/** One failed try, counted by this attempt only. */
async function _countTry(
  rec: AnyRecord,
  attempt: string,
  tries: number,
  now: Date
): Promise<'retry' | 'lost' | 'tenth'> {
  let res;
  try {
    res = await Collections.InboxItem.updateOne(
      { ..._of(rec), status: 'executing', [`${P}.attempt`]: attempt },
      { $inc: { [`${P}.tries`]: 1 }, $set: { [`${P}.triedAt`]: now, updatedDate: now } }
    );
  } catch {
    return 'retry';
  }
  if (!res.matchedCount) return 'lost';
  return tries + 1 >= MAX_TRIES ? 'tenth' : 'retry';
}

/**
 * Ten tries failed: nothing more is RECORDed. The dialogue is closed on the tenant: paid
 * meanwhile → `already`; closed → `refused` `failed` (nothing was recorded, nothing can be
 * any more); the close throws → `unknown` (the tenant could not be written: RESUME resolves
 * it by the close as soon as it can be).
 */
async function _exhausted(rec: AnyRecord, attempt: string, now: Date): Promise<RunAnswer> {
  if (!(await _mine(String(rec.realmId), rec.voiceCommand.dialogueId, attempt))) {
    return { state: 'lost' };
  }
  let closed: AnyRecord;
  try {
    closed = await closeBotDialogue(String(rec.realmId), {
      dialogueId: rec.voiceCommand.dialogueId,
      quote: rec.voiceCommand.quote
    });
  } catch {
    return _settle(rec, attempt, { state: 'unknown' }, now);
  }
  if (closed.state === 'paid') {
    return _settle(rec, attempt, { state: 'already', figures: _figures(closed.receipt) }, now);
  }
  return _settle(rec, attempt, { state: 'refused', code: 'failed' }, now);
}

async function _settle(rec: AnyRecord, attempt: string, outcome: Outcome, now: Date): Promise<RunAnswer> {
  const set: AnyRecord = {
    status: 'validated',
    // he confirmed (the samples list and its counts read it)
    'voiceCommand.outcome': 'validated',
    [`${P}.state`]: outcome.state,
    [`${P}.settledAt`]: now,
    [`${P}.told`]: 'no',
    [`${P}.tellTries`]: 0,
    updatedDate: now
  };
  if (outcome.code !== undefined) set[`${P}.code`] = outcome.code;
  if (outcome.text !== undefined) set[`${P}.text`] = outcome.text;
  if (outcome.figures) set[`${P}.figures`] = outcome.figures;
  let res;
  try {
    res = await Collections.InboxItem.updateOne(
      { ..._of(rec), status: 'executing', [`${P}.attempt`]: attempt },
      { $set: set }
    );
  } catch {
    return { state: 'retry' };
  }
  if (!res.matchedCount) return { state: 'lost' };
  // the execution as stored (a read that fails: as written)
  let stored: AnyRecord | null = null;
  try {
    stored = await _record(String(rec.realmId), rec.voiceCommand.dialogueId);
  } catch {
    stored = null;
  }
  const execution = stored?.voiceCommand?.execution ?? {
    ...rec.voiceCommand.execution,
    attempt,
    state: outcome.state,
    ...(outcome.code !== undefined ? { code: outcome.code } : {}),
    ...(outcome.text !== undefined ? { text: outcome.text } : {}),
    ...(outcome.figures ? { figures: outcome.figures } : {}),
    settledAt: now,
    told: 'no',
    tellTries: 0
  };
  return { state: 'settled', execution };
}

/**
 * E3. From the records alone. (a) An `executing` record whose job is due (the rule the act
 * itself follows) is taken over by a compare-and-set that replaces its attempt (a slow
 * worker under the old one then stops), and the job goes on from the record as the takeover
 * wrote it. (b) Every record settled `unknown` is resolved by closing its dialogue (a minute
 * after its settle and every minute for a day, then every hour, without end): `paid` →
 * `recorded` with the receipt's figures; closed → `refused` `failed`; refused (no such
 * tenant, the quote no longer verifies) → `refused` with that code; each told again. A close
 * that throws leaves it `unknown` until the next time. RECORD is never called for it again.
 */
export async function resume(
  now: Date
): Promise<{ taken: number; settled: number; retry: number; lost: number; found: number }> {
  const out = { taken: 0, settled: 0, retry: 0, lost: 0, found: 0 };
  const executing = (await Collections.InboxItem.find({
    kind: KIND,
    status: 'executing'
  }).lean()) as AnyRecord[];
  for (const rec of executing) {
    const ex = rec.voiceCommand?.execution;
    if (!ex?.attempt || !_due(ex, now)) continue;
    const attempt = randomUUID();
    let res;
    try {
      res = await Collections.InboxItem.updateOne(
        // the job as it was judged due: a try counted meanwhile makes it another job
        { ..._of(rec), status: 'executing', [`${P}.attempt`]: ex.attempt, [`${P}.tries`]: ex.tries },
        { $set: { [`${P}.attempt`]: attempt, [`${P}.triedAt`]: now, updatedDate: now } }
      );
    } catch {
      continue;
    }
    if (!res.matchedCount) continue;
    out.taken++;
    let taken: AnyRecord | null;
    try {
      taken = await _mine(String(rec.realmId), rec.voiceCommand.dialogueId, attempt);
    } catch {
      out.retry++;
      continue;
    }
    const answer: RunAnswer = taken ? await _work(taken, attempt, now) : { state: 'lost' };
    out[answer.state]++;
  }

  // (b) every `unknown` is resolved by CLOSING the dialogue on the tenant (no end in time):
  // whichever is written first there, its receipt or the closed entry, is the outcome
  const unknown = (await Collections.InboxItem.find({
    kind: KIND,
    status: 'validated',
    [`${P}.state`]: 'unknown'
  }).lean()) as AnyRecord[];
  for (const rec of unknown) {
    const ex = rec.voiceCommand.execution;
    const settled = _ms(ex.settledAt);
    const wait = now.getTime() - settled < UNKNOWN_FAST_MS ? UNKNOWN_EVERY_MS : UNKNOWN_SLOW_MS;
    if (now.getTime() - _ms(ex.lookedAt ?? ex.settledAt) < wait) continue;
    const scope = { ..._of(rec), status: 'validated', [`${P}.state`]: 'unknown' };
    let closed: AnyRecord;
    try {
      closed = await closeBotDialogue(String(rec.realmId), {
        dialogueId: rec.voiceCommand.dialogueId,
        quote: rec.voiceCommand.quote
      });
    } catch {
      // still `unknown`: the next time
      try {
        await Collections.InboxItem.updateOne(scope, { $set: { [`${P}.lookedAt`]: now } });
      } catch {
        // the wait is counted from the last look that was written
      }
      continue;
    }
    const outcome: AnyRecord =
      closed.state === 'paid'
        ? { [`${P}.state`]: 'recorded', [`${P}.figures`]: _figures(closed.receipt) }
        : closed.state === 'closed'
          ? { [`${P}.state`]: 'refused', [`${P}.code`]: 'failed' }
          : { [`${P}.state`]: 'refused', [`${P}.code`]: closed.code, [`${P}.text`]: closed.text };
    try {
      const res = await Collections.InboxItem.updateOne(scope, {
        $set: {
          ...outcome,
          [`${P}.lookedAt`]: now,
          [`${P}.told`]: 'no',
          [`${P}.tellTries`]: 0,
          updatedDate: now
        },
        $unset: { [`${P}.tellTriedAt`]: '' }
      });
      if (res.matchedCount) out.found++;
    } catch {
      // resolved on the next pass (the close answers the same)
    }
  }
  return out;
}

/**
 * E4. Every settled record not told yet: `send(record)`; true → told; false or a throw → one
 * tell try counted, the next after its wait; after ten → `undeliverable`. `notify(record,
 * kind)`: `unknown` for an outcome settled unknown, `undeliverable` when the telling gave
 * up; AT LEAST once per record and kind (a throw: asked again on the next pass; two passes
 * that overlap may both ask). Only a write that matched is counted.
 */
export async function tell(
  now: Date,
  {
    send,
    notify
  }: {
    send: (record: AnyRecord) => Promise<boolean> | boolean;
    notify: (record: AnyRecord, kind: 'unknown' | 'undeliverable') => Promise<unknown> | unknown;
  }
): Promise<{ told: number; failed: number; undeliverable: number; noticed: number }> {
  const out = { told: 0, failed: 0, undeliverable: 0, noticed: 0 };
  const due = (await Collections.InboxItem.find({
    kind: KIND,
    status: 'validated',
    [`${P}.told`]: 'no'
  }).lean()) as AnyRecord[];
  for (const rec of due) {
    const ex = rec.voiceCommand.execution;
    const tries = Number(ex.tellTries) || 0;
    if (tries > 0 && now.getTime() - _ms(ex.tellTriedAt) < _wait(TELL_WAITS_MS, tries)) continue;
    let sent = false;
    try {
      sent = (await send(rec)) === true;
    } catch {
      sent = false;
    }
    // what was told is what is marked: an outcome rewritten meanwhile (unknown → recorded)
    // is still to be told
    const filter = {
      ..._of(rec),
      status: 'validated',
      [`${P}.told`]: 'no',
      [`${P}.state`]: ex.state,
      [`${P}.tellTries`]: ex.tellTries
    };
    try {
      if (sent) {
        const res = await Collections.InboxItem.updateOne(filter, {
          $set: { [`${P}.told`]: 'yes', [`${P}.toldAt`]: now, updatedDate: now }
        });
        if (res.matchedCount) out.told++;
      } else {
        const gaveUp = tries + 1 >= MAX_TELL_TRIES;
        const res = await Collections.InboxItem.updateOne(filter, {
          $set: {
            [`${P}.tellTries`]: tries + 1,
            [`${P}.tellTriedAt`]: now,
            ...(gaveUp ? { [`${P}.told`]: 'undeliverable' } : {}),
            updatedDate: now
          }
        });
        if (res.matchedCount) out[gaveUp ? 'undeliverable' : 'failed']++;
      }
    } catch {
      // the mark is written on a later pass (a second copy of the message is accepted)
    }
  }

  const owed = (await Collections.InboxItem.find({
    kind: KIND,
    status: 'validated',
    $or: [
      { [`${P}.state`]: 'unknown', [`${P}.noticed`]: { $ne: 'unknown' } },
      { [`${P}.told`]: 'undeliverable', [`${P}.noticed`]: { $ne: 'undeliverable' } }
    ]
  }).lean()) as AnyRecord[];
  for (const rec of owed) {
    const ex = rec.voiceCommand.execution;
    const kinds: ('unknown' | 'undeliverable')[] = [];
    if (ex.state === 'unknown') kinds.push('unknown');
    if (ex.told === 'undeliverable') kinds.push('undeliverable');
    for (const kind of kinds) {
      if ((ex.noticed || []).includes(kind)) continue;
      try {
        await notify(rec, kind);
        const res = await Collections.InboxItem.updateOne(
          { ..._of(rec), status: 'validated', [`${P}.noticed`]: { $ne: kind } },
          { $addToSet: { [`${P}.noticed`]: kind }, $set: { updatedDate: now } }
        );
        if (res.matchedCount) out.noticed++;
      } catch {
        // asked again on the next pass
      }
    }
  }
  return out;
}

// ── UNDO (EXEC-2) ───────────────────────────────────────────────────────────────────

// a recorded payment is taken back from the chat this long after its receipt
const UNDO_MS = 24 * 60 * 60 * 1000;
// the states of a command whose payment stands
const RECORDED = ['recorded', 'already'];
const Q = `${P}.undoQuestion`;

export type UndoCode = 'expired' | 'changed' | 'already' | 'none';
export type UndoLook =
  | { state: 'gone' }
  | { state: 'refused'; code: 'none' }
  | ({ state: 'ask'; afterCents: number; undoNonce: string } & UndoOf)
  | ({ state: 'open'; questionMessageId?: number } & UndoOf)
  | ({ state: 'refused'; code: UndoCode } & UndoOf);
type UndoOf = {
  dialogueId: string;
  nonce: string;
  senderId?: number;
  chatId?: string;
  label: string;
  figures: AnyRecord;
  // the message that told the payment (its «Αναίρεση» button), when it is known
  outcomeMessageId?: number;
};
export type UndoAnswer =
  | { state: 'gone' }
  | { state: 'asked' | 'open' | 'kept' | 'closed' }
  | { state: 'undone'; again: boolean; dialogueId: string; outcomeMessageId?: number }
  | { state: 'already' | 'failed'; dialogueId: string; outcomeMessageId?: number }
  | { state: 'refused'; code: 'expired' | 'changed'; dialogueId: string; outcomeMessageId?: number };

const _executedBy = async (realmId: string, by: AnyRecord): Promise<AnyRecord | null> =>
  (await Collections.InboxItem.findOne({
    realmId,
    kind: KIND,
    'voiceCommand.mode': 'execute',
    status: 'validated',
    ...by
  }).lean()) as AnyRecord | null;

const _outcomeOf = (ex: AnyRecord) =>
  typeof ex?.outcomeMessageId === 'number' ? { outcomeMessageId: ex.outcomeMessageId } : {};

// a question whose answer is not given yet («open»), or whose «Ναι» is being carried out («yes»)
const _pending = (q: AnyRecord | undefined) => q?.state === 'open' || q?.state === 'yes';

/**
 * U1. The question before an undo, read only: the command whose buttons carry `nonce`, or (the
 * typed word) the sender's most recent bot payment of the last 24 hours in that chat. `ask` with
 * the balance its month would be left with and the nonce the question's buttons are to carry
 * (it is the question only once `undo` `q` has stored it); `open`: a question of that command is
 * waiting for its answer (no second one); `refused` (`already`: taken back before; `expired`,
 * `changed`: the ledger's; `none`: no such payment of the sender); `gone`: no executed command
 * of that nonce whose payment was recorded.
 */
export async function previewUndo(
  realmId: string,
  by: { nonce: string } | { senderId: number; chatId: string },
  now: Date
): Promise<UndoLook> {
  let rec: AnyRecord | null;
  if ('nonce' in by) {
    if (typeof by.nonce !== 'string' || !by.nonce) return { state: 'gone' };
    rec = await _executedBy(realmId, { 'voiceCommand.nonce': by.nonce });
    if (!rec) return { state: 'gone' };
  } else {
    if (typeof by.senderId !== 'number' || typeof by.chatId !== 'string') return { state: 'refused', code: 'none' };
    [rec] = (await Collections.InboxItem.find({
      realmId,
      kind: KIND,
      'voiceCommand.mode': 'execute',
      status: 'validated',
      [`${P}.state`]: { $in: RECORDED },
      'voiceCommand.senderId': by.senderId,
      'voiceCommand.chatId': by.chatId,
      [`${P}.figures.at`]: { $gt: new Date(now.getTime() - UNDO_MS) }
    })
      .sort({ [`${P}.figures.at`]: -1 })
      .limit(1)
      .lean()) as AnyRecord[];
    if (!rec) return { state: 'refused', code: 'none' };
  }
  const vc = rec.voiceCommand;
  const ex = vc.execution || {};
  const of: UndoOf = {
    dialogueId: vc.dialogueId,
    nonce: vc.nonce,
    ...(typeof vc.senderId === 'number' ? { senderId: vc.senderId } : {}),
    ...(typeof vc.chatId === 'string' ? { chatId: vc.chatId } : {}),
    label: vc.quote?.label ?? '',
    figures: ex.figures ?? {},
    ..._outcomeOf(ex)
  };
  if (ex.state === 'undone') return { ...of, state: 'refused', code: 'already' };
  if (!RECORDED.includes(ex.state)) return 'nonce' in by ? { state: 'gone' } : { state: 'refused', code: 'none' };
  if (_pending(ex.undoQuestion)) {
    const id = ex.undoQuestion.messageId;
    return { ...of, state: 'open', ...(typeof id === 'number' ? { questionMessageId: id } : {}) };
  }
  const look = await previewBotUndo(realmId, { dialogueId: vc.dialogueId });
  if (look.state === 'refused') return { ...of, state: 'refused', code: look.code === 'none' ? 'changed' : look.code };
  // `already` on the ledger while the record still says recorded: an undo whose record did not
  // follow; the question's yes makes it follow
  return { ...of, state: 'ask', afterCents: look.afterCents, undoNonce: randomBytes(9).toString('base64url') };
}

/**
 * U2. An act on the question, ONE decision stored on the command's record
 * (`execution.undoQuestion` {nonce, state, messageId, …}):
 *  `q` (the question was delivered as `messageId` with the buttons of `undoNonce`, for the
 *      command of `nonce`): stored as `open`, unless a question of that command is pending
 *      (→ `open`: this one is no question; its buttons are to go) → `asked`;
 *  `n` («Όχι»): `open` → `no`, for good → `kept`; else → `closed` (nothing);
 *  `y` («Ναι, αναίρεση», `actId` the press): `open` → `yes` (a «Όχι» after it is `closed`), then
 *      the ledger's undo, then the record follows by a compare-and-set from its recorded state:
 *      `undone` with when, by which act, the question and the balance, `told: no` (TELL tells
 *      it). `undone` (this act's: `again` when it was this act's before), `already` (another
 *      act's), `failed` (the ledger's write threw: its outcome is not known; the question stays
 *      `yes`, its «Ναι» may be pressed again), `refused` (the ledger's), `closed` (the question
 *      was answered «Όχι», or refused before), `gone`. A refusal ends the question.
 * A throw: a write of the record failed (the same act again goes on from what was stored; the
 * ledger answers `already` once its write landed).
 */
export async function undo(
  realmId: string,
  act: { key: 'q' | 'y' | 'n'; undoNonce: string; nonce?: string; actId?: string | number; messageId?: number },
  now: Date
): Promise<UndoAnswer> {
  const { key, undoNonce, nonce, actId, messageId } = act || ({} as AnyRecord);
  if (typeof undoNonce !== 'string' || !undoNonce) return { state: 'gone' };
  if (key === 'q') {
    if (typeof nonce !== 'string' || !nonce || typeof messageId !== 'number') return { state: 'gone' };
    const res = await Collections.InboxItem.updateOne(
      {
        realmId,
        kind: KIND,
        'voiceCommand.mode': 'execute',
        'voiceCommand.nonce': nonce,
        status: 'validated',
        [`${P}.state`]: { $in: RECORDED },
        [`${Q}.state`]: { $nin: ['open', 'yes'] }
      },
      { $set: { [Q]: { nonce: undoNonce, state: 'open', messageId, openedAt: now }, updatedDate: now } }
    );
    return { state: res.matchedCount ? 'asked' : 'open' };
  }
  const rec = await _executedBy(realmId, { [`${Q}.nonce`]: undoNonce });
  if (!rec) return { state: 'gone' };
  const question = rec.voiceCommand.execution.undoQuestion;
  const ofQuestion = { ..._of(rec), status: 'validated', [`${Q}.nonce`]: undoNonce };
  if (key === 'n') {
    const res = await Collections.InboxItem.updateOne(
      { ...ofQuestion, [`${Q}.state`]: 'open' },
      { $set: { [`${Q}.state`]: 'no', [`${Q}.closedAt`]: now, updatedDate: now } }
    );
    return { state: res.matchedCount ? 'kept' : 'closed' };
  }
  if (key !== 'y' || actId === undefined || actId === null || actId === '') return { state: 'gone' };
  const act_ = String(actId);
  if (question.state === 'open') {
    const res = await Collections.InboxItem.updateOne(
      { ...ofQuestion, [`${Q}.state`]: 'open' },
      { $set: { [`${Q}.state`]: 'yes', [`${Q}.closedAt`]: now, [`${Q}.actId`]: act_, updatedDate: now } }
    );
    // an answer that came first decides
    if (!res.matchedCount) return undo(realmId, act, now);
  } else if (question.state !== 'yes') {
    return { state: 'closed' };
  }
  const settled = (ex: AnyRecord): UndoAnswer => ({
    ...(ex.undoActId === act_
      ? { state: 'undone', again: true }
      : { state: 'already' }),
    dialogueId: rec.voiceCommand.dialogueId,
    ..._outcomeOf(ex)
  }) as UndoAnswer;
  const ex = rec.voiceCommand.execution || {};
  const base = { dialogueId: rec.voiceCommand.dialogueId, ..._outcomeOf(ex) };
  if (ex.state === 'undone') return settled(ex);
  if (!RECORDED.includes(ex.state)) return { state: 'gone' };
  let answer: Awaited<ReturnType<typeof undoBotRentPayment>>;
  try {
    answer = await undoBotRentPayment(realmId, { dialogueId: rec.voiceCommand.dialogueId });
  } catch {
    return { ...base, state: 'failed' };
  }
  if (answer.state === 'refused') {
    // the question is answered: a refusal ends it (a new «Αναίρεση» may ask again)
    await Collections.InboxItem.updateOne(
      { ...ofQuestion, [`${Q}.state`]: 'yes' },
      { $set: { [`${Q}.state`]: 'refused', updatedDate: now } }
    );
    return { ...base, state: 'refused', code: answer.code === 'none' ? 'changed' : answer.code };
  }
  const res = await Collections.InboxItem.updateOne(
    { ..._of(rec), status: 'validated', [`${P}.state`]: ex.state },
    {
      $set: {
        [`${P}.state`]: 'undone',
        [`${P}.undoneAt`]: now,
        [`${P}.undoActId`]: act_,
        ...(typeof messageId === 'number' ? { [`${P}.undoMessageId`]: messageId } : {}),
        [`${P}.undoAfterCents`]: answer.afterCents,
        [`${P}.told`]: 'no',
        [`${P}.tellTries`]: 0,
        updatedDate: now
      },
      $unset: { [`${P}.tellTriedAt`]: '' }
    }
  );
  if (res.matchedCount) return { ...base, state: 'undone', again: false };
  // another act settled it meanwhile
  const again = await _record(realmId, rec.voiceCommand.dialogueId);
  const ax = again?.voiceCommand?.execution;
  return ax?.state === 'undone' ? settled(ax) : { ...base, state: 'failed' };
}

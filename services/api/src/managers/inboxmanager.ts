/**
 * Inbox routes — Slice 4 (§6.3 of the bill-OCR plan).
 *
 * InboxItems are bills that arrived out-of-band (Telegram bot photos/documents,
 * written by jobs/telegramInboxScanner.ts). The landlord sees them in the
 * notification bell and either confirms (→ becomes a Bill through the SAME
 * confirmBills pipeline as the import dialog — validation, duplicate-409,
 * charge bridge all included) or dismisses.
 *
 * Confirm/dismiss set `status` instead of deleting (deviation from plan §6.3's
 * "delete", resolved in favor of the plan's own schema which enumerates
 * confirmed/dismissed): deleting would break the telegramMessageId dedup
 * (a re-polled message would re-ingest after its item vanished) and loses the
 * audit trail Slice 6 (receipt matching) wants. GET /inbox returns pending
 * only, so bell behavior is identical.
 */
import { Collections, Crypto, ServiceError } from '@microrealestate/common';
import type { ServiceRequest, ServiceResponse } from '@microrealestate/types';
import axios from 'axios';
import * as billStorage from './billstorage.js';
import { buildE9Preview } from './buildingmanager.js';
import { classifyAgainstExisting } from './pdfimportmanager.js';
import { confirmBills, takeChargeBack } from './billmanager.js';
import {
  amountToType,
  copyAmong,
  storedOfferOf,
  typedAmountsOf,
  typedFiguresOf
} from './billparser/amounttotype.js';
import { paymentCodeCentsOf } from './billparser/codeamount.js';
import { billIdentityKey, findDuplicateBillByIdentity } from './billidentity.js';
import { refusal } from '../utils/refusal.js';
import {
  telegramAxiosOptions,
  telegramBotUrl,
  telegramFileUrl
} from '../utils/telegramurl.js';
import { validateObjectId } from '../validators.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Req = ServiceRequest<any, any, any>;
type Res = ServiceResponse;

const sameId = (a: unknown, b: unknown) =>
  String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();

/**
 * KNOWN: a suggestion the bot took from the RECORDED bills (`recordedBillKeys`) is derived,
 * and so is asked again whenever the bell lists or records the item — the WHOLE resolution
 * (every tier, then the recorded bills) with the item's numbers and provider. True (stale)
 * unless it still answers that same building and expense, by the expense's own number or
 * through the recorded bills: the earlier bill undone, deleted or refiled with nothing else
 * naming the expense, its expense ended or gone, a second expense now holding the number,
 * the number now on another expense, a shared meter or a flat, an ambiguity, the item's
 * provider unknown, a failed read. Nothing is rewritten: the item is then listed and
 * confirmed as an unmatched one. An unmarked suggestion (an expense's own number, a shared
 * meter, a flat) is not asked.
 */
export async function staleKnownMatch(
  realmId: any,
  item: any,
  ctx: { numbers?: Promise<unknown[]>; buildings?: Promise<any[]> } = {}
): Promise<boolean> {
  const m = item?.suggestedMatch;
  const keys = m?.recordedBillKeys;
  if (!Array.isArray(keys) || !keys.length) return false;
  try {
    // (imported here: the stand-ins of billmanager in the suites of the other bell paths name
    // only what those paths use, and they never meet a marked item)
    const { resolveBillTarget } = await import('./billmanager.js');
    const now = await resolveBillTarget(realmId, keys, item?.parsed?.provider, ctx);
    // the same expense by either road: its own number (typed onto it since: the proper
    // cure) or the recorded bills
    return !(
      now.expenseHit &&
      sameId(now.expenseHit.building._id, m.buildingId) &&
      sameId(now.expenseHit.expense._id, m.expenseId)
    );
  } catch {
    return true;
  }
}

// What the scanner stores on a bill item that speaks of the SUGGESTED expense (its dates,
// charging through it), not of the bill itself: dropped when the item is listed unmatched.
// Every other code is the reader's, about the document (telegramInboxScanner
// `_parserWarningMessage`).
const OF_THE_SUGGESTED_EXPENSE = new Set([
  'bill-term-before-expense-start',
  'bill-term-after-expense-end',
  'bill-term-not-the-one-off-month',
  'expense-has-no-start-term'
]);

/** The item as the bell lists one that arrived unmatched: no target, nothing said of one. */
function listedUnmatched(item: any): any {
  return {
    ...item,
    suggestedMatch: null,
    warnings: (Array.isArray(item.warnings) ? item.warnings : []).filter(
      (w: any) => !OF_THE_SUGGESTED_EXPENSE.has(String(w?.code || ''))
    )
  };
}

/** GET /inbox — pending items for the realm, newest first. */
export async function list(req: Req, res: Res): Promise<void> {
  const realmId = req.realm?._id;
  if (!realmId) {
    throw new ServiceError('Unauthorized', 401);
  }
  // 'processing' rows are INCLUDED. They are written at receipt, before the OCR finishes,
  // precisely so the bell can show that a file arrived and is being read — filtering them
  // out here would restore the old behaviour where the notification appeared only after a
  // parse that can take a minute, and pressing the bell mid-parse showed nothing new.
  const items = await Collections.InboxItem.find({
    realmId,
    status: { $in: ['processing', 'pending'] }
  })
    .sort({ createdDate: -1 })
    .lean();

  // BILL-IDENTITY (bill-OCR audit 2026-07): the Telegram lane needs the same
  // already-imported-under-a-different-term warning the upload dialog gets,
  // otherwise confirming from the bell silently inserts a second Bill for one
  // physical λογαριασμός and charges the tenants twice.
  //
  // Computed HERE at read time, not seeded onto the doc at ingest: an item can
  // be ingested BEFORE the other month's bill exists (so an ingest-time seed
  // would be permanently absent for exactly the sequence that causes the bug),
  // and a seeded warning also goes stale when the other bill is later replaced
  // or deleted. Read-time keeps it true whenever it is shown, and matches how
  // the upload lane computes it per parse.
  //
  // Only for items that already have a suggestedMatch — without a resolved
  // building+expense there is no scope to probe within.
  // one read of the recorded bills' numbers and of the buildings for every marked item
  const known = {};
  const withWarnings = await Promise.all(
    (items as any[]).map(async (item) => {
      // leaseImport/e9Import rows carry the FULL parser output in
      // importDoc.parsed — dozens of units for a real Ε9 — and the bell only
      // renders importDoc.summary. The dialog fetches the payload through
      // GET /inbox/:id/import-payload when opened; shipping it here would
      // resend it on every 60s refetch to a surface that never reads it.
      if (item?.importDoc) {
        item = {
          ...item,
          importDoc: { ...item.importDoc, parsed: undefined }
        };
      }
      // CARD-Q part 1: the amount its payment code carries, beside the picture (derived, never stored)
      const cents = item?.irisCodeBase64 ? paymentCodeCentsOf(item.parsed) : null;
      if (cents !== null) item = { ...item, paymentCodeCents: cents };
      if (await staleKnownMatch(realmId, item, known)) return listedUnmatched(item);
      const p = item?.parsed || {};
      const m = item?.suggestedMatch;
      if (!m?.buildingId || !m?.expenseId || !p.proposedTerm) return item;
      const duplicate = await findDuplicateBillByIdentity(
        realmId,
        String(m.buildingId),
        String(m.expenseId),
        p,
        Number(p.proposedTerm)
      );
      // TWOBILLS: the bills already in the month this item lands on — every amount, for
      // the card's line and its choice — and whether this document is one of them (a copy).
      const stored: any[] = await Collections.Bill.find({
        realmId,
        buildingId: String(m.buildingId),
        expenseId: String(m.expenseId),
        term: Number(p.proposedTerm)
      }).lean();
      const key = billIdentityKey(p);
      // the stored bill this document is a copy of (BILLCOPY R2: never «the first» match)
      // R1, R2: the copy check of every door (billparser/amounttotype.ts `copyAmong`): a reading
      // to type (no amount) by everything but the total; an accepted one also of a bill typed then
      const toType = !key && item.readReason === 'partial' && amountToType(p);
      const same: any = copyAmong(p, toType, stored, key || undefined);
      const month = stored.length
        ? {
            existingAmounts: stored.map((b) => b.totalAmount),
            // a stored bill by the key it was written with, else by its fields
            ...(same
              ? {
                  copy: true,
                  // V3: the stored bill was not charged (it says it put 0): the card can
                  // still charge it. (A bill from before the change says nothing here;
                  // the confirm decides it by the legacy rule.)
                  // (R2: never for a card to type: its typed figure charges no copy)
                  // (R11: nor over a bill stored with a TYPED amount, whatever the totals: decided
                  // by the stored bill alone)
                  ...(same.chargedAmount === 0 && !toType && same.amountTyped !== true
                    ? { copyUncharged: true }
                    : {}),
                  // (R11: such a copy is a plain copy: its card offers no charge at all)
                  ...(same.amountTyped === true ? { copyOfTyped: true } : {}),
                  // CARD-Q part 2: ...unless it was not charged: its card shows the STORED bill's own
                  // figures and charges them (any copy, read or to type); R2: offered with the
                  // stored bill's id, the proof its confirm sends back (`storedOfferOf`)
                  ...(storedOfferOf(same)
                    ? { copyUncharged: true, storedFigures: storedOfferOf(same) }
                    : {})
                }
              : {})
          }
        : {};
      return duplicate ? { ...item, ...month, duplicate } : { ...item, ...month };
    })
  );
  res.json(withWarnings);
}

/**
 * The view a voiceCommand sample row exposes to the settings card. A pure
 * mapper (exported for unit tests): the card renders WHO/WHAT/WHEN and the
 * outcome — deliberately NOT the transcript bodies (whatever the landlord said
 * to the bot stays out of the browser payload) and NOT the decodes (raw
 * calibration scores are analysis data, not UI data).
 */
export function _voiceSampleView(rows: any[]): any[] {
  return (rows || []).map((r) => {
    const vc = r?.voiceCommand || {};
    return {
      _id: r._id,
      createdDate: r.createdDate,
      intent: vc.intent || null,
      personName: vc.personName || null,
      amount: typeof vc.amount === 'number' ? vc.amount : null,
      month: typeof vc.month === 'number' ? vc.month : null,
      corrections: typeof vc.corrections === 'number' ? vc.corrections : 0,
      outcome: vc.outcome || null,
      // 🎤 vs ⌨️ on the card: the modality of the FIRST message of the dialogue.
      firstSource: vc.transcript?.[0]?.source || null,
      // (EXEC-1b-B1b) what the confirming act did (recorded, already, refused, unknown); absent for
      // a rehearsal: nothing else of the execution or the quote leaves the server
      ...(vc.execution?.state ? { executionState: vc.execution.state } : {})
    };
  });
}

/**
 * GET /inbox/voicesamples — the shadow-mode validation samples, read-only,
 * newest first, capped to the latest 20 for the settings card. `stats` covers
 * ALL samples (countDocuments — which CASTS realmId like find(); an aggregate
 * $match would compare the ObjectId against the schema's String and silently
 * return zeros), so the summary line never lies when history exceeds the cap.
 */
export async function listVoiceSamples(req: Req, res: Res): Promise<void> {
  const realmId = req.realm?._id;
  if (!realmId) {
    throw new ServiceError('Unauthorized', 401);
  }
  // a pending command (awaiting_confirmation) is not a sample until its outcome is written, nor
  // is a command between its claim and its settled outcome (executing: botexecution.ts); every
  // other row is, a row without a status included
  const base = {
    realmId,
    kind: 'voiceCommand',
    status: { $nin: ['awaiting_confirmation', 'executing'] }
  } as const;
  const [rows, total, validated, rejected, abandoned, validatedLe1] =
    await Promise.all([
      Collections.InboxItem.find(base)
        .sort({ createdDate: -1 })
        .limit(20)
        .select('createdDate voiceCommand')
        .lean(),
      Collections.InboxItem.countDocuments(base),
      Collections.InboxItem.countDocuments({
        ...base,
        'voiceCommand.outcome': 'validated'
      }),
      Collections.InboxItem.countDocuments({
        ...base,
        'voiceCommand.outcome': 'rejected'
      }),
      Collections.InboxItem.countDocuments({
        ...base,
        'voiceCommand.outcome': 'abandoned'
      }),
      Collections.InboxItem.countDocuments({
        ...base,
        'voiceCommand.outcome': 'validated',
        'voiceCommand.corrections': { $lte: 1 }
      })
    ]);
  res.json({
    items: _voiceSampleView(rows as any[]),
    stats: { total, validated, rejected, abandoned, validatedLe1 }
  });
}

/**
 * POST /inbox/:id/confirm
 * Body: {buildingId, expenseId, chargeThisMonth?, replaceExisting?, onOccupied?,
 *        [amended parsed fields: totalAmount, term, periodStart, periodEnd,
 *         issueDate, dueDate, expenseName]}.
 * Reuses the confirmBills pipeline verbatim by dispatching a one-bill batch
 * with a captured response — every validation, the duplicate-409 and the
 * charge bridge behave exactly as in the import dialog.
 */
export async function confirm(req: Req, res: Res): Promise<void> {
  const realmId = req.realm?._id;
  if (!realmId) {
    throw new ServiceError('Unauthorized', 401);
  }
  const { id } = req.params;
  validateObjectId(id, 'inbox item id');

  // A voiceCommand row (a sample or a pending command) is never confirmed here (V16): it is
  // decided in the Telegram chat, and it carries no bill.
  const item: any = await Collections.InboxItem.findOne({
    _id: id,
    realmId,
    status: 'pending',
    kind: { $ne: 'voiceCommand' }
  }).lean();
  if (!item) {
    // Distinguish «still being read» from «gone». The lookup above requires
    // status:'pending', so a processing row lands here — and «δεν βρέθηκε» would be a lie
    // about a row the landlord can see on their own screen.
    const processing = await Collections.InboxItem.exists({
      _id: id,
      realmId,
      status: 'processing',
      kind: { $ne: 'voiceCommand' }
    });
    if (processing) {
      // Kind-neutral: this fires for a μισθωτήριο and an Ε9 too, and calling
      // either «ο λογαριασμός» names the wrong document.
      throw refusal(
        'Το αρχείο διαβάζεται ακόμα — δοκιμάστε σε λίγο.',
        409
      );
    }
    throw refusal(
      'Η ειδοποίηση δεν υπάρχει πια. Φορτώστε ξανά τη σελίδα.',
      404
    );
  }
  // kind:'notice' items carry no parsed bill — running them through the
  // confirmBills pipeline would insert a garbage Bill. Dismiss is the only
  // write a notice accepts.
  if (item.kind === 'notice') {
    throw refusal(
      'Μια ειδοποίηση δεν μπορεί να καταχωρηθεί ως λογαριασμός',
      422
    );
  }
  // kind:'leaseImport'/'e9Import' — confirm CONSUMES the notification, nothing
  // more. The actual import already ran through the dialog's own endpoints
  // (tenants/import via ImportTenantDialog, buildings/import-pdf?confirmed via
  // ImportE9Dialog) with all their guards; the page calls this afterwards so
  // the bell clears. Running these through confirmBills would insert a garbage
  // Bill from an empty `parsed` — the same shape the notice guard blocks.
  if (item.kind === 'leaseImport' || item.kind === 'e9Import') {
    await Collections.InboxItem.updateOne(
      { _id: id, realmId, status: 'pending' },
      { $set: { status: 'confirmed', updatedDate: new Date() } }
    );
    res.json({ ok: true });
    return;
  }
  // BOTCARD: a bill the bot read only in part is SHOWN, never recorded from the bell — its
  // stored reading lacks a part the bill needs, and completing it here opened money holes
  // (review of BOTCARD). The landlord records it from the building, in «Εισαγωγή
  // λογαριασμών»; its card says so. The reader's own reason is the refusal.
  // AMOUNT-G-2: a photographed bill read whole but for its amount (billparser/amounttotype.ts) is
  // recorded here with the amounts the landlord TYPED on its card, validated here and never taken
  // from the screen as they are: `typedAmount`, and for ΕΥΔΑΠ `typedPriorBalance` («Προηγούμενες
  // οφειλές», 0 when none: the tenants are charged the amount less it). Any other partly read
  // bill is still refused, and typed figures are refused for a bill whose amount was read.
  const toType = item.readReason === 'partial' && amountToType(item.parsed);
  if (item.readReason === 'partial' && !toType) {
    throw refusal(item.parseError || 'Αποτυχία ανάλυσης λογαριασμού', 422);
  }
  const sentTyped =
    req.body?.typedAmount !== undefined || req.body?.typedPriorBalance !== undefined;
  if (!toType && sentTyped) {
    throw refusal(
      'Το ποσό του λογαριασμού διαβάστηκε από το αρχείο και δεν συμπληρώνεται εδώ.',
      422
    );
  }

  const {
    buildingId,
    expenseId,
    chargeThisMonth,
    replaceExisting,
    // TWOBILLS: 'add' | 'replace' when the month already holds a bill (confirmBills)
    onOccupied,
    expenseName,
    // Optional amendments — the bell card lets the landlord correct OCR slips
    // before confirming, same as the import dialog's editable fields.
    totalAmount,
    term,
    periodStart,
    periodEnd,
    issueDate,
    dueDate
  } = req.body || {};
  validateObjectId(buildingId, 'buildingId');
  validateObjectId(expenseId, 'expenseId');
  // KNOWN: the stale suggestion sent back is no destination. Refused only when the target
  // sent IS the suggestion the recorded bills no longer give, and the landlord did not pick
  // it on the selects (`chosen`, the boolean): another target can only have been picked (a
  // page loaded before `chosen` existed sends none), and is taken as for any unmatched item.
  const m = item.suggestedMatch;
  if (
    req.body?.chosen !== true &&
    sameId(buildingId, m?.buildingId) &&
    sameId(expenseId, m?.expenseId) &&
    (await staleKnownMatch(realmId, item))
  ) {
    throw refusal('Δεν επιλέχθηκε δαπάνη για αυτόν τον λογαριασμό.', 422);
  }

  // The item is closed on the bill of the month it is a copy of, nothing written or charged a
  // second time (TWOBILLS A2; how the copy of an accepted item ends, below).
  const closeAsCopy = async (existing: any) => {
    const confirmedAs = await recordConfirm(realmId, id, {
      billId: String(existing._id),
      as: 'copy',
      identityKey: existing.identityKey,
      totalAmount: existing.totalAmount
    });
    res.json({ ...existing, copy: true, confirmedAs });
  };
  // R2, R3 (review of AMOUNT-G-2): a card to type that is a COPY of a bill of the month it lands on
  // (billparser/amounttotype.ts `copyAmong`) is closed on it WHATEVER was typed, as the copy of an
  // accepted item is: its card under the bell, as on `nas`, sends no figure.
  const copyTerm = Number(term !== undefined ? term : item.parsed?.proposedTerm);
  // CARD-Q R2: the offer the card of a copy showed (the list's `storedFigures`: the stored bill's id and
  // figures), sent back as the proof of it: confirmBills charges THAT bill with its own figures only
  // while it still is as shown (billparser/amounttotype.ts `offerStands`), else refuses it
  // (`outdated`, no sentence: the card is asked again). Without it, every copy as on `nas`.
  const shownOffer = req.body?.storedFigures;
  const proved = shownOffer !== undefined && shownOffer !== null;
  const outdated = (message: string) => {
    (res as any).status(409).json({ status: 409, message, outdated: true });
  };
  if (toType && !proved && Number.isInteger(copyTerm)) {
    const stored: any[] = await Collections.Bill.find({
      realmId,
      buildingId,
      expenseId,
      term: copyTerm
    }).lean();
    const same: any = copyAmong(item.parsed, true, stored);
    if (same) {
      await closeAsCopy(same);
      return;
    }
  }
  // (R2: on a card to type that carries the proof, the figures it showed stand for the typed ones,
  // nothing typed taken; confirmBills holds them to the stored bill to the cent)
  const typed = toType
    ? proved
      ? typedFiguresOf(item.parsed?.provider, shownOffer?.totalAmount, shownOffer?.chargeableAmount)
      : typedAmountsOf(item.parsed?.provider, req.body?.typedAmount, req.body?.typedPriorBalance)
    : null;
  if (toType && !typed) {
    if (proved) return outdated('the stored bill this card showed is no longer as it showed it');
    throw refusal('Καταχωρίστε έγκυρο ποσό για αυτόν τον λογαριασμό.', 422);
  }

  const p = item.parsed || {};
  const billPayload = {
    buildingId,
    expenseId,
    provider: p.provider || 'other',
    billingId: p.billingId,
    totalAmount: typed ? typed.totalAmount : totalAmount !== undefined ? totalAmount : p.totalAmount,
    // What tenants may be charged (ΜΕΡΙΚΟ ΣΥΝΟΛΟ). Forwarded so confirming from the
    // bell splits this period's charges rather than ΠΛΗΡΩΤΕΟ, which on a bill carrying
    // a prior balance distributed the landlord's arrears across the tenants.
    //
    // Dropped when the operator AMENDS the amount: their figure is then their answer to
    // both questions, and keeping a parse-derived second figure alongside it would
    // silently disagree with what they typed.
    ...(typed
      ? { chargeableAmount: typed.chargeableAmount }
      : {
          chargeableAmount:
      totalAmount !== undefined ? undefined : p.chargeableAmount
        }),
    periodStart: periodStart !== undefined ? periodStart : p.periodStart,
    periodEnd: periodEnd !== undefined ? periodEnd : p.periodEnd,
    issueDate: issueDate !== undefined ? issueDate : p.issueDate,
    dueDate: dueDate !== undefined ? dueDate : p.dueDate,
    term: term !== undefined ? term : p.proposedTerm,
    rfCode: p.rfCode,
    paymentCode: p.paymentCode,
    irisCodeBase64: item.irisCodeBase64,
    // Slice 5: carry the source archived at ingest onto the Bill (no re-upload).
    sourcePdfUrl: item.sourcePdfUrl,
    // Slice 6: carry the parsed OCR text so the confirmed Bill can be matched
    // by an incoming απόδειξη (confirmBills builds matchKeys / stores ocrText).
    // Without this, Telegram-imported bills had an empty match bag.
    ocrText: p.ocrText,
    replaceExisting: !!replaceExisting,
    onOccupied,
    // TWOBILLS T2: the identity of the document as the bot READ it (the item's stored
    // reading), never one sent with the request
    // (AMOUNT-G-2: a reading with no amount has no key; confirmBills keys it by its fields, the
    // typed amount among them, and its copy check looks for it without its total: F-a)
    identityKey: billIdentityKey(p) || undefined,
    ...(typed ? { amountTyped: true } : {}),
    // CARD-Q R2: the proof, as the card sent it (confirmBills decides on it)
    ...(proved ? { storedFigures: shownOffer } : {}),
    chargeThisMonth: !!chargeThisMonth,
    expenseName
  };

  // Internal dispatch: same req (auth/realm context preserved), captured res.
  const captured: { body?: any } = {};
  const fakeRes = {
    json: (x: any) => {
      captured.body = x;
    }
  } as unknown as Res;
  const innerReq = Object.create(req);
  innerReq.body = { bills: [billPayload] };
  await confirmBills(innerReq, fakeRes);

  const row = Array.isArray(captured.body) ? captured.body[0] : undefined;
  if (!row || row.saveFailed) {
    // A COPY (TWOBILLS A2): this document is already a bill of that month —
    // confirmBills names it (`copyOf`, found by its own lookup in this organisation,
    // building, expense and month). The item is closed and the stored bill returned,
    // nothing written or charged a second time. It is also how a confirm stranded
    // between the Bill save and the status flip below is recovered: its retry replays
    // the same document. Any other 409 (another bill in an occupied month, no choice
    // made) leaves the item pending, with its choice.
    // CARD-Q R2: the card's proof no longer holds: nothing written, the item stays pending, the
    // card is asked again
    if (row?.status === 409 && row.outdated === true) return outdated(row.error);
    if (row?.status === 409 && row.copyOf) {
      const existing: any = await Collections.Bill.findOne({
        _id: row.copyOf,
        realmId,
        buildingId,
        expenseId
      }).lean();
      if (existing) {
        await closeAsCopy(existing);
        return;
      }
    }
    // An OCCUPIED month (T6): the answer carries the amounts of the bills that stand
    // there, so the card — that may not have known it — can offer the choice.
    if (row?.status === 409 && Array.isArray(row.existingAmounts) && row.el === true) {
      (res as any).status(409).json({
        status: 409,
        message: row.error,
        el: true,
        existingAmounts: row.existingAmounts
      });
      return;
    }
    // Surface the per-bill failure as a proper HTTP error — the item stays
    // pending so the landlord can amend and retry (or dismiss).
    // The row's text is Greek only when the row says so; a technical sentence of the
    // database layer (that may quote Greek data) goes on as it was, unmarked.
    const status = row?.status || 500;
    if (row?.error && row.el !== true) {
      throw new ServiceError(row.error, status);
    }
    throw refusal(row?.error || 'Η αποθήκευση του λογαριασμού απέτυχε', status);
  }

  // BILLUNDO D: what an undo takes back (a stored bill it charged, a bill it overwrote, or the
  // bill it wrote), and the bill as it was written
  const confirmedAs = await recordConfirm(realmId, id, {
    billId: String(row._id),
    as: row.existed === true ? 'charged' : row.replaced === true ? 'replaced' : 'created',
    identityKey: row.identityKey,
    totalAmount: row.totalAmount
  });

  // Same response shape as confirmBills' rows — the client reads chargeError
  // the same way the import dialog does.
  res.json({ ...row, confirmedAs });
}

/**
 * The item confirmed, and what its confirm did (BILLUNDO D), written ONCE: of two confirms of
 * one card at the same moment the first one's record stays (the second finds the bill it
 * wrote, a copy). Answers the record as it stands, so the card asks what the undo will do.
 */
async function recordConfirm(
  realmId: unknown,
  id: string,
  confirmed: { billId: string; as: string; identityKey?: string; totalAmount?: number }
): Promise<string | undefined> {
  await Collections.InboxItem.updateOne(
    { _id: id, realmId, confirmed: { $exists: false } },
    { $set: { status: 'confirmed', confirmed, updatedDate: new Date() } }
  );
  const item: any = await Collections.InboxItem.findOne({ _id: id, realmId }).lean();
  return item?.confirmed?.as;
}

/**
 * POST /inbox/:id/undo-confirm — BILLUNDO D: a «Καταχώρηση» in the bell undone. The bill it
 * wrote is deleted with its charge taken back (billmanager `takeChargeBack`, refused for a
 * bill that holds a payment); a stored bill it charged keeps its place, charging nothing;
 * a copy-close only reopens. The item is `pending` again with its parsed data, so its card
 * comes back. A replace cannot be undone (the replaced bill's data is gone). Answered for an
 * item already pending again: what the first call did.
 */
export async function undoConfirm(req: Req, res: Res): Promise<void> {
  const realmId = req.realm?._id;
  if (!realmId) {
    throw new ServiceError('Unauthorized', 401);
  }
  const { id } = req.params;
  validateObjectId(id, 'inbox item id');

  const gone = () =>
    refusal('Η ειδοποίηση δεν υπάρχει πια. Φορτώστε ξανά τη σελίδα.', 404);
  const item: any = await Collections.InboxItem.findOne({
    _id: id,
    realmId,
    kind: { $ne: 'voiceCommand' }
  }).lean();
  if (!item) throw gone();
  if (item.status === 'pending') {
    res.json({ ok: true, already: true, item });
    return;
  }
  const how = item.confirmed?.as;
  const billId = item.confirmed?.billId;
  if (item.status !== 'confirmed' || !how || !billId) throw gone();
  if (how === 'replaced') {
    throw refusal(
      'Η αντικατάσταση δεν αναιρείται. Διαγράψτε τον λογαριασμό από τη Μηνιαία Καταχώρηση του κτιρίου.',
      422
    );
  }
  // (a bill deleted meanwhile from the building's panel took its charge with it: only the
  // item is left to reopen)
  // R1: the bill as this confirm wrote it — one that is another bill since (a replace keeps
  // the bill's id) is refused, nothing written
  const asConfirmed = {
    identityKey: item.confirmed.identityKey,
    totalAmount: item.confirmed.totalAmount
  };
  const done =
    how === 'created'
      ? await takeChargeBack(String(realmId), String(billId), 'delete', asConfirmed)
      : how === 'charged'
        ? await takeChargeBack(String(realmId), String(billId), 'zero', asConfirmed)
        : null;
  await Collections.InboxItem.updateOne(
    { _id: id, realmId, status: 'confirmed' },
    { $set: { status: 'pending', updatedDate: new Date() }, $unset: { confirmed: '' } }
  );
  const reopened: any = await Collections.InboxItem.findOne({ _id: id, realmId }).lean();
  res.json({
    ok: true,
    item: reopened || { ...item, status: 'pending', confirmed: undefined },
    chargeOutcome: done?.chargeOutcome || [],
    keptOnRents: done?.keptOnRents || [],
    ...(done?.statementError
      ? {
          statementError: done.statementError,
          ...(done.statementErrorEl ? { statementErrorEl: true } : {})
        }
      : {})
  });
}
/** POST /inbox/:id/dismiss — the item disappears from the bell. */
export async function dismiss(req: Req, res: Res): Promise<void> {
  const realmId = req.realm?._id;
  if (!realmId) {
    throw new ServiceError('Unauthorized', 401);
  }
  const { id } = req.params;
  validateObjectId(id, 'inbox item id');

  const updated = await Collections.InboxItem.updateOne(
    // A 'processing' row is dismissible too: it is the one state the landlord may want to
    // cancel out of (a mis-sent file, a parse taking too long). The scanner's finishing
    // update is conditional on status still being 'processing', so this wins the race.
    { _id: id, realmId, status: { $in: ['processing', 'pending'] }, kind: { $ne: 'voiceCommand' } },
    { $set: { status: 'dismissed', updatedDate: new Date() } }
  );
  if (!updated.matchedCount) {
    throw refusal(
      'Η ειδοποίηση δεν υπάρχει πια. Φορτώστε ξανά τη σελίδα.',
      404
    );
  }
  res.json({ ok: true });
}

/**
 * GET /inbox/:id/import-payload — what the import dialog needs to open from a
 * bell item, rebuilt FRESH where freshness matters:
 *   · leaseImport → { kind, parsed, classification } — the stored parse plus a
 *     fresh classifyAgainstExisting verdict (tenants change between ingest and
 *     open; the ingest-time verdict on the card is advisory only).
 *   · e9Import    → { kind, parsed, preview } — the stored parse plus the SAME
 *     existing-building/ΑΤΑΚ-matched preview the upload route builds, via the
 *     shared buildE9Preview.
 * Pending only: a consumed or dismissed item must not reopen a dialog.
 */
export async function getImportPayload(req: Req, res: Res): Promise<void> {
  const realmId = req.realm?._id;
  if (!realmId) {
    throw new ServiceError('Unauthorized', 401);
  }
  const { id } = req.params;
  validateObjectId(id, 'inbox item id');

  const item: any = await Collections.InboxItem.findOne({
    _id: id,
    realmId,
    status: 'pending',
    kind: { $in: ['leaseImport', 'e9Import'] }
  }).lean();
  if (!item?.importDoc?.parsed) {
    throw refusal('Το στοιχείο εισερχομένων δεν βρέθηκε', 404);
  }

  if (item.kind === 'leaseImport') {
    let classification: unknown = { kind: 'new', matchedTenantId: null };
    try {
      classification = await classifyAgainstExisting(
        item.importDoc.parsed,
        String(realmId)
      );
    } catch {
      // Advisory, same contract as the upload route: a classification hiccup
      // must not block opening the dialog.
    }
    res.json({
      kind: item.kind,
      sourceFileName: item.sourceFileName || null,
      parsed: item.importDoc.parsed,
      classification
    });
    return;
  }

  res.json({
    kind: item.kind,
    sourceFileName: item.sourceFileName || null,
    parsed: item.importDoc.parsed,
    preview: await buildE9Preview(item.importDoc.parsed, String(realmId))
  });
}

/**
 * GET /inbox/:id/original — the source PDF bytes, for the dialogs' confirm
 * steps (the lease dialog persists the original to the tenant's documents; the
 * Ε9 dialog re-uploads it to import). Two sources, tried in order:
 *   1. the B2 archive key written at ingest (sourcePdfUrl);
 *   2. re-download from Telegram by telegramFileId — file_id does not expire
 *      (the stall-sweep comment in the scanner documents this), so the original
 *      stays reachable even when B2 is not configured.
 */
export async function getOriginal(req: Req, res: Res): Promise<void> {
  const realmId = req.realm?._id;
  if (!realmId) {
    throw new ServiceError('Unauthorized', 401);
  }
  const { id } = req.params;
  validateObjectId(id, 'inbox item id');

  const item: any = await Collections.InboxItem.findOne({
    _id: id,
    realmId
  }).lean();
  if (!item) {
    throw refusal('Το στοιχείο εισερχομένων δεν βρέθηκε', 404);
  }

  let buffer: Buffer | null = null;
  if (item.sourcePdfUrl) {
    const realm: any = await Collections.Realm.findOne({ _id: realmId }).lean();
    const b2 = realm?.thirdParties?.b2;
    if (billStorage.isEnabled(b2)) {
      buffer = await billStorage.downloadBuffer(b2, item.sourcePdfUrl);
    }
  }
  if (!buffer && item.telegramFileId) {
    buffer = await _downloadTelegramFile(
      String(realmId),
      String(item.telegramFileId)
    );
  }
  if (!buffer) {
    throw refusal('Το αρχικό αρχείο δεν είναι διαθέσιμο', 404);
  }
  // (ALBUM-2) the archived file of a bill of several photos is a PDF; without the archive, Telegram
  // gives again the photo it was read from: a JPEG, said as one
  const photoInstead =
    item.sourceMimeType === 'application/pdf' &&
    buffer.length > 2 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8;

  const name = photoInstead ? `photo-${item.telegramMessageId}.jpg` : item.sourceFileName || 'document.pdf';
  // The STORED type first. Deriving it from the filename served a PDF sent
  // without a «.pdf» name as octet-stream, which the document-upload middleware
  // then refused — so the lease dialog's archive-the-original step failed
  // silently after a successful import. The two import kinds are always PDFs.
  const contentType = photoInstead
    ? 'image/jpeg'
    : item.sourceMimeType ||
    (item.kind === 'leaseImport' || item.kind === 'e9Import'
      ? 'application/pdf'
      : /\.pdf$/i.test(name)
        ? 'application/pdf'
        : 'application/octet-stream');
  res.setHeader('Content-Type', contentType);
  res.setHeader(
    'Content-Disposition',
    `attachment; filename*=UTF-8''${encodeURIComponent(name)}`
  );
  res.send(buffer);
}

/** Telegram getFile → download, with the realm's own bot token. */
async function _downloadTelegramFile(
  realmId: string,
  fileId: string
): Promise<Buffer | null> {
  try {
    const realm: any = await Collections.Realm.findOne({ _id: realmId }).lean();
    const tg = realm?.thirdParties?.telegram;
    if (!tg?.botToken) return null;
    const botToken = Crypto.decrypt(tg.botToken);
    const info = await axios.get(
      telegramBotUrl(botToken, 'getFile'),
      { params: { file_id: fileId }, timeout: 15_000, ...telegramAxiosOptions() }
    );
    const filePath = info.data?.result?.file_path;
    if (!filePath) return null;
    const file = await axios.get(
      telegramFileUrl(botToken, filePath),
      { responseType: 'arraybuffer', timeout: 30_000, ...telegramAxiosOptions() }
    );
    return Buffer.from(file.data);
  } catch (err: any) {
    // A 404 here is the honest outcome — the caller translates it.
    return null;
  }
}

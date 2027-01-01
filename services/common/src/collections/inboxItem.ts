import { CollectionTypes } from '@microrealestate/types';
import mongoose from 'mongoose';
import Realm from './realm.js';

// The bot's lines of a payment's attribution, in cents (api rentmanager.ts `BotQuote`).
const BotAttributionSchema = new mongoose.Schema(
  { category: String, lineKey: String, amountCents: Number },
  { _id: false }
);
// `type` is spelled { type: String }: a bare `type: String` makes mongoose read the whole
// object as the declaration of a string.
const BotQuoteSchema = new mongoose.Schema(
  {
    tenantId: String,
    label: String,
    term: Number,
    amountCents: Number,
    type: { type: String },
    date: String,
    version: Number,
    beforeCents: Number,
    afterCents: Number,
    attribution: [BotAttributionSchema],
    archived: Boolean,
    terminationDate: String,
    monthly: Boolean,
    recentReceipts: [
      new mongoose.Schema({ amountCents: Number, at: String }, { _id: false })
    ],
    seal: String
  },
  { _id: false }
);
// A tenant of a tie the bot asked about (api voicesession.ts `PersonEntry`).
const VoiceCandidateSchema = new mongoose.Schema({ id: String, name: String }, { _id: false });
const BotExecutionSchema = new mongoose.Schema(
  {
    actId: String, // the act that claimed it: the press id or the message number
    attempt: String, // the token of the worker that may RECORD and SETTLE it
    claimedAt: Date,
    tries: Number, // RECORDs that threw
    triedAt: Date, // when the last try began (a takeover) or threw
    state: String, // 'recorded' | 'already' | 'refused' | 'unknown' | 'undone' (EXEC-2: taken back)
    code: String, // a refusal's code, as RECORD gave it
    text: String, // a refusal's text, as RECORD gave it
    // the outcome FROZEN from the receipt
    figures: {
      type: new mongoose.Schema(
        {
          term: Number,
          amountCents: Number,
          type: { type: String },
          date: String,
          at: Date,
          beforeCents: Number,
          afterCents: Number,
          attribution: [BotAttributionSchema]
        },
        { _id: false }
      ),
      default: undefined
    },
    settledAt: Date,
    // (EXEC-2) the message that told the payment (its «Αναίρεση» button); the undo: when, by
    // which press, on which question, the month's balance it left
    outcomeMessageId: Number,
    undoneAt: Date,
    undoActId: String,
    undoMessageId: Number,
    undoAfterCents: Number,
    // the undo's question, ONE decision: the nonce its buttons carry, 'open' | 'yes' | 'no' |
    // 'refused' (the ledger refused its yes), the
    // message that shows it, when it was asked and answered, by which press its «Ναι» came
    undoQuestion: {
      type: new mongoose.Schema(
        { nonce: String, state: String, messageId: Number, openedAt: Date, closedAt: Date, actId: String },
        { _id: false }
      ),
      default: undefined
    },
    lookedAt: Date, // an `unknown` outcome: when RESUME last tried to resolve it by the close
    told: String, // 'no' | 'yes' | 'undeliverable'
    toldAt: Date,
    tellTries: Number,
    tellTriedAt: Date,
    noticed: [String] // the notices given: 'unknown', 'undeliverable'
  },
  { _id: false }
);

// A bill photo/document that arrived out-of-band (Telegram bot) and was parsed
// server-side. It waits in the landlord's notification bell until confirmed
// (becomes a Bill via the same confirm pipeline as the import dialog) or
// dismissed. Parse failures are kept too (parseError set) so the landlord sees
// that a photo arrived but could not be read, instead of silence.
const InboxItemSchema = new mongoose.Schema<CollectionTypes.InboxItem>({
  realmId: { type: String, ref: Realm, required: true },
  // 'system' — a server-generated notice (kind:'notice'), not an ingested file.
  source: {
    type: String,
    enum: ['telegram', 'upload', 'system'],
    required: true
  },
  status: {
    type: String,
    /**
     * 'processing' — the file has ARRIVED and is being read. Written at receipt, before
     * OCR, so the bell has something to show while a 50s-per-page parse runs. Without it
     * the row appeared only after OCR finished, so pressing the notification mid-parse
     * showed the previous state and the landlord had no way to tell «not received» from
     * «still working».
     *
     * A processing item is NOT confirmable — there is nothing parsed to confirm yet — and
     * inboxmanager.confirm refuses it for the same reason it refuses a 'notice'.
     */
    // voiceCommand adds four: 'awaiting_confirmation' (the pending command, from its
    // first «ναι/όχι» on: NOT a sample yet), 'validated' (confirmed — a sample; in EXECUTE mode
    // its `voiceCommand.execution` says what the confirming act did: api botexecution.ts),
    // 'abandoned' (dialogue timed out / restart lost the in-memory session), 'executing' (a
    // command confirmed in EXECUTE mode, claimed by the act that confirmed it and not settled
    // yet: api botexecution.ts; nothing else touches, lists or counts it).
    enum: [
      'processing',
      'pending',
      'confirmed',
      'dismissed',
      'awaiting_confirmation',
      'validated',
      'abandoned',
      'executing'
    ],
    default: 'pending'
  },
  // 'bill' (default, legacy docs have no kind) — a parsed bill waiting for
  // confirm/dismiss. 'notice' — a server-composed alert (lease expiry, bill
  // due, deposit unreturned, …) that can only be opened or dismissed; the
  // confirm pipeline rejects it.
  // 'voiceCommand' — a money-command dialogue held over Telegram (voice OR
  // text): the completed row is a validation SAMPLE. In a rehearsal it is never an
  // executed operation; a rent command confirmed in EXECUTE mode (the organisation's
  // `telegram.recordRentPayments`) is executed by the engine (api botexecution.ts), the only
  // reader that takes these rows into a money pipeline: its sealed quote to the ledger.
  // 'leaseImport' / 'e9Import' — a PDF sent to the Telegram bot that the
  // orchestrator routed to the μισθωτήριο / Ε9 parser instead of the bill
  // lane. The row carries the parse result (importDoc below); the ACTUAL
  // import runs through the same dialogs and endpoints as the in-app upload,
  // opened from the bell — confirm here only consumes the notification.
  kind: {
    type: String,
    enum: ['bill', 'notice', 'voiceCommand', 'leaseImport', 'e9Import'],
    default: 'bill'
  },
  /**
   * kind:'voiceCommand' payload. EVERY sub-path is declared — mongoose strict
   * mode silently DELETES undeclared paths on write (measured 6.13.6: no
   * throw, no warning), which is exactly how parsed.chargeableAmount vanished
   * and the bot lane charged arrears. A field added to the writer without a
   * line here does not exist.
   */
  voiceCommand: {
    type: {
      intent: String, // rentPayment | commonChargesPayment | ownerPayment
      personId: String,
      personName: String,
      personConfidence: Number,
      amount: Number,
      amountSource: String, // 'voice' | 'text'
      month: Number, // 1..12
      year: Number, // the year of that month (said beside it, or from the organisation's month)
      // The whole dialogue, for the validation dataset: what was said/typed,
      // in order. Audio itself stays in Telegram (file_id reference) — no
      // voice bytes anywhere near this public repo's backups.
      transcript: [{ text: String, source: String }],
      telegramFileIds: [String],
      // Every Telegram message the dialogue consumed: a re-delivered one is swallowed.
      telegramMessageIds: [Number],
      // One row per recognizer call — the calibration dataset. The human
      // outcome labels these raw scores; the threshold work (frame-normalized
      // LR, Platt-style calibration) runs over exactly these fields. Without
      // them a sample is a label with no score attached.
      decodes: [
        {
          mode: String, // 'command' | 'amount' | 'yesno' | 'month'
          value: String, // stringified recognized value ('96', 'yes'); null when refused
          p: Number,
          lr: Number,
          nFrames: Number, // post-VAD logit frames scored; null from pre-2026-08-16 containers
          truncMargin: Number, // nats; near 0 => recording probably cut mid-word
          truncAlt: Number, // the longer amount that margin refers to
          accept: Boolean,
          reason: String,
          ms: Number
        }
      ],
      corrections: Number,
      outcome: String, // 'validated' | 'rejected' | 'abandoned'
      // The PENDING command (status 'awaiting_confirmation', BUTTONS): one record per dialogue
      // from its first confirmation on; its outcome is later written into it.
      dialogueId: String, // the dialogue's id: the record's unique key
      asked: String, // what the bot last asked: 'confirm' | 'whatToFix' | 'person' | 'amount' | 'month' | 'method'
      nonce: String, // the random id in the live buttons' callback_data (absent: no live buttons)
      confirmationMessageId: Number, // the message those buttons are on
      senderId: Number, // who gave the command: only his typed or spoken yes counts
      expiresAt: Date, // the dialogue's time limit; the sweep abandons the record after it
      confirmationDelivered: Boolean, // Telegram accepted the last confirmation
      chatId: String, // the chat it is held in: a yes or a press counts only there
      // (EARS-A2) the amount held came from a voice note that may be cut: the bot asks it again
      // where it would confirm (both modes; absent: not marked)
      cutAmount: Boolean,
      // (EARS-B) the month held was heard in a spoken message's words: the bot asks it again where
      // it would confirm (both modes; absent: not marked)
      heardMonth: Boolean,
      // (EARS-B) the month question now open was put by the gate: only its answer keeps the year
      // held (both modes; absent: not the gate's)
      monthGateAsked: Boolean,
      // (EARS-C) the tenant held was named by a word that sounds like a number: the bot asks it
      // again where it would confirm (both modes; absent: not marked)
      numberName: Boolean,
      // (EARS-C) the person question now open was put by the gate: its answer is never marked
      // (both modes; absent: not the gate's)
      nameGateAsked: Boolean,
      // EXECUTE records only: Telegram accepted the buttons of the last message that carried them
      // (the nonce names that confirmation either way)
      buttonsDelivered: Boolean,
      // EXECUTE mode (api botexecution.ts). 'execute': the confirmation was built to record the
      // payment; absent: a rehearsal.
      mode: String,
      // EXECUTE records only (a rehearsal's holds none of these): how the rent was paid ('cash' |
      // 'transfer' | 'cheque'), whether a voice note set or changed a piece, the tenants a name
      // tied between (in the numbered order the bot printed them)
      method: String,
      spoken: Boolean,
      // the organisation's mode function answered true at the dialogue's first message: fixed
      // for the dialogue's life (another answer later ends it); absent: not true
      executeOrg: Boolean,
      candidates: { type: [VoiceCandidateSchema], default: undefined },
      // the QUOTE the landlord confirms (api rentmanager.ts `previewBotRentPayment`), stored
      // whole and never changed: RECORD is given exactly this
      quote: { type: BotQuoteSchema, default: undefined },
      // the life of the confirmed command from its claim to its told outcome
      execution: { type: BotExecutionSchema, default: undefined }
    },
    default: null
  },
  /**
   * kind:'leaseImport' / kind:'e9Import' payload.
   *
   * `parsed` is Mixed — a DELIBERATE deviation from the declare-every-path rule
   * that chargeableAmount taught, and for the same underlying reason: silent
   * loss. It stores parseGreekLease's ParsedLease / parseE9's ParsedE9Result
   * VERBATIM, ~60 nested paths consumed as a unit by the import dialogs.
   * Declaring them individually would create a second copy of each parser's
   * shape that mongoose silently prunes to whenever the parser grows a field —
   * the exact drop-class bug, now with a bigger surface. Mixed cannot drop
   * anything (proven by the round-trip test beside the voiceCommand probe).
   * It is written ONCE at ingest and never mutated, so Mixed's markModified
   * caveat does not apply.
   *
   * `summary` is what the bell card renders WITHOUT digging into `parsed` —
   * declared normally, composed server-side in Greek like notice.message.
   */
  importDoc: {
    type: {
      docKind: String, // 'lease' | 'e9'
      parsed: mongoose.Schema.Types.Mixed,
      summary: {
        title: String,
        subtitle: String,
        // lease only: ingest-time classifyAgainstExisting verdict
        // ('new' | 'update' | 'extension' | 'review') — advisory; the dialog
        // recomputes it fresh at open time.
        classification: String
      }
    },
    default: null
  },
  // kind:'notice' payload. `message` is the server-composed Greek text (same
  // string that goes to Telegram — precedent: the scanner's Telegram literals).
  // `link` is app-relative WITHOUT the org segment ('/tenants/{id}', …, or '').
  notice: {
    type: {
      code: String,
      message: String,
      link: String
    },
    default: null
  },
  // Idempotence for notices: one notice per (realm, condition, window). The
  // scanner re-runs daily; the unique index turns a re-fire into an E11000 the
  // helper swallows. Sparse so bill items (no dedupeKey) are exempt.
  dedupeKey: String,
  parsed: {
    provider: String,
    billingId: String,
    billingIdNormalized: String,
    // What is OWED (ΠΛΗΡΩΤΕΟ, any prior balance included).
    totalAmount: Number,
    /**
     * What may be CHARGED TO TENANTS (ΜΕΡΙΚΟ ΣΥΝΟΛΟ), when the document states it apart
     * from what is owed.
     *
     * WHY THIS LINE IS LOAD-BEARING. It was missing, and mongoose strict mode drops an
     * undeclared sub-path SILENTLY — verified against this repo's mongoose 6.13.6, on both
     * the document path and the updateOne path. So the ΕΥΔΑΠ parser computed 75,87, the
     * scanner wrote it, mongoose deleted it, inboxmanager read undefined, and the bridge
     * fell back to ΠΛΗΡΩΤΕΟ: a 100‰ tenant was billed 27,59 instead of 7,59 — €20 of the
     * landlord's €200 arrears, per tenant, on every bell-confirmed bill.
     *
     * And the bell RENDERED the warning correctly the whole time, because `warnings` IS a
     * declared path — so the screen said «οι ενοικιαστές χρεώνονται μόνο τα 75,87 €» while
     * the confirm charged 275,87. The commit that introduced this said it fixed the split
     * «on both lanes»; the Bill schema had the column and this one did not.
     */
    chargeableAmount: Number,
    periodStart: Date,
    periodEnd: Date,
    issueDate: Date,
    dueDate: Date,
    rfCode: String,
    paymentCode: String,
    proposedTerm: Number,
    ocrText: String,
    // BOTCARD F: which route read it ('pdf-text' | 'pdf-ocr' | 'image-ocr'): the card's label
    textSource: String,
    // BOTCARD A: a partly read ΔΕΗ bill — the parts the card asks for ('billingId',
    // 'totalAmount', 'period'); absent on a bill read in full
    missingFields: { type: [String], default: undefined }
  },
  parseError: String,
  // BOTCARD C: why a refused bill was refused — 'notSupported' | 'notRecognised' |
  // 'partial' | 'partialNotCompletable' — one code that the chat and the bell both say.
  // Absent on a row from before it (the bell then says what it said) and on a full read.
  readReason: String,
  suggestedMatch: {
    type: {
      buildingId: String,
      buildingName: String,
      expenseId: String,
      expenseName: String,
      // Set ONLY when the παροχή matched a building's κοινόχρηστος meter (then
      // expenseId is '' — there is no δαπάνη yet). These two drive the
      // create-expense prefill: a shared bill splits across the building by
      // χιλιοστά, and WHICH vector depends on the utility (gas → heating). An
      // unlisted field is dropped by Mongoose without a word, which is why the
      // prefill previously fell back to an equal split and mis-billed every unit.
      sharedProvider: String,
      sharedLabel: String,
      // Set ONLY when the παροχή is recorded on an APARTMENT (expenseId is ''
      // here too). The prefill then proposes `single_unit` — the whole amount to
      // that flat — instead of splitting it across the building.
      unitPropertyId: String,
      unitLabel: String,
      // KNOWN: the expense came from the RECORDED bills of this supply (no expense carries its
      // number): the numbers asked. The bell asks those bills again when it lists or records
      // the item, and shows it unmatched when they no longer give this expense. No default: an
      // empty array would mark every suggestion.
      recordedBillKeys: { type: [String], default: undefined },
      // 'expense' | 'sharedMeter': several candidates claim this παροχή, so no
      // target is proposed. Recorded because the card's only other message is
      // «δεν βρέθηκε δαπάνη» — the opposite of the truth, and acting on it (create
      // another δαπάνη for the same παροχή) makes the ambiguity permanent.
      ambiguous: String
    },
    default: null
  },
  // BILLUNDO D: the bill this item's «Καταχώρηση» wrote or found, and how — 'created' (a new
  // bill), 'charged' (a stored bill it charged), 'replaced' (a bill it overwrote), 'copy' (closed
  // on a bill already recorded) — and the bill as it was then (its identity key and total: a
  // replace keeps the bill's id). What «Αναίρεση» in the bell takes back; unset on an undo.
  confirmed: {
    type: { billId: String, as: String, identityKey: String, totalAmount: Number },
    default: undefined
  },
  warnings: [
    {
      level: { type: String, enum: ['block', 'warn'] },
      code: String,
      message: String
    }
  ],
  sourceFileName: String,
  /**
   * The mime type Telegram reported for the file. Stored because the content
   * type must NOT be re-derived from the filename: a PDF sent as a document
   * with no «.pdf» in its name (or none at all → 'telegram-file') was served
   * from /inbox/:id/original as octet-stream, which the document-upload
   * middleware then refused — so the lease dialog's persist-the-original step
   * failed silently on a successful import, and the B2 archive stored a PDF
   * labelled image/jpeg.
   */
  sourceMimeType: String,
  /**
   * The Telegram message id of the bot's own ACK. Kept so the ack can be EDITED into the
   * outcome instead of the landlord receiving two messages and having to work out which
   * one is current.
   */
  ackMessageId: Number,
  /** Chat the ack was sent to — an edit needs both ids. */
  ackChatId: String,
  telegramMessageId: Number,
  telegramFileId: String,
  // (ALBUM) an album's row (photos sent together): the album's id, EVERY page gathered into it (its
  // first page's message is `telegramMessageId`; `telegramFileId` is its first page's file, or, once
  // read, the file of the photo its bill was read from when that photo came later: a back sent
  // first), and when its reading began (from then on a later photo of the album is read on its
  // own). Absent on every other row.
  mediaGroupId: String,
  albumPages: {
    type: [new mongoose.Schema({ messageId: Number, fileId: String }, { _id: false })],
    default: undefined
  },
  readStartedAt: Date,
  // (ALBUM) how many photos of the album that carry nothing of a bill (a plain back) were kept as
  // pages of THIS bill, with no card of their own: the chat's message and the bell's card say so
  // (the owner's answer, 02/01/2027). Not a page count of the bill's reading. Absent: none.
  photosWithoutBillDetails: Number,
  // (REREAD) how many times the start-up sweep began reading this bill again after a restart
  // cut its reading: stored before the reading again, and it is done ONCE (api
  // telegramInboxScanner.ts `_rereadAtStartup`). Absent: never.
  readAttempts: Number,
  irisCodeBase64: String,
  // BOTCARD F: 'qr' (IRIS) | 'barcode' (ΕΥΔΑΠ, NOVA) — which box the card draws the picture in
  paymentCodeKind: String,
  // B2 object key of the archived source file (set at ingest — Slice 5).
  sourcePdfUrl: String,
  createdDate: Date,
  updatedDate: Date
});

InboxItemSchema.index({ realmId: 1, status: 1 });
// Dedup guard: the poller must never ingest the same Telegram message twice
// (e.g. offset-persist raced a crash).
//
// partialFilterExpression, NOT `sparse` — the comment here used to claim
// "sparse so 'upload' items are exempt", which is FALSE for a COMPOUND index:
// mongo indexes the doc when AT LEAST ONE key is present, and `realmId` is
// `required`. So every telegramMessageId-less item was indexed as
// {realmId, telegramMessageId: null} and only the FIRST such item per realm
// could exist — the second was rejected with
// `dup key: { realmId: "…", telegramMessageId: null }`.
//
// That was already latent for `source:'upload'` items, and became acute with
// kind:'notice' items (none carry a telegramMessageId): exactly ONE notice per
// realm could ever be inserted, and createNotice swallows E11000 as
// "already exists", so 7 of the 8 notice types would silently never appear.
// Verified against the live mongo 4.4 both ways before this comment was
// written. The partial filter indexes only docs that actually carry the field.
InboxItemSchema.index(
  { realmId: 1, telegramMessageId: 1 },
  {
    unique: true,
    partialFilterExpression: { telegramMessageId: { $type: 'number' } }
  }
);
// (ALBUM) A page of an album Telegram delivers again is looked up among its row's pages, and a later
// page finds the row that gathers its album. Not unique: only album rows carry the fields.
InboxItemSchema.index(
  { realmId: 1, mediaGroupId: 1, 'albumPages.messageId': 1 },
  { partialFilterExpression: { mediaGroupId: { $type: 'string' } } }
);
// Voice replay guard: a message Telegram delivers again is looked up among the messages
// a stored dialogue consumed. Not unique — only voiceCommand rows carry the field.
InboxItemSchema.index(
  { realmId: 1, 'voiceCommand.telegramMessageIds': 1 },
  { partialFilterExpression: { kind: 'voiceCommand' } }
);
// One record per dialogue (BUTTONS C1): a retried first write of a pending command finds it
// stored. Only rows that carry the key (rows written before it have none).
InboxItemSchema.index(
  { realmId: 1, 'voiceCommand.dialogueId': 1 },
  {
    unique: true,
    partialFilterExpression: { 'voiceCommand.dialogueId': { $type: 'string' } }
  }
);
// Notice dedup: a daily scanner window that already produced its notice hits
// E11000 instead of duplicating — dismissed/confirmed notices keep their key,
// so a dismissed window stays dismissed (it does not resurrect the next day).
//
// partialFilterExpression, NOT `sparse` (unlike the telegramMessageId guard
// above, whose leading key is the optional one). A COMPOUND sparse index
// indexes a document when AT LEAST ONE key is present, and `realmId` is
// `required` — so every kind:'bill' item would be indexed as
// {realmId, dedupeKey: null} and the SECOND bill in a realm would be rejected
// with `dup key: { realmId: "…", dedupeKey: null }`, wedging Telegram ingest
// entirely. Verified against the live mongo 4.4 before this comment was
// written. The partial filter indexes only docs that actually carry a
// string dedupeKey.
InboxItemSchema.index(
  { realmId: 1, dedupeKey: 1 },
  { unique: true, partialFilterExpression: { dedupeKey: { $type: 'string' } } }
);
// D11 — expire PENDING items after 30 days. TTL must be partial: a plain TTL
// index would also delete confirmed/dismissed history. This is the codebase's
// first TTL index (no other expireAfterSeconds precedent).
InboxItemSchema.index(
  { createdDate: 1 },
  {
    expireAfterSeconds: 2592000,
    partialFilterExpression: { status: 'pending' }
  }
);

export default mongoose.model<CollectionTypes.InboxItem>(
  'InboxItem',
  InboxItemSchema
);

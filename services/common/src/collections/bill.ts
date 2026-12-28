import { CollectionTypes } from '@microrealestate/types';
import mongoose from 'mongoose';
import Realm from './realm.js';

const BillSchema = new mongoose.Schema<CollectionTypes.Bill>({
  realmId: { type: String, ref: Realm, required: true },
  buildingId: { type: String, required: true },
  expenseId: { type: String, required: true },
  provider: {
    type: String,
    // Must stay in step with `VALID_PROVIDERS` (billmanager), `ALLOWED_PROVIDERS`
    // (buildingmanager) and SharedMeterSchema. `telecom` is the service the
    // landlord picks; `nova` is the brand the parser reads off a document. Both
    // were accepted everywhere EXCEPT here, so confirming a telecom bill threw a
    // mongoose ValidationError after the OCR had already run.
    enum: ['deh', 'eydap', 'epa', 'telecom', 'nova', 'other'],
    required: true
  },
  billingId: { type: String, required: true },
  // WHAT IS OWED to the provider — the ΠΛΗΡΩΤΕΟ figure, any prior balance included.
  // It is the payment-tracking number: `status` compares Σ(receipts) against it
  // (:paid/:partial), the receipt matcher scores against it, and `remaining` and
  // `overpaid` are derived from it.
  totalAmount: { type: Number, required: true },
  /**
   * WHAT MAY BE CHARGED TO TENANTS — this period's own charges (ΜΕΡΙΚΟ ΣΥΝΟΛΟ),
   * excluding any prior balance. Absent on a bill that states one figure only, which
   * is every ΔΕΗ bill and every bill imported before 2026-08-14.
   *
   * WHY A SECOND COLUMN AND NOT AN EDITED totalAmount. One number was answering two
   * questions. ΕΥΔΑΠ prints both, and the parser has separated them since Slice 3 —
   * but nothing persisted the second one, so the tenant-charge bridge split ΠΛΗΡΩΤΕΟ:
   * on a bill of ΜΕΡΙΚΟ ΣΥΝΟΛΟ 75,87 / ΠΛΗΡΩΤΕΟ 275,87 a 100‰ tenant was billed 27,59
   * instead of 7,59, i.e. the landlord's €200 of arrears distributed across the payers.
   * Correcting it by retyping the amount is not a workaround: the same field is the
   * target `status` compares receipts against, so an 75,87 receipt would mark a 275,87
   * debt as paid.
   *
   * Readers must use `chargeableAmount ?? totalAmount`, so a bill without it behaves
   * exactly as before.
   */
  chargeableAmount: Number,
  periodStart: { type: Date, required: true },
  periodEnd: { type: Date, required: true },
  issueDate: Date,
  dueDate: Date,
  term: { type: Number, required: true },
  // O4 (destructive-write audit 2026-07): the total this bill was FIRST created
  // with. Seeded once and never overwritten on a corrective re-import (replace),
  // so a pre-Slice-6 paymentDate-only bill (which records no paid amount) can be
  // re-classified against a STABLE baseline — making the replace idempotent
  // (re-saving the same correction can't flip partial↔paid).
  originalTotalAmount: Number,
  rfCode: String,
  paymentCode: String,
  irisCodeBase64: String,
  irisCodeUrl: String,
  pdfUrl: String,
  status: {
    type: String,
    // 'partial' — some receipts recorded but Σ(receipts) < totalAmount (Slice 6
    // installments). 'paid' — fully covered. 'pending' — nothing recorded.
    enum: ['pending', 'partial', 'paid'],
    default: 'pending'
  },
  // Slice 6 — the raw OCR text captured at bill-confirm (capped). An incoming
  // απόδειξη is matched by rebuilding a soft-TF-IDF token bag from this text
  // (plus the bill's structured strong keys) at match time — see
  // parsePaymentReceipts. This is the single source of truth for matching; a
  // pre-built element bag is deliberately NOT persisted (it would be a lossy
  // partial and could go stale relative to the scorer).
  ocrText: String,
  // Slice 6 — each recorded payment απόδειξη as its own record (installments).
  // The bill is 'paid' only when Σ(receipts.amount) >= totalAmount, else
  // 'partial'. Replaces the single-shot paymentProofUrl overwrite (kept for
  // back-compat / the pre-Slice-6 confirmPayment path).
  receipts: [
    {
      amount: Number,
      date: Date,
      proofUrl: String,
      ocrText: String,
      matchedOn: [String],
      createdDate: Date
    }
  ],
  // TWOBILLS (2026-12): the identity of the DOCUMENT — what it prints and nothing the
  // server fills in (billidentity.ts `billIdentityKey`). Absent on a bill stored before
  // it existed, and on a bill whose key is empty (no total): such a bill is outside the
  // unique index below and is compared by the same parts, read from its fields.
  identityKey: String,
  // What this bill put into the month's figure of its expense when it was confirmed with
  // «Χρέωση ενοικιαστών» (its chargeable amount, else its total), 0 when it was not
  // charged. The month's figure is the SUM of these over the month's bills of the
  // expense, computed from the bills. Absent on a bill stored before it existed: read
  // once by the legacy rule (billmanager `resolveLegacyCharged`) and written then.
  chargedAmount: Number,
  // AMOUNT-G-2: true when its amount was TYPED on its card, the reader having kept none (set only
  // then). Its total is the landlord's, not the document's: the same document comes again as a copy
  // by everything else its identity holds (billparser/amounttotype.ts `copyAmong`). Absent on every
  // other bill and on a bill stored before it existed, which is compared as before.
  amountTyped: Boolean,
  paymentProofUrl: String,
  paymentDate: Date,
  createdDate: Date,
  updatedDate: Date
});

// A month of an expense may hold several bills (TWOBILLS): this was a UNIQUE index, so a
// second bill of the same supply in a month was refused or overwrote the first. Every
// service's start (mongoclient syncIndexes) replaces the old unique index by this one.
BillSchema.index({ realmId: 1, buildingId: 1, expenseId: 1, term: 1 });
// The same DOCUMENT twice in one month is stored once: a double submit of one confirm
// (two requests that both found the month without it) leaves one bill.
BillSchema.index(
  { realmId: 1, buildingId: 1, expenseId: 1, term: 1, identityKey: 1 },
  { unique: true, partialFilterExpression: { identityKey: { $type: 'string' } } }
);
BillSchema.index({ realmId: 1, status: 1 });
BillSchema.index({ realmId: 1, billingId: 1 });
BillSchema.index({ realmId: 1, rfCode: 1 });

export default mongoose.model<CollectionTypes.Bill>('Bill', BillSchema);

import { CollectionTypes } from '@microrealestate/types';
import Lease from './lease.js';
import mongoose from 'mongoose';
import Property from './property.js';
import Realm from './realm.js';

const TenantSchema = new mongoose.Schema<CollectionTypes.Tenant>({
  // Organization
  realmId: { type: String, ref: Realm },

  // individual details
  name: String,
  firstName: String,
  lastName: String,
  taxId: String,
  phone: String,
  email: String,

  // company details
  isCompany: Boolean,
  company: String,
  manager: String,
  legalForm: String,
  siret: String,
  rcs: String,
  capital: Number,

  // address
  street1: String,
  street2: String,
  zipCode: String,
  city: String,
  country: String,

  // contacts
  contacts: [
    {
      contact: String,
      phone: String,
      phone1: String,
      phone2: String,
      email: String,
      // E12: free-form per-contact notes ("ask for John when calling",
      // "secondary speaks French", etc.). The landlord UI's contact
      // form already binds this field; without a schema entry every
      // PATCH silently dropped it on save and the user assumed the
      // backend was lying about persisting their input.
      notes: String
    }
  ],

  // contract
  reference: String,
  contract: String,
  leaseId: { type: String, ref: Lease },
  beginDate: Date,
  endDate: Date,
  terminationDate: Date,
  // Rent term frequency for the contract math. Without this field, payloads
  // setting frequency = 'weeks'/'days'/etc. were silently lost on save and
  // every reload computed terms as months.
  frequency: {
    type: String,
    enum: ['days', 'weeks', 'months', 'years', 'hours'],
    default: 'months'
  },
  properties: [
    {
      _id: false,
      propertyId: { type: String, ref: Property },
      property: Property.schema,
      rent: Number,
      expenses: [
        {
          _id: false,
          title: String,
          amount: Number,
          beginDate: Date,
          endDate: Date
        }
      ],
      entryDate: Date,
      exitDate: Date
    }
  ],
  // rents: [
  //   {
  //     term: Number,
  //     preTaxAmounts: [
  //       {
  //         amount: Number,
  //         description: String
  //       }
  //     ],
  //     charges: [
  //       {
  //         amount: Number,
  //         description: String
  //       }
  //     ],
  //     debts: [
  //       {
  //         amount: Number,
  //         description: String
  //       }
  //     ],
  //     discounts: [
  //       {
  //         origin: String,
  //         amount: Number,
  //         description: String
  //       }
  //     ],
  //     vats: [
  //       {
  //         origin: String,
  //         amount: Number,
  //         description: String,
  //         rate: Number
  //       }
  //     ],
  //     payments: [
  //       {
  //         date: Date,
  //         type: String,
  //         reference: String,
  //         amount: Number
  //       }
  //     ],
  //     total: {
  //       preTaxAmount: Number,
  //       charges: Number,
  //       vat: Number,
  //       discount: Number,
  //       debts: Number,
  //       balance: Number,
  //       grandTotal: Number,
  //       payment: Number
  //     }
  //   }
  // ],
  rents: [mongoose.Schema.Types.Mixed],

  // billing
  isVat: Boolean,
  vatRatio: Number,
  discount: Number,
  guaranty: Number,
  guarantyPayback: Number,

  // Greek lease import fields
  declarationNumber: String,
  amendsDeclaration: String,
  originalLeaseStartDate: Date,
  leaseNotes: String,
  coTenants: [
    {
      _id: false,
      name: String,
      taxId: String,
      acceptanceDate: Date
    }
  ],

  // Lease history: every time a PDF import is detected as an extension of
  // an active lease (same primary taxId, end-date proximity match), the
  // PRIOR lease window is archived here as a snapshot before the root-level
  // lease fields are overwritten with the new declaration's values. This
  // preserves the audit trail for the original term + declaration without
  // bloating the rents[] embed.
  leaseHistory: {
    type: [
      {
        _id: false,
        beginDate: Date,
        endDate: Date,
        leaseId: { type: String, ref: Lease },
        declarationNumber: String,
        amendsDeclaration: String,
        originalLeaseStartDate: Date,
        archivedAt: Date,
        supersededByDeclarationNumber: String
      }
    ],
    default: []
  },

  // ui state
  stepperMode: { type: Boolean, default: false },
  archived: { type: Boolean, default: false },

  // Last time the lease-expiry-notice scanner emitted a reminder for this
  // tenant. Kept for backwards-compat / quick "was anything sent recently"
  // checks; the authoritative debounce now uses expiryNoticesSent below.
  lastExpiryNoticeSentAt: { type: Date, default: null },
  // Per-window debounce. Each entry records a (window, sentAt) pair so the
  // scanner can fire the 7-day reminder even when the 30-day was sent 23
  // days ago (a flat 25-day debounce permanently suppressed it). The
  // scanner now matches by `window` and only suppresses if the SAME window
  // fired within the last (window + 1) days.
  expiryNoticesSent: {
    type: [
      new mongoose.Schema(
        {
          window: { type: Number, required: true }, // 30 / 7 / 1
          sentAt: { type: Date, required: true }
        },
        { _id: false }
      )
    ],
    default: []
  },
  // The receipts of the rent payments the Telegram bot recorded, one per dialogue
  // (api rentmanager.ts `recordBotRentPayment`, whose conditional write pushes it
  // together with the payment). The bot's alone: never taken from a request, never in
  // a response. No default: a tenant the bot never paid for has no such field. An entry
  // may instead say the dialogue was CLOSED without a payment (see `closed`).
  botReceipts: {
    type: [
      new mongoose.Schema(
        {
          dialogueId: { type: String, required: true },
          // a dialogue the bot CLOSED without a payment (api rentmanager.ts
          // `closeBotDialogue`): {dialogueId, closed: true, at}. It can never pay, and it is
          // not a receipt for any reader.
          closed: Boolean,
          // (EXEC-2) its payment names the dialogue: only that payment is taken back
          named: Boolean,
          // (EXEC-2) the payment was taken back from the chat (api rentmanager.ts
          // `undoBotRentPayment`), by the same write that removed it
          undone: Boolean,
          undoneAt: Date,
          term: Number,
          amountCents: Number,
          type: { type: String },
          date: String,
          at: Date,
          beforeCents: Number,
          afterCents: Number,
          attribution: [
            { _id: false, category: String, lineKey: String, amountCents: Number }
          ]
        },
        { _id: false }
      )
    ],
    default: undefined
  }
}, {
  // Match Building/Realm: Mongoose enforces __v on save() paths. The
  // findOneAndUpdate handlers (`update`, `extendLease`) still need to
  // filter on __v explicitly — Mongoose only autoenforces on save() —
  // but this provides defense-in-depth for any future code that uses
  // tenant.save() and forgets to thread __v manually.
  optimisticConcurrency: true
});

TenantSchema.index({ realmId: 1 });
TenantSchema.index({ realmId: 1, name: 1 });
TenantSchema.index({ leaseId: 1 });
TenantSchema.index({ 'properties.propertyId': 1 });
// One dialogue of the bot pays ONE tenant: a dialogue's receipt is on at most one tenant
// of the organisation (api rentmanager.ts `recordBotRentPayment` reads a duplicate-key
// answer of its write as that). Only the tenants that hold receipts are indexed.
TenantSchema.index(
  { realmId: 1, 'botReceipts.dialogueId': 1 },
  {
    unique: true,
    partialFilterExpression: { 'botReceipts.dialogueId': { $exists: true } }
  }
);

// Embedding `Property.schema` inside `properties[].property` causes Mongoose
// to inherit Property's unique compound index on (realmId, atakNumber). On
// the embedded path that becomes
// `properties.property.realmId_1_properties.property.atakNumber_1` and
// without a partialFilterExpression it throws E11000 the moment two tenants
// have null atakNumbers (any two tenants with no Greek property data).
// Re-declare the index here with the same partial filter as Property so the
// uniqueness constraint only applies to real ATAK strings.
//
// NOTE: drop the broken index manually before this file's index definition
// can take effect:
//   finch exec microrealestate-mongo-1 mongo mredb --quiet --eval \
//     'db.occupants.dropIndex("properties.property.realmId_1_properties.property.atakNumber_1")'
TenantSchema.index(
  {
    'properties.property.realmId': 1,
    'properties.property.atakNumber': 1
  },
  {
    unique: true,
    partialFilterExpression: {
      'properties.property.atakNumber': {
        $exists: true,
        $type: 'string',
        $gt: ''
      }
    }
  }
);

export default mongoose.model<CollectionTypes.Tenant>('Occupant', TenantSchema);

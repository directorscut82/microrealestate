import {
  AllocationMethod,
  ContractorSpecialty,
  ExpenseType,
  HeatingType,
  LeaseTimeRange,
  Locale,
  OccupancyType,
  PaymentMethod,
  RepairCategory,
  RepairStatus,
  RepairUrgency,
  UnitOwnerType,
  UserRole
} from './index.js';

export type MongooseDocument<T> = {
  __v: number;
  save: () => Promise<T>;
  toObject: () => T;
} & T;

/* eslint-disable @typescript-eslint/no-namespace */
export namespace CollectionTypes {
  export type PartAddress = {
    street1: string;
    street2?: string;
    zipCode: string;
    city: string;
    state?: string;
    country: string;
  };

  export type Account = {
    _id: string;
    firstname: string;
    lastname: string;
    email: string;
    password: string;
    createdDate?: Date;
    // Set on every password change after creation. The refresh path rejects any token
    // issued before this moment, which is how a password reset ends other sessions —
    // Redis keys refresh tokens by their own value, so they cannot be enumerated.
    passwordChangedAt?: Date;
  };

  export type Realm = {
    _id: string;
    name: string;
    members: {
      name: string;
      email: string;
      role: UserRole;
      registered: boolean;
    }[];
    applications: {
      name: string;
      role: UserRole;
      clientId: string;
      clientSecret: string;
      createdDate: Date;
      expiryDate: Date;
    }[];
    addresses: CollectionTypes.PartAddress[];
    bankInfo: {
      name: string;
      iban: string;
    };
    contacts: {
      name: string;
      email: string;
      phone1: string;
      phone2: string;
    }[];
    isCompany: boolean;
    companyInfo: {
      name: string;
      legalStructure: string;
      legalRepresentative: string;
      capital: number;
      ein: string;
      dos: string;
      // E11: align the type with the runtime shape. The Mongoose schema
      // (services/common/src/collections/realm.ts), the PDF templates
      // (services/pdfgenerator/templates), and the landlord frontend
      // (webapps/landlord/src/components/organization/BillingForm.js)
      // all read/write `vatNumber` (camelCase). The previous lowercase
      // `vatnumber` in this type meant every consumer was forced to
      // bypass the type system with `(realm as any).companyInfo.vatNumber`.
      vatNumber: string;
    };
    thirdParties: {
      gmail: {
        selected: boolean;
        email: string;
        appPassword: string;
        fromEmail: string;
        replyToEmail: string;
      };
      smtp?: {
        selected: boolean;
        server: string;
        port: number;
        secure: boolean;
        authentication: boolean;
        username: string;
        password: string;
        fromEmail: string;
        replyToEmail: string;
      };
      mailgun: {
        selected: boolean;
        apiKey: string;
        domain: string;
        fromEmail: string;
        replyToEmail: string;
      };
      b2: {
        keyId: string;
        applicationKey: string;
        endpoint: string;
        bucket: string;
      };
      smsGateway: {
        selected: boolean;
        url: string;
        username: string;
        password: string;
        countryCode?: string;
      };
      // Telegram bot channel (push notifications). botToken is encrypted at
      // rest. adminChatId is the chat the bot messages for admin/self
      // notifications. Optional — legacy realms predate it.
      telegram?: {
        selected: boolean;
        botToken: string;
        adminChatId: string;
        // a confirmed rent command of the bot records the payment; absent or false: it rehearses
        recordRentPayments?: boolean;
      };
      // Inbox readers (multiple mailboxes) for auto-detecting incoming bills.
      // Separate from the single SENDING provider above. clientSecret +
      // refreshToken are encrypted at rest.
      mailReaders?: {
        provider: string;
        email: string;
        clientId: string;
        clientSecret: string;
        refreshToken: string;
        label?: string;
      }[];
    };
    locale: Locale;
    currency: string;
  };

  export type Document = {
    _id: string;
    realmId: string;
    // Exactly ONE of tenantId / buildingId / propertyId / ownerKey identifies
    // the entity the document belongs to (route-enforced). tenantId+leaseId were
    // historically required (tenant docs); the others set neither. `propertyId`
    // is an APARTMENT's own papers (a private utility bill, an energy
    // certificate) as opposed to `buildingId`'s κοινόχρηστα ones.
    tenantId?: string;
    leaseId?: string;
    buildingId?: string;
    propertyId?: string;
    ownerKey?: string;
    templateId?: string;
    type: 'text' | 'file' | 'fileDescriptor';
    name: string;
    description: string;
    mimeType?: string;
    expiryDate?: Date;
    contents?: Record<string, any>;
    html?: string;
    url?: string;
    versionId?: string;
    createdDate: Date;
    updatedDate: Date;
  };

  export type Email = {
    _id: string;
    realmId: string;
    templateName: string;
    recordId: string;
    params: Record<string, any>;
    sentTo: string;
    sentDate: Date;
    status: string;
    emailId: string;
    // Optional message captured when status is 'failed'. Mirrors the
    // schema field on services/common/src/collections/email.ts.
    error?: string;
  };

  export type Lease = {
    _id: string;
    realmId: string;
    name: string;
    description: string;
    numberOfTerms: number;
    timeRange: LeaseTimeRange;
    active: boolean;
    stepperMode: boolean;
  };

  export type Property = {
    _id: string;
    realmId: string;
    type: string;
    name: string;
    description: string;
    surface: number;
    landSurface?: number;
    phone: string;
    digicode: string;
    address: CollectionTypes.PartAddress;
    price: number;
    atakNumber?: string;
    altAtakNumbers?: string[];
    // L9: cadastral code (Κ.Α.Ε.Κ.) — optional National Cadastre
    // identifier carried alongside ATAK on Greek properties.
    kaek?: string;
    dehNumber?: string;
    // Water supply number (ΕΥΔΑΠ) — sibling of dehNumber (ΔΕΗ).
    eydapNumber?: string;
    // Telecom line number (NOVA etc.) — the sibling of dehNumber/eydapNumber, added
    // with the telecom_private expense type so a per-apartment telecom bill has an
    // identifier to match on.
    telecomNumber?: string;
    buildingId?: string | Building;
    electricitySupplyNumber?: string;
    energyCertificate?: {
      number: string;
      issueDate: Date;
      energyClass: string;
      inspectorNumber: string;
      // Expiry-notice debounce entries (windows in days before issue+5y).
      expiryNoticesSent?: { window: number; sentAt: Date }[];
    };
  };

  export type Template = {
    _id: string;
    realmId: string;
    name: string;
    type: string;
    description: string;
    hasExpiryDate: boolean;
    contents: Record<string, never>;
    html: string;
    linkedResourceIds: string[];
    required: boolean;
    requiredOnceContractTerminated: boolean;
  };

  export type PartRent = {
    term: number;
    // Set by businesslogic/tasks/1_base.ts and consumed everywhere the
    // PDF / accounting / dashboard render needs the month + year. The
    // runtime shape always carries these; the type was missing them
    // and downstream consumers had to read them via `any`.
    month?: number;
    year?: number;
    total: {
      preTaxAmount: number;
      charges: number;
      vat: number;
      discount: number;
      debts: number;
      balance: number;
      grandTotal: number;
      payment: number;
    };
    preTaxAmounts:
      | {
          amount: number;
          description: string;
        }[]
      | [];
    charges:
      | {
          amount: number;
          description: string;
        }[]
      | [];
    buildingCharges:
      | {
          description: string;
          amount: number;
          buildingName?: string;
          // Set by the rent computation pipeline at task 1_base. Used
          // by rentmanager._computeOwedByCategory and the dashboard pie
          // to bucket repair charges separately from regular building
          // expenses.
          type?: string;
          // What the line is, whatever the building or the expense is called
          // later: the unit it is for and the expense (or repair) it comes from.
          propertyId?: string;
          expenseId?: string;
          repairId?: string;
          // The month the share is FOR when it is billed on a later month (a
          // share carried in from a month that was closed for the tenant).
          forTerm?: number;
          // Priced from a unit's stored row of an expense (its own month's row, or a
          // share carried in): the line stands for (unit, expense, month). Absent on
          // a repair, on a fixed expense billed live and on every line stored before
          // the engine wrote it. Nothing reads it yet.
          fromRow?: boolean;
          // A DIFFERENCE line: what the engine writes on a later rent when the figure of a
          // share whose month had closed changes (L1B; written only by the engine of order
          // 6, nowhere today). The readers act on this mark and on nothing else
          // (services/api/src/businesslogic/carriedshares.ts isDifferenceLine).
          followsShare?: true;
        }[]
      | [];
    paymentInstructions:
      | {
          ownerName: string;
          iban: string;
          amount: number;
          percentage: number;
        }[]
      | [];
    debts:
      | {
          amount: number;
          description: string;
        }[]
      | [];
    discounts:
      | {
          origin: 'contract' | 'settlement';
          amount: number;
          description: string;
        }[]
      | [];
    vats:
      | {
          origin: 'contract' | 'settlement';
          amount: number;
          description: string;
          rate: number;
        }[]
      | [];
    payments:
      | {
          date: string;
          type: PaymentMethod;
          reference: string;
          amount: number;
          // Per-payment fields stored alongside the payment by Wave-26
          // round-3j (note/discount/extracharge attached to a specific
          // payment instead of the rent). Optional.
          description?: string;
          promo?: number;
          notepromo?: string;
          extracharge?: number;
          noteextracharge?: string;
          // Round-3r migration: explicit allocation per category.
          allocation?: { category: string; amount: number }[];
        }[]
      | [];
    description: string;
    // Flattened read-side fields produced by frontdata.toRentData on the
    // wire (NOT stored in mongo). The type historically only declared
    // the persisted shape, leaving every API response consumer to read
    // these via `any`. Declare them here so editors / typecheckers know
    // they exist on the GET responses.
    balance?: number;
    newBalance?: number;
    payment?: number;
    discount?: number;
    totalAmount?: number;
    totalToPay?: number;
    totalWithoutBalanceAmount?: number;
    totalWithoutVatAmount?: number;
    vatAmount?: number;
    promo?: number;
    notepromo?: string;
    extracharge?: number;
    noteextracharge?: string;
    hasMultiplePayments?: boolean;
    countMonthNotPaid?: number;
    paymentStatus?: { month: number; status: string }[];
    status?: 'paid' | 'partiallypaid' | 'notpaid';
    priorRents?: { term: number; newBalance: number }[];
    active?: 'active' | undefined;
    vatRatio?: number;
    uid?: string;
    emailStatus?: Record<string, unknown>;
  };

  // A row of the building page («Χρεώσεις», `GET /buildings/:id/expense-breakdown`) that
  // shows a DIFFERENCE line of a rent (`followsShare` above): the reader's copy of the mark,
  // under its own name, for the screen (services/api/src/managers/chargecarry.ts).
  export type DifferenceRow = { differenceLine?: true };

  export type Tenant = {
    _id: string;
    realmId: string;
    name: string;
    firstName?: string;
    lastName?: string;
    taxId?: string;
    phone?: string;
    email?: string;
    isCompany: boolean;
    company: string;
    manager: string;
    legalForm: string;
    siret: string;
    rcs: string;
    capital: number;
    street1: string;
    street2: string;
    zipCode: string;
    city: string;
    country: string;
    contacts: {
      contact: string;
      phone: string;
      phone1: string;
      phone2: string;
      email: string;
      // E12: free-form per-contact note. Optional — only populated when
      // the landlord types something into the per-contact "notes" input.
      notes?: string;
    }[];
    reference: string;
    contract: string;
    leaseId: string | Lease;
    beginDate: Date;
    endDate: Date;
    terminationDate: Date;
    frequency?: 'days' | 'weeks' | 'months' | 'years' | 'hours';
    properties:
      | {
          propertyId: string;
          property: CollectionTypes.Property;
          rent: number;
          expenses: [
            { title: string; amount: number; beginDate: Date; endDate: Date }
          ];
          entryDate: Date;
          exitDate: Date;
        }[]
      | [];
    rents: PartRent[] | [];
    isVat: boolean;
    vatRatio: number;
    discount: number;
    guaranty: number;
    guarantyPayback: number;

    // Greek lease import fields
    declarationNumber?: string;
    amendsDeclaration?: string;
    originalLeaseStartDate?: Date;
    leaseNotes?: string;
    coTenants?: {
      name: string;
      taxId: string;
      acceptanceDate?: Date;
    }[];

    // Lease history snapshots written by extendLease when a PDF import is
    // classified as an extension of an existing active lease.
    leaseHistory?: {
      beginDate?: Date;
      endDate?: Date;
      leaseId?: string;
      declarationNumber?: string;
      amendsDeclaration?: string;
      originalLeaseStartDate?: Date;
      archivedAt?: Date;
      supersededByDeclarationNumber?: string;
    }[];

    stepperMode: boolean;
    archived?: boolean;
    lastExpiryNoticeSentAt?: Date | null;
    expiryNoticesSent?: Array<{ window: number; sentAt: Date }>;
    // The bot's receipts of the rent payments it recorded (api rentmanager.ts
    // recordBotRentPayment), and the dialogues it CLOSED without a payment
    // (closeBotDialogue: such a dialogue can never pay). Never taken from a request,
    // never in a response.
    botReceipts?: Array<
      | {
          dialogueId: string;
          closed?: undefined;
          // (EXEC-2) its payment names the dialogue; the payment taken back from the chat
          named?: boolean;
          undone?: boolean;
          undoneAt?: Date;
          term: number;
          amountCents: number;
          type: string;
          date: string;
          at: Date;
          beforeCents: number;
          afterCents: number;
          attribution: { category: string; lineKey: string; amountCents: number }[];
        }
      | { dialogueId: string; closed: true; at: Date }
    >;
    // Read-side enrichment fields produced by frontdata.toOccupantData on
    // the wire (NOT stored in mongo). Document them so the API
    // response shape is type-checked end-to-end.
    contactEmails?: string[];
    hasContactEmails?: boolean;
    contactPhones?: string[];
    hasContactPhones?: boolean;
    status?: 'inprogress' | 'stopped';
    terminated?: boolean;
    lease?: Lease;
    office?: { surface: number; price: number };
    parking?: { price: number };
    rental?: number;
    expenses?: number;
    total?: number;
    preTaxTotal?: number;
    vat?: number;
    hasPayments?: boolean;
  };

  export type UnitOwner = {
    type: UnitOwnerType;
    percentage: number;
    memberId?: string;
    name?: string;
    taxId?: string;
    iban?: string;
    phone?: string;
    email?: string;
    // the keys this line had before its details were changed (absent when it never changed)
    formerKeys?: string[];
  };

  export type MonthlyCharge = {
    _id: string;
    term: number;
    amount: number;
    description: string;
    expenseId?: string | null;
    repairId?: string | null;
    // «May be billed on a later month when its own month is closed for the tenant»
    // (see the schema in services/common/src/collections/building.ts).
    carry?: boolean;
  };

  export type BuildingUnit = {
    _id: string;
    name?: string;
    atakNumber: string;
    altAtakNumbers?: string[];
    floor?: number;
    unitLabel?: string;
    surface?: number;
    yearBuilt?: number;
    electricitySupplyNumber?: string;
    generalThousandths?: number;
    heatingThousandths?: number;
    elevatorThousandths?: number;
    // T2.P1.14: ΕΙΔΟΣ ΔΙΚΑΙΩΜΑΤΟΣ from E9 — full ownership, bare
    // ownership (Ψιλή κυριότητα), or usufruct (Επικαρπία). Optional
    // because legacy units predate the field and default to 'full'
    // server-side via the schema default.
    rightType?: 'full' | 'bare' | 'usufruct';
    owners: UnitOwner[] | [];
    propertyId?: string | Property;
    isManaged: boolean;
    occupancyType?: OccupancyType;
    parkingAssignedTo?: string[];
    monthlyCharges: MonthlyCharge[] | [];
    // Enrichment fields populated by buildingmanager._toBuildingData on
    // the API response. Not persisted in mongo; read-only on the wire.
    property?: Property | null;
    tenant?: { _id: string; name: string } | null;
  };

  export type CustomAllocation = {
    propertyId: string;
    value: number;
  };

  export type BuildingExpense = {
    _id: string;
    name: string;
    type: ExpenseType;
    amount: number;
    // κυμαινόμενο: the amount differs every month, so €0 means "not known yet".
    // ABSENT on legacy rows and that is meaningful — read it through the shared
    // predicate (Utils VariableExpense), never as `!isVariable`.
    isVariable?: boolean;
    allocationMethod: AllocationMethod;
    customAllocations: CustomAllocation[] | [];
    isRecurring: boolean;
    startTerm?: number;
    endTerm?: number;
    notes?: string;
    trackOwnerExpense?: boolean;
    ownerAmount?: number;
    chargeOwnerWhenVacant?: boolean;
    billingId?: string;
  };

  export type OwnerExpensePayment = {
    date: Date;
    amount: number;
    type: 'cash' | 'transfer' | 'cheque';
    reference?: string;
    description?: string;
    // Paying co-owner's ownerKey (audit C2 attribution); legacy rows have none.
    ownerKey?: string | null;
    // Client idempotency key of the submit this slice belongs to — pay()
    // reconciles a retry after a multi-building partial commit by skipping
    // slices already carrying the same txnId. Legacy rows have none.
    txnId?: string | null;
  };

  // §5: a VOLUNTARY contribution toward a building's Αχρέωτα (uncollected
  // vacant-unit expense money). NOT a liability — nobody owes it; it never
  // appears in Οφειλές. Recorded ONLY here (not on the payer's rent/owner
  // ledger as a settling payment) so the same euro is never counted twice.
  export type UncollectedPayment = {
    term: number;
    amount: number;
    paidByType?: 'renter' | 'owner';
    payerId?: string;
    date: Date;
    reference?: string;
    // Client idempotency key of the submit these rows belong to —
    // addUncollectedPayment skips a submit whose key already landed, because
    // the endpoint is append-only and a duplicate cannot be undone from the
    // UI. Legacy rows have none.
    txnId?: string | null;
  };

  export type OwnerMonthlyExpense = {
    _id: string;
    expenseId: string;
    term: number;
    amount: number;
    description?: string;
    // The vacant unit whose share this owner charge represents (the two
    // vacant sources only). null/absent for the owner-direct sources.
    propertyId?: string | null;
    // 'expense'       = owner-side share of a recurring building expense.
    // 'repair'        = owner-borne portion of a repair (expenseId = repair id).
    // 'vacant'        = building-EXPENSE share of a vacant unit, routed to owner.
    // 'repair-vacant' = REPAIR share of a vacant unit, routed to owner
    //                   (expenseId = repair id). Distinct from 'vacant' so the
    //                   expense recompute does not strip it.
    // 'owner-fixed'   = materialised fixed owner-only monthly amount
    //                   (BuildingExpense.ownerAmount), payable like any other.
    // 'owner-resident'= building-EXPENSE share of an OWNER-OCCUPIED unit
    //                   (occupancyType='owner_occupied'), billed to the resident
    //                   owner — NOT a vacant unit, never shown as uncollected.
    source?:
      | 'expense'
      | 'repair'
      | 'vacant'
      | 'repair-vacant'
      | 'owner-fixed'
      | 'owner-resident';
    // Owner payments (καταβολές) recorded against this charge. Settlement is
    // DERIVED from this array; `paid`/`paidDate` are a cached convenience.
    payments?: OwnerExpensePayment[];
    paid?: boolean;
    paidDate?: Date | null;
  };

  export type Contractor = {
    _id: string;
    name: string;
    company?: string;
    specialty: ContractorSpecialty;
    phone?: string;
    email?: string;
    taxId?: string;
    notes?: string;
  };

  export type Repair = {
    _id: string;
    title: string;
    description?: string;
    category: RepairCategory;
    status: RepairStatus;
    urgency: RepairUrgency;
    reportedDate?: Date;
    startDate?: Date;
    completionDate?: Date;
    estimatedCost?: number;
    actualCost?: number;
    isPaidFromRepairsFund: boolean;
    contractorId?: string;
    affectedUnitIds: string[] | [];
    affectedArea?: string;
    invoiceReference?: string;
    invoiceDocumentId?: string | null;
    receipts?: BillReceipt[];
    notes?: string;
    chargeableTo?: 'tenants' | 'owners' | 'split';
    tenantSharePercentage?: number;
    allocationMethod?: string;
    chargeTerm?: number;
  };

  export type Building = {
    _id: string;
    realmId: string | Realm;
    name: string;
    description?: string;
    address: PartAddress;
    blockNumber?: string;
    blockStreets: string[] | [];
    // Shared (κοινόχρηστοι) utility meters belonging to the BUILDING rather than
    // to a single apartment — the stairwell/lift ΔΕΗ supply, the common ΕΥΔΑΠ
    // supply. A list because a polykatoikia routinely has several. The bill
    // importer matches on `supplyNumber`; `provider` drives the proposed expense
    // type and `label` its name. See SharedMeterSchema in collections/building.ts.
    sharedMeters?: {
      provider: BillProvider;
      supplyNumber: string;
      label?: string;
    }[];
    atakPrefix: string;
    yearBuilt?: number;
    totalFloors?: number;
    hasElevator: boolean;
    hasCentralHeating: boolean;
    heatingType?: HeatingType;
    manager?: {
      name: string;
      phone?: string;
      email?: string;
      taxId?: string;
      company?: string;
    };
    bankInfo?: {
      name: string;
      iban: string;
    };
    units: BuildingUnit[] | [];
    expenses: BuildingExpense[] | [];
    contractors: Contractor[] | [];
    repairs: Repair[] | [];
    ownerMonthlyExpenses: OwnerMonthlyExpense[] | [];
    uncollectedPayments?: UncollectedPayment[] | [];
    notes?: string;
    createdDate?: Date;
    updatedDate?: Date;
  };

  export type BillProvider =
    | 'deh'
    | 'eydap'
    | 'epa'
    | 'telecom'
    | 'nova'
    | 'other';
  export type BillStatus = 'pending' | 'partial' | 'paid';

  // Slice 6 — one recorded payment απόδειξη (installment-capable).
  export type BillReceipt = {
    amount?: number;
    date?: Date;
    proofUrl?: string;
    ocrText?: string;
    matchedOn?: string[];
    createdDate?: Date;
  };

  export type Bill = {
    _id: string;
    realmId: string;
    buildingId: string | Building;
    expenseId: string;
    provider: BillProvider;
    billingId: string;
    totalAmount: number;
    /** What may be charged to TENANTS (ΜΕΡΙΚΟ ΣΥΝΟΛΟ). Absent when the bill states
     *  one figure only. Readers use `chargeableAmount ?? totalAmount`. */
    chargeableAmount?: number;
    // O4: the total the bill was first created with; never overwritten on a
    // corrective replace, so paid-status re-classification has a stable base.
    originalTotalAmount?: number;
    periodStart: Date;
    periodEnd: Date;
    issueDate?: Date;
    dueDate?: Date;
    term: number;
    rfCode?: string;
    paymentCode?: string;
    irisCodeBase64?: string;
    irisCodeUrl?: string;
    pdfUrl?: string;
    status: BillStatus;
    ocrText?: string;
    receipts?: BillReceipt[];
    /** What the document prints, as one text (billidentity `billIdentityKey`): the same
     *  bill given again in its month is a copy. Absent before 2026-12 and when empty. */
    identityKey?: string;
    /** What this bill put into the month's figure of its expense (0: not charged); the
     *  figure is the sum over the month's bills. Absent before 2026-12. */
    chargedAmount?: number;
    /** AMOUNT-G-2: true when its amount was TYPED on its card (the reader did not keep one): the
     *  same document is then a copy by everything but its total. Absent otherwise and before. */
    amountTyped?: boolean;
    paymentProofUrl?: string;
    paymentDate?: Date;
    createdDate?: Date;
    updatedDate?: Date;
  };

  // Telegram inbound-poller offset — one doc per realm, tracks the last
  // consumed getUpdates update_id so restarts never re-ingest messages.
  export type TelegramOffset = {
    _id: string;
    realmId: string;
    lastUpdateId: number;
    updatedDate?: Date;
    // (ALIVE) the last successful getUpdates; a failure: what failed ('token': Telegram refused
    // the token, 'http': another status of Telegram's, 'network': no answer of Telegram's), its
    // status, and when this run of failures began
    lastPollAt?: Date;
    pollError?: 'token' | 'http' | 'network';
    pollErrorStatus?: number;
    pollFailingSince?: Date;
    // (ALIVE A7b) the bot lastUpdateId counts in: the number before «:» of its token
    botId?: string;
  };

  export type InboxItemSource = 'telegram' | 'upload' | 'system';
  /**
   * 'processing' is written at RECEIPT, before OCR, so the bell can show that a file
   * arrived and is being read. A processing item carries no parsed bill yet and is not
   * confirmable.
   */
  export type InboxItemStatus =
    | 'processing'
    | 'pending'
    | 'confirmed'
    | 'dismissed'
    // kind:'voiceCommand' (shadow mode) only:
    | 'awaiting_confirmation'
    | 'validated'
    | 'abandoned'
    // a command confirmed in EXECUTE mode, between its claim and its settled outcome
    | 'executing';
  export type InboxItemKind =
    | 'bill'
    | 'notice'
    | 'voiceCommand'
    | 'leaseImport'
    | 'e9Import';

  // kind:'leaseImport' / kind:'e9Import' payload — a PDF the Telegram
  // orchestrator routed to the μισθωτήριο / Ε9 parser. `parsed` carries the
  // parser output VERBATIM (ParsedLease / ParsedE9Result — Mixed in mongoose,
  // see the schema comment for why); `summary` is the pre-composed Greek the
  // bell card renders.
  export type InboxItemImportDoc = {
    docKind: 'lease' | 'e9';
    parsed?: unknown;
    summary?: {
      title?: string;
      subtitle?: string;
      classification?: 'new' | 'update' | 'extension' | 'review';
    };
  };

  // kind:'voiceCommand' payload — a Telegram money-command dialogue. A completed row is a
  // validation SAMPLE; in a rehearsal never an executed payment. A rent command confirmed in
  // EXECUTE mode is executed by the engine (api botexecution.ts), the only reader that takes it
  // into a money pipeline; `execution` says what it did.
  export type InboxItemVoiceCommand = {
    intent?: 'rentPayment' | 'commonChargesPayment' | 'ownerPayment';
    personId?: string;
    personName?: string;
    personConfidence?: number;
    amount?: number;
    amountSource?: 'voice' | 'text';
    month?: number;
    year?: number;
    transcript?: { text: string; source: string }[];
    telegramFileIds?: string[];
    telegramMessageIds?: number[];
    // One row per recognizer call — the raw scores the human outcome labels.
    decodes?: {
      mode: 'command' | 'amount' | 'yesno' | 'month';
      value?: string | null;
      p?: number | null;
      lr?: number | null;
      nFrames?: number | null;
      truncMargin?: number | null;
      truncAlt?: number | null;
      accept?: boolean;
      reason?: string;
      ms?: number | null;
    }[];
    corrections?: number;
    outcome?: 'validated' | 'rejected' | 'abandoned';
    // the pending command (status 'awaiting_confirmation')
    dialogueId?: string;
    asked?: 'confirm' | 'whatToFix' | 'person' | 'amount' | 'month' | 'method';
    nonce?: string;
    confirmationMessageId?: number;
    senderId?: number;
    expiresAt?: Date;
    confirmationDelivered?: boolean;
    chatId?: string;
    // (EARS-A2) the amount held came from a voice note that may be cut (both modes)
    cutAmount?: boolean;
    // (EARS-B) the month held was heard in a spoken message's words (both modes)
    heardMonth?: boolean;
    // (EARS-B) the month question now open was put by the gate (both modes)
    monthGateAsked?: boolean;
    // (EARS-C) the tenant held was named by a word that sounds like a number (both modes)
    numberName?: boolean;
    // (EARS-C) the person question now open was put by the gate (both modes)
    nameGateAsked?: boolean;
    // EXECUTE records only: the buttons of the last message that carried them were accepted
    buttonsDelivered?: boolean;
    // EXECUTE mode (api botexecution.ts); absent: a rehearsal
    mode?: 'execute';
    // EXECUTE records only: how the rent was paid, whether a voice note set or changed a piece,
    // the tenants a name tied between
    method?: 'cash' | 'transfer' | 'cheque';
    spoken?: boolean;
    executeOrg?: boolean;
    candidates?: { id: string; name: string }[];
    // the sealed quote the landlord confirms, stored whole and never changed
    quote?: InboxItemBotQuote;
    execution?: InboxItemBotExecution;
  };

  // The bot's quote of one rent payment (api rentmanager.ts `BotQuote`), as stored.
  export type InboxItemBotQuote = {
    tenantId: string;
    label: string;
    term: number;
    amountCents: number;
    type: string;
    date: string;
    version?: number;
    beforeCents: number;
    afterCents: number;
    attribution: { category: string; lineKey: string; amountCents: number }[];
    archived: false;
    terminationDate: string | null;
    monthly: true;
    recentReceipts: { amountCents: number; at: string }[];
    seal: string;
  };

  // The life of one confirmed command from its claim to its told outcome (api botexecution.ts).
  export type InboxItemBotExecution = {
    actId: string;
    attempt: string;
    claimedAt: Date;
    tries: number;
    triedAt?: Date;
    state?: 'recorded' | 'already' | 'refused' | 'unknown' | 'undone';
    code?: string;
    text?: string;
    // frozen from the receipt
    figures?: {
      term: number;
      amountCents: number;
      type: string;
      date: string;
      at: Date;
      beforeCents: number;
      afterCents: number;
      attribution: { category: string; lineKey: string; amountCents: number }[];
    };
    settledAt?: Date;
    // (EXEC-2) the message that told the payment; the undo: when, by which press, on which
    // question, the month's balance it left
    outcomeMessageId?: number;
    undoneAt?: Date;
    undoActId?: string;
    undoMessageId?: number;
    undoAfterCents?: number;
    // the undo's question: one decision
    undoQuestion?: {
      nonce: string;
      state: 'open' | 'yes' | 'no' | 'refused';
      messageId: number;
      openedAt: Date;
      closedAt?: Date;
      actId?: string;
    };
    // an `unknown` outcome: when RESUME last tried to resolve it by the close
    lookedAt?: Date;
    told?: 'no' | 'yes' | 'undeliverable';
    toldAt?: Date;
    tellTries?: number;
    tellTriedAt?: Date;
    noticed?: ('unknown' | 'undeliverable')[];
  };

  // kind:'notice' payload — a server-composed alert. `message` is the
  // ready-to-render Greek text (identical to the Telegram message); `link` is
  // app-relative without the org segment, '' when there is nothing to open.
  export type InboxItemNotice = {
    code:
      | 'lease-expiry'
      | 'energy-cert'
      | 'bill-due'
      | 'unpaid-rents'
      | 'deposit-unreturned'
      | 'holdover-lease'
      | 'unit-vacant'
      | 'inbox-ttl'
      | 'backup-failed'
      // a confirmed bot payment whose outcome is not known; an outcome the chat could not be told
      | 'bot-payment-unknown'
      | 'bot-payment-undeliverable'
      // (ALIVE) a run of failed polls of the bot that has lasted ten minutes
      | 'telegram-bot-down';
    message: string;
    link: string;
  };

  export type InboxItemWarning = {
    level: 'block' | 'warn';
    code: string;
    message: string;
  };

  // A bill photo/document that arrived out-of-band (Telegram bot) and was
  // parsed server-side; waits in the landlord's inbox bell for confirm/dismiss.
  export type InboxItem = {
    _id: string;
    realmId: string;
    source: InboxItemSource;
    status: InboxItemStatus;
    // Absent on legacy docs — treat missing as 'bill'.
    kind?: InboxItemKind;
    notice?: InboxItemNotice | null;
    voiceCommand?: InboxItemVoiceCommand | null;
    importDoc?: InboxItemImportDoc | null;
    // Idempotence key for kind:'notice' items (unique+sparse per realm).
    dedupeKey?: string;
    parsed: {
      provider?: BillProvider;
      billingId?: string;
      billingIdNormalized?: string;
      totalAmount?: number;
      /** ΜΕΡΙΚΟ ΣΥΝΟΛΟ — what tenants may be charged. MUST also exist on the mongoose
     *  sub-schema: an undeclared sub-path is dropped silently. */
    chargeableAmount?: number;
      periodStart?: Date;
      periodEnd?: Date;
      issueDate?: Date;
      dueDate?: Date;
      rfCode?: string;
      paymentCode?: string;
      proposedTerm?: number;
      ocrText?: string;
      /** BOTCARD F: which route read it: the card's provenance label. */
      textSource?: 'pdf-text' | 'pdf-ocr' | 'image-ocr';
      /** BOTCARD A: a partly read ΔΕΗ bill — the parts the card asks for. */
      missingFields?: ('billingId' | 'totalAmount' | 'period')[];
    };
    parseError?: string;
    /** BOTCARD C: why a refused bill was refused; absent on a full read and on older rows. */
    readReason?:
      | 'notSupported'
      | 'notRecognised'
      | 'partial'
      | 'partialNotCompletable'
      | 'otherProvider'
      | 'noText'
      | 'interrupted';
    suggestedMatch?: {
      // All optional: an `ambiguous` suggestion names no target at all, and a
      // meter-only hit has expenseId '' with no expenseName.
      buildingId?: string;
      buildingName?: string;
      expenseId?: string;
      expenseName?: string;
      // Set ONLY for a κοινόχρηστος shared-meter hit, where expenseId is '' (no
      // δαπάνη exists yet). They drive the create-expense prefill's χιλιοστά
      // split — see webapps/landlord/src/utils/billExpensePrefill.js. Must stay in
      // step with the Mongoose sub-schema in
      // services/common/src/collections/inboxItem.ts.
      sharedProvider?: string;
      sharedLabel?: string;
      // Set ONLY for an APARTMENT-meter hit (expenseId '' as well) — drives the
      // `single_unit` prefill. Mutually exclusive with the shared* pair.
      unitPropertyId?: string;
      unitLabel?: string;
      // KNOWN: the expense came from the recorded bills (the numbers asked); the bell asks
      // them again before it shows or records the item. Mirrors inboxItem.ts.
      recordedBillKeys?: string[];
      // 'expense' | 'sharedMeter' — the παροχή matched several candidates, so
      // nothing is proposed and the UI must say so explicitly.
      ambiguous?: string;
    } | null;
    /** The bill its «Καταχώρηση» wrote or found, and how: what an undo takes back (BILLUNDO D). */
    confirmed?: {
      billId?: string;
      as?: 'created' | 'charged' | 'replaced' | 'copy';
      // the bill as it was confirmed: a replace keeps the bill's id
      identityKey?: string;
      totalAmount?: number;
    } | null;
    warnings: InboxItemWarning[] | [];
    sourceFileName?: string;
    /** Mime type as Telegram reported it — see the schema comment. */
    sourceMimeType?: string;
    /** Telegram message id of the bot's own ack, so it can be edited into the result. */
    ackMessageId?: number;
    ackChatId?: string;
    telegramMessageId?: number;
    telegramFileId?: string;
    /** ALBUM: the album's id, its pages (the first included) and when its reading began. */
    mediaGroupId?: string;
    albumPages?: { messageId: number; fileId: string }[];
    readStartedAt?: Date;
    /** ALBUM: photos with nothing of a bill kept as this bill's pages (said by the chat and the card); absent: none. */
    photosWithoutBillDetails?: number;
    /** REREAD: times the start-up sweep began reading this bill again after a restart (once). */
    readAttempts?: number;
    irisCodeBase64?: string;
    /** BOTCARD F: which box the card draws the payment code in. */
    paymentCodeKind?: 'qr' | 'barcode';
    // B2 object key of the archived source file (photo/PDF), set at ingest when
    // B2 is configured. Carried onto the Bill's pdfUrl on confirm (no re-upload).
    sourcePdfUrl?: string;
    createdDate?: Date;
    updatedDate?: Date;
  };
}

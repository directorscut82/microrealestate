import {
  Collections,
  Crypto,
  logger,
  ServiceError
} from '@microrealestate/common';
import type { ServiceRequest, ServiceResponse } from '@microrealestate/types';
import {
  validateEnum,
  validateArrayMaxLength,
  validateStringField,
  validateFiniteNumber,
  validateCurrency,
  isValidIBAN,
  isValidGreekPostalCode,
  LOCALES
} from '../validators.js';
import { refusal } from '../utils/refusal.js';
import { botIdOf, resetPollStatus, vetTelegramSave } from './telegramstatus.js';

// Wave-24 B8: a permissive RFC-5322-ish email regex. We don't need full
// 822/5322 grammar — most callers send well-formed addresses; this is
// defensive validation against `members[].email = "not-an-email"` which
// would otherwise persist verbatim and fail downstream auth flows.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Req = ServiceRequest<any, any, any>;
type Res = ServiceResponse;
type AnyRecord = Record<string, any>;

const SECRET_PLACEHOLDER = '**********';

// Map regional IETF tags accepted by the API onto the canonical short form
// downstream code keys on (i18n catalogues, moment.locale, accounting CSV).
// Without this, a realm saved with locale 'el-GR' would later fail i18n
// lookups that key on 'el'. 'en-US' / 'fr-FR' / 'pt-BR' / 'de-DE' / 'es-CO'
// already match catalogue keys exactly, so no remap is needed.
const LOCALE_ALIASES: Record<string, string> = {
  'el-GR': 'el'
};

function _normalizeLocale<T>(input: T): T {
  if (typeof input !== 'string') return input;
  return (LOCALE_ALIASES[input] ?? input) as T;
}

function _hasRequiredFields(realm: AnyRecord): void {
  // Wave-24 B9: distinguish "missing field" from "no administrator". Both
  // were collapsed into the same generic 'missing fields' message which
  // gave the user no signal which constraint failed.
  const baseFields = [
    { name: 'name', provided: !!realm.name },
    { name: 'members', provided: !!realm.members },
    { name: 'currency', provided: !!realm.currency },
    { name: 'locale', provided: !!realm.locale }
  ];
  for (const field of baseFields) {
    if (!field.provided) {
      logger.error(`missing landlord ${field.name}`);
      throw new ServiceError(`missing fields: ${field.name}`, 422);
    }
  }
  const hasAdmin =
    Array.isArray(realm.members) &&
    realm.members.some(
      ({ role }: AnyRecord) => role === 'administrator'
    );
  if (!hasAdmin) {
    logger.error('missing landlord member with administrator role');
    throw refusal(
      'Ο οργανισμός χρειάζεται τουλάχιστον έναν διαχειριστή. Ορίστε πρώτα άλλον συνεργάτη ως διαχειριστή.',
      422
    );
  }

  // Tier A7 — Realm minimum-required at creation. Legal-entity realms
  // must carry companyInfo.name + companyInfo.legalStructure +
  // companyInfo.ein (or vatNumber-equivalent). Without these, PDF
  // receipts render the company header as empty and the receipt fails
  // legal compliance ("ΕΠΩΝΥΜΙΑ" / "ΑΦΜ" / "Νομική μορφή" blank).
  // Personal-account realms have no companyInfo requirement.
  if (realm.isCompany === true) {
    const ci = realm.companyInfo || {};
    if (!ci.name || typeof ci.name !== 'string' || !ci.name.trim()) {
      throw new ServiceError(
        'companyInfo.name is required for legal-entity realms',
        422
      );
    }
    if (!ci.legalStructure || typeof ci.legalStructure !== 'string' || !ci.legalStructure.trim()) {
      throw new ServiceError(
        'companyInfo.legalStructure is required for legal-entity realms',
        422
      );
    }
    if (!ci.ein || typeof ci.ein !== 'string' || !ci.ein.trim()) {
      throw new ServiceError(
        'companyInfo.ein is required for legal-entity realms',
        422
      );
    }
  }
}

function _isNameAlreadyTaken(realm: AnyRecord, realms: AnyRecord[] = []): void {
  // Exclude the realm under edit from the duplicate check — comparing
  // against itself by name was producing false 409s when an admin renamed
  // the realm but kept the casing close to the original (or used the same
  // exact name). The check should only fire for OTHER realms.
  const candidate = String(realm.name || '').trim().toLowerCase();
  const selfId = realm._id ? String(realm._id) : null;
  const collision = realms.some((r: AnyRecord) => {
    if (selfId && String(r._id) === selfId) return false;
    return String(r.name || '').trim().toLowerCase() === candidate;
  });
  if (collision) {
    throw refusal('Υπάρχει ήδη οργανισμός με αυτό το όνομα.', 409);
  }
}

// applications[].name: a whitespace-only name renders as a nameless row in
// Settings → Access, and two rows with the same trimmed name are
// indistinguishable — so revoking picks the wrong credential.
//
// Only rows NEW to the realm are validated. An already-known clientId has its
// incoming version replaced by the stored one further down in update() (names
// are not editable through this endpoint), so validating those could only
// 422-lock a realm that already carries a legacy blank/duplicate name and never
// let the admin save anything again.
function _validateApplicationNames(
  applications: unknown,
  storedApplications: AnyRecord[] = []
): void {
  if (!Array.isArray(applications)) return;
  const storedNameByClientId = new Map<unknown, string>(
    storedApplications.map((a: AnyRecord) => [
      a?.clientId,
      String(a?.name || '')
        .trim()
        .toLowerCase()
    ])
  );
  const seenNames = new Set<string>(); // trimmed + lowercased
  applications.forEach((app: AnyRecord, i: number) => {
    if (!app) return;
    if (storedNameByClientId.has(app.clientId)) {
      // A pre-existing credential: keep its STORED name in the taken-names set
      // (not the payload's — that copy is discarded further down) so a new row
      // cannot claim a name the list already shows.
      const stored = storedNameByClientId.get(app.clientId);
      if (stored) seenNames.add(stored);
      return;
    }
    app.name = validateStringField(app.name, `applications[${i}].name`, {
      min: 1,
      max: 200,
      required: true
    });
    const key = String(app.name).toLowerCase();
    if (seenNames.has(key)) {
      throw new ServiceError(
        `applications[${i}].name is already used by another application`,
        422
      );
    }
    seenNames.add(key);
  });
}

// (EXEC-1b-B1b) the bot's switch for recording rent payments: a boolean or not sent (kept);
// checked by add() as by update() (B2), before mongoose would cast a text «true» to true
function _validateRecordRentPayments(body: AnyRecord): void {
  const recordRentPayments = body?.thirdParties?.telegram?.recordRentPayments;
  if (recordRentPayments !== undefined && typeof recordRentPayments !== 'boolean') {
    throw new ServiceError('thirdParties.telegram.recordRentPayments must be a boolean', 422);
  }
}

function _escapeSecrets(realm: AnyRecord): AnyRecord {
  if (realm.thirdParties?.gmail?.appPassword) {
    realm.thirdParties.gmail.appPassword = SECRET_PLACEHOLDER;
  }
  if (realm.thirdParties?.smtp?.password) {
    realm.thirdParties.smtp.password = SECRET_PLACEHOLDER;
  }
  if (realm.thirdParties?.mailgun?.apiKey) {
    realm.thirdParties.mailgun.apiKey = SECRET_PLACEHOLDER;
  }
  if (realm.thirdParties?.b2?.keyId) {
    realm.thirdParties.b2.keyId = SECRET_PLACEHOLDER;
  }
  if (realm.thirdParties?.b2?.applicationKey) {
    realm.thirdParties.b2.applicationKey = SECRET_PLACEHOLDER;
  }
  if (realm.thirdParties?.smsGateway?.password) {
    realm.thirdParties.smsGateway.password = SECRET_PLACEHOLDER;
  }
  if (realm.thirdParties?.telegram?.botToken) {
    realm.thirdParties.telegram.botToken = SECRET_PLACEHOLDER;
  }
  for (const reader of (realm.thirdParties?.mailReaders || [])) {
    if (reader.clientSecret) reader.clientSecret = SECRET_PLACEHOLDER;
    if (reader.refreshToken) reader.refreshToken = SECRET_PLACEHOLDER;
  }
  for (const app of (realm.applications || [])) {
    app.clientSecret = SECRET_PLACEHOLDER;
  }
  return realm;
}

export async function add(req: Req, res: Res) {
  // Force-inject the caller as the sole administrator member. Without this,
  // an authenticated user could POST { members: [{ email: 'victim@x' }] }
  // and create a "phantom" realm owned by someone else (or themselves +
  // unwanted observers).
  const callerEmail = (req.user as AnyRecord)?.email;
  if (!callerEmail) {
    throw new ServiceError('authenticated user required to create realm', 401);
  }
  req.body.members = [
    {
      email: callerEmail,
      role: 'administrator',
      registered: true
    }
  ];

  // Name validation (trim, length cap, non-empty) — mirror update().
  req.body.name = validateStringField(req.body.name, 'name', {
    min: 1,
    max: 200,
    required: true,
    message: 'Όνομα: έως 200 χαρακτήρες.'
  });

  // Locale validation — update() already does this; add() previously only
  // failed via Mongoose schema validation as a generic 500.
  if (req.body.locale !== undefined) {
    validateEnum(req.body.locale, LOCALES, 'locale');
    req.body.locale = _normalizeLocale(req.body.locale);
  }

  // Round-2 audit L1/H6: add() must validate currency too (update() does at
  // line ~228). Without it a realm could be created with a non-ISO code that
  // later crashed the accounting Intl.NumberFormat (H5) and 422-locked every
  // subsequent settings PATCH (H6). Same enum, same surface as update().
  if (req.body.currency !== undefined) {
    validateCurrency(req.body.currency, 'currency');
  }

  // Same applications[].name guard as update(). A brand-new realm has no
  // stored applications, so every row in the payload counts as new.
  // (members needs no dedupe guard here — it is force-injected above.)
  _validateApplicationNames(req.body.applications, []);
  _validateRecordRentPayments(req.body);

  const newRealm: any = new Collections.Realm(req.body);

  _hasRequiredFields(newRealm);
  _isNameAlreadyTaken(newRealm, req.realms);

  if (newRealm.thirdParties?.gmail?.appPassword) {
    newRealm.thirdParties.gmail.appPassword = Crypto.encrypt(
      newRealm.thirdParties.gmail.appPassword
    );
  }

  if (newRealm.thirdParties?.smtp?.password) {
    newRealm.thirdParties.smtp.password = Crypto.encrypt(
      newRealm.thirdParties.smtp.password
    );
  }

  if (newRealm.thirdParties?.mailgun?.apiKey) {
    newRealm.thirdParties.mailgun.apiKey = Crypto.encrypt(
      newRealm.thirdParties.mailgun.apiKey
    );
  }

  if (newRealm.thirdParties?.b2?.applicationKey) {
    newRealm.thirdParties.b2.applicationKey = Crypto.encrypt(
      newRealm.thirdParties.b2.applicationKey
    );
  }

  if (newRealm.thirdParties?.b2?.keyId) {
    newRealm.thirdParties.b2.keyId = Crypto.encrypt(
      newRealm.thirdParties.b2.keyId
    );
  }

  if (newRealm.thirdParties?.smsGateway?.password) {
    newRealm.thirdParties.smsGateway.password = Crypto.encrypt(
      newRealm.thirdParties.smsGateway.password
    );
  }

  if (newRealm.thirdParties?.telegram?.botToken) {
    // (ALIVE) a new organisation's token is a new token: the same two refusals as a save
    const refused = await vetTelegramSave({
      realmId: newRealm._id,
      token: String(newRealm.thirdParties.telegram.botToken),
      tokenChanged: true,
      on: newRealm.thirdParties.telegram.selected === true,
      switchedOn: true,
      decrypt: Crypto.decrypt
    });
    if (refused) throw refusal(refused.text, refused.status);
    newRealm.thirdParties.telegram.botToken = Crypto.encrypt(
      newRealm.thirdParties.telegram.botToken
    );
  }

  for (const reader of (newRealm.thirdParties?.mailReaders || [])) {
    if (reader.clientSecret) {
      reader.clientSecret = Crypto.encrypt(reader.clientSecret);
    }
    if (reader.refreshToken) {
      reader.refreshToken = Crypto.encrypt(reader.refreshToken);
    }
  }

  res.json(_escapeSecrets(await newRealm.save()));
}

export async function update(req: Req, res: Res) {
  const gmailAppPasswordUpdated =
    !!req.body.thirdParties?.gmail?.appPasswordUpdated;
  validateEnum(req.body.locale, LOCALES, 'locale');
  req.body.locale = _normalizeLocale(req.body.locale);
  // Wave-21 C29-B1: validate currency against ISO-4217 subset. Letting an
  // arbitrary string through here causes Intl.NumberFormat to throw a
  // RangeError when the accounting CSV tries to format amounts with it,
  // surfacing as a generic 500 to the user.
  if (req.body.currency !== undefined) {
    validateCurrency(req.body.currency, 'currency');
  }
  validateArrayMaxLength(req.body.members, 50, 'members');

  // Wave-24 A8: companyInfo.capital was reaching Mongoose unvalidated.
  // "abc" → schema cast error 500 + "headers already sent" log because the
  // error fires after .save() partially serializes a response.
  if (req.body.companyInfo?.capital !== undefined && req.body.companyInfo.capital !== '') {
    validateFiniteNumber(req.body.companyInfo.capital, 'companyInfo.capital', {
      min: 0,
      max: 1e15
    });
  }

  // Wave-24 B8: members[].email was accepted as any string ("not-an-email").
  // Validate before the dedup pass so a bad email surfaces the field name.
  if (Array.isArray(req.body.members)) {
    for (let i = 0; i < req.body.members.length; i++) {
      const m = req.body.members[i];
      if (m?.email !== undefined && m.email !== null && m.email !== '') {
        if (typeof m.email !== 'string' || !EMAIL_RE.test(m.email.trim())) {
          throw new ServiceError(
            `members[${i}].email is not a valid email`,
            422
          );
        }
      }
    }
  }

  // The BILLING identity fields reached Mongoose completely unvalidated. Measured
  // against the live API before this guard: POST /buildings persisted
  // iban "NOTANIBAN", phone "abc-not-a-phone" and a non-numeric postcode, and the
  // realm's own billing block had the same hole. It matters most for the IBAN: it
  // renders as the pay-to account on every receipt and invoice PDF, so a garbage
  // value means the tenant pays into nothing and the landlord finds out from the
  // missing money. The client now refuses these too (utils/fieldvalidators.js),
  // but the client is not the boundary — this endpoint is callable directly.
  if (
    req.body.bankInfo?.iban !== undefined &&
    req.body.bankInfo.iban !== null &&
    String(req.body.bankInfo.iban).trim() !== '' &&
    !isValidIBAN(String(req.body.bankInfo.iban).trim())
  ) {
    throw new ServiceError('bankInfo.iban is not a valid IBAN', 422);
  }
  if (Array.isArray(req.body.addresses)) {
    for (let i = 0; i < req.body.addresses.length; i++) {
      const zip = req.body.addresses[i]?.zipCode;
      if (zip !== undefined && zip !== null && String(zip).trim() !== '') {
        if (!isValidGreekPostalCode(String(zip).trim())) {
          throw new ServiceError(
            `addresses[${i}].zipCode must be 5 digits`,
            422
          );
        }
      }
    }
  }

  // Wave-21 C29-B2: dedupe members by email (case-insensitive). Without
  // this, a payload [{X,admin},{X,admin}] persists both rows, polluting
  // the access list. Conflicting roles resolve to administrator > renter.
  const memberRoleCollisions = new Set<string>();
  if (Array.isArray(req.body.members)) {
    const ROLE_RANK: Record<string, number> = {
      administrator: 2,
      renter: 1,
      tenant: 0
    };
    const byEmail = new Map<string, AnyRecord>();
    for (const member of req.body.members as AnyRecord[]) {
      if (!member?.email || typeof member.email !== 'string') continue;
      const key = member.email.trim().toLowerCase();
      if (!key) continue;
      const existing = byEmail.get(key);
      if (!existing) {
        byEmail.set(key, { ...member, email: member.email.trim() });
        continue;
      }
      // The rank collapse below is a silent ROLE CHANGE when the
      // two colliding rows disagree. "ADMIN@x" as administrator landing next to
      // the stored "admin@x" as renter promoted that renter with no error and no
      // new row in the list; the reverse order discarded the submitted row and
      // still looked like a success. Record the collision — it is rejected after
      // the realm is loaded, unless the realm already stores both variants.
      if (String(existing.role || '') !== String(member.role || '')) {
        memberRoleCollisions.add(key);
      }
      const existingRank = ROLE_RANK[String(existing.role || '')] ?? -1;
      const incomingRank = ROLE_RANK[String(member.role || '')] ?? -1;
      if (incomingRank > existingRank) {
        byEmail.set(key, { ...member, email: member.email.trim() });
      }
    }
    req.body.members = Array.from(byEmail.values());
  }

  _validateApplicationNames(req.body.applications, req.realm?.applications || []);
  if (req.body.name !== undefined) {
    req.body.name = validateStringField(req.body.name, 'name', {
      min: 1,
      max: 200,
      required: true,
      message: 'Όνομα: έως 200 χαρακτήρες.'
    });
  }

  // Type-guard the `selected` flag on every third-party provider before the
  // deep-merge below. Without this a payload like
  // `thirdParties.smsGateway.selected = "true"` (string) or {$ne:false} would
  // be persisted verbatim and downstream `if (selected)` checks would behave
  // unexpectedly across services that read this config.
  const PROVIDERS = [
    'gmail',
    'smtp',
    'mailgun',
    'b2',
    'smsGateway',
    'telegram'
  ] as const;
  for (const p of PROVIDERS) {
    const sel = req.body.thirdParties?.[p]?.selected;
    if (sel !== undefined && typeof sel !== 'boolean') {
      throw new ServiceError(
        `thirdParties.${p}.selected must be a boolean`,
        422
      );
    }
  }
  _validateRecordRentPayments(req.body);

  const smtpPasswordUpdated = !!req.body.thirdParties?.smtp?.passwordUpdated;
  const mailgunApiKeyUpdated = !!req.body.thirdParties?.mailgun?.apiKeyUpdated;
  const b2KeyIdUpdated = !!req.body.thirdParties?.b2?.keyIdUpdated;
  const b2ApplicationKeyUpdated =
    !!req.body.thirdParties?.b2?.applicationKeyUpdated;

  if (req.realm!._id !== req.body?._id) {
    throw new ServiceError(
      'only current selected organization can be updated',
      403
    );
  }

  if ((req.user as AnyRecord).role !== 'administrator') {
    throw refusal('Ο ρόλος σας δεν επιτρέπει αυτή την αλλαγή.', 403);
  }

  const previousRealm: any = await Collections.Realm.findOne({
    _id: req.body._id
  });

  if (!previousRealm) {
    throw new ServiceError('organization not found', 404);
  }

  // Paired with the collision bookkeeping above: reject a
  // payload that names the same person twice in different case with different
  // roles, rather than letting the rank collapse promote or demote them
  // silently. Collisions the realm ALREADY stores are exempt — a legacy realm
  // holding both 'a@x' and 'A@x' would otherwise 422-lock on every unrelated
  // settings save; those keep collapsing as before, which cleans the row up.
  if (memberRoleCollisions.size) {
    const preExisting = new Set<string>();
    const seen = new Set<string>();
    for (const m of (previousRealm.members || []) as AnyRecord[]) {
      const key = String(m?.email || '')
        .trim()
        .toLowerCase();
      if (!key) continue;
      if (seen.has(key)) preExisting.add(key);
      seen.add(key);
    }
    const introduced = Array.from(memberRoleCollisions).filter(
      (key) => !preExisting.has(key)
    );
    if (introduced.length) {
      throw new ServiceError(
        `members contains the same email more than once with different roles (email addresses are case-insensitive): ${introduced.join(', ')}`,
        422
      );
    }
  }

  // Deep-merge thirdParties so a PATCH that touches a single provider does
  // not wipe configuration for the others. Previously a body containing
  // only `thirdParties.gmail = {...}` would replace the whole subtree and
  // erase smtp/mailgun/b2/smsGateway settings that the user never touched.
  const previousObj = previousRealm.toObject();
  // Per-PROVIDER merge, not a top-level spread. The client disables a channel by
  // sending just `{selected:false}`; a shallow spread would replace the whole
  // provider object and delete its stored AES ciphertext, which is recoverable
  // only from the provider. Merging per key keeps the credential while the
  // channel goes dark (every reader gates on `selected === true`).
  // mailReaders is an ARRAY — replace it wholesale, never key-merge.
  const _mergeThirdParties = (prev: AnyRecord, next: AnyRecord): AnyRecord => {
    const out: AnyRecord = { ...(prev || {}) };
    for (const [k, v] of Object.entries(next || {})) {
      if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
        out[k] = { ...out[k], ...v };
      } else {
        out[k] = v;
      }
    }
    return out;
  };
  const updatedRealm: AnyRecord = {
    ...previousObj,
    ...req.body,
    thirdParties: req.body.thirdParties
      ? _mergeThirdParties(previousObj.thirdParties || {}, req.body.thirdParties)
      : previousObj.thirdParties
  };

  _hasRequiredFields(updatedRealm);
  if (
    updatedRealm.name.trim().toLowerCase() !==
    req.realm!.name.trim().toLowerCase()
  ) {
    _isNameAlreadyTaken(updatedRealm, req.realms);
  }

  if (req.body.thirdParties?.gmail) {
    logger.debug('realm update with Gmail third party emailer');
    if (gmailAppPasswordUpdated) {
      updatedRealm.thirdParties.gmail.appPassword = Crypto.encrypt(
        req.body.thirdParties.gmail.appPassword
      );
    } else {
      updatedRealm.thirdParties.gmail.appPassword =
        previousRealm.thirdParties.gmail?.appPassword;
    }
  }

  if (req.body.thirdParties?.smtp) {
    logger.debug('realm update with SMTP third party emailer');
    if (smtpPasswordUpdated) {
      updatedRealm.thirdParties.smtp.password = Crypto.encrypt(
        req.body.thirdParties.smtp.password
      );
    } else {
      updatedRealm.thirdParties.smtp.password =
        previousRealm.thirdParties.smtp.password;
    }
  }

  if (req.body.thirdParties?.mailgun) {
    logger.debug('realm update with Mailgun third party emailer');
    if (mailgunApiKeyUpdated) {
      updatedRealm.thirdParties.mailgun.apiKey = Crypto.encrypt(
        req.body.thirdParties.mailgun.apiKey
      );
    } else {
      updatedRealm.thirdParties.mailgun.apiKey =
        previousRealm.thirdParties.mailgun.apiKey;
    }
  }

  if (req.body.thirdParties?.b2) {
    if (b2KeyIdUpdated) {
      updatedRealm.thirdParties.b2.keyId = Crypto.encrypt(
        req.body.thirdParties.b2.keyId
      );
    } else {
      updatedRealm.thirdParties.b2.keyId = previousRealm.thirdParties.b2.keyId;
    }

    if (b2ApplicationKeyUpdated) {
      updatedRealm.thirdParties.b2.applicationKey = Crypto.encrypt(
        req.body.thirdParties.b2.applicationKey
      );
    } else {
      updatedRealm.thirdParties.b2.applicationKey =
        previousRealm.thirdParties.b2.applicationKey;
    }
  }

  if (req.body.thirdParties?.smsGateway) {
    const smsPasswordUpdated = !!req.body.thirdParties.smsGateway.passwordUpdated;
    const previousSmsPassword = previousRealm.thirdParties?.smsGateway?.password;
    const incomingSmsPassword = req.body.thirdParties.smsGateway.password;
    // Only encrypt when there is actually something to encrypt.
    // Crypto.encrypt(undefined) throws a raw TypeError from cipher.update
    // (crypto.ts:34) — NOT a ServiceError — so it surfaced as a 500 and made the
    // whole Third-Parties tab unsaveable. Reachable since the form began sending
    // `{selected:false}` instead of `null` on switch-off: the `if` above is now
    // truthy for a realm that has no stored SMS password, while `password` is
    // undefined. Sibling providers already guard this (telegram tests `botToken
    // ? … : ''`); this one did not because the old `null` made it unreachable.
    if (smsPasswordUpdated || (!previousSmsPassword && incomingSmsPassword)) {
      updatedRealm.thirdParties.smsGateway.password =
        Crypto.encrypt(incomingSmsPassword);
    } else {
      updatedRealm.thirdParties.smsGateway.password = previousSmsPassword || '';
    }
  }

  // (ALIVE) the token as it will be stored, in clear, and whether this save changes it or
  // switches Telegram on: what the two refusals and the bot's recorded state depend on
  let telegramToken = '';
  let telegramTokenChanged = false;
  // (ALIVE A7) a token of ANOTHER bot: the stored offset is the old bot's sequence of update ids
  let telegramBotChanged = false;
  const telegramWasOn = previousRealm.thirdParties?.telegram?.selected === true;
  if (req.body.thirdParties?.telegram) {
    const botTokenUpdated = !!req.body.thirdParties.telegram.botTokenUpdated;
    const previousBotToken = previousRealm.thirdParties?.telegram?.botToken;
    let previousClear = '';
    if (previousBotToken) {
      try {
        previousClear = Crypto.decrypt(previousBotToken);
      } catch {
        // unreadable: any token typed is a change
      }
    }
    const typed = req.body.thirdParties.telegram.botToken;
    // the dots the form shows for a stored token are not a token: the stored one is kept
    if ((botTokenUpdated || !previousBotToken) && !(previousBotToken && typed === SECRET_PLACEHOLDER)) {
      updatedRealm.thirdParties.telegram.botToken = typed
        ? Crypto.encrypt(typed)
        : '';
      telegramToken = typed ? String(typed) : '';
      telegramTokenChanged = !!typed && telegramToken !== previousClear;
      telegramBotChanged = telegramTokenChanged && botIdOf(telegramToken) !== botIdOf(previousClear);
    } else {
      updatedRealm.thirdParties.telegram.botToken = previousBotToken;
      telegramToken = previousClear;
    }
  }
  const telegramOn = updatedRealm.thirdParties?.telegram?.selected === true;
  if (req.body.thirdParties?.telegram) {
    const refused = await vetTelegramSave({
      realmId: previousRealm._id,
      token: telegramToken,
      tokenChanged: telegramTokenChanged,
      on: telegramOn,
      switchedOn: telegramOn && !telegramWasOn,
      decrypt: Crypto.decrypt
    });
    if (refused) throw refusal(refused.text, refused.status);
  }

  // Mail readers (inbox auto-detect). Encrypt clientSecret/refreshToken when the
  // client flags them updated (or no prior value); otherwise carry the prior
  // encrypted value forward by matching the previous reader on email. Same
  // secret-preservation pattern as gmail/smtp/mailgun/b2/sms above so re-saving
  // the form (which sends masked placeholders) never double-encrypts or wipes a
  // secret the user did not retype.
  if (req.body.thirdParties?.mailReaders) {
    const prevReaders = previousRealm.thirdParties?.mailReaders || [];
    const prevByEmail = new Map(
      prevReaders.map((r: AnyRecord) => [String(r.email || ''), r])
    );
    updatedRealm.thirdParties.mailReaders = (
      req.body.thirdParties.mailReaders || []
    ).map((reader: AnyRecord) => {
      const prev: AnyRecord = (prevByEmail.get(String(reader.email || '')) ||
        {}) as AnyRecord;
      const out: AnyRecord = {
        provider: reader.provider || 'gmail',
        email: reader.email,
        clientId: reader.clientId,
        label: reader.label || ''
      };
      // audit-2026-07: NEVER encrypt the literal mask placeholder. If the user
      // edits a reader's EMAIL but leaves the masked secret, the email-keyed
      // `prev` lookup misses → the *Updated flag path would encrypt
      // '**********' and destroy the real secret. Guard on the value itself so
      // no flag/index/email-match combination can corrupt a secret the user
      // did not actually retype: a placeholder means "keep the prior value".
      const keepSecret = (
        incoming: string,
        updated: boolean,
        prevVal: string
      ): string => {
        if (incoming === SECRET_PLACEHOLDER) return prevVal || '';
        if (updated || !prevVal) return incoming ? Crypto.encrypt(incoming) : '';
        return prevVal;
      };
      out.clientSecret = keepSecret(
        reader.clientSecret,
        !!reader.clientSecretUpdated,
        prev.clientSecret
      );
      out.refreshToken = keepSecret(
        reader.refreshToken,
        !!reader.refreshTokenUpdated,
        prev.refreshToken
      );
      return out;
    });
  }

  // Only fetch accounts that match realm member emails (not ALL accounts)
  const memberEmails = updatedRealm.members.map((m: AnyRecord) => m.email).filter(Boolean);
  const dbAccounts: AnyRecord[] = await Collections.Account.find({
    email: { $in: memberEmails }
  }, { email: 1, firstname: 1, lastname: 1 }).lean();
  const usernameMap = (dbAccounts as AnyRecord[]).reduce(
    (acc: AnyRecord, { email, firstname, lastname }: AnyRecord) => {
      acc[email] = `${firstname} ${lastname}`;
      return acc;
    },
    {}
  );

  updatedRealm.members.forEach((member: AnyRecord) => {
    const name = usernameMap[member.email];
    member.name = name || '';
    member.registered = !!name;
  });

  const prevAppcredzMap: AnyRecord = {};
  req.realm!.applications.reduce((acc: AnyRecord, app: AnyRecord) => {
    acc[app.clientId] = app;
    return acc;
  }, prevAppcredzMap);

  updatedRealm.applications = updatedRealm.applications.map((app: AnyRecord) => {
    if (prevAppcredzMap[app.clientId]) {
      return prevAppcredzMap[app.clientId];
    }
    return app;
  });

  previousRealm.set(updatedRealm);
  // Mongoose throws VersionError when the document was modified between
  // findOne and save (optimistic concurrency control on __v). Surface that
  // as a 409 instead of leaking it as a generic 500.
  try {
    const saved = await previousRealm.save();
    if (telegramTokenChanged || (telegramOn && !telegramWasOn)) {
      await resetPollStatus(String(previousRealm._id), { offset: telegramBotChanged, botId: botIdOf(telegramToken) });
    }
    res.json(_escapeSecrets(saved));
  } catch (err: any) {
    if (err && err.name === 'VersionError') {
      throw refusal(
        'Ο οργανισμός τροποποιήθηκε από άλλο παράθυρο. Φορτώστε ξανά τη σελίδα και δοκιμάστε πάλι.',
        409
      );
    }
    throw err;
  }
}

export function one(req: Req, res: Res) {
  const realmId = req.params.id;
  if (!realmId) {
    logger.error('missing landlord id');
    throw new ServiceError('missing fields', 422);
  }

  const realm = req.realms.find(({ _id }: AnyRecord) => _id.toString() === realmId);
  if (!realm) {
    throw new ServiceError('landlord not found', 404);
  }

  res.json(_escapeSecrets(realm));
}

export function all(req: Req, res: Res) {
  res.json(req.realms.map((realm: AnyRecord) => _escapeSecrets(realm)));
}

export async function leaveRealm(req: Req, res: Res) {
  const realm = req.realm;
  if (!realm) {
    throw new ServiceError('organization not found', 404);
  }
  const email = (req.user as AnyRecord)?.email;
  if (!email) {
    throw new ServiceError('authenticated user required', 401);
  }

  // Pull the caller from the realm's members list.
  const updated: any = await Collections.Realm.findOneAndUpdate(
    { _id: realm._id, 'members.email': email },
    { $pull: { members: { email } } },
    { new: true }
  );

  if (!updated) {
    // Either the realm vanished or the caller wasn't a member of it.
    throw new ServiceError('not a member of this organization', 404);
  }

  // If pulling the caller would leave the realm without any administrators,
  // refuse and restore the membership. The check happens AFTER the pull so
  // we can read `updated.members` directly — the alternative (read first,
  // then pull) opens a TOCTOU race.
  const remainingAdmins = (updated.members || []).filter(
    (m: AnyRecord) => m.role === 'administrator'
  );
  if (remainingAdmins.length === 0) {
    await Collections.Realm.updateOne(
      { _id: realm._id },
      {
        $push: {
          members: {
            email,
            role: 'administrator',
            registered: true
          }
        }
      }
    );
    throw new ServiceError(
      'Cannot leave: you are the only administrator. Promote another member first.',
      422
    );
  }

  // PII: don't log the user's email. Realm + caller's principal id is
  // enough context for audit; emails in logs end up shipped to log-
  // aggregation infrastructure that may not have the same handling
  // contract as the user database.
  logger.info(`User left realm ${realm._id} (${realm.name})`);
  res.sendStatus(204);
}

export async function remove(req: Req, res: Res) {
  // Only an administrator may delete a realm. Without this check, any
  // authenticated user (including a renter on another realm) can call
  // DELETE /realms/:id and erase data.
  if ((req.user as AnyRecord)?.role !== 'administrator') {
    throw new ServiceError('forbidden', 403);
  }

  const realmId = req.params.id;
  if (!realmId) {
    throw new ServiceError('missing realm id', 422);
  }

  const realm = req.realms.find(
    ({ _id }: AnyRecord) => _id.toString() === realmId
  );
  if (!realm) {
    throw new ServiceError('organization not found', 404);
  }

  const tenantCount = await Collections.Tenant.countDocuments({ realmId });
  const propertyCount = await Collections.Property.countDocuments({ realmId });
  const leaseCount = await Collections.Lease.countDocuments({ realmId });
  const buildingCount = await Collections.Building.countDocuments({ realmId });

  const blockers: string[] = [];
  if (tenantCount > 0) blockers.push(`${tenantCount} tenant(s)`);
  if (propertyCount > 0) blockers.push(`${propertyCount} property/ies`);
  if (leaseCount > 0) blockers.push(`${leaseCount} lease(s)`);
  if (buildingCount > 0) blockers.push(`${buildingCount} building(s)`);

  if (blockers.length > 0) {
    throw new ServiceError(
      `Cannot delete organization: ${blockers.join(', ')} still exist. Remove them first.`,
      422
    );
  }

  await Collections.Template.deleteMany({ realmId });
  await Collections.Document.deleteMany({ realmId });
  await Collections.Email.deleteMany({ realmId });
  // Bills outlive tenants/properties (they may exist before any tenant is
  // attached), so we cascade-delete them here before the realm itself.
  await Collections.Bill.deleteMany({ realmId });
  await Collections.Realm.deleteOne({ _id: realmId });

  logger.info(`Realm ${realmId} (${realm.name}) deleted by ${(req.user as AnyRecord)?.email}`);

  res.sendStatus(204);
}

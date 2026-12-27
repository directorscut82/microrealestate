import * as accountingManager from './managers/accountingmanager.js';
import * as billManager from './managers/billmanager.js';
import databaseManager from './managers/databasemanager.js';
import * as buildingManager from './managers/buildingmanager.js';
import * as dashboardManager from './managers/dashboardmanager.js';
import * as emailManager from './managers/emailmanager.js';
import * as inboxManager from './managers/inboxmanager.js';
import * as leaseManager from './managers/leasemanager.js';
import * as occupantManager from './managers/occupantmanager.js';
import * as ownerManager from './managers/ownermanager.js';
import * as propertyManager from './managers/propertymanager.js';
import * as realmManager from './managers/realmmanager.js';
import * as rentManager from './managers/rentmanager.js';
import * as telegramStatus from './managers/telegramstatus.js';
import { Middlewares, Service, ServiceError } from '@microrealestate/common';
import express from 'express';
import multer from 'multer';
import { logger } from '@microrealestate/common';
import { parseImportedPdf } from './managers/pdfimportmanager.js';
import { nameForText } from './utils/nameForText.js';
import { refusal } from './utils/refusal.js';

// Simple in-memory rate limiter for upload endpoints (no external dep)
const uploadRateLimits = new Map<string, { count: number; resetAt: number }>();
const UPLOAD_RATE_WINDOW_MS = 60_000; // 1 minute
// 60 uploads/minute per user. Raised from 10 (dfb0e2d5, 2026-05-09) because a
// legitimate BULK import trips the old cap: importing N buildings fires 2N
// uploads (parse + ?confirmed=true), so 5 buildings alone = 10 = the entire
// old budget, and a following tenant batch 429s. A real from-scratch batch is
// ~16 PDFs (buildings ×2 + leases) ≈ 26 uploads; 60/min fits it with headroom
// while still bounding runaway/abusive upload loops.
const UPLOAD_RATE_MAX = 60; // 60 uploads per minute per user

// L12: periodic GC for the in-memory rate-limit map. Without this the
// map grew without bound — each unique key persisted forever even
// after its window expired, leaking ~120 bytes per (realmId, user)
// pair on every upload. The interval is short enough that an idle
// process cleans within minutes; unref() so it does not keep the
// Node event loop alive when the API is shutting down (tests / sigint).
const UPLOAD_RATE_GC_INTERVAL_MS = 5 * 60_000; // 5 minutes
function _uploadRateLimitsGc() {
  const now = Date.now();
  for (const [k, v] of uploadRateLimits) {
    if (now > v.resetAt) uploadRateLimits.delete(k);
  }
}
const _uploadRateLimitsGcTimer = setInterval(
  _uploadRateLimitsGc,
  UPLOAD_RATE_GC_INTERVAL_MS
);
if (typeof (_uploadRateLimitsGcTimer as any).unref === 'function') {
  (_uploadRateLimitsGcTimer as any).unref();
}

export { nameForText };

function uploadRateLimit(req: any, res: any, next: any) {
  // L12: assert realm presence before keying. A missing realm would
  // serialise to the literal string 'undefined:<email>', collapsing
  // every user with no resolved realm into a single bucket — which
  // both rate-limits unrelated users and is meaningless for
  // multi-tenant accounting.
  if (!req.realm?._id) {
    return res
      .status(400)
      .json({ message: 'organization context is required for uploads' });
  }
  const key = `${req.realm._id}:${req.user?.email || req.ip}`;
  const now = Date.now();
  const entry = uploadRateLimits.get(key);
  if (!entry || now > entry.resetAt) {
    uploadRateLimits.set(key, {
      count: 1,
      resetAt: now + UPLOAD_RATE_WINDOW_MS
    });
    return next();
  }
  if (entry.count >= UPLOAD_RATE_MAX) {
    return res.status(429).json({
      // answered here, not through the error handler: marked by hand
      el: true,
      message:
        'Έγιναν πολλά ανεβάσματα σε λίγο χρόνο. Δοκιμάστε ξανά σε ένα λεπτό.'
    });
  }
  entry.count++;
  return next();
}

// Verify uploaded file starts with PDF magic bytes
function verifyPdfContent(req: any, res: any, next: any) {
  const files = req.file ? [req.file] : req.files || [];
  for (const file of files) {
    if (file && file.buffer) {
      if (
        file.buffer.length < 4 ||
        file.buffer.slice(0, 4).toString() !== '%PDF'
      ) {
        // T3.P1.28: route the rejection through ServiceError so the
        // error envelope matches every other 422 in the API
        // (`{status, message}` via the central errorHandler). The
        // previous inline `res.status(422).json({message})` skipped
        // `status` and broke client error parsing for this one path.
        return next(
          new ServiceError(
            `Invalid PDF file content: ${nameForText(file.originalname) || 'unknown'}`,
            422
          )
        );
      }
    }
  }
  return next();
}

export default function routes(): express.Router {
  const { ACCESS_TOKEN_SECRET } = Service.getInstance().envConfig.getValues();
  const router = express.Router();
  router.use(
    Middlewares.needAccessToken(ACCESS_TOKEN_SECRET as string),
    Middlewares.checkOrganization(),
    Middlewares.notRoles(['tenant'])
  );

  // Write-guard: only `administrator` may mutate. `renter` is read-only,
  // `tenant` is already blocked above. Centralised here (rather than per-
  // route) to avoid drift — every new POST/PATCH/PUT/DELETE under /api/v2
  // automatically inherits the guard. GETs (and OPTIONS/HEAD) pass through.
  router.use((req, res, next) => {
    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'OPTIONS' || method === 'HEAD') {
      return next();
    }
    const role = (req as any).user?.role;
    // Service / application principals (no realm-scoped role) are unaffected.
    if (role && role !== 'administrator') {
      return res.status(403).json({
        status: 403,
        el: true,
        message: 'Ο ρόλος σας δεν επιτρέπει αυτή την αλλαγή.'
      });
    }
    return next();
  });

  const realmsRouter = express.Router();
  realmsRouter.get('/', Middlewares.asyncWrapper(realmManager.all as any));
  // Self-leave must be declared BEFORE the parameterized routes — otherwise
  // express matches '/:id' against 'me' and routes the DELETE to remove().
  realmsRouter.delete(
    '/me/membership',
    Middlewares.asyncWrapper(realmManager.leaveRealm as any)
  );
  realmsRouter.get('/:id', Middlewares.asyncWrapper(realmManager.one as any));
  realmsRouter.post('/', Middlewares.asyncWrapper(realmManager.add as any));
  realmsRouter.patch(
    '/:id',
    Middlewares.asyncWrapper(realmManager.update as any)
  );
  realmsRouter.delete(
    '/:id',
    Middlewares.asyncWrapper(realmManager.remove as any)
  );
  router.use('/realms', realmsRouter);

  // (ALIVE) the state of the organisation's bot, for the line in Settings › Third-parties
  router.get(
    '/telegram/status',
    Middlewares.asyncWrapper(telegramStatus.status as any)
  );

  const dashboardRouter = express.Router();
  dashboardRouter.get(
    '/',
    Middlewares.asyncWrapper(dashboardManager.all as any)
  );
  // Realm-wide ΕΠΙΣΚΟΠΗΣΗ page (the ">" drill-down off the Overview card).
  // :year is a 4-digit year; handler defaults to current year if absent/odd.
  dashboardRouter.get(
    '/overview/:year(\\d{4})',
    Middlewares.asyncWrapper(dashboardManager.overview as any)
  );
  router.use('/dashboard', dashboardRouter);

  const leasesRouter = express.Router();
  leasesRouter.get('/', Middlewares.asyncWrapper(leaseManager.all as any));
  leasesRouter.get('/:id', Middlewares.asyncWrapper(leaseManager.one as any));
  leasesRouter.post('/', Middlewares.asyncWrapper(leaseManager.add as any));
  leasesRouter.patch(
    '/:id',
    Middlewares.asyncWrapper(leaseManager.update as any)
  );
  leasesRouter.delete(
    '/:ids',
    Middlewares.asyncWrapper(leaseManager.remove as any)
  );
  router.use('/leases', leasesRouter);

  const occupantsRouter = express.Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
      if (file.mimetype === 'application/pdf') {
        cb(null, true);
      } else {
        cb(new ServiceError('Only PDF files are allowed', 422));
      }
    }
  });
  occupantsRouter.post(
    '/import-pdf',
    uploadRateLimit,
    upload.single('pdf') as any,
    verifyPdfContent,
    Middlewares.asyncWrapper(parseImportedPdf as any)
  );
  // PDF-import-as-lease-extension. Body is the parsed PDF (same shape
  // parseImportedPdf returns); server snapshots existing root lease window
  // into leaseHistory[] before overwriting with the new declaration.
  occupantsRouter.post(
    '/:id/extend-lease',
    Middlewares.asyncWrapper(occupantManager.extendLease as any)
  );
  occupantsRouter.get(
    '/',
    Middlewares.asyncWrapper(occupantManager.all as any)
  );
  occupantsRouter.put(
    '/:id/archive',
    Middlewares.asyncWrapper(occupantManager.archive as any)
  );
  occupantsRouter.put(
    '/:id/unarchive',
    Middlewares.asyncWrapper(occupantManager.unarchive as any)
  );
  occupantsRouter.get(
    '/:id',
    Middlewares.asyncWrapper(occupantManager.one as any)
  );
  occupantsRouter.post(
    '/',
    Middlewares.asyncWrapper(occupantManager.add as any)
  );
  occupantsRouter.patch(
    '/:id',
    Middlewares.asyncWrapper(occupantManager.update as any)
  );
  occupantsRouter.delete(
    '/:ids',
    Middlewares.asyncWrapper(occupantManager.remove as any)
  );
  router.use('/tenants', occupantsRouter);

  const rentsRouter = express.Router();
  rentsRouter.patch(
    '/payment/:id/:term',
    Middlewares.asyncWrapper(rentManager.updateByTerm as any)
  );
  // Wave-26 round-3r: bulk express-payment. Body shape:
  //   { items: [{ tenantId, term, monthly?: bool, previousBalance?: bool }] }
  // Server resolves each item against the live rent (computes monthly /
  // prev-balance amounts), applies the payment, returns counts.
  rentsRouter.post(
    '/express',
    Middlewares.asyncWrapper(rentManager.bulkExpressPayment as any)
  );
  rentsRouter.get(
    '/tenant/:id',
    Middlewares.asyncWrapper(rentManager.rentsOfOccupant as any)
  );
  rentsRouter.get(
    '/tenant/:id/:term',
    Middlewares.asyncWrapper(rentManager.rentOfOccupantByTerm as any)
  );
  rentsRouter.get(
    '/:year/:month',
    Middlewares.asyncWrapper(rentManager.all as any)
  );
  router.use('/rents', rentsRouter);

  const propertiesRouter = express.Router();
  propertiesRouter.get(
    '/',
    Middlewares.asyncWrapper(propertyManager.all as any)
  );
  propertiesRouter.get(
    '/:id',
    Middlewares.asyncWrapper(propertyManager.one as any)
  );
  propertiesRouter.get(
    '/:id/expenses',
    Middlewares.asyncWrapper(propertyManager.getExpenses as any)
  );
  propertiesRouter.post(
    '/',
    Middlewares.asyncWrapper(propertyManager.add as any)
  );
  propertiesRouter.patch(
    '/:id',
    Middlewares.asyncWrapper(propertyManager.update as any)
  );
  propertiesRouter.delete(
    '/:ids',
    Middlewares.asyncWrapper(propertyManager.remove as any)
  );
  router.use('/properties', propertiesRouter);

  const buildingsRouter = express.Router();
  buildingsRouter.post(
    '/import-pdf',
    uploadRateLimit,
    upload.single('pdf') as any,
    verifyPdfContent,
    Middlewares.asyncWrapper(buildingManager.importFromE9 as any)
  );
  buildingsRouter.get(
    '/',
    Middlewares.asyncWrapper(buildingManager.all as any)
  );
  buildingsRouter.get(
    '/:id',
    Middlewares.asyncWrapper(buildingManager.one as any)
  );
  buildingsRouter.post(
    '/',
    Middlewares.asyncWrapper(buildingManager.add as any)
  );
  buildingsRouter.patch(
    '/:id',
    Middlewares.asyncWrapper(buildingManager.update as any)
  );
  buildingsRouter.delete(
    '/:ids',
    Middlewares.asyncWrapper(buildingManager.remove as any)
  );
  // Units
  buildingsRouter.post(
    '/:id/units',
    Middlewares.asyncWrapper(buildingManager.addUnit as any)
  );
  buildingsRouter.patch(
    '/:id/units/:unitId',
    Middlewares.asyncWrapper(buildingManager.updateUnit as any)
  );
  buildingsRouter.delete(
    '/:id/units/:unitId',
    Middlewares.asyncWrapper(buildingManager.removeUnit as any)
  );
  // Monthly charges
  buildingsRouter.post(
    '/:id/units/:unitId/charges',
    Middlewares.asyncWrapper(buildingManager.addMonthlyCharge as any)
  );
  buildingsRouter.patch(
    '/:id/units/:unitId/charges/:chargeId',
    Middlewares.asyncWrapper(buildingManager.updateMonthlyCharge as any)
  );
  buildingsRouter.delete(
    '/:id/units/:unitId/charges/:chargeId',
    Middlewares.asyncWrapper(buildingManager.removeMonthlyCharge as any)
  );
  // Expenses
  buildingsRouter.post(
    '/:id/expenses',
    Middlewares.asyncWrapper(buildingManager.addExpense as any)
  );
  buildingsRouter.patch(
    '/:id/expenses/:expenseId',
    Middlewares.asyncWrapper(buildingManager.updateExpense as any)
  );
  buildingsRouter.delete(
    '/:id/expenses/:expenseId',
    Middlewares.asyncWrapper(buildingManager.removeExpense as any)
  );
  // What «Τερματισμός από τον τρέχοντα μήνα» would set (the delete dialog asks it)
  buildingsRouter.get(
    '/:id/expenses/:expenseId/ending',
    Middlewares.asyncWrapper(buildingManager.expenseEnding as any)
  );
  // Contractors
  buildingsRouter.post(
    '/:id/contractors',
    Middlewares.asyncWrapper(buildingManager.addContractor as any)
  );
  // Monthly statement (batch distribution of expenses to units for a given month)
  buildingsRouter.post(
    '/:id/monthly-statement',
    Middlewares.asyncWrapper(buildingManager.saveMonthlyStatement as any)
  );
  // Per-recipient expense breakdown for a term (who is charged what).
  buildingsRouter.get(
    '/:id/expense-breakdown',
    Middlewares.asyncWrapper(buildingManager.getExpenseBreakdown as any)
  );
  // Mark an owner-side monthly expense paid / unpaid (drives the Overview
  // "owner expenses paid vs unpaid" progress tile).
  buildingsRouter.patch(
    '/:id/owner-expense/:ownerExpenseId/paid',
    Middlewares.asyncWrapper(buildingManager.setOwnerExpensePaid as any)
  );
  // §5: record a voluntary contribution toward the building's Αχρέωτα.
  buildingsRouter.post(
    '/:id/uncollected-payment',
    Middlewares.asyncWrapper(buildingManager.addUncollectedPayment as any)
  );
  buildingsRouter.patch(
    '/:id/contractors/:contractorId',
    Middlewares.asyncWrapper(buildingManager.updateContractor as any)
  );
  buildingsRouter.delete(
    '/:id/contractors/:contractorId',
    Middlewares.asyncWrapper(buildingManager.removeContractor as any)
  );
  // Repairs
  buildingsRouter.post(
    '/:id/repairs',
    Middlewares.asyncWrapper(buildingManager.addRepair as any)
  );
  buildingsRouter.patch(
    '/:id/repairs/:repairId',
    Middlewares.asyncWrapper(buildingManager.updateRepair as any)
  );
  buildingsRouter.delete(
    '/:id/repairs/:repairId',
    Middlewares.asyncWrapper(buildingManager.removeRepair as any)
  );
  router.use('/buildings', buildingsRouter);

  // Owners — owner-debt ledger (καταβολές ιδιοκτητών). Owners are aggregated
  // across buildings from units[].owners[]; their liabilities are the
  // buildings' ownerMonthlyExpenses[] rows, settled via owner payments.
  const ownersRouter = express.Router();
  ownersRouter.get('/', Middlewares.asyncWrapper(ownerManager.all as any));
  ownersRouter.get(
    '/:ownerKey',
    Middlewares.asyncWrapper(ownerManager.one as any)
  );
  ownersRouter.patch(
    '/:ownerKey/contact',
    Middlewares.asyncWrapper(ownerManager.updateContact as any)
  );
  ownersRouter.post(
    '/:ownerKey/payment',
    Middlewares.asyncWrapper(ownerManager.pay as any)
  );
  router.use('/owners', ownersRouter);

  // Bills
  // Bill-specific multer: accepts PDF + images (separate from the E9/AADE
  // `upload` instance which must stay PDF-only). 15MB per file admits a
  // multi-page CamScanner bundle (the real 14-page scan is ~7MB; the largest
  // single split bill is ~845KB).
  //
  // AGGREGATE CAP IS SEPARATE AND NECESSARY. multer's `fileSize` is enforced
  // PER PART — it has no total-request option — so `fileSize × files` alone
  // permits 20 × 15MB = 300MB of memoryStorage buffering in ONE request, and the
  // api container is capped at 384MiB while the warm OCR session is ~239MB
  // resident (billparser/ocr.ts). That combination OOM-kills the container, which
  // takes down rents/tenants/dashboard for every realm and produces no 413 and no
  // log line. `billBatchByteCap` below rejects the request up-front instead.
  const uploadBill = multer({
    storage: multer.memoryStorage(),
    // fileSize bounds a SINGLE part; the batch total is bounded by
    // billBatchByteCap. files bounds the OCR fan-out (each file can be a
    // multi-page scan → per-page rasterize+OCR). Per-page work is additionally
    // capped in rasterizePdfToImages (MAX_PDF_PAGES).
    limits: { fileSize: 15 * 1024 * 1024, files: 20 },
    fileFilter: (_req: any, file: any, cb: any) => {
      const allowed = [
        'application/pdf',
        'image/jpeg',
        'image/png',
        'image/webp'
      ];
      if (allowed.includes(file.mimetype)) cb(null, true);
      else cb(refusal('Γίνονται δεκτά μόνο αρχεία PDF, JPG, PNG ή WEBP.', 422));
    }
  });

  // Reject an oversized BATCH before multer buffers a byte of it.
  //
  // multer enforces `fileSize` per PART only (it has no total-request option), so
  // the per-file cap alone permits 20 × 15MB = 300MB of memoryStorage in one
  // request. The api container is capped at 384MiB and the warm OCR session is
  // ~239MB resident, so that combination OOM-kills the container — killing every
  // realm's API, with no 413 and no log line, because the process dies rather
  // than erroring. Content-Length is checked first (cheap, and the browser always
  // sends it for a multipart upload); the real bill corpus is ~845KB per file and
  // ~7MB for a 14-page bundle, so 45MB leaves ample room for legitimate use while
  // keeping peak buffering well inside the container budget.
  const MAX_BILL_BATCH_BYTES = 45 * 1024 * 1024;
  function billBatchByteCap(req: any, _res: any, next: any) {
    const declared = Number(req.headers['content-length'] || 0);
    if (declared && declared > MAX_BILL_BATCH_BYTES) {
      return next(
        refusal(
          `Ο συνολικός όγκος των αρχείων υπερβαίνει τα ${Math.floor(
            MAX_BILL_BATCH_BYTES / (1024 * 1024)
          )}MB. Ανεβάστε λιγότερα αρχεία τη φορά.`,
          413
        )
      );
    }
    next();
  }

  function verifyBillContent(req: any, _res: any, next: any) {
    const files = req.file ? [req.file] : req.files || [];
    for (const file of files) {
      const h = file.buffer.subarray(0, 12);
      const isPdf = h.toString('ascii', 0, 4) === '%PDF';
      const isJpeg = h[0] === 0xff && h[1] === 0xd8;
      const isPng = h[0] === 0x89 && h.toString('ascii', 1, 4) === 'PNG';
      const isWebp =
        h.toString('ascii', 0, 4) === 'RIFF' &&
        h.toString('ascii', 8, 12) === 'WEBP';
      if (!isPdf && !isJpeg && !isPng && !isWebp) {
        return next(
          refusal(
            `Το περιεχόμενο του αρχείου «${
              nameForText(file.originalname) || 'unknown'
            }» δεν είναι PDF, JPG, PNG ή WEBP.`,
            422
          )
        );
      }
    }
    return next();
  }

  // Four arguments, so express treats it as an error handler of the route.
  const tooManyBillFiles = (err: any, _req: any, _res: any, next: any) =>
    next(
      err?.name === 'MulterError' &&
        (err.code === 'LIMIT_UNEXPECTED_FILE' ||
          err.code === 'LIMIT_FILE_COUNT')
        ? refusal(
            'Ανεβάσατε πάρα πολλά αρχεία μαζί. Ανεβάστε λιγότερα τη φορά.',
            422
          )
        : err
    );

  // Four arguments, so express treats it as an error handler of the route. multer's
  // text for a file above the limit is English: say it in Greek, with the status it had.
  const billFileTooBig = (err: any, _req: any, _res: any, next: any) =>
    next(
      err?.name === 'MulterError' && err.code === 'LIMIT_FILE_SIZE'
        ? refusal(
            'Ένα από τα αρχεία είναι πολύ μεγάλο για ανέβασμα (πάνω από 15 MB).',
            413
          )
        : err
    );

  const billsRouter = express.Router();
  billsRouter.get('/', Middlewares.asyncWrapper(billManager.list as any));
  billsRouter.get('/:id', Middlewares.asyncWrapper(billManager.one as any));
  billsRouter.post(
    '/parse',
    uploadRateLimit,
    billBatchByteCap,
    uploadBill.array('bills', 20) as any,
    tooManyBillFiles,
    billFileTooBig,
    verifyBillContent,
    Middlewares.asyncWrapper(billManager.parseBills as any)
  );
  billsRouter.post(
    '/confirm',
    Middlewares.asyncWrapper(billManager.confirmBills as any)
  );
  // Slice 6: receipts arrive as phone photos too, not just digital PDFs — use
  // the image-accepting uploadBill multer + magic-byte check (not PDF-only).
  billsRouter.post(
    '/payment-receipt',
    uploadRateLimit,
    billBatchByteCap,
    uploadBill.array('bills', 10) as any,
    tooManyBillFiles,
    billFileTooBig,
    verifyBillContent,
    Middlewares.asyncWrapper(billManager.parsePaymentReceipts as any)
  );
  billsRouter.post(
    '/confirm-payment',
    Middlewares.asyncWrapper(billManager.confirmPayment as any)
  );
  // Slice 6 Tier-2: re-capture a checksum-failed RF/IBAN via a Telegram re-shot.
  // start opens a session; the poller routes the next admin-chat photo to it;
  // the dialog polls :id until recovered/timeout.
  billsRouter.post(
    '/recapture/start',
    Middlewares.asyncWrapper(billManager.startRecapture as any)
  );
  billsRouter.get(
    '/recapture/:id',
    Middlewares.asyncWrapper(billManager.pollRecapture as any)
  );
  // Slice 5: archive a confirmed bill's source file to B2 (upload-dialog path).
  // Multipart because the source can't ride the 100kb JSON /confirm body.
  billsRouter.post(
    '/:id/attach-source',
    uploadRateLimit,
    billBatchByteCap,
    uploadBill.single('source') as any,
    verifyBillContent,
    Middlewares.asyncWrapper(billManager.attachBillSource as any)
  );
  billsRouter.delete(
    '/:id',
    Middlewares.asyncWrapper(billManager.remove as any)
  );
  router.use('/bills', billsRouter);

  // Inbox — bills that arrived via the Telegram bot (telegramInboxScanner),
  // pending confirm/dismiss from the notification bell.
  const inboxRouter = express.Router();
  inboxRouter.get('/', Middlewares.asyncWrapper(inboxManager.list as any));
  // Telegram document-import rehydration: the payload the dialog opens with,
  // and the original bytes its confirm step re-uses. Both realm-scoped reads.
  inboxRouter.get(
    '/:id/import-payload',
    Middlewares.asyncWrapper(inboxManager.getImportPayload as any)
  );
  inboxRouter.get(
    '/:id/original',
    Middlewares.asyncWrapper(inboxManager.getOriginal as any)
  );
  // Read-only voice-command validation samples (shadow mode) for the
  // settings/third-parties card. No confirm/dismiss — samples are a dataset.
  inboxRouter.get(
    '/voicesamples',
    Middlewares.asyncWrapper(inboxManager.listVoiceSamples as any)
  );
  inboxRouter.post(
    '/:id/confirm',
    Middlewares.asyncWrapper(inboxManager.confirm as any)
  );
  inboxRouter.post(
    '/:id/undo-confirm',
    Middlewares.asyncWrapper(inboxManager.undoConfirm as any)
  );
  inboxRouter.post(
    '/:id/dismiss',
    Middlewares.asyncWrapper(inboxManager.dismiss as any)
  );
  router.use('/inbox', inboxRouter);

  // Database backup/restore (admin only).
  // The /restore route accepts the entire backup payload as JSON, which can
  // easily exceed the global body-parser limit (default 100kb). Install a
  // per-route express.json with a 50mb cap so real backups aren't rejected
  // upfront with PayloadTooLargeError.
  const databaseRouter = express.Router();
  databaseRouter.use(databaseManager.requireAdmin);
  databaseRouter.get('/backup', databaseManager.backup);
  databaseRouter.post(
    '/restore',
    express.json({ limit: '50mb' }),
    databaseManager.restore
  );
  router.use('/database', databaseRouter);

  router.get(
    '/accounting/:year',
    Middlewares.asyncWrapper(accountingManager.all as any)
  );
  router.get(
    '/csv/tenants/incoming/:year',
    Middlewares.asyncWrapper(accountingManager.csv.incomingTenants as any)
  );
  router.get(
    '/csv/tenants/outgoing/:year',
    Middlewares.asyncWrapper(accountingManager.csv.outgoingTenants as any)
  );
  router.get(
    '/csv/settlements/:year',
    Middlewares.asyncWrapper(accountingManager.csv.settlements as any)
  );
  // OS4/OS6: owner-side settlements export (xlsx), twin of /csv/settlements.
  router.get(
    '/csv/owner-settlements/:year',
    Middlewares.asyncWrapper(accountingManager.csv.ownerSettlements as any)
  );

  const emailRouter = express.Router();
  emailRouter.post('/', Middlewares.asyncWrapper(emailManager.send as any));
  emailRouter.post(
    '/sms',
    Middlewares.asyncWrapper(emailManager.sendSmsOnly as any)
  );
  emailRouter.post(
    '/telegram',
    Middlewares.asyncWrapper(emailManager.sendTelegramNotification as any)
  );
  emailRouter.post(
    '/owners',
    Middlewares.asyncWrapper(emailManager.sendOwnerStatements as any)
  );
  emailRouter.post(
    '/owners/sms',
    Middlewares.asyncWrapper(emailManager.sendOwnerSms as any)
  );
  router.use('/emails', emailRouter);

  // Presence awareness — shows who else is viewing the same record
  const PRESENCE_TTL = 60;
  const VALID_PRESENCE_TYPES = [
    'tenant',
    'property',
    'lease',
    'realm',
    'building'
  ];

  // Lua script for atomic presence update (prevents read-modify-write race)
  const PRESENCE_LUA = `
    local key = KEYS[1]
    local email = ARGV[1]
    local name = ARGV[2]
    local now = tonumber(ARGV[3])
    local ttl = tonumber(ARGV[4])
    local raw = redis.call('GET', key)
    local viewers = raw and cjson.decode(raw) or {}
    viewers[email] = { name = name, email = email, ts = now }
    for e, v in pairs(viewers) do
      if now - v.ts > (ttl * 1000) then viewers[e] = nil end
    end
    redis.call('SETEX', key, ttl, cjson.encode(viewers))
    return cjson.encode(viewers)
  `;

  router.post(
    '/presence/:type/:id',
    Middlewares.asyncWrapper(async (req: any, res: any) => {
      const { type, id } = req.params;
      if (!VALID_PRESENCE_TYPES.includes(type)) {
        throw new ServiceError(`Invalid presence type: ${type}`, 422);
      }
      const redis = Service.getInstance().redisClient;
      if (!redis) {
        res.json([]);
        return;
      }
      try {
        const setKey = `presence:${req.realm._id}:${type}:${id}`;
        const member = req.realm.members?.find(
          (m: any) => m.email === req.user.email
        );
        const name = member?.name || req.user.email;
        const now = Date.now();
        const rawResult = (await (redis as any).eval(PRESENCE_LUA, {
          keys: [setKey],
          arguments: [req.user.email, name, String(now), String(PRESENCE_TTL)]
        })) as string;
        const viewers: Record<string, any> = rawResult
          ? JSON.parse(rawResult)
          : {};
        const result = Object.values(viewers)
          .filter((v: any) => v.email !== req.user.email)
          .map(({ name: n }: any) => ({ name: n }));
        res.json(result);
      } catch (error) {
        logger.error(`Presence POST error: ${error}`);
        res.json([]);
      }
    })
  );

  router.get(
    '/presence/:type/:id',
    Middlewares.asyncWrapper(async (req: any, res: any) => {
      const { type, id } = req.params;
      if (!VALID_PRESENCE_TYPES.includes(type)) {
        throw new ServiceError(`Invalid presence type: ${type}`, 422);
      }
      const redis = Service.getInstance().redisClient;
      if (!redis) {
        res.json([]);
        return;
      }
      try {
        const setKey = `presence:${req.realm._id}:${type}:${id}`;
        const raw = await redis.get(setKey);
        if (!raw) {
          res.json([]);
          return;
        }
        const viewers: Record<string, any> = JSON.parse(raw);
        const now = Date.now();
        const result = Object.values(viewers)
          .filter(
            (v: any) =>
              v.email !== req.user.email && now - v.ts < PRESENCE_TTL * 1000
          )
          .map(({ name: n }: any) => ({ name: n }));
        res.json(result);
      } catch (error) {
        logger.error(`Presence GET error: ${error}`);
        res.json([]);
      }
    })
  );

  const apiRouter = express.Router();
  apiRouter.use('/api/v2', router);

  return apiRouter;
}

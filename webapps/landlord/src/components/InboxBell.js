import {
  confirmInboxItem,
  dismissInboxItem,
  undoConfirmInboxItem,
  fetchBuildings,
  fetchInbox,
  QueryKeys
} from '../utils/restcalls';
import {
  LuAlertTriangle,
  LuBell,
  LuBuilding2,
  LuCalendarClock,
  LuCheck,
  LuCoins,
  LuFileText,
  LuFileWarning,
  LuHome,
  LuPlusCircle,
  LuReceipt,
  LuTimer,
  LuTrash2,
  LuWallet
} from 'react-icons/lu';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from './ui/select';
import {
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState
} from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { buildExpensePrefill, typedBill } from '../utils/billExpensePrefill';
import { amountToType, missingPartsOf, refusalText, refusalTitle } from '../utils/inboxReason';
import BillReadFields, { StoredFigures } from './buildings/BillReadFields';
import { bellMonthOf, cardState } from '../utils/monthBills';
import {
  BillDatesWarning,
  billDatesReason,
  CHARGE_SENTENCES,
  chargesStored,
  EXPENSE_SELECT,
  expenseOptionLabel,
  MonthChoice
} from './buildings/BillImportDialog';
import { Button } from './ui/button';
import ConfirmedBillCard, { recordedAs, UNDONE } from './ConfirmedBillCard';
import { KeptOnRents } from './buildings/ImportedBillCard';
import { ExpenseFormDialog } from './buildings/ExpenseFormDialog';
import { greekReasonOf } from '../utils/serverReason';
import { Label } from './ui/label';
import moment from 'moment';
import NumberFormat from './NumberFormat';
import { StoreContext } from '../store';
import { Switch } from './ui/switch';
import { termMonthYearAccusative } from '../utils/greekMonths';
import useTranslation from 'next-translate/useTranslation';

/*
 * InboxBell — U4/U5 (Slice 4). Built against an approved local mock
 * (inbox-bell-popover.html), which is NOT in the repo: the mockups render real
 * tenant/owner data and are gitignored. This comment is the surviving spec.
 *
 * Bell + count badge in the top bar; popover lists pending InboxItems (bills
 * that arrived at the Telegram bot, parsed server-side by
 * telegramInboxScanner). Three card states:
 *   - matched: parsed fields + «✓ Αντιστοιχεί» + charge toggle → Καταχώρηση
 *   - no-match: building/expense selects + «➕ Νέα δαπάνη» (full parity with
 *     the import dialog — reuses the extracted ExpenseFormDialog pre-filled
 *     from OCR)
 *   - unreadable (parseError): explanation + dismiss-only
 * A failed confirm (e.g. duplicate bill → 409) shows inline on the card; the
 * item stays pending so nothing is lost.
 * After «Καταχώρηση» the card turns into what was recorded — and, when the tenants
 * were charged, where each tenant's share went (ConfirmedBillCard) — until «Εντάξει».
 * It used to vanish with no message at all.
 */

// Provider → expense `type` used to live here as a second copy of
// BillImportDialog's map, beside a second copy of its allocation logic. Both now
// come from utils/billExpensePrefill.

// Provider code → display name. These are Greek utility brands; the Greek
// name is the correct render in every locale (approved mock shows «ΔΕΗ»,
// not the raw code «DEH»).
const PROVIDER_LABEL = {
  deh: 'ΔΕΗ',
  eydap: 'ΕΥΔΑΠ',
  epa: 'ΕΠΑ',
  nova: 'NOVA'
};

// BELL390: at 435 px and narrower the screen holds no 420 px panel (the panel: the screen less
// 8 px a side), and a row of a card that does not fit then wraps: a time goes under its title,
// buttons under their text, right-aligned. From 436 px every row is as it always was (at 1280 px
// a long title or the charge switch shares its row by wrapping inside it).
const WRAP_NARROW = 'max-[435px]:flex-wrap';
const RIGHT_NARROW = 'max-[435px]:ml-auto';
// On a narrow screen the building's select shows a long name whole on several lines, as the
// expense's does, instead of «…»; from 436 px it keeps its one line, as before.
const BUILDING_SELECT_NARROW =
  'max-[435px]:h-auto max-[435px]:min-h-10 max-[435px]:py-1.5 max-[435px]:text-left max-[435px]:[&>span]:line-clamp-none';

// Icon per server notice code — falls back to the bell for unknown codes so a
// future server-side code renders sensibly before the client catches up.
const NOTICE_ICON = {
  'lease-expiry': LuCalendarClock,
  'energy-cert': LuFileWarning,
  'bill-due': LuReceipt,
  'unpaid-rents': LuTimer,
  'deposit-unreturned': LuWallet,
  'holdover-lease': LuCoins,
  'unit-vacant': LuHome,
  'inbox-ttl': LuTrash2,
  // (EXEC-1b-B2) the bot's payment notices: an outcome to check in Rents, an outcome not told
  'bot-payment-unknown': LuAlertTriangle,
  'bot-payment-undeliverable': LuCoins
};
// (EXEC-1b-B2) the notices whose message is the bot's chat message, written one fact a line
const KEEPS_LINES = new Set(['bot-payment-unknown', 'bot-payment-undeliverable']);

// (BELL390) An amount of a notice's text as the server writes it: a figure («1.234,56»,
// «300,00», «300», «-50,00»), ONE plain space, «€» (noticeScanner `_eur`; the bot's notices
// write a no-break space, which never breaks). The character before it is kept apart so that
// the figure is never the tail of a word.
const NOTICE_AMOUNT = /(^|[^\p{L}\p{N}])([-−]?\d+(?:\.\d{3})*(?:,\d+)? €)/gu;
/**
 * A notice's text on a narrow screen, with each amount in a span that keeps the figure and its
 * «€» on one line (the narrow panel put «€» alone at the start of the next line). The text
 * itself (its `textContent`, a copy of it) is the server's; a text with no amount, and every
 * text on a wide screen, is the lone string it always was: a text cut into several nodes is
 * drawn a fraction of a pixel differently (the font's kerning and contextual forms stop at each
 * cut), so the spans exist only where they are needed.
 */
export function keepAmountsWhole(text, narrow) {
  if (!narrow) return text;
  const parts = [];
  let last = 0;
  for (const m of text.matchAll(NOTICE_AMOUNT)) {
    const at = m.index + m[1].length;
    if (at > last) parts.push(text.slice(last, at));
    parts.push(
      <span key={at} className="whitespace-nowrap">
        {m[2]}
      </span>
    );
    last = at + m[2].length;
  }
  if (!parts.length) return text;
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

/** (BELL390) true at 435 px and narrower, where the panel is narrower than its 420 px. */
function useNarrowScreen() {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const query = window.matchMedia('(max-width: 435px)');
    const update = () => setNarrow(query.matches);
    update();
    // (an old phone's browser has only the older pair of names: without this the hook would throw
    // there, and a throw in an effect takes the whole page down)
    if (query.addEventListener) query.addEventListener('change', update);
    else if (query.addListener) query.addListener(update);
    return () => {
      if (query.removeEventListener) query.removeEventListener('change', update);
      else if (query.removeListener) query.removeListener(update);
    };
  }, []);
  return narrow;
}

/*
 * NoticeCard — a kind:'notice' InboxItem. The message arrives server-composed
 * in Greek (the same string that went to Telegram), so it renders as-is, NOT
 * through t(). Only two actions exist: open the linked surface (when the
 * notice carries a link) and dismiss. Confirm/charge belong to bills only —
 * the server 422s a confirm on a notice.
 */
export function NoticeCard({ item, onGone, onNavigate }) {
  const { t } = useTranslation('common');
  const narrow = useNarrowScreen();
  const router = useRouter();
  const organization = router.query?.organization;
  const queryClient = useQueryClient();
  const [error, setError] = useState(null);

  const dismissMutation = useMutation({
    mutationFn: () => dismissInboxItem(item._id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [QueryKeys.INBOX] });
      onGone();
    },
    onError: (err) => {
      setError(
        greekReasonOf(err, { statuses: [403, 404] }) ||
          t('Something went wrong')
      );
    }
  });

  const Icon = NOTICE_ICON[item.notice?.code] || LuBell;
  // The server composes ONE Greek string per notice and sends it to BOTH
  // Telegram and this bell. Telegram has no icon column, so the writers prefix
  // an emoji (⏱ 💰 ⚠️ 💶 🔴 🗑 ⏳ 📜) to carry the same signal there. In the
  // bell that emoji lands right next to NOTICE_ICON's own glyph and reads as
  // two clocks side by side (user-reported). Strip a LEADING pictograph here —
  // client-side, so Telegram keeps its prefix — and let the icon do the work.
  // Anchored to the start and bounded to the first few chars so an emoji inside
  // the sentence (or a Greek/€ character) is never touched.
  const message = String(item.notice?.message || '').replace(
    /^[⌚-⏿■-➿⬀-⯿️\u{1F300}-\u{1FAFF}]{1,3}\s*/u,
    ''
  );
  // notice.link comes off a server document and is interpolated into an href.
  // Today every writer builds it from an ObjectId or a formatted term
  // (`/tenants/{id}`, `/rents/2026.07`) and no HTTP route can write a notice —
  // so this is not currently reachable. But "not reachable today" is one
  // refactor away from "reachable", and an href is the wrong place to find out:
  // a stored `javascript:…` or `//evil.example` would navigate off-app.
  // Accept only an app-relative single-slash path.
  const rawLink = item.notice?.link;
  const safeLink =
    typeof rawLink === 'string' && /^\/(?!\/)[A-Za-z0-9._~/-]*$/.test(rawLink)
      ? rawLink
      : null;
  const link = organization && safeLink ? `/${organization}${safeLink}` : null;

  return (
    <div className="p-4 space-y-2 border-b last:border-b-0">
      {/* The message gets the FULL width. The timestamp used to sit in this row
          and «λίγα δευτερόλεπτα πριν» is wide in Greek, so it squeezed a
          3-line message into 4 wrapped lines and read as part of the sentence.
          It now shares the action row, which is otherwise empty on the left. */}
      <div className="flex items-start gap-2.5">
        <Icon className="size-4 shrink-0 mt-0.5 text-muted-foreground" />
        {/* `leading-relaxed` + `break-words`: a digest notice is one long
            server-composed sentence («Απλήρωτα ενοίκια … : 8 — ΝΑΜΕ (524,00 €),
            …») that wrapped to 7 tight lines and read as a wall of text. The
            looser line-height makes it scannable; break-words stops a long
            unspaced token (an ΑΤΑΚ, an IBAN) from overflowing the 420px
            popover. A bot notice keeps its lines (the chat's message, one fact a
            line); every other notice is rendered as it always was. */}
        <div
          className={`min-w-0 flex-1 text-sm leading-relaxed text-ink break-words${
            KEEPS_LINES.has(item.notice?.code) ? ' whitespace-pre-line' : ''
          }`}
        >
          {keepAmountsWhole(message, narrow)}
        </div>
      </div>
      {error && (
        <div className="text-xs rounded-md bg-destructive/5 border border-destructive/30 p-2 text-destructive">
          {error}
        </div>
      )}
      <div className={`flex items-center justify-between gap-2 ${WRAP_NARROW}`}>
        <span className="text-[11px] text-muted-foreground">
          {moment(item.createdDate).fromNow()}
        </span>
        <div className={`flex items-center gap-2 ${RIGHT_NARROW}`}>
          <Button
            variant="ghost"
            size="sm"
            disabled={dismissMutation.isPending}
            onClick={() => {
              setError(null);
              dismissMutation.mutate();
            }}
          >
            {t('Dismiss')}
          </Button>
          {link && (
            <Link href={link} passHref legacyBehavior>
              <Button asChild size="sm" variant="secondary">
                {/* Close the popover on navigate. InboxBell is mounted in
                  Layout (outside the page component), so a client-side route
                  change does NOT unmount it — without this the 420px popover
                  stays portaled over the destination page. */}
                <a onClick={onNavigate}>{t('Open')}</a>
              </Button>
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}

/*
 * ImportDocCard — kind:'leaseImport' / 'e9Import'. Built against the approved
 * ASCII mock (2026-08-22, in-chat): title/summary lines from the
 * server-composed importDoc.summary, a classification line for leases, and
 * «Άνοιγμα» deep-linking to the page that mounts the REAL import dialog
 * (?inboxImport=<id> → useInboxImport → the same review the in-app upload
 * shows). No import logic lives here — this card is a doorway, so a wrong
 * classification can only cost a dismiss.
 */
const LEASE_CLASSIFICATION_LABEL = {
  extension: 'Επέκταση μίσθωσης υπάρχοντος ενοικιαστή',
  update: 'Ενημέρωση υπάρχοντος ενοικιαστή',
  new: 'Νέος ενοικιαστής',
  review: 'Πιθανός συνενοικιαστής υπάρχοντος ενοικιαστή, χρειάζεται έλεγχος'
};

export function ImportDocCard({ item, onGone, onNavigate }) {
  const { t } = useTranslation('common');
  const router = useRouter();
  const organization = router.query?.organization;
  const queryClient = useQueryClient();
  const [error, setError] = useState(null);

  const dismissMutation = useMutation({
    mutationFn: () => dismissInboxItem(item._id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [QueryKeys.INBOX] });
      onGone();
    },
    onError: (err) => {
      setError(
        greekReasonOf(err, { statuses: [403, 404] }) ||
          t('Something went wrong')
      );
    }
  });

  const isLease = item.kind === 'leaseImport';
  const Icon = isLease ? LuFileText : LuBuilding2;
  const summary = item.importDoc?.summary || {};
  const targetPath = isLease ? 'tenants' : 'buildings';
  const link = organization
    ? `/${organization}/${targetPath}?inboxImport=${item._id}`
    : null;

  // PROCESSING: the document arrived and the parser is still reading it. Same
  // shape as the bill processing card, named for what it is.
  if (item.status === 'processing') {
    return (
      <div
        className="p-4 space-y-2 border-b last:border-b-0"
        data-cy="inboxDocProcessing"
      >
        <div className="flex items-baseline gap-2">
          <span className="min-w-0 text-sm font-medium text-ink">
            {t('Reading the document…')}
          </span>
          <span className="shrink-0 text-[11px] border rounded px-1.5 text-muted-foreground">
            Telegram
          </span>
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="relative inline-block h-1.5 w-20 shrink-0 overflow-hidden rounded-full bg-muted">
            <span className="absolute inset-y-0 left-0 w-2/5 rounded-full bg-ink/70 motion-safe:animate-inbox-scan" />
          </span>
          <span className="min-w-0 truncate">
            {item.sourceFileName || t('File')}
          </span>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={dismissMutation.isPending}
            onClick={() => dismissMutation.mutate()}
          >
            {t('Dismiss')}
          </Button>
        </div>
      </div>
    );
  }

  // Unreadable: the parser refused — the parseError is server-composed Greek
  // naming what failed AND where to import manually.
  if (item.parseError) {
    return (
      <div className="p-4 space-y-2 border-b last:border-b-0">
        <div className={`flex items-baseline gap-2 ${WRAP_NARROW}`}>
          {/* Same uppercase as the pending card — the two are states of ONE
              card family and must not read as different kinds. */}
          <span className="text-sm font-medium uppercase text-muted-foreground">
            {isLease ? t('Lease declaration') : t('E9 declaration')}
          </span>
          <span className="text-[11px] border rounded px-1.5 text-muted-foreground">
            Telegram
          </span>
          <span className="ml-auto text-[11px] text-muted-foreground">
            {moment(item.createdDate).fromNow()}
          </span>
        </div>
        <div className="text-sm rounded-md bg-destructive/5 border border-destructive/30 p-2.5 text-destructive">
          {item.parseError}
        </div>
        {item.sourceFileName && (
          <div className="text-xs text-muted-foreground font-mono break-words">
            {item.sourceFileName}
          </div>
        )}
        <div className="flex justify-end">
          <Button
            variant="ghost"
            size="sm"
            disabled={dismissMutation.isPending}
            onClick={() => dismissMutation.mutate()}
          >
            {t('Dismiss')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="p-4 space-y-2 border-b last:border-b-0"
      data-cy="inboxDocCard"
    >
      <div className={`flex items-baseline gap-2 ${WRAP_NARROW}`}>
        <span className="text-sm font-semibold uppercase">
          {isLease ? t('Lease declaration') : t('E9 declaration')}
        </span>
        <span className="text-[11px] border rounded px-1.5 text-muted-foreground">
          Telegram
        </span>
        <span className="ml-auto text-[11px] text-muted-foreground">
          {moment(item.createdDate).fromNow()}
        </span>
      </div>
      <div className="flex items-start gap-2.5">
        <Icon className="size-4 shrink-0 mt-0.5 text-muted-foreground" />
        <div className="min-w-0 flex-1 space-y-0.5">
          {summary.title && (
            <div className="text-sm font-medium text-ink break-words">
              {summary.title}
            </div>
          )}
          {summary.subtitle && (
            <div className="text-xs text-muted-foreground break-words">
              {summary.subtitle}
            </div>
          )}
        </div>
      </div>
      {isLease && summary.classification && (
        <div className="flex items-center gap-1.5 rounded-md bg-success/10 text-success text-xs px-2.5 py-1.5">
          <LuCheck className="size-3.5 shrink-0" />
          <span>
            {LEASE_CLASSIFICATION_LABEL[summary.classification] ||
              summary.classification}
          </span>
        </div>
      )}
      {error && (
        <div className="text-xs rounded-md bg-destructive/5 border border-destructive/30 p-2 text-destructive">
          {error}
        </div>
      )}
      <div className={`flex items-center justify-between gap-2 ${WRAP_NARROW}`}>
        <span className="text-[11px] text-muted-foreground">
          {t('Nothing is imported until you review it.')}
        </span>
        <div className={`flex items-center gap-2 ${RIGHT_NARROW}`}>
          <Button
            variant="ghost"
            size="sm"
            disabled={dismissMutation.isPending}
            onClick={() => {
              setError(null);
              dismissMutation.mutate();
            }}
          >
            {t('Dismiss')}
          </Button>
          {link && (
            <Link href={link} passHref legacyBehavior>
              <Button asChild size="sm" variant="secondary">
                {/* Close the popover on navigate — InboxBell is mounted in
                    Layout, so a client-side route change does not unmount it. */}
                <a onClick={onNavigate}>{t('Open')}</a>
              </Button>
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}

// What the card of a file that could not be read says. A stored reason that already has
// its own instruction (a second sentence) is the whole text; a short one goes inside the
// sentence that says what to do next.
function unreadableText(parseError, t) {
  const text = String(parseError).trim();
  if (/\.\s+\S/.test(text)) {
    return text;
  }
  const reason = text.replace(/\.$/, '');
  return t(
    'The file could not be read: {{reason}}. Send a clearer shot to the bot or record the bill manually.',
    { reason: reason.charAt(0).toLocaleLowerCase('el') + reason.slice(1) }
  );
}

/**
 * What the bell refetches after it recorded a bill, or undid one: `charged` when tenants'
 * rents changed (a charge, a charge taken back).
 */
export function refreshAfterBill(queryClient, charged) {
  queryClient.invalidateQueries({ queryKey: [QueryKeys.INBOX] });
  queryClient.invalidateQueries({ queryKey: [QueryKeys.BILLS] });
  queryClient.invalidateQueries({ queryKey: [QueryKeys.BUILDINGS] });
  queryClient.invalidateQueries({ queryKey: [QueryKeys.DASHBOARD] });
  if (charged) {
    // Same set the import dialog invalidates after a tenant charge.
    queryClient.invalidateQueries({ queryKey: [QueryKeys.RENTS] });
    queryClient.invalidateQueries({ queryKey: [QueryKeys.TENANTS] });
    queryClient.invalidateQueries({ queryKey: [QueryKeys.OWNERS] });
    queryClient.invalidateQueries({ queryKey: [QueryKeys.ACCOUNTING] });
    queryClient.invalidateQueries({ queryKey: ['expense-breakdown'] });
    // C1 (destructive-write audit 2026-07): the bell is mounted on every
    // page, so a PropertyExpensesCard can be visible when a bill charge
    // lands. Its useFetchPropertyExpenses key was never invalidated, so it
    // kept pre-charge figures until navigation. Invalidate it here.
    queryClient.invalidateQueries({ queryKey: ['property-expenses'] });
  }
}

export function InboxCard({ item, buildings, onGone, onConfirmed }) {
  const { t, lang } = useTranslation('common');
  const queryClient = useQueryClient();
  const [assignment, setAssignment] = useState(null); // {buildingId, expenseId}
  const [charge, setCharge] = useState(false);
  // TWOBILLS: 'add' | 'replace' when the bill's month already holds a bill
  const [choice, setChoice] = useState(undefined);
  const [error, setError] = useState(null);
  const [createOpen, setCreateOpen] = useState(false);

  const parsed = useMemo(() => item.parsed || {}, [item.parsed]);
  // ALBUM: photos of the album with nothing of a bill kept as this bill's pages, said under the title
  // (the owner's answer, 02/01/2027); none, a missing field or a value that is no count: no line
  const riders = Math.floor(Number(item.photosWithoutBillDetails));
  const ridersLine =
    riders >= 1 ? (
      <div className="text-[11px] text-muted-foreground break-words" data-cy="inboxAlbumPhotos">
        {t('+{{count}} photos without bill details', { count: riders })}
      </div>
    ) : null;
  // BOTCARD: a ΔΕΗ bill read only in part (shown, not recorded here)
  // (not useFormatNumber: the card is drawn where no organisation is in the store, its tests too)
  const formatNumber = (n) =>
    new Intl.NumberFormat(lang === 'el' ? 'el-GR' : lang, { style: 'currency', currency: 'EUR' }).format(n);
  // AMOUNT-G-2: a photographed bill whose amount alone was not read is recorded here, its amount
  // typed on the card (utils/inboxReason `amountToType`, the api's rule)
  const toType = amountToType(item);
  const partial = missingPartsOf(item).length > 0 && !toType;
  const [typedText, setTypedText] = useState(undefined);
  const [priorText, setPriorText] = useState(undefined);
  const typed = toType ? typedBill(parsed.provider, typedText, priorText) : null;

  // A suggestion is only a MATCH when it names an expense. A κοινόχρηστος
  // shared-meter hit identifies the BUILDING but has no δαπάνη yet (the poller
  // returns expenseId:''), so it must render the no-match card — which offers the
  // building/expense selects and «Νέα δαπάνη» — rather than a green «Αντιστοιχεί»
  // with an empty expense name. `buildingId` below still consumes the suggestion,
  // so the building arrives pre-selected either way.
  const rawSuggestion = item.suggestedMatch;
  const match = rawSuggestion?.expenseId ? rawSuggestion : null;
  // ASSIGNMENT FIRST, suggestion second. The suggestion is a PROPOSAL; once the
  // landlord touches the select, their choice is the answer. Reading the
  // suggestion first made the shared-meter building unoverridable: picking
  // building C left `buildingId` on the suggested B, the select still listed B's
  // expenses, and confirm posted {buildingId: B, expenseId: <B's>} — the bill
  // charged a building the landlord never chose.
  //
  // KNOWN: what the card SENDS is what it SHOWS. `match` is the one decision (the green
  // line, or the selects below): while it shows a match the destination is the match's,
  // and a pick made while the card was asking is dropped (asking again, the selects are
  // empty); while it shows the selects, the destination is his pick.
  if (match && assignment) setAssignment(null);
  const buildingId = match
    ? match.buildingId
    : assignment?.buildingId || rawSuggestion?.buildingId || '';
  const expenseId = match ? match.expenseId : assignment?.expenseId || '';
  const selectedBuilding = (buildings || []).find(
    (b) => String(b._id) === String(buildingId)
  );
  // OUTOFRANGE-B1 (O3): an ended expense is offered too, unmarked, as in the window
  const expenseOptions = selectedBuilding?.expenses || [];
  // OUTOFRANGE-B1 R4: the dates sentence is said for the expense chosen NOW, by the window's
  // rule and words; the one stored at arrival (codes `bill-term-…`) spoke of the expense
  // suggested then, and is no longer printed. Every other stored warning prints as before.
  const chosenExpense =
    expenseOptions.find((e) => String(e._id) === String(expenseId)) || null;
  const datesReason = billDatesReason(chosenExpense, parsed.proposedTerm);
  const storedWarnings = (Array.isArray(item.warnings) ? item.warnings : []).filter(
    (w) => !String(w?.code || '').startsWith('bill-term-')
  );

  // What the month this bill lands on already holds: GET /inbox says it for the
  // suggested expense; a refusal (409) says it for the one the landlord picked (T6). A
  // copy is recorded by closing the item; another bill waits for the landlord's choice.
  const [occupiedAfter, setOccupiedAfter] = useState(null); // {buildingId, expenseId, amounts}
  const monthState = cardState(
    bellMonthOf(item, { match, buildingId, expenseId }, occupiedAfter),
    choice,
    { lane: 'bell', charge }
  );
  // R3 (review of AMOUNT-G-2): such a bill that is a COPY of a bill of its month is the card of a copy
  // of an accepted bill, as on `nas`: nothing to type; its «Καταχώρηση» closes it, nothing charged
  const typeHere = toType && !monthState.month.copy;
  // CARD-Q part 2: the copy of a bill stored with a TYPED amount and not charged: the card shows the
  // stored bill's own figures, read-only, under its notices, and its switch charges them
  // CARD-Q R7: from the server's `outdated` answer on, the offer it refused is shown no more, whatever
  // the list then says; the list asked again and not read (its query in error): the card of a bill
  // that could not be read, «Απόρριψη» only
  const [refusedOffer, setRefusedOffer] = useState(null);
  const inbox = useQuery({ queryKey: [QueryKeys.INBOX], queryFn: fetchInbox, enabled: false });
  const offerRefused =
    !!refusedOffer &&
    !!item.storedFigures &&
    JSON.stringify(item.storedFigures) === refusedOffer.offer;
  // (until the list is read again the card records nothing)
  const awaitingList = !!refusedOffer && !(inbox.dataUpdatedAt > refusedOffer.at);
  const listNotRead =
    offerRefused && inbox.status === 'error' && inbox.errorUpdatedAt > refusedOffer.at;
  // (the list read again: the owner's sentence, where a refused confirm says why)
  const changedMeanwhile =
    !!refusedOffer && inbox.status === 'success' && inbox.dataUpdatedAt > refusedOffer.at;
  const stored =
    monthState.month.copy && chargesStored(item) && !offerRefused ? item.storedFigures : null;
  // (R1: on that card nothing of THIS reading says what the tenants are charged)
  const shownWarnings = stored
    ? storedWarnings.filter((w) => !CHARGE_SENTENCES.has(String(w?.code || '')))
    : storedWarnings;

  const invalidateAfterConfirm = useCallback(
    (charged) => refreshAfterBill(queryClient, charged),
    [queryClient]
  );

  const confirmMutation = useMutation({
    mutationFn: () =>
      confirmInboxItem(item._id, {
        buildingId,
        expenseId,
        chargeThisMonth: charge,
        onOccupied: monthState.onOccupied,
        // KNOWN: the EXPENSE sent is his own pick on this card (the select, or one he created
        // here), not the suggestion's — a building picked alone leaves the suggested expense
        // (the server refuses a suggestion the recorded bills no longer give unless chosen)
        chosen: !match && assignment?.expenseId ? true : undefined,
        // CARD-Q R2: the stored bill's offer this card shows, sent back unchanged: the api charges THAT
        // bill, with its own figures, only while it is still as shown
        ...(stored ? { storedFigures: item.storedFigures } : {}),
        // AMOUNT-G-2: the amounts typed on the card (the api validates them itself)
        ...(toType && typed?.ready
          ? {
              // R4: the TEXT as typed; the api reads it by the card's rule (amounttotype.ts `centsOfText`)
              typedAmount: typedText,
              ...(parsed.provider === 'eydap' ? { typedPriorBalance: priorText } : {})
            }
          : {}),
        expenseName:
          match?.expenseName ||
          expenseOptions.find((e) => String(e._id) === String(expenseId))?.name
      }),
    onSuccess: (row) => {
      // The item is recorded: it leaves the list of pending items NOW, not when that
      // list has been fetched again. Going by the last list — which still names it —
      // «Εντάξει» on the recorded card, pressed before a slow list arrived, brought
      // the bill back as a card to record, counted as pending (found by review).
      queryClient.setQueryData([QueryKeys.INBOX], (old) =>
        Array.isArray(old) ? old.filter((i) => i._id !== item._id) : old
      );
      // (BILLUNDO R4: a replace with the charge off changed the rents as a charge does)
      invalidateAfterConfirm(charge || row?.chargeTakenBack === true);
      // The card turns into what was recorded (ConfirmedBillCard). A failed charge
      // used to be set as this card's error one line before the card was dropped,
      // so it was never seen.
      onConfirmed({
        id: item._id,
        provider: parsed.provider,
        building: selectedBuilding,
        // BOTCARD D: the switch as it was pressed (off: nobody was charged) and the bill's
        // month (a closed month is said)
        chargeRequested: charge,
        term: row?.term ?? parsed.proposedTerm,
        chargeError: row?.chargeError || null,
        chargeOutcome: Array.isArray(row?.chargeOutcome)
          ? row.chargeOutcome
          : [],
        // the server's answer to a copy: the bill already recorded, nothing charged
        copy: row?.copy === true,
        statementError: row?.statementError,
        statementErrorEl: row?.statementErrorEl === true,
        monthSum: row?.monthSum,
        monthBills: row?.monthBills,
        // BILLUNDO: a replace offers no undo; a replace with the charge off says what it took back
        replaced: row?.replaced === true,
        chargeTakenBack: row?.chargeTakenBack === true,
        keptOnRents: Array.isArray(row?.keptOnRents) ? row.keptOnRents : [],
        // what the undo of this card will do (BILLUNDO R5): the item's record, as the server
        // answered it
        confirmedAs: row?.confirmedAs,
        existed: row?.existed === true
      });
    },
    onError: (err) => {
      queryClient.invalidateQueries({ queryKey: [QueryKeys.INBOX] });
      // CARD-Q R2: the stored bill it showed is no longer as shown: nothing was recorded; the card is
      // drawn again as it now is (the list asked again above), its switch as on a fresh card, and no
      // sentence (none in the app says that a card is out of date)
      if (err?.response?.status === 409 && err?.response?.data?.outdated === true) {
        setRefusedOffer({ offer: JSON.stringify(item.storedFigures ?? null), at: Date.now() });
        setCharge(false);
        setError(null);
        return;
      }
      const standing = err?.response?.data?.existingAmounts;
      if (err?.response?.status === 409 && Array.isArray(standing)) {
        // the month turned out to be occupied: the card shows what stands there and asks
        setOccupiedAfter({ buildingId, expenseId, amounts: standing });
        setChoice(undefined);
        return;
      }
      setError(
        greekReasonOf(err, { statuses: [403, 404, 409, 422] }) ||
          t('Failed to save bills')
      );
    }
  });

  const dismissMutation = useMutation({
    mutationFn: () => dismissInboxItem(item._id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [QueryKeys.INBOX] });
      onGone();
    },
    onError: (err) => {
      setError(
        greekReasonOf(err, { statuses: [403, 404] }) ||
          t('Something went wrong')
      );
    }
  });

  // Pre-filled synthetic expense for «➕ Νέα δαπάνη» (NO _id → add mode).
  //
  // This used to hardcode `allocationMethod: 'equal'` while the upload dialog ran a
  // thousandths-aware three-way for the SAME bills — so a κοινόχρηστο routed
  // through the bell split equally instead of by χιλιοστά (€50/50/50/50 where the
  // correct split over 400/300/200/100‰ is €80/60/40/20), silently, every month.
  // Both surfaces now call one helper; the reasoning lives there.
  const createPrefill = useMemo(
    () =>
      buildExpensePrefill({
        building: selectedBuilding,
        provider: parsed.provider,
        billingId: parsed.billingId,
        // A κοινόχρηστος hit carries no expense (expenseId:''), and the poller
        // sends the meter's own provider/label alongside it.
        sharedMatch: rawSuggestion?.sharedProvider
          ? {
              provider: rawSuggestion.sharedProvider,
              label: rawSuggestion.sharedLabel
            }
          : null,
        // An APARTMENT-meter hit targets that single flat (`single_unit`). Scoped
        // to the resolved building: a propertyId from another building fails the
        // server's cross-building guard with an undiagnosable toast, so if the
        // landlord overrides the building, fall back to an equal split.
        unitMatch:
          rawSuggestion?.unitPropertyId &&
          String(rawSuggestion.buildingId) === String(buildingId)
            ? { propertyId: rawSuggestion.unitPropertyId }
            : null
      }),
    [parsed, selectedBuilding, rawSuggestion, buildingId]
  );

  const handleExpenseCreated = useCallback(
    (updatedBuilding) => {
      if (!updatedBuilding) return;
      const expenses = updatedBuilding.expenses || [];
      const created =
        expenses.find(
          (e) =>
            parsed.billingId &&
            e.billingId &&
            e.billingId.replace(/[\s\-.]/g, '') ===
              parsed.billingId.replace(/[\s\-.]/g, '')
        ) || expenses[expenses.length - 1];
      if (created) {
        setAssignment({
          buildingId: String(updatedBuilding._id),
          expenseId: String(created._id)
        });
      }
      queryClient.invalidateQueries({ queryKey: [QueryKeys.BUILDINGS] });
    },
    [parsed.billingId, queryClient]
  );

  const busy = confirmMutation.isPending || dismissMutation.isPending;
  // The month the charge posts to is the BILL's (parsed.proposedTerm), not the
  // current one: the switch names it, as the upload window does.
  const chargeMonth = termMonthYearAccusative(parsed.proposedTerm, lang);

  /**
   * PROCESSING card: the file has arrived and the OCR is still running.
   *
   * This state exists because the row is now written at RECEIPT rather than after the
   * parse. Before, the bell showed nothing for up to a minute and the landlord could not
   * tell «not received» from «still working» — so they re-sent bills, which minted
   * duplicate items to dismiss. It must come BEFORE the parseError branch and before the
   * normal card: a processing row has no parsed amount, so the normal card would render an
   * empty bill with a live «Καταχώρηση» button that the server (correctly) refuses.
   *
   * Dismiss stays available — a mis-sent file should be cancellable without waiting for a
   * parse to finish.
   */
  if (item.status === 'processing') {
    return (
      <div
        className="p-4 space-y-2 border-b last:border-b-0"
        data-cy="inboxProcessing"
      >
        {/* The title must not be truncated by the badge — «Διαβάζω τον λογαριασμό…» is
            longer than the panel is wide, and the first version rendered it as
            «Διαβάζω τον λογαριασμό…» clipped mid-word with the badge pushing it. The badge
            shrinks instead of the sentence. */}
        <div className="flex items-baseline gap-2">
          <span className="min-w-0 text-sm font-medium text-ink">
            {t('Reading the bill…')}
          </span>
          <span className="shrink-0 text-[11px] border rounded px-1.5 text-muted-foreground">
            Telegram
          </span>
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {/* A bar that MOVES. The first version used animate-pulse on a third-width block,
              which at this size rendered as a faint static line indistinguishable from a
              divider — the one signal this whole state exists to give, invisible. A
              travelling indeterminate bar reads as progress at a glance. */}
          <span className="relative inline-block h-1.5 w-20 shrink-0 overflow-hidden rounded-full bg-muted">
            <span className="absolute inset-y-0 left-0 w-2/5 rounded-full bg-ink/70 motion-safe:animate-inbox-scan" />
          </span>
          <span className="min-w-0 truncate">
            {item.sourceFileName || t('File')}
          </span>
        </div>
        <div className="text-[11px] text-muted-foreground">
          {t('This can take up to a minute for a scanned page.')}
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => dismissMutation.mutate()}
          >
            {t('Dismiss')}
          </Button>
        </div>
      </div>
    );
  }

  // CARD-Q R7: an out-of-date card whose list could not be read again: nothing of its offer, not
  // confirmable, the app's sentence of a failure
  if (listNotRead) {
    return (
      <div className="p-4 space-y-2 border-b last:border-b-0" data-cy="inboxBillCard">
        <div className={`flex items-baseline gap-2 ${WRAP_NARROW}`}>
          <span className="text-sm font-semibold uppercase">
            {PROVIDER_LABEL[parsed.provider] || parsed.provider || t('Bill')}
          </span>
          <span className="text-[11px] border rounded px-1.5 text-muted-foreground">Telegram</span>
        </div>
        <div
          className="text-sm rounded-md bg-destructive/5 border border-destructive/30 p-2.5 text-destructive break-words"
          data-cy="inboxRefusal"
        >
          {t('Something went wrong')}
        </div>
        <div className="flex justify-end">
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => dismissMutation.mutate()}>
            {t('Dismiss')}
          </Button>
        </div>
      </div>
    );
  }

  // Unreadable card: parse failed server-side — explain + dismiss only. (A partly read ΔΕΗ
  // bill shows what was read, below.)
  if (item.parseError && !partial && !toType) {
    return (
      <div className="p-4 space-y-2 border-b last:border-b-0">
        <div className={`flex items-baseline gap-2 ${WRAP_NARROW}`}>
          <span className="text-sm font-medium text-muted-foreground" data-cy="inboxRefusalTitle">
            {refusalTitle(item, t)}
          </span>
          <span className="text-[11px] border rounded px-1.5 text-muted-foreground">
            Telegram
          </span>
          <span className="ml-auto text-[11px] text-muted-foreground">
            {moment(item.createdDate).fromNow()}
          </span>
        </div>
        {ridersLine}
        <div
          className="text-sm rounded-md bg-destructive/5 border border-destructive/30 p-2.5 text-destructive break-words"
          data-cy="inboxRefusal"
        >
          {/* BOTCARD C: the reason the chat was told; a row from before it, as it was */}
          {refusalText(item, t) || unreadableText(item.parseError, t)}
        </div>
        {item.sourceFileName && (
          <div className="text-xs text-muted-foreground font-mono break-words">
            {item.sourceFileName}
          </div>
        )}
        <div className="flex justify-end">
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => dismissMutation.mutate()}
          >
            {t('Dismiss')}
          </Button>
        </div>
      </div>
    );
  }

  // BOTCARD: a ΔΕΗ bill read only in part. What was read is SHOWN (read-only, with its match)
  // and the part not read is named; it is recorded from the building, in «Εισαγωγή
  // λογαριασμών», never from here (the server refuses its confirm).
  if (partial) {
    return (
      <div
        className="p-4 space-y-3 border-b last:border-b-0"
        data-cy="inboxPartialCard"
      >
        <div className={`flex items-baseline gap-2 ${WRAP_NARROW}`}>
          <span className="text-sm font-semibold uppercase">
            {PROVIDER_LABEL[parsed.provider] || parsed.provider || t('Bill')}
          </span>
          <span className="text-[11px] border rounded px-1.5 text-muted-foreground">
            Telegram
          </span>
          <span className="ml-auto text-[11px] text-muted-foreground">
            {moment(item.createdDate).fromNow()}
          </span>
        </div>
        {ridersLine}
        <div
          className="flex items-start gap-1.5 rounded-md bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-xs text-amber-800 dark:bg-amber-950/30 dark:border-amber-800 dark:text-amber-200"
          data-cy="inboxPartialReason"
        >
          <LuAlertTriangle className="size-3.5 shrink-0 mt-0.5 text-amber-600" />
          <span>{refusalText(item, t)}</span>
        </div>
        <BillReadFields
          parsed={parsed}
          filename={item.sourceFileName}
          readOnlyAmount
          stacked
        />
        {match ? (
          <div className="flex items-center gap-1.5 rounded-md bg-success/10 text-success text-xs px-2.5 py-1.5">
            <LuCheck className="size-3.5 shrink-0" />
            <span className="min-w-0">
              {t('Matches')}:{' '}
              <span className="font-semibold">
                {match.buildingName} · {match.expenseName}
              </span>
            </span>
          </div>
        ) : null}
        <div className="text-xs text-muted-foreground" data-cy="inboxPartialWhere">
          {t('Record the bill from the building: Import Bills.')}
        </div>
        <div className="flex justify-end">
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => dismissMutation.mutate()}
          >
            {t('Dismiss')}
          </Button>
        </div>
      </div>
    );
  }
  // what the month already holds (a copy, or bills to add to or replace), and the charge switch:
  // rendered where the card needs them (CARD-Q part 2 puts the copy's notice first)
  const monthNotice =
    monthState.month.occupied || monthState.month.copy ? (
      <div className="flex items-start gap-1.5 rounded-md bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-xs text-amber-800 dark:bg-amber-950/30 dark:border-amber-800 dark:text-amber-200">
        <LuAlertTriangle className="size-3.5 shrink-0 mt-0.5 text-amber-600" />
        <MonthChoice
          state={monthState}
          choice={choice}
          onChoose={setChoice}
          idPrefix={`inbox-month-${item._id}`}
        />
      </div>
    ) : null;
  const chargeSwitch = (
    <Label
      htmlFor={`inbox-charge-${item._id}`}
      className="flex items-center gap-2 text-xs cursor-pointer text-muted-foreground"
    >
      <Switch
        id={`inbox-charge-${item._id}`}
        checked={charge}
        onCheckedChange={setCharge}
      />
      {chargeMonth
        ? t('Charge tenants for {{month}}', { month: chargeMonth })
        : t('Charge tenants this month')}
    </Label>
  );
  return (
    <div
      className="p-4 space-y-3 border-b last:border-b-0"
      data-cy="inboxBillCard"
    >
      <div className={`flex items-baseline gap-2 ${WRAP_NARROW}`}>
        <span className="text-sm font-semibold uppercase">
          {PROVIDER_LABEL[parsed.provider] || parsed.provider || t('Bill')}
        </span>
        <span className="text-[11px] border rounded px-1.5 text-muted-foreground">
          Telegram
        </span>
        <span className="ml-auto text-[11px] text-muted-foreground">
          {moment(item.createdDate).fromNow()}
        </span>
      </div>
      {ridersLine}

      {toType ? (
        <div
          className="flex items-start gap-1.5 rounded-md bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-xs text-amber-800 dark:bg-amber-950/30 dark:border-amber-800 dark:text-amber-200"
          data-cy="inboxPartialReason"
        >
          <LuAlertTriangle className="size-3.5 shrink-0 mt-0.5 text-amber-600" />
          <span className="min-w-0">
            {refusalText(item, t)}
            {/* (CARD-Q R3: said only while the boxes it was typed into are shown) */}
            {typeHere && typed?.ready && typed.prior > 0.005 ? (
              <span className="block mt-1">
                {t(
                  'This bill carries {{arrears}} from an earlier period. Tenants are charged only this period’s {{current}}.',
                  { arrears: formatNumber(typed.prior), current: formatNumber(typed.chargeableAmount) }
                )}
              </span>
            ) : null}
          </span>
        </div>
      ) : null}

      {/* CARD-Q part 2: first what this document is (a copy of a bill recorded and not charged), then
          the stored bill's figures, then what was read of this file */}
      {stored ? monthNotice : null}
      {stored ? <StoredFigures figures={stored} formatNumber={formatNumber} /> : null}

      {/* BOTCARD F: what was read and its payment code, the upload window's own block —
          the picture above the fields at the bell's width; «Ποσό» read-only, as before
          (AMOUNT-G-2: typed, from empty, on a photographed bill whose amount was not read). */}
      <BillReadFields
        parsed={{
          ...parsed,
          irisCodeBase64: item.irisCodeBase64,
          paymentCodeKind: item.paymentCodeKind,
          paymentCodeCents: item.paymentCodeCents
        }}
        cardAmount={stored ? stored.totalAmount : undefined}
        filename={item.sourceFileName}
        amountOverride={typeHere ? typedText : undefined}
        onAmountChange={setTypedText}
        typing={
          typeHere
            ? {
                prior: parsed.provider === 'eydap',
                priorValue: priorText,
                onPriorChange: setPriorText,
                refused: typed.refused,
                message: typed.refused
                  ? t('Please enter a valid amount for {{name}}', {
                      name: match?.expenseName || PROVIDER_LABEL[parsed.provider] || ''
                    })
                  : null
              }
            : null
        }
        readOnlyAmount={!typeHere}
        stacked
      />

      {/* BILL-IDENTITY (bill-OCR audit 2026-07): this same physical bill is
          already stored under a DIFFERENT term. Confirming from the bell would
          insert a second Bill and charge the tenants in a second month. The
          server computes it at read time (inboxmanager.list) so it is never
          stale, and only when the item already has a suggestedMatch scope. */}
      {item.duplicate && (
        <div className="rounded-md bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-xs dark:bg-amber-950/30 dark:border-amber-800">
          <div className="flex items-start gap-1.5">
            <LuAlertTriangle className="size-3.5 shrink-0 mt-0.5 text-amber-600" />
            <div className="text-amber-800 dark:text-amber-200">
              <div className="font-medium">
                {t('This bill appears to be already imported')}
              </div>
              <div className="text-amber-700/80 dark:text-amber-300/80">
                {t('Already imported for {{month}}', {
                  // term is YYYYMMDDHH → first 6 chars are the month.
                  // The el carrier is «Έχει καταχωρηθεί για {{month}}» and
                  // «για» governs the ACCUSATIVE, so moment's nominative
                  // «Ιούλιος» would read «για Ιούλιος 2026». Must be
                  // «για Ιούλιο 2026» — hence the shared helper.
                  month: termMonthYearAccusative(item.duplicate.term, lang)
                })}
                {' — '}
                <NumberFormat value={item.duplicate.totalAmount} />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* WARNINGS the ingest attached to the item.
          The Telegram scanner records these — currently the one that matters most:
          the bill's month falls OUTSIDE its expense's active range, so the engine
          charges that expense for no month at all and the amount lands on no
          surface. They were persisted onto the InboxItem and returned by GET /inbox
          (the handler returns the lean doc), and this component never read them — so
          the warning existed in the database and nowhere the landlord could see it.
          Which is the same absent-representation defect the warning itself exists to
          announce.
          The strings are already Greek: they are composed server-side beside the
          expense name and the month, the same way `parseError` is. */}
      {(shownWarnings.length > 0 || datesReason) && (
        <div
          // (BELL390: a sentence naming an expense of one long word breaks inside the box)
          className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs dark:border-amber-800 dark:bg-amber-950/30 [&_*]:min-w-0"
          data-cy="inboxItemWarnings"
        >
          <BillDatesWarning
            expense={chosenExpense}
            billTerm={parsed.proposedTerm}
          />
          {shownWarnings.map((w, i) => (
            <div key={i} className="flex items-start gap-1.5">
              <LuAlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600" />
              <div className="text-amber-800 dark:text-amber-200">
                {/* A warning is `{level, code, message}` per the schema. Rendering the
                    object itself — which the first version did — throws «Objects are
                    not valid as a React child» and takes the whole bell down, so this
                    surface was broken in BOTH directions at once. The string branch is
                    for any row written by an older build. */}
                {typeof w === 'string' ? w : w?.message || w?.code || ''}
              </div>
            </div>
          ))}
        </div>
      )}

      {match ? (
        <div className="flex items-center gap-1.5 rounded-md bg-success/10 text-success text-xs px-2.5 py-1.5">
          <LuCheck className="size-3.5 shrink-0" />
          <span className="min-w-0">
            {t('Matches')}:{' '}
            <span className="font-semibold">
              {match.buildingName} · {match.expenseName}
            </span>
          </span>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-1.5 rounded-md bg-destructive/5 text-destructive text-xs px-2.5 py-1.5">
            <LuAlertTriangle className="size-3.5 shrink-0" />
            {/* AMBIGUOUS is not "not found" — saying «δεν βρέθηκε» when several
                δαπάνες DO carry this παροχή invites the landlord to create yet
                another one, which makes the collision permanent on every ingest
                path. Name the real problem and the real remedy. */}
            {rawSuggestion?.ambiguous === 'expense'
              ? t(
                  'This billing ID is on more than one expense — pick which one, or remove the duplicate'
                )
              : rawSuggestion?.ambiguous === 'sharedMeter'
                ? t(
                    'This supply number is registered as a shared meter on more than one building — fix the duplicate in the building details'
                  )
                : rawSuggestion?.ambiguous === 'unit'
                  ? t(
                      'This supply number is on more than one apartment — fix the duplicate on the units, then re-import'
                    )
                  : t('No expense found with this billing ID')}
          </div>
          {/* R7: one select a line, so the expense's whole label (its months too) fits its box */}
          <div className="grid gap-2">
            <Select
              // Show the resolved building, not just the touched one — a
              // κοινόχρηστος shared-meter hit pre-selects it, and a select that
              // silently drives a hidden value is how the wrong building gets
              // charged.
              value={buildingId || undefined}
              onValueChange={(val) =>
                setAssignment({ buildingId: val, expenseId: '' })
              }
            >
              <SelectTrigger className={`flex-1 ${BUILDING_SELECT_NARROW}`}>
                <SelectValue placeholder={t('Select a building')} />
              </SelectTrigger>
              <SelectContent>
                {(buildings || []).map((b) => (
                  <SelectItem key={b._id} value={String(b._id)}>
                    {b.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              // '' and never undefined: given undefined the Radix select keeps
              // «Δημιουργία νέας δαπάνης» after its form was cancelled, and does not fire
              // for it again (R5); '' shows the placeholder.
              value={expenseId || ''}
              disabled={!buildingId}
              onValueChange={(val) => {
                if (val === '__new__') {
                  setCreateOpen(true);
                } else {
                  // Carry the RESOLVED buildingId: when the building came from
                  // the suggestion, `prev` is null, so spreading it alone would
                  // post an expense with no building.
                  setAssignment((prev) => ({
                    ...prev,
                    buildingId: prev?.buildingId || buildingId,
                    expenseId: val
                  }));
                }
              }}
            >
              <SelectTrigger className={`flex-1 ${EXPENSE_SELECT.trigger}`}>
                <SelectValue placeholder={t('Select an expense')} />
              </SelectTrigger>
              <SelectContent className={EXPENSE_SELECT.content}>
                {expenseOptions.map((e) => (
                  <SelectItem
                    key={e._id}
                    value={String(e._id)}
                    className={EXPENSE_SELECT.item}
                  >
                    {expenseOptionLabel(e)}
                  </SelectItem>
                ))}
                <SelectItem value="__new__">
                  <span className="flex items-center gap-1.5 text-primary">
                    <LuPlusCircle className="size-3.5" />
                    {t('Create new expense')}
                  </span>
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
        </>
      )}

      {stored ? null : monthNotice}

      {(error || changedMeanwhile) && (
        <div className="text-xs rounded-md bg-destructive/5 border border-destructive/30 p-2 text-destructive">
          {error || t('The bill changed in the meantime. Check the card and try again.')}
        </div>
      )}

      <div className={`flex items-center justify-between gap-3 ${WRAP_NARROW}`}>
        {/* R11 (review of AMOUNT-G-2): the copy of a bill stored with a TYPED amount is a plain copy,
            never charged from its card: no charge switch (its «Καταχώρηση» closes it); CARD-Q: but
            the copy of one that was not charged charges it, below */}
        {monthState.month.copy && item.copyOfTyped === true ? null : (
          chargeSwitch
        )}
        {/* CARD-Q part 2: the copy of a bill stored with a TYPED amount and not charged: its switch
            charges the stored figures shown («Καταχώρηση» only with it on) */}
        {stored ? chargeSwitch : null}
        <div className={`flex gap-2 ${RIGHT_NARROW}`}>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => dismissMutation.mutate()}
          >
            {t('Dismiss')}
          </Button>
          <Button
            size="sm"
            disabled={
              busy ||
              !buildingId ||
              !expenseId ||
              !monthState.confirmable ||
              awaitingList ||
              (typeHere && !typed?.ready)
            }
            onClick={() => {
              setError(null);
              setRefusedOffer(null);
              confirmMutation.mutate();
            }}
          >
            {t('Record bill')}
          </Button>
        </div>
      </div>

      {createOpen && selectedBuilding && (
        <ExpenseFormDialog
          open={createOpen}
          setOpen={setCreateOpen}
          expense={createPrefill}
          building={selectedBuilding}
          onCreated={handleExpenseCreated}
        />
      )}
    </div>
  );
}

export default function InboxBell() {
  const { t } = useTranslation('common');
  const store = useContext(StoreContext);
  const [open, setOpen] = useState(false);

  const { data: items } = useQuery({
    queryKey: [QueryKeys.INBOX],
    queryFn: fetchInbox,
    // The bell sits in the layout, above the pages: it mounts before the store has
    // chosen the organisation. A request sent then carries no organizationId and
    // is answered 404: one on every full page load, until the retry.
    enabled: Boolean(store?.organization?.selected?._id),
    // Matches the server poller cadence — a bill sent to the bot appears in
    // the bell within ~2 minutes worst-case without a reload.
    refetchInterval: 60_000
  });

  const { data: buildings } = useQuery({
    queryKey: [QueryKeys.BUILDINGS],
    queryFn: fetchBuildings,
    enabled: open
  });

  // Bill cards that were just recorded: each stays, as what was recorded, until
  // «Εντάξει» — in the place its card had (`index`).
  const [confirmed, setConfirmed] = useState([]);
  // BILLUNDO F: items whose recording was undone in this visit, with what closed rents kept:
  // their card is back, a line above it says so
  const [undone, setUndone] = useState([]);
  const queryClient = useQueryClient();
  const handleUndo = useCallback(
    async (entry) => {
      const answer = await undoConfirmInboxItem(entry.id);
      // the card comes back NOW, where it was, not when the list has been fetched again
      queryClient.setQueryData([QueryKeys.INBOX], (old) => {
        if (!Array.isArray(old) || !answer?.item || old.some((i) => i._id === entry.id)) {
          return old;
        }
        const next = [...old];
        next.splice(Math.min(Math.max(entry.index, 0), next.length), 0, answer.item);
        return next;
      });
      setUndone((prev) => [
        ...prev.filter((u) => u.id !== entry.id),
        { id: entry.id, how: recordedAs(entry), kept: answer?.keptOnRents || [] }
      ]);
      setConfirmed((prev) => prev.filter((c) => c.id !== entry.id));
      refreshAfterBill(queryClient, true);
    },
    [queryClient]
  );

  // (a recorded item is taken out of the list when its confirm answers — InboxCard —
  // and a list that names it all the same does not bring its card back while it is
  // shown as recorded: it is shown once)
  const pending = (Array.isArray(items) ? items : []).filter(
    (i) => !confirmed.some((c) => c.id === i._id)
  );
  const cards = pending.map((item) => ({ item }));
  for (const entry of [...confirmed].sort((a, b) => a.index - b.index)) {
    cards.splice(Math.min(Math.max(entry.index, 0), cards.length), 0, {
      entry
    });
  }
  const count = pending.length;
  // The badge and the «N εκκρεμούν» label mean "needs your action", which is
  // true of a bill (confirm/dismiss) but NOT of a notice — a notice is an
  // FYI, and one condition legitimately produces several of them (a bill
  // warns at 7/1/0/-3 days). Counting notices made the badge read 4 for one
  // unpaid bill. Bills drive the number; notices only add the dot.
  const billCount = pending.filter((i) => i.kind !== 'notice').length;
  const noticeCount = count - billCount;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t('Notifications')}
          className="relative inline-flex size-9 items-center justify-center rounded-md border border-border bg-background hover:bg-accent"
        >
          <LuBell className="size-[19px] text-muted-foreground" />
          {billCount > 0 ? (
            <span className="absolute -top-1.5 -right-1.5 flex h-[17px] min-w-[17px] items-center justify-center rounded-full bg-destructive px-1 font-mono text-[11px] font-semibold text-destructive-foreground">
              {billCount}
            </span>
          ) : noticeCount > 0 ? (
            // Notices present but nothing to action: a plain dot, no number.
            <span className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-oxide" />
          ) : null}
        </button>
      </PopoverTrigger>
      {/* BELL390: never wider than the screen less 8 px a side (420 px where it has room) and
          never below its bottom edge: the list scrolls. The sizes are the ones Radix measures
          (collision padding included); at 1280 px they leave the panel as it was. On a narrow
          screen a figure of a bill's fields (BillReadFields' `dd`, kept on one line for the
          wide panel) may break where it has a space: at 360 px the period «01/12/2026 –
          20/12/2026» does not fit beside its label and goes on two lines. A word longer than
          its line (a name typed with no space, a file name) breaks, at every width, where it
          used to run out of the panel: in the cards' text, and in a select's chosen value
          (`anywhere`, which lets the value's box shrink: a select's box is a flex row). */}
      <PopoverContent
        align="end"
        collisionPadding={8}
        className="flex max-h-[var(--radix-popover-content-available-height)] w-[min(420px,var(--radix-popover-content-available-width))] flex-col break-words p-0 max-[435px]:[&_dd]:whitespace-normal [&_[role=combobox]>span]:[overflow-wrap:anywhere]"
      >
        <div className="flex items-baseline justify-between border-b px-4 py-3">
          <span className="font-medium">{t('Notifications')}</span>
          {billCount > 0 && (
            <span className="text-xs text-muted-foreground">
              {t('{{count}} pending', { count: billCount })}
            </span>
          )}
        </div>
        <div className="max-h-[520px] overflow-y-auto">
          {cards.length === 0 ? (
            <div className="px-4 py-8 text-center text-sm text-muted-foreground">
              <div>{t('No pending notifications.')}</div>
              <div className="mt-1 text-xs">
                {t(
                  'Bills sent to the Telegram bot and app alerts appear here.'
                )}
              </div>
            </div>
          ) : (
            cards.map(({ item, entry }, at) =>
              entry ? (
                <ConfirmedBillCard
                  key={`recorded-${entry.id}`}
                  entry={entry}
                  onUndo={handleUndo}
                  onOk={() => {
                    setConfirmed((prev) =>
                      prev.filter((c) => c.id !== entry.id)
                    );
                    if (cards.length <= 1) setOpen(false);
                  }}
                />
              ) : item.kind === 'notice' ? (
                <NoticeCard
                  key={item._id}
                  item={item}
                  onGone={() => {
                    if (cards.length <= 1) setOpen(false);
                  }}
                  onNavigate={() => setOpen(false)}
                />
              ) : item.kind === 'leaseImport' || item.kind === 'e9Import' ? (
                <ImportDocCard
                  key={item._id}
                  item={item}
                  onGone={() => {
                    if (cards.length <= 1) setOpen(false);
                  }}
                  onNavigate={() => setOpen(false)}
                />
              ) : (
                <Fragment key={item._id}>
                  {undone.some((u) => u.id === item._id) ? (
                    <div className="space-y-1 px-4 pt-3 text-xs" data-cy="inboxUndone">
                      <div>↩ {t(UNDONE[undone.find((u) => u.id === item._id)?.how] || UNDONE.created)}</div>
                      <KeptOnRents kept={undone.find((u) => u.id === item._id)?.kept} />
                    </div>
                  ) : null}
                  <InboxCard
                    item={item}
                    buildings={buildings}
                    onGone={() => {
                      if (cards.length <= 1) setOpen(false);
                    }}
                    onConfirmed={(recorded) => {
                      setUndone((prev) => prev.filter((u) => u.id !== recorded.id));
                      setConfirmed((prev) => [
                        ...prev.filter((c) => c.id !== recorded.id),
                        { ...recorded, index: at }
                      ]);
                    }}
                  />
                </Fragment>
              )
            )
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

import { fetchVoiceSamples, QueryKeys } from '../../utils/restcalls';
import { LuAlertTriangle, LuCheck, LuKeyboard, LuMic, LuTimer, LuUndo2, LuX } from 'react-icons/lu';
import { Badge } from '../ui/badge';
import moment from 'moment';
import NumberFormat from '../NumberFormat';
import { useQuery } from '@tanstack/react-query';
import useTranslation from 'next-translate/useTranslation';

/*
 * VoiceSamplesCard — the read-only shadow-mode ledger of voice/text money
 * commands, rendered INSIDE the Telegram SectionWithSwitch on
 * settings/thirdparties (approved ASCII mock, 2026-08-16). Read-only on
 * purpose: these rows are a validation DATASET, not work items — the bell is
 * for things needing action, which is why this list does not live there.
 *
 * Not a <Card>: the whole form already sits in the page Card and nested cards
 * are DESIGN.md-banned. A hairline-bordered section with divide rules is the
 * idiom (same as the bell's warning boxes).
 */

// Outcome → pill. Glyph is mandatory beside color (Pair-Color-With-Glyph).
const OUTCOME = {
  validated: { variant: 'paid', Icon: LuCheck, key: 'Validated' },
  rejected: { variant: 'overdue', Icon: LuX, key: 'Rejected' },
  abandoned: { variant: 'archived', Icon: LuTimer, key: 'Abandoned' }
};

// (EXEC-1b-B2) what the confirming act did, when the command was executed (the answer's
// `executionState`); a rehearsal row has none and keeps its outcome's pill
const EXECUTION = {
  recorded: { variant: 'paid', Icon: LuCheck, key: 'Recorded' },
  already: { variant: 'paid', Icon: LuCheck, key: 'Recorded' },
  refused: { variant: 'overdue', Icon: LuX, key: 'Not recorded' },
  unknown: { variant: 'archived', Icon: LuAlertTriangle, key: 'To check' },
  // (EXEC-2) the payment taken back from the chat
  undone: { variant: 'archived', Icon: LuUndo2, key: 'Undone' }
};

// a map's OWN entry only: a value named like an inherited property (`constructor`,
// `toString`) is no state of the map and must give the fallback, not a function
const own = (map, key) =>
  typeof key === 'string' && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;

const INTENT_KEY = {
  rentPayment: 'Rent payment',
  commonChargesPayment: 'Common charges payment',
  ownerPayment: 'Owner payment'
};

function SampleRow({ item }) {
  const { t } = useTranslation('common');
  const outcome =
    own(EXECUTION, item.executionState) || own(OUTCOME, item.outcome) || OUTCOME.abandoned;
  const SourceIcon = item.firstSource === 'voice' ? LuMic : LuKeyboard;
  const monthName =
    typeof item.month === 'number'
      ? moment.localeData().months()[item.month - 1]
      : null;

  return (
    // below `sm` the row is two lines (time and pill, then the sentence): on a phone the
    // sentence, squeezed between the two, broke after every second letter
    <div
      className="flex flex-wrap items-start gap-x-3 gap-y-1 px-3 py-2.5 sm:flex-nowrap"
      data-cy="voiceSampleRow"
    >
      <div className="flex shrink-0 items-center gap-1.5 pt-0.5 text-muted-foreground">
        <span className="font-mono text-[11px]">
          {moment(item.createdDate).format('DD/MM HH:mm')}
        </span>
        <SourceIcon className="size-3.5" />
      </div>
      <div className="order-last min-w-0 basis-full text-sm sm:order-none sm:flex-1">
        {item.intent ? (
          <span className="break-words">
            {t(INTENT_KEY[item.intent] || item.intent)}
            {' — '}
            {item.personName ? `${item.personName}, ` : null}
            {typeof item.amount === 'number' ? (
              <>
                <NumberFormat value={item.amount} />
                {monthName ? ', ' : null}
              </>
            ) : null}
            {monthName}
            {/* A dialogue can end (timeout, όχι-then-walk-away) before every
                slot fills; say so instead of rendering a sentence with holes. */}
            {!item.personName ||
            typeof item.amount !== 'number' ||
            !monthName ? (
              <span className="text-muted-foreground"> ({t('incomplete')})</span>
            ) : null}
          </span>
        ) : (
          <span className="text-muted-foreground">
            {t('(no money command recognized)')}
          </span>
        )}
        {item.corrections > 0 ? (
          <span className="text-xs text-muted-foreground">
            {' · '}
            {t('{{count}} corrections', { count: item.corrections })}
          </span>
        ) : null}
      </div>
      <Badge variant={outcome.variant} className="ml-auto shrink-0 sm:ml-0">
        <outcome.Icon className="size-3" />
        {t(outcome.key)}
      </Badge>
    </div>
  );
}

export default function VoiceSamplesCard({ recordRentPayments = false }) {
  const { t } = useTranslation('common');
  const { data } = useQuery({
    queryKey: [QueryKeys.VOICE_SAMPLES],
    queryFn: fetchVoiceSamples,
    // Same cadence as the bell: a sample recorded over Telegram shows up here
    // within a minute while the landlord is looking at this page.
    refetchInterval: 60_000
  });

  const items = data?.items || [];
  const stats = data?.stats;

  return (
    <div className="mt-4" data-cy="voiceSamplesCard">
      <div className="text-sm font-medium">
        {recordRentPayments ? t('Bot commands') : t('Voice commands (trial mode)')}
      </div>
      <div className="text-xs text-muted-foreground">
        {recordRentPayments
          ? t('The rent payments you confirm are recorded in Rents. Other commands are recorded as samples.')
          : t(
              'Commands you send to the bot are recorded as validation samples. Nothing is booked automatically during this phase.'
            )}
      </div>
      <div className="mt-2 rounded-md border">
        {items.length === 0 ? (
          <div className="px-3 py-6 text-center text-sm text-muted-foreground">
            {t('No samples yet. Send a voice or text command to the Telegram bot.')}
          </div>
        ) : (
          <div className="divide-y">
            {items.map((item) => (
              <SampleRow key={item._id} item={item} />
            ))}
          </div>
        )}
        {stats && stats.total > 0 ? (
          <div className="border-t px-3 py-2 text-xs text-muted-foreground">
            {t(
              'Samples: {{total}} · Validated: {{validated}} · Correct with at most one correction: {{good}}/{{validated}}',
              {
                total: stats.total,
                validated: stats.validated,
                good: stats.validatedLe1
              }
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

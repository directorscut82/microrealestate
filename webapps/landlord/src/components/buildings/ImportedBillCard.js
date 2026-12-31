import {
  termMonthYearAccusative,
  termMonthYearGenitive,
  termMonthYearNominative
} from '../../utils/greekMonths';
import { buildingLabel } from '../../utils/entityLabels';
import ChargeOutcomeList from './ChargeOutcomeList';
import { LuReceipt } from 'react-icons/lu';
import {
  amountOf,
  followedView,
  monthClosedForAll,
  unitNameOf
} from '../../utils/chargeOutcome';
import { heldShares, monthTotalOf } from '../../utils/monthBills';
import NumberFormat from '../NumberFormat';
import { providerLabel } from '../../utils/billExpensePrefill';
import useTranslation from 'next-translate/useTranslation';

/**
 * A bill that was saved, on the result the window stays open on after «Επιβεβαίωση
 * Εισαγωγής»: the file, the month and the amount, where it was recorded — and, when
 * the tenants were charged, where each tenant's share went. The list is the server's
 * answer after it read the tenants' rents back (`chargeOutcome`), not a forecast: a
 * share for a month that is closed for a tenant goes on that tenant's next open rent,
 * and one that reached no rent says so.
 */
export default function ImportedBillCard({ bill, building }) {
  const { t, lang } = useTranslation('common');
  // What each tenant's rent HOLDS (TWOBILLS B5), and what a closed month did not take.
  const { list: outcomes, notCharged } = heldShares(bill.chargeOutcome);
  const total = monthTotalOf(bill);
  // ('' for a term that names no month: then the month is simply not said)
  const billMonth = termMonthYearAccusative(bill.term, lang);
  const closedMonth = termMonthYearNominative(bill.term, lang);
  // (what is not known is left out, separator and all)
  const headline = [providerLabel(bill.provider) || bill.provider, billMonth]
    .map((s) => String(s ?? '').trim())
    .filter(Boolean);
  const target = [bill.expenseName, buildingLabel(building)]
    .map((s) => String(s ?? '').trim())
    .filter(Boolean)
    .join(' · ');
  return (
    <div
      className="rounded-lg border border-border overflow-hidden"
      data-cy="importedBill"
    >
      <div className="flex items-start gap-3 border-b border-border bg-muted/20 px-4 py-3">
        <LuReceipt className="mt-0.5 size-5 shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          {/* CARD-ZOOM R9: as the read card's: a long name wraps, anywhere, shown whole, and never
              sets the card's width */}
          <div
            className="bill-file-name truncate text-sm font-medium"
            title={bill.filename}
          >
            {bill.filename}
          </div>
          <div className="mt-0.5 text-xs text-muted-foreground">
            {headline.map((part) => `${part} · `).join('')}
            <NumberFormat value={amountOf(bill.amount)} showZero />
          </div>
        </div>
      </div>

      <div className="space-y-4 px-4 py-4">
        {target && (
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
            <span className="text-muted-foreground">{t('Expense')}</span>
            <span className="font-medium">{target}</span>
          </div>
        )}

        {bill.chargeRequested &&
          (bill.chargeError || outcomes.length > 0 || bill.statementErrorEl) && (
          <div data-cy="importedBillCharge">
            <div className="mb-1.5 text-[0.6875rem] font-medium uppercase tracking-wide text-ink-muted">
              {t('Charged to tenants')}
            </div>
            {bill.chargeError ? (
              // The bill is saved and the charge failed. A message says what to do
              // about it — not when another bill of the batch could not be saved:
              // that message takes its place (DEFERRED_DECISIONS D-10, «Still open»).
              // Here, under the bill it concerns, only what is true.
              <div className="text-sm text-oxide">⚠ {t('not charged')}</div>
            ) : (
              <>
                {/* Charged — the month holds it — but the statement answered an error
                    after saving (a tenant's rent could not be recomputed): said as the
                    api wrote it (TWOBILLS U1). */}
                {bill.statementErrorEl && bill.statementError ? (
                  <div className="mb-1 text-xs text-oxide" data-cy="statementError">
                    ⚠ {bill.statementError}
                  </div>
                ) : null}
                {closedMonth && monthClosedForAll(outcomes) ? (
                  <p className="mb-1 text-pretty text-xs text-muted-foreground">
                    {t(
                      "{{month}} is closed for the tenants. Each tenant's share went on their next open rent.",
                      { month: closedMonth }
                    )}
                  </p>
                ) : null}
                <ChargeOutcomeList outcomes={outcomes} building={building} />
                <MonthLines notCharged={notCharged} total={null} building={building} />
              </>
            )}
          </div>
        )}
        {/* BILLUNDO H: a replace with the charge off took the old bill's charge back */}
        {bill.chargeTakenBack ? (
          <div className="space-y-1" data-cy="chargeTakenBack">
            <div className="text-sm">{t('The charge of the previous bill was removed.')}</div>
            <KeptOnRents kept={bill.keptOnRents} />
          </div>
        ) : null}
        {/* U5: the month's total stands under every card of the month, charged or not */}
        <MonthLines notCharged={[]} total={total} building={building} />
      </div>
    </div>
  );
}

/**
 * Under the shares (TWOBILLS B5), the same in the window and in the bell: for a tenant
 * whose month was already closed when the bill came, what was NOT charged; and, when the
 * month holds more than one bill, the month's total for the expense.
 */
export function MonthLines({ notCharged, total, building }) {
  const { t } = useTranslation('common');
  if (!notCharged?.length && !total) return null;
  // the amount inside a sentence, written as every amount of the card is (NumberFormat)
  const AT = '\u0001';
  const withAmount = (text, amount) => {
    const [before, after = ''] = String(text).split(AT);
    return (
      <>
        {before}
        <NumberFormat value={amount} showZero />
        {after}
      </>
    );
  };
  return (
    <div className="mt-1.5 space-y-0.5 text-xs">
      {(notCharged || []).map((n, i) => (
        <div
          key={`${n.propertyId}:${n.tenantId}:${i}`}
          className="text-pretty text-oxide"
          data-cy="shareNotCharged"
        >
          {[unitNameOf(building, n.propertyId), n.tenantName]
            .map((s) => String(s ?? '').trim())
            .filter(Boolean)
            .join(' · ')}
          {' — '}
          {withAmount(
            t('{{amount}} not charged: the month was already closed for the tenant.', {
              amount: AT
            }),
            n.amount
          )}
        </div>
      ))}
      {total ? (
        <div className="text-muted-foreground" data-cy="monthTotal">
          {withAmount(
            total.all
              ? t('Month total for the expense: {{amount}} ({{count}} bills).', {
                  amount: AT,
                  count: total.count
                })
              : t(
                  'Month total for the expense: {{amount}} (bills charged: {{charged}} of {{count}}).',
                  { amount: AT, charged: total.charged, count: total.count }
                ),
            total.amount
          )}
        </div>
      ) : null}
    </div>
  );
}

/**
 * BILLUNDO E: a bill's charge taken back, and a tenant whose rent still holds a share of it,
 * as the server read the rents back: a CLOSED rent (paid in full, or a month that is over)
 * keeps it; an OPEN one was not recomputed — said with its amount and its month, never as
 * taken back. The same in the window, the bell and the panel.
 */
export function KeptOnRents({ kept }) {
  const { t, lang } = useTranslation('common');
  const list = (Array.isArray(kept) ? kept : []).filter(Boolean);
  if (!list.length) return null;
  const AT = '\u0001';
  return (
    <div className="space-y-0.5 text-xs" data-cy="keptOnRents">
      {list.map((k, i) => {
        const [before, after = ''] = String(
          t(
            k.closed === false
              ? "The charge of {{amount}} for {{name}} was not removed from the rent of {{month}}. Save the building's Monthly entry again."
              : 'The charge of {{amount}} for {{name}} stayed on the rent of {{month}}: the month is closed.',
            {
              amount: AT,
              name: String(k.tenantName ?? '').trim(),
              month: termMonthYearGenitive(k.term, lang)
            }
          )
        ).split(AT);
        return (
          <div
            key={`${k.propertyId}:${k.tenantId}:${i}`}
            className="text-pretty text-oxide"
            data-cy="keptOnRent"
          >
            {'⚠ '}
            {before}
            <NumberFormat value={amountOf(k.amount)} showZero />
            {after}
            {/* L1B-ENDED: the lease has ended, no open rent is left: what this bill kept is
                given back on no rent (the server's `followedNowhere`) */}
            {k.followedNowhere === 'leaseEnded'
              ? (() => {
                  const [b3, a3 = ''] = String(
                    t(
                      'The lease of {{name}} has ended: {{amount}} is given back on no rent.',
                      { amount: AT, name: String(k.tenantName ?? '').trim() }
                    )
                  ).split(AT);
                  return (
                    <span data-cy="keptNowhere">
                      {' '}
                      {b3}
                      <NumberFormat value={amountOf(k.amount)} showZero />
                      {a3}
                    </span>
                  );
                })()
              : null}
            {/* where THIS take-back went: the key's difference line on the open rent after it
                (the server's `followedTo`); none open, no rent named. A refund names no
                amount (the line is the share's whole difference, not this bill's part) */}
            {followedView(k.followedTo ? [k.followedTo] : [])
              .map((f) => {
                const [b2, a2 = ''] = String(
                  t(
                    f.refund
                      ? 'Refunded on the rent of {{month}}.'
                      : 'The difference {{amount}} is charged on the rent of {{month}}.',
                    { amount: AT, month: termMonthYearGenitive(f.term, lang) }
                  )
                ).split(AT);
                return (
                  <span key="f" className="block text-ink-muted" data-cy="keptFollowed">
                    {b2}
                    {f.refund ? null : <NumberFormat value={f.amount} showZero />}
                    {f.refund ? null : a2}
                  </span>
                );
              })}
          </div>
        );
      })}
    </div>
  );
}

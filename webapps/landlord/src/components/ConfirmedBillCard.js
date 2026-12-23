import { Button } from './ui/button';
import { heldShares, monthTotalOf } from '../utils/monthBills';
import ChargeOutcomeList from './buildings/ChargeOutcomeList';
import { MonthLines } from './buildings/ImportedBillCard';
import { providerLabel } from '../utils/billExpensePrefill';
import useTranslation from 'next-translate/useTranslation';

/*
 * ConfirmedBillCard — what a bill card turns into after «Καταχώρηση», until «Εντάξει».
 *
 * The list is the server's answer after it read the tenants' rents back (the same
 * `chargeOutcome` the upload window shows): a share for a month that is closed for a
 * tenant is on that tenant's next open rent, and one that reached no rent says so.
 * The bell keeps the entry (InboxBell `confirmed`): the item itself leaves the
 * pending list when its confirm answers.
 */
export default function ConfirmedBillCard({ entry, onOk }) {
  const { t } = useTranslation('common');
  // TWOBILLS B5: what each tenant's rent holds, what a closed month did not take, and the
  // month's total when it holds more than one bill (utils/monthBills decides).
  const { list, notCharged } = heldShares(entry.chargeOutcome);
  const total = monthTotalOf(entry);
  return (
    <div
      className="p-4 space-y-3 border-b last:border-b-0"
      data-cy="inboxConfirmedCard"
    >
      <div className="flex items-baseline gap-2">
        <span className="text-sm font-semibold uppercase">
          {providerLabel(entry.provider) || entry.provider || t('Bill')}
        </span>
        <span className="text-[11px] border rounded px-1.5 text-muted-foreground">
          Telegram
        </span>
        <span className="text-xs text-olive">✓ {t('Recorded')}</span>
      </div>
      {/* A copy (TWOBILLS A2): the item is closed on the bill already recorded, and
          nothing was charged a second time. */}
      {entry.copy ? (
        <div className="text-xs text-muted-foreground" data-cy="billCopy">
          {t('This bill appears to be already imported')}
        </div>
      ) : null}
      {entry.chargeError ? (
        <div className="text-xs rounded-md bg-destructive/5 border border-destructive/30 p-2 text-destructive">
          {t(
            'The bill was recorded, but it was not charged to the tenants. Charge it from the building’s Monthly entry.'
          )}
        </div>
      ) : (
        <>
          {entry.statementErrorEl && entry.statementError ? (
            <div className="text-xs text-oxide" data-cy="statementError">
              ⚠ {entry.statementError}
            </div>
          ) : null}
          <ChargeOutcomeList outcomes={list} building={entry.building} compact />
          <MonthLines
            notCharged={notCharged}
            total={null}
            building={entry.building}
          />
        </>
      )}
      {/* U5: the month's total, whatever became of this bill's charge */}
      <MonthLines notCharged={[]} total={total} building={entry.building} />
      <div className="flex justify-end">
        <Button size="sm" onClick={onOk} data-cy="inboxConfirmedOk">
          {t('Ok')}
        </Button>
      </div>
    </div>
  );
}

import { KeptOnRents, MonthLines } from './buildings/ImportedBillCard';
import { Button } from './ui/button';
import { greekReasonOf } from '../utils/serverReason';
import { useState } from 'react';
import { heldShares, monthTotalOf } from '../utils/monthBills';
import { monthClosedForAll } from '../utils/chargeOutcome';
import { termMonthYearNominative } from '../utils/greekMonths';
import ChargeOutcomeList from './buildings/ChargeOutcomeList';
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
/**
 * BILLUNDO R5: how the card was recorded, so its undo asks what the undo will do — the item's
 * record as the server answered it (`confirmedAs`), else what the answer said of the bill.
 */
export function recordedAs(entry) {
  if (entry?.confirmedAs) return entry.confirmedAs;
  if (entry?.copy) return 'copy';
  if (entry?.existed || entry?.chargedStored) return 'charged';
  return entry?.replaced ? 'replaced' : 'created';
}
const ASK = {
  created: 'Undo the recording? The bill is deleted and its charge is removed from the rents.',
  charged: 'Undo the charge? The charge is removed from the rents and the bill stays recorded.',
  copy: 'Bring the notification back? The bill already recorded does not change.'
};
/** The line above the card that came back, by how it had been recorded. */
export const UNDONE = {
  created: 'The recording was undone.',
  charged: 'The charge was undone.',
  copy: 'The notification is back.'
};

export default function ConfirmedBillCard({ entry, onOk, onUndo }) {
  const { t, lang } = useTranslation('common');
  // TWOBILLS B5: what each tenant's rent holds, what a closed month did not take, and the
  // month's total when it holds more than one bill (utils/monthBills decides).
  const { list, notCharged } = heldShares(entry.chargeOutcome);
  const total = monthTotalOf(entry);
  // ('' for a term that names no month: then the month is not said)
  const closedMonth = termMonthYearNominative(entry.term, lang);
  // BILLUNDO F: «Αναίρεση» asks in place first; a replace cannot be undone (the replaced
  // bill's data is gone), so it offers only «Εντάξει»
  const [asking, setAsking] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [undoError, setUndoError] = useState(null);
  const how = recordedAs(entry);
  const canUndo = typeof onUndo === 'function' && how !== 'replaced';
  const handleUndo = async () => {
    setUndoing(true);
    setUndoError(null);
    try {
      await onUndo(entry);
    } catch (err) {
      setUndoError(greekReasonOf(err, { statuses: [404, 409, 422, 503] }) || t('Something went wrong'));
      setUndoing(false);
    }
  };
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
        {/* BOTCARD D: a copy recorded nothing: it says so where «✓ Καταχωρήθηκε» stands */}
        {entry.copy ? (
          <span className="text-xs text-muted-foreground" data-cy="billAlreadyRecorded">
            {t('Already recorded')}
          </span>
        ) : (
          <span className="text-xs text-olive">✓ {t('Recorded')}</span>
        )}
      </div>
      {/* A copy (TWOBILLS A2): the item is closed on the bill already recorded, and
          nothing was charged a second time. */}
      {entry.copy ? (
        <div className="text-xs text-muted-foreground" data-cy="billCopy">
          {t('This bill appears to be already imported')}
        </div>
      ) : null}
      {/* BOTCARD D: the switch was off — the bill is recorded and nobody was charged */}
      {entry.chargeRequested === false && !entry.copy ? (
        <div className="text-xs text-muted-foreground" data-cy="billNotCharged">
          {t('The bill was recorded with no charge to the tenants.')}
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
          {/* BOTCARD D: a closed month, in the upload window's sentence (ImportedBillCard) */}
          {closedMonth && monthClosedForAll(list) ? (
            <p className="text-pretty text-xs text-muted-foreground" data-cy="billMonthClosed">
              {t(
                "{{month}} is closed for the tenants. Each tenant's share went on their next open rent.",
                { month: closedMonth }
              )}
            </p>
          ) : null}
          <ChargeOutcomeList outcomes={list} building={entry.building} compact />
          <MonthLines
            notCharged={notCharged}
            total={null}
            building={entry.building}
          />
        </>
      )}
      {/* BILLUNDO H: a replace with the charge off took the old bill's charge back */}
      {entry.chargeTakenBack ? (
        <div className="space-y-1 text-xs" data-cy="chargeTakenBack">
          <div>{t('The charge of the previous bill was removed.')}</div>
          <KeptOnRents kept={entry.keptOnRents} />
        </div>
      ) : null}
      {/* U5: the month's total, whatever became of this bill's charge */}
      <MonthLines notCharged={[]} total={total} building={entry.building} />
      {undoError ? (
        <div className="text-xs text-oxide" data-cy="inboxUndoError">
          ⚠ {undoError}
        </div>
      ) : null}
      {asking ? (
        <div className="space-y-2 border-t pt-3" data-cy="inboxUndoAsk">
          <div className="text-sm">
            {t(ASK[how] || ASK.created)}
          </div>
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={undoing}
              onClick={() => {
                setAsking(false);
                setUndoError(null);
              }}
              data-cy="inboxUndoCancel"
            >
              {t('Never mind')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={undoing}
              onClick={handleUndo}
              className="text-oxide border-oxide"
              data-cy="inboxUndoConfirm"
            >
              {t('Undo')}
            </Button>
          </div>
        </div>
      ) : null}
      <div className={asking ? 'hidden' : 'flex justify-end gap-2'}>
        {canUndo ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setAsking(true)}
            data-cy="inboxConfirmedUndo"
          >
            {t('Undo')}
          </Button>
        ) : null}
        <Button size="sm" onClick={onOk} data-cy="inboxConfirmedOk">
          {t('Ok')}
        </Button>
      </div>
    </div>
  );
}

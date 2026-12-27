/* eslint-disable sort-imports */
import { LuKeyRound, LuStopCircle, LuUserCircle } from 'react-icons/lu';
import { TbCashRegister } from 'react-icons/tb';
import { useCallback, useContext, useMemo, useState } from 'react';
import { cn } from '../../utils';
import { Card, CardContent } from '../ui/card';
import FirstConnection from './FirstConnection';
import NewLeaseDialog from '../organization/lease/NewLeaseDialog';
import NewPaymentDialog from '../payment/NewPaymentDialog';
import NewPropertyDialog from '../properties/NewPropertyDialog';
import NewTenantDialog from '../tenants/NewTenantDialog';
import { RiContractLine } from 'react-icons/ri';
import ShortcutButton from '../ShortcutButton';
import { StoreContext } from '../../store';
import TerminateLeaseDialog from '../tenants/TerminateLeaseDialog';
import { useRouter } from 'next/router';
import useTranslation from 'next-translate/useTranslation';

// A phone shows the computer's labels too (one wording at every width; the short
// «Προσθήκη» was the same word on two buttons). Below 768 px the five cells share
// the screen's width, so: the label at 11 px (the text-label size, written as a
// value because cn() drops the named token beside a text colour), on as many
// lines as it needs (the clamp unset, the box kept: a longer translation is never
// cut, and the Greek two lines are laid out exactly as with the clamp), no side
// padding, and a column never narrower than its longest word
// (minmax(min-content,1fr)), so no word runs into its neighbour even at 320.
// When those columns need more room than the screen (a larger text size, a
// language with longer words), the strip scrolls sideways inside itself: its box
// stays the screen's width, every button is reached by a swipe along it, and no
// word is broken. No script decides this: the layout is the same however the
// width was reached.
// The strip is a scroll container, which clips what a button paints outside
// itself: on a phone the keyboard's focus ring is drawn inside the button
// (inset, no offset), so all four sides show; it appears only on focus, so the
// strip without focus is unchanged, and a computer keeps its ring outside.
const CELL =
  'md:flex md:flex-col md:items-center md:justify-start max-md:px-0 max-md:focus-visible:ring-inset max-md:focus-visible:ring-offset-0';
const LABEL =
  'max-md:px-0 max-md:text-[0.6875rem] max-md:leading-[1.4] max-md:[-webkit-line-clamp:unset]';

/*
 * Shortcuts — DESIGN.md app shell shortcut bar.
 *
 * On mobile, a fixed bottom strip with a top hairline (no card-in-card; the
 * strip is its own surface). On desktop, an inline grid of bone tiles.
 *
 * First-connection mode embeds an illustration + step list inside a Card,
 * which is the legitimate use of a card here (welcoming new users).
 */
function Shortcuts({
  firstConnection = false,
  className,
  dashboardData = {},
  tenants = [],
  leases = []
}) {
  const store = useContext(StoreContext);
  const router = useRouter();
  const { t } = useTranslation('common');
  const [openNewLeaseDialog, setOpenNewLeaseDialog] = useState(false);
  const [openNewTenantDialog, setOpenNewTenantDialog] = useState(false);
  const [openNewPropertyDialog, setOpenNewPropertyDialog] = useState(false);
  const [openNewPaymentDialog, setOpenNewPaymentDialog] = useState(false);
  const [openTerminateLeaseDialog, setOpenTerminateLeaseDialog] =
    useState(false);

  const tenantsNotTerminated = useMemo(
    () => tenants.filter((t) => !t.terminated),
    [tenants]
  );

  const hasContract = !!leases?.length;
  const hasProperty = !!dashboardData?.overview?.propertyCount;
  const hasTenant = !!tenants?.length;

  const handleCreateContract = useCallback(() => {
    setOpenNewLeaseDialog(true);
  }, [setOpenNewLeaseDialog]);

  const handleAddProperty = useCallback(() => {
    setOpenNewPropertyDialog(true);
  }, [setOpenNewPropertyDialog]);

  const handleAddTenant = useCallback(() => {
    setOpenNewTenantDialog(true);
  }, [setOpenNewTenantDialog]);

  const handlePayment = useCallback(() => {
    setOpenNewPaymentDialog(true);
  }, [setOpenNewPaymentDialog]);

  const handleTerminateLease = useCallback(() => {
    setOpenTerminateLeaseDialog(true);
  }, [setOpenTerminateLeaseDialog]);

  return (
    <>
      {firstConnection ? (
        <Card className={className}>
          <CardContent className="pt-6">
            <FirstConnection
              hasContract={hasContract}
              hasProperty={hasProperty}
              hasTenant={hasTenant}
              handleCreateContract={handleCreateContract}
              handleAddProperty={handleAddProperty}
              handleAddTenant={handleAddTenant}
            />
          </CardContent>
        </Card>
      ) : (
        <div
          className={cn(
            'fixed grid grid-cols-[repeat(5,minmax(min-content,1fr))] md:grid-cols-5 gap-px bottom-0 left-0 w-full z-40 bg-bone border-t border-stone-line max-md:overflow-x-auto',
            'md:relative md:z-auto md:bg-transparent md:border-0 md:gap-3',
            className
          )}
        >
          <ShortcutButton
            Icon={TbCashRegister}
            label={t('Pay a rent')}
            disabled={!dashboardData?.overview?.tenantCount}
            onClick={handlePayment}
            className={CELL}
            labelClassName={LABEL}
            dataCy="shortcutSettleRent"
          />

          <ShortcutButton
            Icon={LuStopCircle}
            label={t('Terminate a lease')}
            onClick={handleTerminateLease}
            className={CELL}
            labelClassName={LABEL}
            dataCy="shortcutTerminateLease"
          />

          <ShortcutButton
            Icon={LuKeyRound}
            label={t('Add a property')}
            onClick={handleAddProperty}
            className={CELL}
            labelClassName={LABEL}
            dataCy="shortcutAddProperty"
          />

          <ShortcutButton
            Icon={LuUserCircle}
            label={t('Add a tenant')}
            onClick={handleAddTenant}
            className={CELL}
            labelClassName={LABEL}
            dataCy="shortcutAddTenant"
          />

          {store.user.isAdministrator && (
            <ShortcutButton
              Icon={RiContractLine}
              label={t('Create a contract')}
              onClick={handleCreateContract}
              className={CELL}
              labelClassName={LABEL}
              dataCy="shortcutCreateContract"
            />
          )}
        </div>
      )}
      <NewPaymentDialog
        open={openNewPaymentDialog}
        setOpen={setOpenNewPaymentDialog}
        // Wave-26 round-3o: dashboard shortcut is for "quick record of a
        // rent that just came in today". Lock the date to today so the
        // landlord can't accidentally backdate / forward-date from this
        // entry point. For any other date use the rents-page dialog.
        lockDateToToday
      />
      <TerminateLeaseDialog
        open={openTerminateLeaseDialog}
        setOpen={setOpenTerminateLeaseDialog}
        tenantList={tenantsNotTerminated}
      />
      <NewTenantDialog
        open={openNewTenantDialog}
        setOpen={setOpenNewTenantDialog}
      />
      <NewPropertyDialog
        open={openNewPropertyDialog}
        setOpen={setOpenNewPropertyDialog}
      />
      <NewLeaseDialog
        open={openNewLeaseDialog}
        setOpen={setOpenNewLeaseDialog}
      />
    </>
  );
}

export default Shortcuts;

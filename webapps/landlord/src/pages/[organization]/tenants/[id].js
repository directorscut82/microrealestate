import {
  archiveTenant,
  createTenant,
  deleteTenant,
  fetchLeases,
  fetchProperties,
  fetchTenant,
  QueryKeys,
  unarchiveTenant,
  updateTenant
} from '../../../utils/restcalls';
import {
  LuArchive,
  LuArchiveRestore,
  LuArrowLeft,
  LuHistory,
  LuPencil,
  LuStopCircle,
  LuTrash
} from 'react-icons/lu';
import { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Card } from '../../../components/ui/card';
import { Button } from '../../../components/ui/button';
import ConfirmDialog from '../../../components/ConfirmDialog';
import NotFound from '../../../components/NotFound';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../components/ui/dialog';
import ContractOverviewCard from '../../../components/tenants/ContractOverviewCard';
import moment from 'moment';
import Page from '../../../components/Page';
import PresenceBanner from '../../../components/PresenceBanner';
import usePresence from '../../../hooks/usePresence';
import RentHistoryDialog from '../../../components/rents/RentHistoryDialog';
import RentOverviewCard from '../../../components/tenants/RentOverviewCard';
import ShortcutButton, {
  PHONE_BUTTON,
  PHONE_LABEL
} from '../../../components/ShortcutButton';
import { StoreContext } from '../../../store';
import TenantStepper from '../../../components/tenants/TenantStepper';
import TenantTabs from '../../../components/tenants/TenantTabs';
import TerminateLeaseDialog from '../../../components/tenants/TerminateLeaseDialog';
import { toast } from 'sonner';
import { useRouter } from 'next/router';
import useTranslation from 'next-translate/useTranslation';
import { withAuthentication } from '../../../components/Authentication';

// The six actions on a phone (below 768 px), in a bar placed after the page (Page's
// actionBarInFlow) so that it never covers the page's end. They wrap onto rows of equal
// columns of at least 5.25rem (wide enough for the longest label's word at 11 px), every one
// in sight, where the screen is at least 34rem tall and 18.5rem wide (a media query: its rem
// is the browser's default text size) AND the row itself is at least 16.5rem wide (three
// columns of 5.25rem and their two 0.375rem gaps; a container query on the bar, Page's,
// whose content box is the row: its rem is the root's, as the columns' is, however the text
// was enlarged): so six buttons make two rows at most. Elsewhere (a keyboard that resizes
// the page, a phone held sideways, larger text, a browser without container queries) they
// stay on one row, of today's height, that scrolls sideways inside itself, as the strip
// does. No script: a browser whose height changes while the page scrolls (its address bar
// showing and hiding) may switch the bar between the two.
// The page's scroll padding (the document is what scrolls) is, at the bottom, the bar's
// height taken at its tallest (two-line labels): one row, or two rows where the media query
// allows the rows (html:has() cannot sit inside the container query: where the row is too
// narrow for three columns the padding is then larger than the one row needs, never
// smaller); at the top, the app's top bar (Layout: 3.5rem and its 1 px rule) and a textarea's
// inset above its first line (1 px, py-2 and the line's half-leading, 0.75rem: Chromium brings a
// focused textarea's caret, not its box, to the padded edge); each with the 4 px of a focus
// ring (ring and offset): a control that Tab or Shift+Tab focuses is brought out from under
// either bar. A control that already has the focus is not moved when the bar changes state
// under it (a window resized across 34rem or 18.5rem).
const TENANT_ACTIONS_ROW = [
  'grid gap-1.5 md:gap-4 md:grid-cols-6',
  // a short screen: one row that scrolls sideways; its words' width never widens the
  // page (the bar is in the page's flow: inline-size containment)
  'grid-cols-[repeat(6,minmax(min-content,1fr))] max-md:overflow-x-auto max-md:[contain:inline-size]',
  // the browser scrolls the row to a focused button only when it lies wholly outside the
  // row's padded view (one partly in view is left cut): a padded view of zero width at the
  // middle makes every button off the middle outside it, so it is centred (as far as the
  // row's ends allow)
  'max-md:scroll-px-[50%]',
  'max-md:[html:has(&)]:scroll-pb-[calc(max(80px,3.925rem_+_20px)_+_1.5rem_+_5px)]',
  'max-md:[html:has(&)]:scroll-pt-[calc(4.25rem_+_6px)]',
  // a tall and wide enough screen and row: the rows the owner chose, painted as they were
  // approved (not a scroll container: one would redraw the buttons' rounded corners)
  'max-md:[@media(min-height:34rem)_and_(min-width:18.5rem)]:[@container(min-width:16.5rem)]:grid-cols-[repeat(auto-fit,minmax(5.25rem,1fr))]',
  'max-md:[@media(min-height:34rem)_and_(min-width:18.5rem)]:[@container(min-width:16.5rem)]:overflow-x-visible max-md:[@media(min-height:34rem)_and_(min-width:18.5rem)]:[@container(min-width:16.5rem)]:[contain:none]',
  'max-md:[@media(min-height:34rem)_and_(min-width:18.5rem)]:[html:has(&)]:scroll-pb-[calc(2_*_max(80px,3.925rem_+_20px)_+_0.375rem_+_1.5rem_+_5px)]'
].join(' ');

function Tenant() {
  const { t } = useTranslation('common');
  const store = useContext(StoreContext);
  const router = useRouter();
  const queryClient = useQueryClient();
  const tenantId = router.query.id;
  const viewers = usePresence('tenant', tenantId);

  const { data: tenant, isLoading: tenantLoading } = useQuery({
    queryKey: [QueryKeys.TENANTS, tenantId],
    queryFn: () => fetchTenant(tenantId),
    enabled: !!tenantId && tenantId !== 'new'
  });

  // Distinguish "creating new tenant" from "tenant id not found".
  const tenantNotFound =
    tenantId && tenantId !== 'new' && !tenantLoading && !tenant;

  const { data: properties = [] } = useQuery({
    queryKey: [QueryKeys.PROPERTIES],
    queryFn: fetchProperties
  });

  const { data: leases = [] } = useQuery({
    queryKey: [QueryKeys.LEASES],
    queryFn: fetchLeases
  });

  // Tenant create/update can change property assignments, rent base, lease,
  // begin/end dates and discounts — all of which feed rent computation,
  // dashboard counters and accounting (settlements, incoming/outgoing).
  // PROPERTIES is invalidated because property occupancy status flips when
  // a tenant is added/removed/reassigned.
  const _invalidateAllTenantDependents = () => {
    queryClient.invalidateQueries({ queryKey: [QueryKeys.TENANTS] });
    queryClient.invalidateQueries({ queryKey: [QueryKeys.RENTS] });
    queryClient.invalidateQueries({ queryKey: [QueryKeys.DASHBOARD] });
    queryClient.invalidateQueries({ queryKey: [QueryKeys.PROPERTIES] });
    queryClient.invalidateQueries({ queryKey: [QueryKeys.ACCOUNTING] });
  };

  const saveMutation = useMutation({
    mutationFn: (data) => (data._id ? updateTenant(data) : createTenant(data)),
    onSuccess: _invalidateAllTenantDependents
  });

  const removeMutation = useMutation({
    mutationFn: (ids) => deleteTenant(ids),
    onSuccess: _invalidateAllTenantDependents
  });

  const [openRentHistoryDialog, setOpenRentHistoryDialog] = useState(false);
  const [selectedRentHistory, setSelectedRentHistory] = useState(null);
  const [openConfirmEditTenant, setOpenConfirmEditTenant] = useState(false);
  const [openConfirmDeleteTenant, setOpenConfirmDeleteTenant] = useState(false);
  const [readOnly, setReadOnly] = useState(true);
  const [openTerminateLeaseDialog, setOpenTerminateLeaseDialog] =
    useState(false);

  // Update readOnly when tenant data loads
  useEffect(() => {
    if (tenant) {
      setReadOnly(tenant.terminated || !!tenant.properties?.length);
    }
  }, [tenant]);

  const onEditTenant = useCallback(() => setReadOnly(false), []);

  const onDeleteTenant = useCallback(async () => {
    try {
      await removeMutation.mutateAsync([tenant._id]);
      router.back();
    } catch (error) {
      const status = error?.response?.status;
      switch (status) {
        case 422:
          return toast.error(
            t('Tenant cannot be deleted because some rents have been paid')
          );
        case 404:
          return toast.error(t('Tenant does not exist'));
        case 403:
          return toast.error(t('You are not allowed to delete the tenant'));
        default:
          return toast.error(t('Something went wrong'));
      }
    }
  }, [removeMutation, tenant, router, t]);

  const onSubmit = useCallback(
    async (tenantPart) => {
      const current = tenant || {};
      const properties = (current.properties || []).map(
        ({ propertyId, entryDate, exitDate, rent, expenses }) => ({
          propertyId, entryDate, exitDate, rent, expenses
        })
      );
      const data = {
        isCompany: false,
        isVat: false,
        ...current,
        properties,
        ...tenantPart
      };

      try {
        const saved = await saveMutation.mutateAsync(data);
        if (!data._id) {
          await router.push(
            `/${router.query.organization}/tenants/${saved._id}`
          );
        }
      } catch (error) {
        const status = error?.response?.status;
        const apiMessage = error?.response?.data?.message;
        if (data._id) {
          switch (status) {
            case 422:
              return toast.error(apiMessage || t('Tenant name is missing'));
            case 403:
              return toast.error(t('You are not allowed to update the tenant'));
            case 409:
              // saved in another window meanwhile (the server's version check)
              return toast.error(
                t(
                  'This tenant was changed by another window. Reload the page and try again.'
                )
              );
            default:
              return toast.error(t('Something went wrong'));
          }
        } else {
          switch (status) {
            case 422:
              return toast.error(apiMessage || t('Tenant name is missing'));
            case 403:
              return toast.error(t('You are not allowed to add a tenant'));
            case 409:
              return toast.error(apiMessage || t('The tenant already exists'));
            default:
              return toast.error(t('Something went wrong'));
          }
        }
      }
    },
    [tenant, saveMutation, router, t]
  );

  const selected = tenant || {};

  const onArchiveTenant = useCallback(async () => {
    try {
      if (selected.archived) {
        await unarchiveTenant(selected._id);
        toast.success(t('Tenant unarchived'));
      } else {
        await archiveTenant(selected._id);
        toast.success(t('Tenant archived'));
      }
      // Archive/unarchive flips tenant visibility everywhere it's listed
      // (rent rolls, dashboard, property occupancy). Reuse the helper.
      _invalidateAllTenantDependents();
      router.back();
    } catch {
      toast.error(t('Something went wrong'));
    }
    // queryClient is stable across renders so we don't list the helper.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected._id, selected.archived, router, t]);

  const showTerminateLeaseButton = useMemo(
    () =>
      !!(
        selected.beginDate &&
        selected.endDate &&
        !selected.terminationDate &&
        !selected.stepperMode &&
        !selected.terminated
      ),
    [selected]
  );

  const showEditButton = useMemo(
    () => !selected.stepperMode && selected.properties?.length > 0,
    [selected.properties?.length, selected.stepperMode]
  );

  const handleBack = useCallback(() => {
    router.back();
  }, [router]);

  const handleDeleteTenant = useCallback(() => {
    // A tenant with recorded payments CANNOT be hard-deleted (the rent history
    // must be preserved). The button used to be silently disabled/transparent,
    // so the user got no explanation and no way forward. Explain why + point to
    // Archive (which preserves the history) instead of opening a doomed dialog.
    if (selected?.hasPayments) {
      return toast.error(
        t(
          'Cannot delete a tenant with recorded payments. Use Archive to keep the payment history.'
        )
      );
    }
    setOpenConfirmDeleteTenant(true);
  }, [selected?.hasPayments, t]);

  const handleTerminateLease = useCallback(
    () => setOpenTerminateLeaseDialog(true),
    []
  );

  const handleRentHistory = useCallback(() => {
    setSelectedRentHistory(selected);
    setOpenRentHistoryDialog(true);
  }, [selected]);

  const handleEditTenant = useCallback(
    () => setOpenConfirmEditTenant(true),
    []
  );

  if (tenantNotFound) {
    return <NotFound />;
  }

  return (
    <Page
      loading={tenantLoading}
      actionBarInFlow
      ActionBar={
        <div className={TENANT_ACTIONS_ROW}>
          <ShortcutButton
            className={PHONE_BUTTON}
            labelClassName={PHONE_LABEL}
            label={t('Back')}
            Icon={LuArrowLeft}
            onClick={handleBack}
          />
          <ShortcutButton
            className={PHONE_BUTTON}
            labelClassName={PHONE_LABEL}
            label={selected.archived ? t('Unarchive') : t('Archive')}
            Icon={selected.archived ? LuArchiveRestore : LuArchive}
            onClick={onArchiveTenant}
            dataCy="archiveResourceButton"
          />
          <ShortcutButton
            className={PHONE_BUTTON}
            labelClassName={PHONE_LABEL}
            label={t('Delete')}
            Icon={LuTrash}
            onClick={handleDeleteTenant}
            dataCy="removeResourceButton"
          />
          {showTerminateLeaseButton ? (
            <ShortcutButton
              className={PHONE_BUTTON}
              labelClassName={PHONE_LABEL}
              label={t('Terminate')}
              Icon={LuStopCircle}
              onClick={handleTerminateLease}
            />
          ) : null}
          {showEditButton ? (
            <ShortcutButton
              className={PHONE_BUTTON}
              labelClassName={PHONE_LABEL}
              label={t('Edit')}
              Icon={LuPencil}
              onClick={handleEditTenant}
            />
          ) : null}
          {showEditButton ? (
            <ShortcutButton
              className={PHONE_BUTTON}
              labelClassName={PHONE_LABEL}
              Icon={LuHistory}
              label={t('Schedule')}
              onClick={handleRentHistory}
            />
          ) : null}
        </div>
      }
      dataCy="tenantPage"
    >
      <PresenceBanner viewers={viewers} />
      {/* Display-serif page title (the tenant name) — the "where am I?" anchor
          the page lacked (only section headers existed). */}
      {!selected.stepperMode && selected.name && (
        <h1 className="font-display text-display text-ink mb-4">
          {selected.name}
        </h1>
      )}
      {selected.stepperMode ? (
        <Card>
          <TenantStepper tenant={selected} leases={leases} properties={properties} organization={store.organization.selected} onSubmit={onSubmit} />
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="md:col-span-2">
              <TenantTabs tenant={selected} leases={leases} properties={properties} organization={store.organization.selected} onSubmit={onSubmit} readOnly={readOnly} />
            </div>
            {!!selected.properties && (
              <div className="hidden md:grid grid-cols-1 gap-4 h-fit">
                <ContractOverviewCard tenant={selected} />
                <RentOverviewCard tenant={selected} />
              </div>
            )}
          </div>
          <TerminateLeaseDialog
            open={openTerminateLeaseDialog}
            setOpen={setOpenTerminateLeaseDialog}
            tenant={selected}
          />
          <ConfirmDialog
            title={
              selected.terminated
                ? t('Lease terminated on {{terminationDate}}', {
                    terminationDate: moment(
                      selected.terminationDate,
                      'DD/MM/YYYY'
                    ).format('LL')
                  })
                : t('Lease running')
            }
            subTitle={t(
              'Modifying this form might break the contract signed with the tenant'
            )}
            subTitle2={t('Continue editing?')}
            open={openConfirmEditTenant}
            setOpen={setOpenConfirmEditTenant}
            onConfirm={onEditTenant}
          />
        </>
      )}
      <RentHistoryDialog
        open={openRentHistoryDialog}
        setOpen={setOpenRentHistoryDialog}
        data={selectedRentHistory}
      />
      <Dialog open={openConfirmDeleteTenant} onOpenChange={setOpenConfirmDeleteTenant}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('Delete tenant')}: {selected.name}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            {selected.hasPayments && (
              <p className="text-sm text-destructive">{t('Warning: This tenant has recorded payments.')}</p>
            )}
            {selected.endDate && moment(selected.terminationDate || selected.endDate, 'DD/MM/YYYY').isAfter(moment()) && (
              <p className="text-sm text-warning">{t('Warning: The lease is still active.')}</p>
            )}
          </div>
          <DialogFooter className="flex-col gap-2 sm:flex-col">
            {!selected.hasPayments && selected.endDate && moment(selected.terminationDate || selected.endDate, 'DD/MM/YYYY').isAfter(moment()) && (
              <Button
                variant="outline"
                className="w-full"
                onClick={async () => {
                  try {
                    // E15: include __v so the server-side optimistic-lock
                    // check on PATCH /tenants/:id receives the same version
                    // we read with. Without it the server returns 422.
                    await saveMutation.mutateAsync({
                      _id: selected._id,
                      __v: selected.__v,
                      terminationDate: new Date().toISOString()
                    });
                    await removeMutation.mutateAsync([selected._id]);
                    setOpenConfirmDeleteTenant(false);
                    router.back();
                  } catch {
                    toast.error(t('Something went wrong'));
                  }
                }}
              >
                {t('Terminate lease and delete')}
              </Button>
            )}
            {!selected.hasPayments && (
              <Button
                variant="destructive"
                className="w-full"
                onClick={async () => {
                  await onDeleteTenant();
                  setOpenConfirmDeleteTenant(false);
                }}
              >
                {t('Delete anyway')}
              </Button>
            )}
            {selected.hasPayments && (
              <p className="text-sm text-muted-foreground">{t('Tenant cannot be deleted because some rents have been paid')}</p>
            )}
            <Button variant="ghost" className="w-full" onClick={() => setOpenConfirmDeleteTenant(false)}>
              {t('Cancel')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Page>
  );
}

export default withAuthentication(Tenant);

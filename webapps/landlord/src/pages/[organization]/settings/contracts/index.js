import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle
} from '../../../../components/ui/card';
import {
  fetchLeases,
  QueryKeys,
  updateLease
} from '../../../../utils/restcalls';
import { useCallback, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '../../../../components/ui/button';
import { cn } from '../../../../utils';
import { Label } from '../../../../components/ui/label';
import { LuPlusCircle } from 'react-icons/lu';
import NewLeaseDialog from '../../../../components/organization/lease/NewLeaseDialog';
import Page from '../../../../components/Page';
import ShortcutButton, {
  PHONE_BUTTON,
  PHONE_LABEL
} from '../../../../components/ShortcutButton';
import { Switch } from '../../../../components/ui/switch';
import { toast } from 'sonner';
import { useRouter } from 'next/router';
import useTranslation from 'next-translate/useTranslation';
import { withAuthentication } from '../../../../components/Authentication';

function LeasesSettings() {
  const { t } = useTranslation('common');
  const router = useRouter();
  const queryClient = useQueryClient();
  const [openNewLeaseDialog, setOpenNewLeaseDialog] = useState(false);
  const leasesQuery = useQuery({
    queryKey: [QueryKeys.LEASES],
    queryFn: () => fetchLeases()
  });
  const leaseMutation = useMutation({
    mutationFn: updateLease,
    onSuccess: () => {
      // Toggling lease active state changes which leases are available for
      // tenants and may affect rent generation. Invalidate TENANTS+RENTS
      // per the lease-mutation rule.
      queryClient.invalidateQueries({ queryKey: [QueryKeys.LEASES] });
      queryClient.invalidateQueries({ queryKey: [QueryKeys.TENANTS] });
      queryClient.invalidateQueries({ queryKey: [QueryKeys.RENTS] });
    }
  });

  const handleNewLeaseDialog = useCallback(() => {
    setOpenNewLeaseDialog(true);
  }, [setOpenNewLeaseDialog]);

  const handleLeaseChange = useCallback(
    async (active, lease) => {
      await leaseMutation.mutateAsync({ ...lease, active });
    },
    [leaseMutation]
  );

  // These two toasts used to sit in the RENDER BODY, so they re-fired on every
  // re-render for as long as isError held — a stack of duplicates. And the fetch error
  // named "organizations" on the contracts page. Both moved into effects keyed on the
  // error so each failure toasts exactly once.
  useEffect(() => {
    if (leasesQuery.isError) {
      toast.error(t('Error fetching contracts'));
    }
  }, [leasesQuery.isError, t]);

  useEffect(() => {
    if (leaseMutation.isError) {
      toast.error(t('The change was not saved. Try again.'));
    }
  }, [leaseMutation.isError, t]);

  return (
    <Page
      loading={leasesQuery.isLoading}
      ActionBar={
        <div className="grid grid-cols-[repeat(5,minmax(min-content,1fr))] md:grid-cols-5 gap-1.5 md:gap-4 max-md:overflow-x-auto">
          <ShortcutButton
            className={PHONE_BUTTON}
            labelClassName={PHONE_LABEL}
            label={t('New contract')}
            Icon={LuPlusCircle}
            disabled={false}
            onClick={handleNewLeaseDialog}
          />
        </div>
      }
      dataCy="contractsPage"
    >
      <Card>
        <CardHeader>
          <CardTitle>{t('Contracts')}</CardTitle>
          <CardDescription>
            {t('Contracts to rent out your properties')}.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {leasesQuery.data?.map((lease) => {
            return (
              <Card
                key={lease._id}
                className={cn(
                  'p-4 min-h-56 md:min-h-48',
                  lease.active ? '' : 'text-muted-foreground bg-secondary'
                )}
              >
                <div>
                  <Button
                    variant="link"
                    onClick={() => {
                      router.push(
                        `/${router.query.organization}/settings/contracts/${lease._id}`
                      );
                    }}
                    className={cn(
                      'text-xl text-left text-wrap font-semibold p-0 ',
                      lease.active ? '' : 'text-muted-foreground'
                    )}
                    data-cy="openResourceButton"
                  >
                    {lease.name}
                  </Button>
                </div>
                <div className="text-xs text-muted-foreground mt-1.5">
                  {lease.numberOfTerms && lease.timeRange
                    ? t('{{numberOfTerms}} {{timeRange}}', {
                        numberOfTerms: lease.numberOfTerms,
                        timeRange: t(lease.timeRange)
                      })
                    : ''}
                </div>
                <div className="mt-4 h-20 md:h-14 overflow-auto">
                  {lease.description}
                </div>
                <div className="flex items-center justify-end gap-2 mt-4">
                  <Label
                    className="text-xs text-muted-foreground font-normal"
                    htmlFor={`contract-active-${lease._id}`}
                  >
                    {t('Activate contract')}
                  </Label>
                  <Switch
                    id={`contract-active-${lease._id}`}
                    checked={lease.active}
                    onCheckedChange={(checked) =>
                      handleLeaseChange(checked, lease)
                    }
                  />
                </div>
              </Card>
            );
          })}
        </CardContent>
      </Card>
      <NewLeaseDialog
        open={openNewLeaseDialog}
        setOpen={setOpenNewLeaseDialog}
      />
    </Page>
  );
}

export default withAuthentication(LeasesSettings);

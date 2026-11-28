import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from './ui/dialog';
import {
  Drawer,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle
} from './ui/drawer';
import { cn } from '../utils';
import Loading from './Loading';
import { useMediaQuery } from 'usehooks-ts';
import useTranslation from 'next-translate/useTranslation';

function InProgress() {
  const { t } = useTranslation('common');
  return (
    <div className="flex items-center justify-center gap-2 text-sm h-10 md:justify-normal">
      <span>{t('In progress')}</span>
      <Loading fullScreen={false} className="size-4" />
    </div>
  );
}

export default function ResponsiveDialog({
  open,
  setOpen,
  renderHeader,
  renderContent,
  renderFooter,
  isLoading,
  className
}) {
  const { t } = useTranslation('common');
  const isDesktop = useMediaQuery('(min-width: 768px)', {
    initializeWithValue: false
  });
  const handleOpenChange = (value) => {
    if (isLoading) {
      return;
    }
    setOpen(value);
  };

  const handleEscape = (e) => {
    if (isLoading) {
      e.preventDefault();
      return;
    }
    // Funnel Esc through the same close path so any caller-supplied
    // setOpen(false) cleanup (form reset, dirty check) runs.
    setOpen(false);
  };

  if (isDesktop) {
    return (
      <Dialog open={open} onOpenChange={handleOpenChange} modal={true}>
        <DialogContent
          className={className}
          onInteractOutside={(e) => e.preventDefault()}
          onEscapeKeyDown={handleEscape}
        >
          {renderHeader ? (
            <DialogHeader className="text-lg font-semibold leading-none tracking-tight px-4">
              {/* sr-only keeps the dialog accessible-name announced by
                  screen readers; `hidden` would remove it from the a11y
                  tree entirely, leaving a nameless dialog. */}
              <DialogTitle className="sr-only">{t('Dialog')}</DialogTitle>
              {renderHeader()}
            </DialogHeader>
          ) : null}

          {/* Cap content height at 75vh and scroll inside the dialog
              shell so tall forms (Repair edit, Building expense, etc.)
              don't push the footer below the viewport. The mobile drawer
              already does this — desktop should too. */}
          {renderContent ? (
            <div className="px-4 max-h-[75vh] overflow-y-auto scrollbar-branded">
              {renderContent()}
            </div>
          ) : null}

          {renderFooter ? (
            <DialogFooter className="px-4">
              {!isLoading ? renderFooter() : <InProgress />}
            </DialogFooter>
          ) : null}
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Drawer open={open} onOpenChange={handleOpenChange} dismissible={false}>
      <DrawerContent className={cn('w-full', className)}>
        {renderHeader ? (
          <DrawerHeader className="text-lg md:text-xl font-semibold leading-none tracking-tight px-4">
            <DrawerTitle className="hidden">{t('Dialog')}</DrawerTitle>
            {renderHeader()}
          </DrawerHeader>
        ) : null}

        {renderContent ? (
          <div className="flex justify-center p-4 max-h-[85vh] overflow-y-auto scrollbar-branded">
            {renderContent()}
          </div>
        ) : null}

        {renderFooter ? (
          <DrawerFooter className="px-4">
            {!isLoading ? renderFooter() : <InProgress />}
          </DrawerFooter>
        ) : null}
      </DrawerContent>
    </Drawer>
  );
}

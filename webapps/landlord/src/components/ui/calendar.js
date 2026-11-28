import * as React from 'react';
import { LuChevronLeft, LuChevronRight } from 'react-icons/lu';
import { buttonVariants } from './button';
import { cn } from '../../utils';
import { DayPicker } from 'react-day-picker';
import { de } from 'date-fns/locale/de';
import { el } from 'date-fns/locale/el';
import { enUS } from 'date-fns/locale/en-US';
import { es } from 'date-fns/locale/es';
import { fr } from 'date-fns/locale/fr';
import { ptBR } from 'date-fns/locale/pt-BR';
import useTranslation from 'next-translate/useTranslation';

const DAY_PICKER_LOCALES = {
  el,
  en: enUS,
  'fr-FR': fr,
  'de-DE': de,
  'es-CO': es,
  'pt-BR': ptBR
};

// The calendar's month and weekday names follow the language of the app; a language it
// does not know reads English.
function dayPickerLocale(lang) {
  return DAY_PICKER_LOCALES[lang] ?? enUS;
}

function Calendar({ className, classNames, showOutsideDays = true, ...props }) {
  const { lang } = useTranslation('common');
  return (
    <DayPicker
      locale={dayPickerLocale(lang)}
      // Monday first in every language but English (the Greek week, and the rest of the app)
      weekStartsOn={lang === 'en' ? 0 : 1}
      showOutsideDays={showOutsideDays}
      className={cn('p-3', className)}
      classNames={{
        months: 'flex flex-col sm:flex-row space-y-4 sm:space-x-4 sm:space-y-0',
        month: 'space-y-4',
        caption: 'flex justify-center pt-1 relative items-center',
        caption_label: 'text-sm font-medium',
        nav: 'space-x-1 flex items-center',
        nav_button: cn(
          buttonVariants({ variant: 'outline' }),
          'h-7 w-7 bg-transparent p-0 opacity-50 hover:opacity-100'
        ),
        nav_button_previous: 'absolute left-1',
        nav_button_next: 'absolute right-1',
        table: 'w-full border-collapse space-y-1',
        head_row: 'flex',
        head_cell:
          'text-muted-foreground rounded-md w-9 font-normal text-[0.8rem]',
        row: 'flex w-full mt-2',
        cell: 'h-9 w-9 text-center text-sm p-0 relative [&:has([aria-selected].day-range-end)]:rounded-r-md [&:has([aria-selected].day-outside)]:bg-accent/50 [&:has([aria-selected])]:bg-accent first:[&:has([aria-selected])]:rounded-l-md last:[&:has([aria-selected])]:rounded-r-md focus-within:relative focus-within:z-20',
        day: cn(
          buttonVariants({ variant: 'ghost' }),
          'h-9 w-9 p-0 font-normal aria-selected:opacity-100'
        ),
        day_range_end: 'day-range-end',
        // Wave-26 round-3g: --primary is ink (near-black) so the selected
        // day was almost invisible against the cream cell. Olive (success
        // brand color) reads as "confirmed/affirmative" and stays legible
        // in both light and dark themes.
        day_selected:
          'bg-olive text-white hover:bg-olive hover:text-white focus:bg-olive focus:text-white',
        day_today: 'bg-accent text-accent-foreground',
        day_outside:
          'day-outside text-muted-foreground opacity-50 aria-selected:bg-accent/50 aria-selected:text-muted-foreground aria-selected:opacity-30',
        day_disabled: 'text-muted-foreground opacity-50',
        day_range_middle:
          'aria-selected:bg-accent aria-selected:text-accent-foreground',
        day_hidden: 'invisible',
        ...classNames
      }}
      components={{
        // eslint-disable-next-line no-unused-vars
        IconLeft: ({ ...props }) => <LuChevronLeft className="h-4 w-4" />,
        // eslint-disable-next-line no-unused-vars
        IconRight: ({ ...props }) => <LuChevronRight className="h-4 w-4" />
      }}
      {...props}
    />
  );
}
Calendar.displayName = 'Calendar';

export { Calendar, dayPickerLocale };

import { cn } from '../utils';

// A row of shortcut buttons on a phone (below 768 px), as the dashboard strip
// does it (BAR390): the label at 11 px (the text-label size, written as a value
// because cn() drops the named token beside a text colour), on as many lines as
// it needs (the clamp unset, its box kept), no side padding; the keyboard's focus
// ring drawn inside the button, because a row that scrolls sideways cuts what is
// painted outside it. The row itself takes columns never narrower than their
// longest word (repeat(N, minmax(min-content, 1fr)) columns) and scrolls
// sideways inside itself (max-md:overflow-x-auto) where they do not fit; the
// tenant page's six wrap onto further rows instead. A computer is untouched:
// every class here is max-md.
export const PHONE_BUTTON =
  'max-md:px-0 max-md:focus-visible:ring-inset max-md:focus-visible:ring-offset-0';
export const PHONE_LABEL =
  'max-md:px-0 max-md:text-[0.6875rem] max-md:leading-[1.4] max-md:[-webkit-line-clamp:unset]';

/*
 * ShortcutButton — DESIGN.md Components / dashboard shortcut.
 *
 * A single shortcut tile in the dashboard's shortcut bar. NOT a Button variant
 * because it has its own visual logic: stacked icon + label on mobile (the
 * fixed bottom bar), inline horizontal on desktop. Uses bone surface, hover
 * to cream, sea-blue focus ring.
 */
export default function ShortcutButton({
  Icon,
  label,
  onClick,
  disabled,
  className,
  labelClassName,
  dataCy,
  ...rest
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      data-cy={dataCy || rest['data-cy']}
      className={cn(
        // Vertical icon-above-label layout in every viewport. Greek labels
        // get up to 2 lines instead of truncating mid-word.
        'group relative flex flex-col items-center justify-start gap-2 h-full min-h-[80px] w-full px-2 py-3',
        'text-label font-medium text-ink-soft text-center leading-tight',
        'rounded-md border border-stone-line bg-bone',
        'transition-colors duration-base ease-out-quart',
        'hover:bg-cream hover:text-ink',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sea focus-visible:ring-offset-2 focus-visible:ring-offset-bone',
        'disabled:pointer-events-none disabled:opacity-50',
        className
      )}
    >
      {Icon ? (
        <Icon className="size-[18px] text-ink-muted shrink-0 group-hover:text-sea transition-colors duration-base ease-out-quart" />
      ) : null}
      <span className={cn('line-clamp-2 px-1', labelClassName)}>{label}</span>
    </button>
  );
}

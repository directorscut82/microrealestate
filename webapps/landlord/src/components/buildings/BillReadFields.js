import { Input } from '../ui/input';
import moment from 'moment';
import NumberFormat from '../NumberFormat';
import useTranslation from 'next-translate/useTranslation';

/**
 * The amount as the landlord would write it — «110,00», not «110».
 *
 * Safe to seed in Greek form because the confirm path parses it back with
 * parseGreekMoney, which handles both «1.234,56» and «1234.56». Untouched values
 * therefore round-trip exactly; only the DISPLAY changes.
 */
export function formatSeedAmount(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  return n.toFixed(2).replace('.', ',');
}

/**
 * What was read of a bill, with its payment code: ONE block for the upload window's card
 * (BillImportDialog) and the bell's card of a bill sent to the bot (InboxBell), so the two
 * show the same picture, the same fields, the same labels, in the same order (BOTCARD F).
 *
 * `parsed` is the read bill (its `irisCodeBase64` / `paymentCodeKind` drawn by the api's
 * billparser `paymentCodeOf`, the same for both). `amountOverride` is «Ποσό» as typed
 * (undefined: untouched) and `onAmountChange(value)` takes what is typed; `readOnlyAmount`:
 * «Ποσό» shown, not edited (the bell). `stacked`: the picture above the fields (the bell
 * is 420px wide).
 */
export default function BillReadFields({
  parsed,
  filename,
  amountOverride,
  onAmountChange,
  readOnlyAmount = false,
  stacked = false
}) {
  const { t } = useTranslation('common');
  return (
    // ─ WHAT WAS READ ─────────────────────────────────────────────────
    //   QR left at a readable-but-not-dominant size, values right.
    //
    //   The grid is `max-content 1fr`, NOT two equal columns: at 50/50 the
    //   labels claimed half the width and every value was squeezed, so the
    //   παροχή broke mid-number across two lines, the period split a single
    //   range across three, and both the amount input and the RF code were
    //   clipped off the right edge (with a horizontal scrollbar to prove it).
    //   Values now get all the remaining space, long codes truncate with the
    //   full value on hover instead of being cut, and nothing overflows.
    <div
      className={
        stacked
          ? 'flex flex-col gap-4'
          : 'flex flex-col gap-4 sm:flex-row sm:items-start'
      }
    >
      {/* The scannable payment code, on the left. ΔΕΗ prints an IRIS QR; ΕΥΔΑΠ
          prints a BARCODE instead (its scannable code is the 41-digit run under
          the barcode beside the ΑΠΟΚΟΜΜΑ ΤΑΜΕΙΟΥ) and no RF code at all, so the
          IRIS generator declines and this block used to render nothing for a
          ΕΥΔΑΠ bill. A Code 128 is wide, not square: showing it in the QR's
          `size-40` box squashes it into an unscannable smear, which is worse
          than showing none — so the kind decides the box. */}
      {parsed.irisCodeBase64 ? (
        parsed.paymentCodeKind === 'barcode' ? (
          <div className={stacked ? 'w-full shrink-0' : 'w-full shrink-0 sm:w-72'}>
            <img
              src={`data:image/png;base64,${parsed.irisCodeBase64}`}
              alt={t('Payment barcode')}
              className="h-20 w-full rounded border border-border bg-white object-contain p-2"
            />
            <div className="mt-1 text-center text-[0.6875rem] leading-tight text-muted-foreground">
              {t('Scan to pay')}
            </div>
          </div>
        ) : (
          <div className={stacked ? 'shrink-0 self-center' : 'shrink-0'}>
            <img
              src={`data:image/png;base64,${parsed.irisCodeBase64}`}
              alt={t('IRIS payment QR code')}
              className="size-40 rounded border border-border bg-white p-2"
            />
            <div className="mt-1 w-40 text-center text-[0.6875rem] leading-tight text-muted-foreground">
              {t('Scan to pay (IRIS)')}
            </div>
          </div>
        )
      ) : null}

      <div className="min-w-0 flex-1">
        <div className="mb-1.5 text-[0.6875rem] font-medium uppercase tracking-wide text-ink-muted">
          {/* WHERE the values came from. A figure lifted verbatim from a PDF's
              own text layer is trustworthy in a way an OCR'd one is not, and this
              label is the only thing on the card that says which.
              It is read from `textSource`, which the PARSER reports, because both
              previous attempts to infer it produced a CONSTANT: testing
              `result.ocrText` (set only on a failed parse) labelled every
              successfully-parsed photo «Από το PDF», and testing
              `parsed.ocrText` — which the server sets unconditionally from
              rawText, and all three parser routes assign it — labelled every bill
              «Από την εικόνα (OCR)», including digital PDFs. Three distinct modes
              need three labels; a scanned PDF is OCR'd and must not be presented
              as a text-layer read. */}
          {parsed?.textSource === 'pdf-text'
            ? t('Read from the PDF text')
            : parsed?.textSource === 'pdf-ocr'
              ? t('Read from a scanned PDF (OCR)')
              : parsed?.textSource === 'image-ocr'
                ? t('Read from the image (OCR)')
                : // No textSource: an OLD result shape, or a failed parse whose
                  // partial fields are shown. Fall back to the FILENAME rather
                  // than to a guess that reads as certainty.
                  /\.pdf$/i.test(filename || '')
                  ? t('Read from the PDF')
                  : t('Read from the image (OCR)')}
        </div>

        <dl className="grid grid-cols-[max-content_1fr] items-baseline gap-x-3 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">{t('Amount')}</dt>
          <dd className={readOnlyAmount ? 'min-w-0 font-medium' : 'min-w-0'}>
            {/* Editable in the window: an OCR misread of the total («173,48» as «17348»)
                would otherwise flow verbatim into the bill and, via «Χρέωση
                ενοικιαστών», into every tenant's rent. Shown only, in the bell. */}
            {readOnlyAmount ? (
              <NumberFormat value={parsed.totalAmount} />
            ) : (
              <span className="flex items-center gap-1.5">
                <Input
                  type="text"
                  inputMode="decimal"
                  className="h-8 w-28 text-sm tabular-nums"
                  value={
                    amountOverride !== undefined
                      ? amountOverride
                      : formatSeedAmount(parsed.totalAmount)
                  }
                  onChange={(e) => onAmountChange(e.target.value)}
                  // Emptied is «as read» (the confirm sends the amount read), so on leaving
                  // the box shows it again: what is shown is what will be sent (R4).
                  onBlur={(e) => {
                    if (!e.target.value.trim()) onAmountChange(undefined);
                  }}
                  aria-label={t('Amount')}
                />
                <span className="text-muted-foreground">€</span>
              </span>
            )}
          </dd>

          <dt className="text-muted-foreground">{t('Supply number')}</dt>
          <dd className="min-w-0 whitespace-nowrap font-mono text-xs tabular-nums">
            {/* CARD C5: a part not read shows «—», as «Ποσό» does */}
            {String(parsed.billingId ?? '').trim() ? parsed.billingId : '—'}
          </dd>

          <dt className="text-muted-foreground">{t('Period')}</dt>
          <dd className="min-w-0 whitespace-nowrap tabular-nums">
            {!parsed.periodStart && !parsed.periodEnd ? (
              '—'
            ) : (
              <>
                {parsed.periodStart ? moment(parsed.periodStart).format('L') : '—'}
                {' – '}
                {parsed.periodEnd ? moment(parsed.periodEnd).format('L') : '—'}
              </>
            )}
          </dd>

          {/* Issue date was simply absent from this card, though the parser
              reads it and it is what the landlord cross-checks against the
              paper bill. */}
          {parsed.issueDate && (
            <>
              <dt className="text-muted-foreground">{t('Issue Date')}</dt>
              <dd className="min-w-0 whitespace-nowrap tabular-nums">
                {moment(parsed.issueDate).format('L')}
              </dd>
            </>
          )}

          {parsed.dueDate && (
            <>
              <dt className="text-muted-foreground">{t('Due Date')}</dt>
              <dd className="min-w-0 whitespace-nowrap tabular-nums">
                {moment(parsed.dueDate).format('L')}
              </dd>
            </>
          )}

          {parsed.rfCode && (
            <>
              <dt className="text-muted-foreground">{t('RF Code')}</dt>
              {/* break-all, NOT truncate: the landlord pays from this code, so
                  hiding its tail behind a tooltip is the clipping bug again in a
                  politer form. At this width it fits on one line anyway. */}
              <dd className="min-w-0 break-all font-mono text-xs">
                {parsed.rfCode}
              </dd>
            </>
          )}

          {/* BOTCARD (review 6): the 18-digit ΑΡ. ΠΑΡΑΣΤΑΤΙΚΟΥ a ΕΥΔΑΠ PDF's text gives is a
              reference, not a payable code: no barcode is drawn of it (billparser
              `paymentCodeOf`), and its row says what it is. */}
          {parsed.provider === 'eydap' && /^\d{18}$/.test(String(parsed.paymentCode ?? '')) && (
            <>
              <dt className="text-muted-foreground">{t('Document no.')}</dt>
              <dd className="min-w-0 break-all font-mono text-xs">{parsed.paymentCode}</dd>
            </>
          )}
        </dl>
      </div>
    </div>
  );
}

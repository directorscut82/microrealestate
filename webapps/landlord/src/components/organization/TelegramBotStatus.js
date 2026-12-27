import { LuAlertTriangle, LuCheck } from 'react-icons/lu';
import moment from 'moment';
import useTelegramStatus from '../../hooks/useTelegramStatus';
import useTranslation from 'next-translate/useTranslation';

// the server's «DD/MM/YYYY HH:mm», in the organisation's clock
const SINCE = /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/;

/**
 * (ALIVE) What the line under «Chat ID διαχειριστή» says for the bot's state as the api answers
 * it (GET /telegram/status), or null for no line (Telegram off, no answer, an answer it cannot
 * read). `tone`: the app's success, error or muted text; the first two carry their mark.
 */
export function telegramStatusLine(status, t, now = new Date()) {
  const since = typeof status?.since === 'string' && SINCE.test(status.since) ? status.since : null;
  switch (status?.state) {
    case 'working': {
      const at = Date.parse(status.lastPollAt);
      if (!Number.isFinite(at)) return null;
      // as the bell prints a time; a clock of the browser behind the server's says «just now»
      const when = moment(Math.min(at, now.getTime())).from(now);
      return { tone: 'success', text: t('The bot is working. Last contact with Telegram {{when}}.', { when }) };
    }
    case 'refused':
      return since && {
        tone: 'error',
        text: t('The bot has not reached Telegram since {{since}}. Telegram does not accept the token. Check the «Bot token».', { since })
      };
    case 'failing':
      return since && { tone: 'error', text: t('The bot has not reached Telegram since {{since}} (connection error).', { since }) };
    case 'silent':
      return since && { tone: 'error', text: t('The bot has not reached Telegram since {{since}}.', { since }) };
    case 'never':
      return { tone: 'muted', text: t('The bot has not reached Telegram yet.') };
    default:
      return null;
  }
}

const TONE = {
  success: { className: 'text-success', Icon: LuCheck },
  error: { className: 'text-destructive', Icon: LuAlertTriangle },
  muted: { className: 'text-muted-foreground', Icon: null }
};

/** The line, for the SAVED settings only (`enabled`: Telegram on with a token, as stored). */
export default function TelegramBotStatus({ organizationId, enabled }) {
  const { t } = useTranslation('common');
  const { data } = useTelegramStatus(organizationId, enabled);
  const line = enabled ? telegramStatusLine(data, t) : null;
  if (!line) return null;
  const { className, Icon } = TONE[line.tone];
  return (
    <p data-cy="telegramBotStatus" className={`mt-2 flex items-start gap-1.5 text-sm ${className}`}>
      {Icon && <Icon className="size-4 shrink-0 mt-0.5" aria-hidden="true" />}
      <span className="min-w-0 break-words">{line.text}</span>
    </p>
  );
}

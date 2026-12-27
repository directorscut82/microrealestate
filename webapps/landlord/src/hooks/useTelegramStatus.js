import { fetchTelegramStatus, QueryKeys } from '../utils/restcalls';
import { useQuery } from '@tanstack/react-query';

// the line is read again while the page is open: the poller records at most once a minute
export const TELEGRAM_STATUS_REFRESH_MS = 30_000;

/**
 * (ALIVE) The state of the organisation's bot, for the line in Settings › Third-parties. Asked
 * only when the SAVED settings have Telegram on with a token (`enabled`).
 */
export default function useTelegramStatus(organizationId, enabled) {
  return useQuery({
    queryKey: [QueryKeys.TELEGRAM_STATUS, organizationId],
    queryFn: fetchTelegramStatus,
    enabled: !!organizationId && !!enabled,
    refetchInterval: TELEGRAM_STATUS_REFRESH_MS
  });
}

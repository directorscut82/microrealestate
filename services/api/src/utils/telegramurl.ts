/**
 * The base address of the Telegram Bot API: `TELEGRAM_API_URL` when the deployment sets it
 * (a test's fake Telegram, e2e-playwright/tools/fake-telegram.mjs), else Telegram's own.
 * Every Telegram address of this service is built here.
 *
 * The bot's token is in the path of every request built on it, so the base decides where the
 * token goes. Only `https://<host>`, or plain http to this machine, is taken, and an address
 * only (no path, query, fragment or credentials), written in ASCII with no punycode label (a
 * look-alike of a host in another script is refused, not translated). Anything else is
 * refused: one line is
 * logged (without the value, which may carry credentials) and Telegram's own address is used.
 *
 * A twin lives in services/emailer/src/telegramurl.ts (the emailer cannot import the api):
 * change both together.
 */
// A namespace import: a test's stand-in of the shared library need not declare Service or
// logger for a module that imports this one to load.
import * as common from '@microrealestate/common';

export const TELEGRAM_DEFAULT_BASE = 'https://api.telegram.org';
const THIS_MACHINE = ['localhost', '127.0.0.1', '[::1]'];

/** The base a value stands for (its origin, no trailing slash), or null when it is refused. */
export function acceptTelegramBase(value: string): string | null {
  // A letter of another script or a full-width digit would be translated by the parser into
  // another host (or this machine) than the one the value seems to name.
  if ([...value].some((c) => c.charCodeAt(0) > 0x7f)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const secure = url.protocol === 'https:';
  const local = url.protocol === 'http:' && THIS_MACHINE.includes(url.hostname);
  if (!secure && !local) return null;
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
  if (url.hostname.split('.').some((label) => label.startsWith('xn--'))) return null;
  return url.origin;
}

function _configured(): string | undefined {
  let value: string | undefined;
  try {
    value = (common.Service?.getInstance()?.envConfig?.getValues() as any)?.TELEGRAM_API_URL;
  } catch {
    // no service set up (a script, a unit test): the environment alone
  }
  return value || process.env.TELEGRAM_API_URL;
}

let _resolved: { value: string | undefined; base: string } | null = null;

/** The base, decided once per configured value (a refusal is logged once). */
export function telegramApiBase(): string {
  const value = _configured();
  if (_resolved && _resolved.value === value) return _resolved.base;
  let base = TELEGRAM_DEFAULT_BASE;
  if (value !== undefined) {
    const accepted = acceptTelegramBase(value);
    if (accepted) base = accepted;
    else {
      common.logger?.error(
        `telegram: TELEGRAM_API_URL refused (only https://<host>, or http://localhost, 127.0.0.1 or [::1], in ASCII, with no path, query or credentials): using ${TELEGRAM_DEFAULT_BASE}`
      );
    }
  }
  _resolved = { value, base };
  return base;
}

/** `<base>/bot<token>/<method>` */
export function telegramBotUrl(botToken: string, method: string): string {
  return `${telegramApiBase()}/bot${botToken}/${method}`;
}

/** `<base>/file/bot<token>/<file_path>` (the download of a file getFile named) */
export function telegramFileUrl(botToken: string, filePath: string): string {
  return `${telegramApiBase()}/file/bot${botToken}/${filePath}`;
}

/**
 * The axios options of every Telegram request. None with Telegram's own address (its requests
 * stay what they were). With a configured one: no redirect (a redirect would carry the
 * token-bearing address to whatever host it names) and no proxy (`http_proxy` would receive
 * the whole address, token included).
 */
export function telegramAxiosOptions(): { maxRedirects?: number; proxy?: false } {
  return telegramApiBase() === TELEGRAM_DEFAULT_BASE ? {} : { maxRedirects: 0, proxy: false };
}

/** The same for fetch, which in Node 20 reads no proxy variable: a redirect is an error. */
export function telegramFetchOptions(): { redirect?: 'error' } {
  return telegramApiBase() === TELEGRAM_DEFAULT_BASE ? {} : { redirect: 'error' };
}

/**
 * A text about one Telegram request (an error, an answer's `description`, a line that prints a
 * value the server answered), as it may be logged or thrown: THIS request's token taken out of
 * it, and nothing else. Removed: the whole token, its URL-encoded form (`:` as `%3A` / `%3a`),
 * and its secret alone (what follows the colon) when that is at least 20 characters. By value,
 * not by shape: a text that does not hold the token is returned as it was. A text that cannot
 * be read (an object whose conversion throws) is «(unreadable)», never an exception.
 */
export function redactTelegramToken(text: unknown, botToken: string | null | undefined): string {
  let out: string;
  try {
    out = String(text);
  } catch {
    return '(unreadable)';
  }
  if (!botToken) return out;
  const forms = [botToken, botToken.replace(/:/g, '%3A'), botToken.replace(/:/g, '%3a')];
  const colon = botToken.indexOf(':');
  if (colon >= 0 && botToken.length - colon - 1 >= 20) forms.push(botToken.slice(colon + 1));
  // the longest first, so the whole token is one «<redacted>», not an id beside one
  for (const form of [...new Set(forms)].sort((x, y) => y.length - x.length)) {
    out = out.split(form).join('<redacted>');
  }
  return out;
}

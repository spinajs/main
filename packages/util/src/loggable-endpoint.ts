import { isIP } from 'node:net';
import { errorCode } from '@spinajs/exceptions';
import { safeDecodeURIComponent } from './string.js';

// Some collectors take the API key as a path segment; a long or encoded segment is masked rather than guessed at.
const PLAIN_PATH_SEGMENT = /^[\w.~-]{0,16}$/;
// A resolver gets a host name as written, so a scheme, userinfo, port, path or query in it becomes a DNS question.
const NOT_IN_A_HOST_NAME = /[@:/\\?#\s]/;
// Shorter secrets are too common in a message to be masked on their own.
const MIN_SECRET = 4;
// A message that repeats at least this much of the endpoint's start is taken as an echo of it, possibly cut short.
const MIN_ECHO = 12;
// Shorter parts (`v1`, `api`) are too common in a message to be masked on their own.
const MIN_PART = 4;

const isPlain = (segment: string): boolean => PLAIN_PATH_SEGMENT.test(segment);

function parsed(endpoint: string): URL | undefined {
  try {
    return new URL(endpoint);
  } catch {
    return undefined;
  }
}

function attempt(transform: (text: string) => string, text: string): string | undefined {
  try {
    return transform(text);
  } catch {
    return undefined;
  }
}

/** The endpoint without userinfo, query and fragment, and with every path segment that may be a token masked, for logs. */
export function loggableEndpoint(endpoint: string): string {
  const url = parsed(endpoint);
  if (url === undefined) return '<not a URL>';
  // Without a host (`apikey:…`, `mailto:…`) everything after the scheme is the opaque part.
  if (url.host === '') return `${url.protocol}//***`;
  const path = url.pathname
    .split('/')
    .map((segment) => (isPlain(segment) ? segment : '***'))
    .join('/');
  return `${url.protocol}//${url.host}${path}`;
}

/**
 * An error's class and message for a log line next to `loggableEndpoint(endpoint)`: the exporter's messages can repeat
 * the endpoint as configured, so every echo of it, whole or cut short, and every secret part of it is redacted.
 * The error's code stands in for an empty message, which Node gives when every address of a host refused.
 */
export function loggableReason(error: unknown, endpoint: string): string {
  const message = error instanceof Error ? `${error.name}: ${error.message || (errorCode(error) ?? '')}` : String(error);
  if (endpoint === '') return message;
  const url = parsed(endpoint);
  const safe = loggableEndpoint(endpoint);
  const echoes = [endpoint, url?.href, attempt(encodeURI, endpoint), attempt(encodeURIComponent, endpoint)].filter((echo) => echo !== undefined);
  let reason = replaceEchoes(message, [...new Set(echoes)], safe);
  for (const part of secretParts(url)) reason = reason.split(part).join('***');
  // a message can also quote another service's URL (a token endpoint, a proxy) with its credentials
  // a scheme starts only where a run of scheme characters starts, so a long word, hex or base64 run is scanned once (linear);
  // a run may begin with digits (`42https://`), and the userinfo ends at the last @ before the path, as URL parsers read it
  const userinfoMasked = reason.replace(/(?<![a-z0-9+.-])([0-9+.-]*)([a-z][a-z0-9+.-]*:\/\/)[^\s/?#]*@/gi, '$1$2***@');
  // its query or fragment can carry a token (`?access_token=…`): names kept, values masked, as for the endpoint
  return userinfoMasked.replace(/(?<![a-z0-9+.-])[0-9+.-]*[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]*/gi, withoutQueryValues);
}

const TRAILING_PUNCTUATION = '.,;:!)]';

function withoutQueryValues(url: string): string {
  const cut = url.search(/[?#]/);
  if (cut === -1) return url;
  // the sentence's punctuation after a quoted URL is not part of it
  let end = url.length;
  while (end > cut + 1 && TRAILING_PUNCTUATION.includes(url.charAt(end - 1))) end--;
  const rest = url.slice(cut, end);
  const hash = rest.indexOf('#');
  const search = hash === -1 ? rest : rest.slice(0, hash);
  const params = search === '' ? '' : `?${search.slice(1).split('&').map(maskedParam).join('&')}`;
  const fragment = hash === -1 ? '' : hash === rest.length - 1 ? '#' : '#***';
  return `${url.slice(0, cut)}${params}${fragment}${url.slice(end)}`;
}

/** As in `secretParts()`, a parameter with no value or an empty one may be a bare secret, so its name goes too. */
function maskedParam(param: string): string {
  if (param === '') return param;
  const equals = param.indexOf('=');
  return equals === -1 || equals === param.length - 1 ? '***' : `${param.slice(0, equals)}=***`;
}

/** Replaces, left to right, the longest run that starts like one of the echoes and matches it as far as it goes. */
function replaceEchoes(text: string, echoes: string[], safe: string): string {
  let result = text;
  let from = 0;
  while (from < result.length) {
    const length = Math.max(0, ...echoes.map((echo) => echoLength(result, from, echo)));
    if (length === 0) {
      from++;
      continue;
    }
    result = result.slice(0, from) + safe + result.slice(from + length);
    from += safe.length;
  }
  return result;
}

function echoLength(text: string, from: number, echo: string): number {
  let length = 0;
  while (length < echo.length && text.charAt(from + length) === echo.charAt(length)) length++;
  return length >= Math.min(MIN_ECHO, echo.length) ? length : 0;
}

function secretParts(url: URL | undefined): string[] {
  if (url === undefined) return [];
  // A parameter's name is kept (`token`), its value is secret; a bare `?abc` is a name with no value, and secret.
  const query = [...url.searchParams].map(([name, value]) => (value === '' ? name : value));
  const raw = [url.username, url.password, url.search.slice(1), url.hash.slice(1), ...query];
  raw.push(...(url.host === '' ? [url.pathname] : url.pathname.split('/').filter((segment) => !isPlain(segment))));
  const parts = raw.flatMap((part) => [part, safeDecodeURIComponent(part)]).filter((part) => part.length >= MIN_PART);
  return [...new Set(parts)].sort((a, b) => b.length - a.length);
}

/**
 * Whether a parsed URL has an `@` after its host. Such a URL had an unencoded `/`, `?` or `#` in its user name or password:
 * the WHATWG parser and the legacy `url.parse()` then disagree on the host, and the latter dials a piece of the password.
 */
export function hasBrokenUserinfo(url: URL): boolean {
  return `${url.pathname}${url.search}${url.hash}`.includes('@');
}

/** Whether `host` is an IP address (IPv6 without brackets) or a name with no scheme, userinfo, port, path, query or whitespace. */
export function isHostName(host: string): boolean {
  return isIP(host) !== 0 || (host !== '' && !NOT_IN_A_HOST_NAME.test(host));
}

/** `scheme://host:port` for logs, with an IPv6 host in brackets; a host that is not a host name is never printed. */
export function loggableHost(scheme: string, host: string, port?: number): string {
  if (!isHostName(host)) return '<not a host name>';
  return `${scheme}://${isIP(host) === 6 ? `[${host}]` : host}${port === undefined ? '' : `:${port}`}`;
}

/** `text` with every secret of 4 or more characters, as written and percent-encoded, replaced by `mask`. */
export function redactSecrets(text: string, secrets: ReadonlyArray<string | undefined>, mask = '***'): string {
  const forms = secrets
    .filter((secret): secret is string => typeof secret === 'string' && secret.length >= MIN_SECRET)
    .flatMap((secret) => [secret, encodeURIComponent(secret)]);
  // the longest first, so a login that is part of the password does not leave the rest of it readable
  return [...new Set(forms)].sort((a, b) => b.length - a.length).reduce((result, secret) => result.split(secret).join(mask), text);
}

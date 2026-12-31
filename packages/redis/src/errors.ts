/**
 * Redis repeats up to 128 characters of the arguments in its unknown-command reply. A URL or `user:password@` set as
 * `host` or `path` comes back in the message and fields such as `hostname`. `(?<!\S)` keeps the last pattern linear:
 * without it a long word full of `:` takes minutes.
 */
function redact(text: string): string {
  return text
    .replace(/(with args beginning with: ).*/s, '$1<redacted>')
    .replace(/(password=)[^&\s]*/gi, '$1<redacted>')
    .replace(/(:\/\/).*@/g, '$1<redacted>@')
    .replace(/(?<!\S)[^\s:]*:\S*@/g, '<redacted>@');
}

function strip(error: Error): void {
  Reflect.deleteProperty(error, 'command');
  // Node's "Invalid URL" error keeps the whole URL here.
  Reflect.deleteProperty(error, 'input');
  const { message } = error;
  for (const key of Object.getOwnPropertyNames(error)) {
    const text: unknown = Reflect.get(error, key);
    // Reflect.set: a frozen error stays as thrown instead of turning into a TypeError that quotes it.
    if (typeof text === 'string' && key !== 'stack') Reflect.set(error, key, redact(text));
  }
  // Only the message in it: paths such as node_modules/@spinajs would be redacted too.
  if (typeof error.stack === 'string') Reflect.set(error, 'stack', error.stack.split(message).join(error.message));
}

/**
 * The same error, without the arguments of the failed command: keys, stored values, the AUTH password. ioredis puts them
 * on the error as `command`, and on each error of a transaction in `previousErrors`; no client option leaves them out.
 */
export function withoutArguments<T>(error: T): T {
  if (!(error instanceof Error)) return error;
  strip(error);
  if ('previousErrors' in error && Array.isArray(error.previousErrors)) {
    for (const previous of error.previousErrors) if (previous instanceof Error) strip(previous);
  }
  return error;
}

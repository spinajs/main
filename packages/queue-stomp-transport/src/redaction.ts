import { loggableReason, redactSecrets } from '@spinajs/util';

/**
 * A reason for a log line or an error: `loggableReason()` ( the broker redacted ), then every configured credential of
 * 4 or more characters masked, as written and percent-encoded. A thrown value with no string form gets a fixed text instead of throwing.
 */
export function reasonOf(err: unknown, host: string, secrets: ReadonlyArray<string | undefined>): string {
  let reason: string;
  try {
    reason = loggableReason(err, host);
  } catch {
    // a thrown value with no string form: `Object.create(null)`, or a toString that throws
    reason = 'a thrown value that cannot be printed';
  }
  return redactSecrets(reason, secrets);
}

// stompjs prints every frame it sends, the CONNECT frame with its passcode header too. Not `.*$`: `.` stops at a CR,
// U+2028 or U+2029, which an unescaped CONNECT header can carry.
const PASSCODE_HEADER = /^passcode:[^\n]*/gm;

/** A stompjs debug line with the passcode header of a printed CONNECT frame masked. */
export function withoutPasscode(line: string): string {
  return line.replace(PASSCODE_HEADER, 'passcode:***');
}

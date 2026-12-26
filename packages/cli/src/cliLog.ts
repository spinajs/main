import { DI } from '@spinajs/di';
import { errorMessage } from '@spinajs/exceptions';
import { Log } from '@spinajs/log-common';
import { InternalLoggerProxy } from '@spinajs/internal-logger';
import { CommanderError } from 'commander';

const FLUSH_LIMIT_MS = 2000;

/**
 * An application may run without @spinajs/log, which this package cannot depend on: log needs fs, and fs needs this
 * package. Resolving the abstract `Log` would then yield an instance without log methods.
 *
 * @param isRegistered - registration probe, replaceable in tests
 */
export function resolveCliLog(isRegistered: () => boolean = () => DI.check(Log)): Log {
  return isRegistered() ? DI.resolve(Log, ['CLI']) : DI.resolve(InternalLoggerProxy, ['CLI']);
}

/**
 * Tells why the process is about to exit. Stderr always gets the message, because the configured targets may be a
 * file or nothing a terminal shows; they get it too, and are flushed, since `process.exit` would drop what they hold.
 * Commander's own errors already went out through the `writeErr` of `Cli`.
 */
export async function reportFatal(err: unknown, write: (line: string) => void = (line) => console.error(line)): Promise<void> {
  if (!(err instanceof CommanderError)) {
    write(errorMessage(err));
  }
  if (!DI.check(Log)) {
    return;
  }
  try {
    if (!(err instanceof CommanderError)) {
      resolveCliLog().error(errorMessage(err));
    }
    await Promise.race([Log.flushAll(), new Promise((resolve) => setTimeout(resolve, FLUSH_LIMIT_MS))]);
  } catch {
    // The failure may be the logger's own configuration; stderr has the message.
  }
}

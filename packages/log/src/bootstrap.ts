import { Configuration } from "@spinajs/configuration";
import { Autoinject, Bootstrapper, Container, DI, Injectable, SyncService, type IContainer } from "@spinajs/di";
import { Log, setLogContextProvider } from "@spinajs/log-common";
import { ambientLogContext } from "./trace-context.js";
import { wirePerfScope } from "./perf.js";
import "./schemas/log.configuration.js";
import { inspect, types } from "node:util";

// Long enough for a buffered File / Loki / OTLP target to write the fatal entry, short enough not to hang a crashed app.
const EXIT_FLUSH_TIMEOUT_MS = 5000;

let exiting = false;

/**
 * Node calls resuming after an uncaught exception unsafe, so the process ends with 1 once the targets are flushed;
 * `logger.exitOnUncaught: false` keeps it running as before.
 */
function exitAfterFlush(): void {
  // Without a resolved configuration (a failed boot) the switch cannot be read, and the process exits.
  if (exiting || DI.get(Configuration)?.get<boolean>("logger.exitOnUncaught") === false) {
    return;
  }

  exiting = true;
  setTimeout(() => process.exit(1), EXIT_FLUSH_TIMEOUT_MS);
  void Log.flushAll().then(() => process.exit(1));
}

// `throw null`, `Promise.reject()` or a plain object give no Error, and an Error of another realm fails `instanceof`.
// `inspect` shows the reason's fields and never throws, as `String()` does for a null-prototype object.
const asError = (reason: unknown): Error => (reason instanceof Error || types.isNativeError(reason) ? reason : new Error(inspect(reason), { cause: reason }));

function reportAndExit(what: string, err: Error, write: (log: Log) => void): void {
  let logged = false;
  // the logger needs its configuration; before that only the console is there
  if (DI.has(Configuration)) {
    try {
      write(DI.resolve(Log, ["process"]));
      logged = true;
    } catch (loggerError) {
      // an error that leaves this handler ends the process at once, and the original one is never reported
      console.error("The logger failed:", loggerError);
    }
  }

  if (!logged) {
    console.error(`Unhandled ${what}: \n reason: ${err.message} \n stack:${err.stack}`);
  }

  // With exitOnUncaught off the process keeps running, which also stops Node from exiting with 1: a failed boot (an
  // invalid configuration) must still not end with 0.
  process.exitCode = 1;
  exitAfterFlush();
}

const uncaughtExceptionHandler = (thrown: unknown) => {
  const err = asError(thrown);
  reportAndExit("exception", err, (log) => log.fatal(err, "Unhandled exception occured"));
};

const unhandledRejection = (rejected: unknown, p: Promise<unknown>) => {
  const reason = asError(rejected);
  reportAndExit("rejection", reason, (log) => log.fatal({ error: reason, promise: p }, "Unhandled rejection at Promise ${promise}"));
};

// Guard so a double bootstrap ( eg. re-run in the same process ) does not
// register the beforeExit drain twice.
let beforeExitAttached = false;

// The handlers are shared, so they stay while any container that booted the log is live.
let processHandlerOwners = 0;

/** Ties the process handlers to the container that booted the log: its dispose() or restore() disposes this. */
class ProcessHandlerOwner extends SyncService {
  public resolve(): void {
    processHandlerOwners++;
    super.resolve();
  }

  public async dispose(): Promise<void> {
    // restore() can put an owner that was already disposed back into the cache
    if (!this.resolved) return;
    this.resolved = false;
    if (--processHandlerOwners === 0) {
      process.removeListener("uncaughtException", uncaughtExceptionHandler);
      process.removeListener("unhandledRejection", unhandledRejection);
    }
  }
}

@Injectable(Bootstrapper)
export class LogBotstrapper extends Bootstrapper {
  @Autoinject(Container)
  protected Container!: IContainer;

  public bootstrap(): void {
    // Best-effort teardown drain: on a CLEAN process exit, force-flush every
    // logger's targets so buffered File / Loki / OTLP entries are written out.
    // beforeExit does NOT run on hard exits ( process.exit / signals / crashes ),
    // so this only catches clean drains. Do not double-register.
    if (!beforeExitAttached) {
      beforeExitAttached = true;
      // Node emits beforeExit again after every flush that did async work. The next round writes what the last one
      // logged; without the time bound a target that keeps failing would never let the process end.
      let drainUntil = 0;
      process.on("beforeExit", () => {
        drainUntil ||= Date.now() + EXIT_FLUSH_TIMEOUT_MS;
        if (Date.now() < drainUntil) {
          void Log.flushAll();
        }
      });
    }

    // Feed the ambient async-context store into every log entry ( merged at
    // lowest precedence by createLogMessageObject ). LogContext resolves the
    // same DI-singleton AsyncLocalStorage the http module runs per action, so
    // logs inherit requestId / realIp / ... for free; the ids of the active
    // OpenTelemetry span come on top.
    setLogContextProvider(ambientLogContext);

    // Wire the per-request perf accumulator onto the same async store.
    wirePerfScope();

    // check if we run tests,
    // hook for uncaughtException causes to not showing
    // mocha errors in console
    if (!process.env.TESTING) {
      process.removeListener("uncaughtException", uncaughtExceptionHandler);
      process.removeListener("unhandledRejection", unhandledRejection);

      process.on("uncaughtException", uncaughtExceptionHandler);
      process.on("unhandledRejection", unhandledRejection);
      this.Container.resolve(ProcessHandlerOwner);
    }
  }
}

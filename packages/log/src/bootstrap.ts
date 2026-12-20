import { Configuration, registerConfigurationSchema } from "@spinajs/configuration";
import { Autoinject, Bootstrapper, Container, DI, Injectable, SyncService, type IContainer } from "@spinajs/di";
import { Log, setLogContextProvider } from "@spinajs/log-common";
import { ambientLogContext } from "./trace-context.js";
import { wirePerfScope } from "./perf.js";
import CONFIGURATION_SCHEMA from "./schemas/log.configuration.js";
import { inspect, types } from "node:util";

// Long enough for a buffered File / Loki / OTLP target to write the fatal entry, short enough not to hang a crashed app.
const EXIT_FLUSH_TIMEOUT_MS = 5000;

let exiting = false;

/**
 * Node calls resuming after an uncaught exception unsafe, so the process ends with 1 once the targets are flushed;
 * `logger.exitOnUncaught: false` keeps it running as before.
 */
function exitAfterFlush(): void {
  // Without a resolved configuration (a failed boot) the switch cannot be read, and the default applies.
  if (exiting || DI.get(Configuration)?.get<boolean>("logger.exitOnUncaught", true) === false) {
    return;
  }

  exiting = true;
  setTimeout(() => process.exit(1), EXIT_FLUSH_TIMEOUT_MS);
  void Log.flushAll().then(() => process.exit(1));
}

// `throw null`, `Promise.reject()` or a plain object give no Error, and an Error of another realm fails `instanceof`.
// `inspect` shows the reason's fields and never throws, as `String()` does for a null-prototype object.
const asError = (reason: unknown): Error => (reason instanceof Error || types.isNativeError(reason) ? reason : new Error(inspect(reason), { cause: reason }));

const uncaughtExceptionHandler = (thrown: unknown) => {
  const err = asError(thrown);
  // if we have configuration resolved, we can assume that logger can read configuration
  // so log to default log
  // if not log to console
  if (DI.has(Configuration)) {
    const log = DI.resolve(Log, ["process"]);
    log.fatal(err, "Unhandled exception occured");
  } else {
    console.error("Unhandled exception: \n reason: " + err.message + " \n stack:" + err.stack);
  }

  // With exitOnUncaught off the process keeps running, which also stops Node from exiting with 1: a failed boot (an
  // invalid configuration) must still not end with 0.
  process.exitCode = 1;
  exitAfterFlush();
};

const unhandledRejection = (rejected: unknown, p: Promise<unknown>) => {
  const reason = asError(rejected);
  // if we have configuration resolved, we can assume that logger can read configuration
  // so log to default log
  // if not log to console
  if (DI.has(Configuration)) {
    const log = DI.resolve(Log, ["process"]);
    log.fatal({ error: reason, promise: p }, "Unhandled rejection at Promise ${promise}");
  } else {
    console.error("Unhandled rejection: \n reason: " + reason.message + " \n stack:" + reason.stack);
  }

  process.exitCode = 1;
  exitAfterFlush();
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
    registerConfigurationSchema(CONFIGURATION_SCHEMA);

    // Best-effort teardown drain: on a CLEAN process exit, force-flush every
    // logger's targets so buffered File / Loki / OTLP entries are written out.
    // beforeExit does NOT run on hard exits ( process.exit / signals / crashes ),
    // so this only catches clean drains. Node-only ( guard mirrors
    // internal-logger ); do not double-register.
    if (!beforeExitAttached && typeof process !== "undefined" && typeof process.on === "function") {
      beforeExitAttached = true;
      process.on("beforeExit", () => {
        void Log.flushAll();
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

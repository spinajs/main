// Runs in a fresh node process (see fatal-exit.test.ts): the mocha process sets its own exit code.
import { Bootstrapper, DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { ICommonTargetOptions, ILogEntry, LogLevel, LogTarget } from '@spinajs/log-common';

import { LogBotstrapper } from '../../src/index.js';

const mode = process.argv[2];

const CONSOLE = { targets: [{ name: 'Console', type: 'ConsoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Console' }] };

/** Buffers entries and writes them out only when flushed, after a delay; in `-hang` modes its flush never ends. */
class ProbeFlushTarget extends LogTarget<ICommonTargetOptions> {
  private fatal = false;

  public write(entry: ILogEntry): void {
    if (entry.Level === LogLevel.Fatal) this.fatal = true;
  }

  public forceFlush(): Promise<void> {
    if (mode.endsWith('-hang')) {
      // a handle that keeps the process alive, as a stuck network target does
      setInterval(() => undefined, 1000);
      return new Promise(() => undefined);
    }
    return new Promise((resolve) =>
      setTimeout(() => {
        process.stdout.write(`__PROBE__flushed:${this.fatal ? 'fatal' : 'nothing'}__PROBE__\n`);
        resolve();
      }, 200),
    );
  }
}

class ThrowingTarget extends LogTarget<ICommonTargetOptions> {
  public write(): void {
    throw new Error('probe broken target');
  }
}

/** The logger of the handlers fails before it reaches the console; the loggers used in the boot work. */
const failing = (type: string) => ({
  targets: [{ name: 'Failing', type }, ...CONSOLE.targets],
  rules: [{ name: 'process', level: 'trace', target: 'Failing' }, ...CONSOLE.rules],
});

function loggerConfiguration(): unknown {
  if (mode.startsWith('invalid')) return { targets: 'not-a-list' };
  if (mode.endsWith('-unregistered-target')) return failing('NotRegisteredTarget');
  if (mode.endsWith('-throwing-target')) return failing('ThrowingTarget');
  const flushed = { targets: [...CONSOLE.targets, { name: 'Probe', type: 'ProbeFlushTarget' }], rules: [...CONSOLE.rules, { name: '*', level: 'trace', target: 'Probe' }] };
  const logger = mode.includes('-flush') ? flushed : CONSOLE;
  return mode.endsWith('-keep') ? { ...logger, exitOnUncaught: false } : logger;
}

class ProbeConfiguration extends FrameworkConfiguration {
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): unknown {
    return { logger: loggerConfiguration() };
  }
}

async function boot(): Promise<void> {
  for (const b of await DI.resolve(Array.ofType(Bootstrapper))) {
    await b.bootstrap();
  }
  await DI.resolve(Configuration);
  process.stdout.write('__PROBE__resolved__PROBE__\n');
}

DI.register(ProbeConfiguration).as(Configuration);
DI.register(ProbeFlushTarget).as('ProbeFlushTarget');
DI.register(ThrowingTarget).as('ThrowingTarget');

const listenerCounts = (): string => `${process.listenerCount('unhandledRejection')},${process.listenerCount('uncaughtException')}`;
const printListeners = (label: string): void => void process.stdout.write(`__PROBE__${label}:${listenerCounts()}__PROBE__\n`);

if (mode === 'disposed' || mode === 'restored') {
  printListeners('before');
  const snapshot = DI.RootContainer.snapshot();
  await boot();
  printListeners('booted');
  if (mode === 'disposed') await DI.RootContainer.dispose();
  else await DI.RootContainer.restore(snapshot);
  printListeners('after');
} else if (mode === 'two-apps') {
  printListeners('before');
  // as createTestApp's child apps are
  const first = DI.RootContainer.child({ isolateSingletons: true });
  const second = DI.RootContainer.child({ isolateSingletons: true });
  first.resolve(LogBotstrapper).bootstrap();
  second.resolve(LogBotstrapper).bootstrap();
  printListeners('booted');
  await first.dispose();
  printListeners('one-left');
  await second.dispose();
  printListeners('after');
} else if (mode === 'restored-after-dispose') {
  printListeners('before');
  const first = DI.RootContainer.child({ isolateSingletons: true });
  const second = DI.RootContainer.child({ isolateSingletons: true });
  first.resolve(LogBotstrapper).bootstrap();
  const booted = first.snapshot();
  second.resolve(LogBotstrapper).bootstrap();
  printListeners('booted');
  await first.dispose();
  await first.restore(booted);
  await first.dispose();
  printListeners('one-left');
  await second.dispose();
  printListeners('after');
} else if (mode === 'booted-twice') {
  printListeners('before');
  await boot();
  await boot();
  await DI.RootContainer.dispose();
  printListeners('after');
} else if (mode === 'invalid-unawaited') {
  // An entry that starts its boot and neither awaits nor catches it.
  void boot();
} else if (mode.startsWith('early')) {
  // The handlers are installed, the Configuration is never resolved: they log to the console.
  for (const b of await DI.resolve(Array.ofType(Bootstrapper))) {
    await b.bootstrap();
  }
  const reason: unknown =
    mode === 'early-throw-null'
      ? null
      : mode === 'early-reject-object'
        ? { code: 'E_PROBE_OBJECT' }
        : mode === 'early-reject-realm'
          ? (await import('node:vm')).runInNewContext('new Error("probe realm")')
          : undefined;
  setTimeout(() => {
    if (mode === 'early-throw-null') throw reason;
    void (async () => {
      throw reason;
    })();
  }, 10);
  setTimeout(() => process.stdout.write('__PROBE__still-running__PROBE__\n'), 1000);
} else {
  await boot();
}

if (mode.startsWith('throw') || mode.startsWith('reject')) {
  setTimeout(() => {
    if (mode.startsWith('reject')) void Promise.reject(new Error('probe unhandled rejection'));
    else throw new Error('probe uncaught exception');
  }, 10);
  setTimeout(() => process.stdout.write('__PROBE__still-running__PROBE__\n'), 1000);
}

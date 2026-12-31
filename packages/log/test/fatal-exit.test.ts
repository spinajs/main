import 'mocha';
import { expect } from 'chai';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROBE = join(PKG_ROOT, 'test', 'support', 'probe.fatal-exit.ts');

function probe(mode: string) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // LogBotstrapper installs its process handlers only outside tests.
  delete env.TESTING;
  const started = Date.now();
  const r = spawnSync(process.execPath, ['--no-warnings', '--experimental-specifier-resolution=node', '--loader', 'ts-node/esm', PROBE, mode], { cwd: PKG_ROOT, encoding: 'utf8', env, timeout: 60_000 });
  return { status: r.status, out: `${r.stdout}${r.stderr}`, ms: Date.now() - started };
}

describe('LogBotstrapper process handlers', function () {
  this.timeout(120000);

  it('make an app whose Configuration is invalid exit with 1 when its entry awaits the boot', () => {
    const r = probe('invalid-awaited');

    expect(r.out).to.contain('Invalid configuration');
    expect(r.out).to.not.contain('__PROBE__resolved__PROBE__');
    expect(r.status, r.out).to.equal(1);
  });

  it('make an app whose Configuration is invalid exit with 1 when its entry leaves the boot unawaited', () => {
    const r = probe('invalid-unawaited');

    expect(r.out).to.contain('Invalid configuration');
    expect(r.out).to.not.contain('__PROBE__resolved__PROBE__');
    expect(r.status, r.out).to.equal(1);
  });

  it('log an uncaught exception and end the process with 1', () => {
    const r = probe('throw');

    expect(r.out).to.contain('Unhandled exception occured');
    expect(r.out).to.contain('probe uncaught exception');
    expect(r.out).to.not.contain('__PROBE__still-running__PROBE__');
    expect(r.status, r.out).to.equal(1);
  });

  it('log an unhandled rejection and end the process with 1', () => {
    const r = probe('reject');

    // Node's own default prints the reason and exits with 1 too: only the logger writes this line
    expect(r.out).to.contain('Unhandled rejection at Promise');
    expect(r.out).to.contain('probe unhandled rejection');
    expect(r.out).to.not.contain('__PROBE__still-running__PROBE__');
    expect(r.status, r.out).to.equal(1);
  });

  for (const [mode, error] of [
    ['throw-unregistered-target', 'probe uncaught exception'],
    ['reject-unregistered-target', 'probe unhandled rejection'],
    ['throw-throwing-target', 'probe uncaught exception'],
  ]) {
    it(`report the original error and end the process with 1 when the logger fails: ${mode}`, () => {
      const r = probe(mode);

      expect(r.out).to.contain('__PROBE__resolved__PROBE__');
      expect(r.out).to.contain(error);
      expect(r.out).to.not.contain('__PROBE__still-running__PROBE__');
      expect(r.status, r.out).to.equal(1);
    });
  }

  it('log a rejection whose reason is undefined before the configuration is resolved, and end the process with 1', () => {
    const r = probe('early-reject-undefined');

    expect(r.out).to.contain('Unhandled rejection');
    expect(r.out).to.not.contain('Cannot read properties');
    expect(r.out).to.not.contain('__PROBE__still-running__PROBE__');
    expect(r.status, r.out).to.equal(1);
  });

  it('log a thrown null before the configuration is resolved, and end the process with 1', () => {
    const r = probe('early-throw-null');

    expect(r.out).to.contain('Unhandled exception');
    expect(r.out).to.not.contain('Cannot read properties');
    expect(r.out).to.not.contain('__PROBE__still-running__PROBE__');
    expect(r.status, r.out).to.equal(1);
  });

  it('log the fields of a rejected plain object before the configuration is resolved', () => {
    const r = probe('early-reject-object');

    expect(r.out).to.contain('E_PROBE_OBJECT');
    expect(r.status, r.out).to.equal(1);
  });

  it('keep the stack of an Error from another realm', () => {
    const r = probe('early-reject-realm');

    expect(r.out).to.contain('probe realm');
    // the frame of the vm script; a wrapped reason would print the stack of the handler instead
    expect(r.out).to.contain('evalmachine');
    expect(r.out).to.not.contain('at asError');
    expect(r.status, r.out).to.equal(1);
  });

  it('flush the targets before the exit, so a buffered target writes the fatal entry', () => {
    const r = probe('throw-flush');

    expect(r.out).to.contain('__PROBE__flushed:fatal__PROBE__');
    expect(r.out).to.not.contain('__PROBE__still-running__PROBE__');
    expect(r.status, r.out).to.equal(1);
  });

  it('flush the targets before the exit after an unhandled rejection too', () => {
    const r = probe('reject-flush');

    expect(r.out).to.contain('__PROBE__flushed:fatal__PROBE__');
    expect(r.out).to.not.contain('__PROBE__still-running__PROBE__');
    expect(r.status, r.out).to.equal(1);
  });

  it('exit with 1 after the flush time bound when a target never finishes its flush', () => {
    const r = probe('throw-flush-hang');

    expect(r.status, r.out).to.equal(1);
    expect(r.ms, 'the 5 s bound, not the 60 s spawn timeout').to.be.lessThan(40_000);
  });

  it('exit with 0 after the flush time bound when a file target cannot write its file', () => {
    const r = probe('exit-unwritable');

    expect(r.out).to.contain('__PROBE__work-done__PROBE__');
    expect(r.out.split('Cannot write log messages').length - 1, r.out).to.equal(1);
    expect(r.status, r.out).to.equal(0);
    expect(r.ms, 'the 5 s bound, not the 60 s spawn timeout').to.be.lessThan(40_000);
  });

  it('write what a target drops during the exit flush into the fallback file', () => {
    const r = probe('exit-dropped');

    expect(r.out).to.contain('__PROBE__file:probe last line__PROBE__');
    expect(r.status, r.out).to.equal(0);
  });

  // `unhandledRejection,uncaughtException` listener counts
  const listeners = (out: string, label: string) => out.split('__PROBE__').find((part) => part.startsWith(`${label}:`))?.slice(label.length + 1);

  it('remove both process handlers when the container that booted the app is disposed', () => {
    const r = probe('disposed');

    expect(listeners(r.out, 'booted'), r.out).to.not.equal(listeners(r.out, 'before'));
    expect(listeners(r.out, 'after'), r.out).to.equal(listeners(r.out, 'before'));
    expect(r.status, r.out).to.equal(0);
  });

  it('remove both process handlers when the container is restored to a snapshot taken before the boot, as a test app is', () => {
    const r = probe('restored');

    expect(listeners(r.out, 'booted'), r.out).to.not.equal(listeners(r.out, 'before'));
    expect(listeners(r.out, 'after'), r.out).to.equal(listeners(r.out, 'before'));
    expect(r.status, r.out).to.equal(0);
  });

  it('keep the process handlers until the last of two booted containers is disposed', () => {
    const r = probe('two-apps');

    expect(listeners(r.out, 'one-left'), r.out).to.equal(listeners(r.out, 'booted'));
    expect(listeners(r.out, 'after'), r.out).to.equal(listeners(r.out, 'before'));
    expect(r.status, r.out).to.equal(0);
  });

  it('count a container once when a restore puts its disposed owner back and it is disposed again', () => {
    const r = probe('restored-after-dispose');

    expect(listeners(r.out, 'one-left'), r.out).to.equal(listeners(r.out, 'booted'));
    expect(listeners(r.out, 'after'), r.out).to.equal(listeners(r.out, 'before'));
    expect(r.status, r.out).to.equal(0);
  });

  it('remove the process handlers when a container that booted twice is disposed', () => {
    const r = probe('booted-twice');

    expect(listeners(r.out, 'after'), r.out).to.equal(listeners(r.out, 'before'));
    expect(r.status, r.out).to.equal(0);
  });

  it('with logger.exitOnUncaught false, log an uncaught exception and keep the process running, which then exits with 1', () => {
    const r = probe('throw-keep');

    expect(r.out).to.contain('probe uncaught exception');
    expect(r.out).to.contain('__PROBE__still-running__PROBE__');
    expect(r.status, r.out).to.equal(1);
  });
});

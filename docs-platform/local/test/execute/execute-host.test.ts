import { afterAll, describe, expect, it } from 'vitest';

import { DocsFacade, EXECUTE_LIMITS, prepareProgram, type DocsCallTarget, type PreparedProgram } from '@docs-platform/core/codemode';
import { createFixtureStore, runnerConformance } from '@docs-platform/core/codemode/testing';

import { ExecuteHost, type ExecuteHostOptions } from '../../src/execute/execute-host.ts';

const MiB = 1024 * 1024;
const hosts: ExecuteHost[] = [];

function host(options: Partial<ExecuteHostOptions> = {}): ExecuteHost {
  const created = new ExecuteHost(options);
  hosts.push(created);
  return created;
}

function facade(): DocsFacade {
  return new DocsFacade(createFixtureStore());
}

function program(code: string): PreparedProgram {
  const prepared = prepareProgram(code, EXECUTE_LIMITS.maxCodeChars);
  if (!prepared.ok) throw new Error(prepared.message);
  return prepared;
}

afterAll(async () => {
  await Promise.all(hosts.map((h) => h.close()));
});

describe('ExecuteHost conformance', () => {
  runnerConformance((limits) => host({ limits }).runnerFor(facade()));
});

describe('ExecuteHost', () => {
  it('stops a CPU loop at the CPU limit and the next run works', async () => {
    const runner = host({ limits: { ...EXECUTE_LIMITS, cpuMs: 200 } }).runnerFor(facade());
    const started = performance.now();
    expect(await runner.run(program('while (true) {}'))).toMatchObject({ ok: false, error: { name: 'LimitError' } });
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(await runner.run(program('return 1;'))).toMatchObject({ ok: true, json: '1' });
  });

  it('keeps the main thread free while code spins', async () => {
    const runner = host({ limits: { ...EXECUTE_LIMITS, cpuMs: 600 } }).runnerFor(facade());
    await runner.run(program('return 0;'));
    const spinning = runner.run(program('while (true) {}'));
    const started = performance.now();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(performance.now() - started).toBeLessThan(250);
    expect(await spinning).toMatchObject({ ok: false, error: { name: 'LimitError' } });
  });

  it('terminates the worker at the wall-time limit and starts a new one', async () => {
    const slow: DocsCallTarget = {
      call: () => {
        const until = performance.now() + 100;
        while (performance.now() < until) {
          // the main thread is busy for 100 ms per docs call
        }
        return [];
      },
    };
    const limited = host({ limits: { ...EXECUTE_LIMITS, wallMs: 300 } });
    const out = await limited.runnerFor(slow).run(program('for (let i = 0; i < 20; i++) await docs.packages();\nreturn 1;'));
    expect(out).toMatchObject({ ok: false, error: { name: 'TimeoutError', message: 'execution did not finish within 300 ms' } });
    expect(await limited.runnerFor(facade()).run(program('return 2;'))).toMatchObject({ ok: true, json: '2' });
  });

  it('reports out of memory and the next run works', async () => {
    const runner = host({ maxMemoryBytes: 32 * MiB }).runnerFor(facade());
    const out = await runner.run(program('const a = [];\nwhile (true) a.push("x".repeat(1000) + a.length);'));
    expect(out.ok ? '' : out.error.message).toMatch(/out of memory/);
    expect(await runner.run(program('return 3;'))).toMatchObject({ ok: true, json: '3' });
  });

  it('stops a worker that stayed idle for idleWorkerMs', async () => {
    const idle = host({ idleWorkerMs: 100 });
    expect(await idle.runnerFor(facade()).run(program('return 4;'))).toMatchObject({ ok: true, json: '4' });
    expect(idle.workerCount).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(idle.workerCount).toBe(0);
    expect(await idle.runnerFor(facade()).run(program('return 5;'))).toMatchObject({ ok: true, json: '5' });
  });

  it('refuses calls beyond the running and waiting limits', async () => {
    const runner = host({ maxConcurrent: 1, maxQueued: 1, limits: { ...EXECUTE_LIMITS, cpuMs: 300 } }).runnerFor(facade());
    const outcomes = await Promise.all([1, 2, 3].map(() => runner.run(program('while (true) {}'))));
    expect(outcomes.map((o) => (o.ok ? 'ok' : o.error.name)).sort()).toEqual(['BusyError', 'LimitError', 'LimitError']);
  });

  it("does not leak the worker thread's Node globals", async () => {
    const out = await host().runnerFor(facade()).run(
      program('return [typeof require, typeof process, typeof Buffer, typeof workerData, typeof setImmediate, typeof WebAssembly].join(",");'),
    );
    expect(out).toMatchObject({ ok: true, json: '"undefined,undefined,undefined,undefined,undefined,undefined"' });
  });

  it('refuses new runs after close', async () => {
    const closing = host();
    await closing.close();
    expect(await closing.runnerFor(facade()).run(program('return 1;'))).toMatchObject({ ok: false, error: { name: 'SandboxError' } });
  });
});

import variant from '@jitl/quickjs-wasmfile-release-sync';
import { describe, expect, it } from 'vitest';

import { cpuClockGuard } from '../../src/codemode/cpu-guard.ts';
import { DocsFacade, type DocsCallTarget } from '../../src/codemode/docs-facade.ts';
import { EXECUTE_LIMITS, type ExecuteLimits } from '../../src/codemode/limits.ts';
import { loadQuickJs } from '../../src/codemode/quickjs-module.ts';
import { QuickJsRunner } from '../../src/codemode/quickjs-runner.ts';
import { prepareProgram, type PreparedProgram } from '../../src/codemode/validate-code.ts';
import { createFixtureStore } from './fixture-store.ts';
import { runnerConformance } from './runner-conformance.ts';

const MiB = 1024 * 1024;
const { quickjs } = await loadQuickJs(variant, { maxMemoryBytes: 64 * MiB });
// In-thread tests: wall time stands in for thread CPU while QuickJS spins.
const cpuGuard = cpuClockGuard(() => performance.now());

function runner(limits: ExecuteLimits = EXECUTE_LIMITS, docs: DocsCallTarget = new DocsFacade(createFixtureStore())): QuickJsRunner {
  return new QuickJsRunner({ quickjs, docs, cpuGuard, limits });
}

function program(code: string): PreparedProgram {
  const prepared = prepareProgram(code, EXECUTE_LIMITS.maxCodeChars);
  if (!prepared.ok) throw new Error(prepared.message);
  return prepared;
}

describe('QuickJsRunner', () => {
  runnerConformance((limits) => runner(limits));

  it('stops a CPU loop at the CPU limit, even when the code catches errors', async () => {
    const started = performance.now();
    const out = await runner({ ...EXECUTE_LIMITS, cpuMs: 200 }).run(program('try { while (true) {} } catch (e) {}\nreturn "escaped";'));
    expect(out).toMatchObject({ ok: false, error: { name: 'LimitError', message: 'execution used more than 200 ms of CPU' } });
    expect(performance.now() - started).toBeLessThan(1_500);
  });

  it('stops catastrophic regular expression backtracking', async () => {
    const out = await runner({ ...EXECUTE_LIMITS, cpuMs: 200 }).run(program('return /(a+)+$/.test("a".repeat(40) + "b");'));
    expect(out).toMatchObject({ ok: false, error: { name: 'LimitError' } });
  });

  it('reports out of memory as an error and the module keeps working', async () => {
    const small = await loadQuickJs(variant, { maxMemoryBytes: 32 * MiB });
    const capped = new QuickJsRunner({ quickjs: small.quickjs, docs: new DocsFacade(createFixtureStore()), cpuGuard });
    const out = await capped.run(program('const a = [];\nwhile (true) a.push("x".repeat(1000) + a.length);'));
    expect(out.ok).toBe(false);
    expect(out.ok ? '' : out.error.message).toMatch(/out of memory/);
    expect(small.memory.buffer.byteLength).toBeLessThanOrEqual(32 * MiB);
    expect(await capped.run(program('return 1;'))).toMatchObject({ ok: true, json: '1' });
  });

  it('starts the sandbox memory at its cap, so it never grows during a run', async () => {
    const loaded = await loadQuickJs(variant, { maxMemoryBytes: 32 * MiB });
    expect(loaded.memory.buffer.byteLength).toBe(32 * MiB);
  });

  it('frees a runtime whose awaited code allocated past the initial 16 MiB', async () => {
    const big = program('const a = [];\nfor (let i = 0; i < 40; i++) { await null; a.push("x".repeat(1000000) + i); }\nreturn a.length;');
    expect(await runner().run(big)).toMatchObject({ ok: true, json: '40' });
    expect(await runner().run(program('return 1;'))).toMatchObject({ ok: true, json: '1' });
  });

  it('never forwards more docs calls to the host than the budget allows', async () => {
    let hostCalls = 0;
    const counting: DocsCallTarget = {
      call: () => {
        hostCalls += 1;
        return [];
      },
    };
    await runner({ ...EXECUTE_LIMITS, maxDocsCalls: 3 }, counting).run(
      program('for (let i = 0; i < 10; i++) { try { await docs.packages(); } catch (e) {} }\nreturn 1;'),
    );
    expect(hostCalls).toBe(3);
  });

  it('leaves no harness names and no host APIs on the sandbox global', async () => {
    const out = await runner().run(
      program(
        'return [typeof __docsCall, typeof __drive, typeof __run, typeof __evaluate, typeof Page, typeof require, typeof Buffer, typeof setTimeout, typeof WebAssembly, typeof globalThis.std, typeof globalThis.os].join(",");',
      ),
    );
    expect(out).toMatchObject({ ok: true, json: `"${Array.from({ length: 11 }, () => 'undefined').join(',')}"` });
  });

  it('turns a facade error into an error the code can catch', async () => {
    const out = await runner().run(program('try { await docs.search(42); } catch (e) { return e.message; }'));
    expect(out).toMatchObject({ ok: true, json: '"docs.search: query must be a string"' });
  });
});

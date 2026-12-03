import { expect, it } from 'vitest';

import { EXECUTE_LIMITS, type ExecuteLimits } from '../../src/codemode/limits.ts';
import { formatOutcome } from '../../src/codemode/outcome.ts';
import type { CodeRunner } from '../../src/codemode/runner.ts';
import { prepareProgram, type PreparedProgram } from '../../src/codemode/validate-code.ts';

function program(code: string): PreparedProgram {
  const prepared = prepareProgram(code, EXECUTE_LIMITS.maxCodeChars);
  if (!prepared.ok) throw new Error(`test code does not compile: ${prepared.message}`);
  return prepared;
}

// Content-agnostic: runners read the fixture store here and dm's test index in lane dx.
export function runnerConformance(makeRunner: (limits: ExecuteLimits) => CodeRunner): void {
  const runner = makeRunner(EXECUTE_LIMITS);

  it('returns the value of the code as JSON', async () => {
    const out = await runner.run(program('const pkgs = await docs.packages();\nreturn { count: pkgs.length > 0 };'));
    expect(out).toMatchObject({ ok: true, json: '{"count":true}' });
  });

  it('wraps pages with sync helpers and serialises a page as a summary', async () => {
    const out = await runner.run(
      program(
        [
          'const [info] = await docs.pages();',
          'const page = await docs.page(info.id);',
          'return { same: page.id === info.id, helpers: [page.sections(), page.codeBlocks(), page.links()].every(Array.isArray), json: Object.keys(JSON.parse(JSON.stringify(page))) };',
        ].join('\n'),
      ),
    );
    expect(out).toMatchObject({ ok: true, json: '{"same":true,"helpers":true,"json":["id","title","package","url"]}' });
  });

  it('captures console output', async () => {
    const out = await runner.run(program('console.log("a", { b: 1 });\nconsole.warn("w");\nreturn 1;'));
    expect(out).toMatchObject({ ok: true, logs: ['a {"b":1}', '[warn] w'] });
  });

  it("reports a thrown error at the agent's line", async () => {
    const prepared = program('const a = 1;\nnull.x;\nreturn a;');
    const text = formatOutcome(await runner.run(prepared), prepared.lineOffset, EXECUTE_LIMITS);
    expect(text.isError).toBe(true);
    expect(text.content[0]?.text).toMatch(/^TypeError: .*\(line 2(, column \d+)?\)$/);
  });

  it('caps the result inside the sandbox and reports the full length', async () => {
    const out = await runner.run(program('return "x".repeat(100000);'));
    expect(out).toMatchObject({ ok: true, totalChars: 100002 });
    expect(out.ok && out.json.length).toBe(EXECUTE_LIMITS.maxResultChars);
  });

  it('stops after the docs call budget', async () => {
    const out = await runner.run(program('for (let i = 0; i < 60; i++) await docs.packages();\nreturn 1;'));
    expect(out).toMatchObject({ ok: false, error: { message: 'docs call budget exceeded: at most 50 docs calls per execution' } });
  });

  it('returns a readable error for a value JSON cannot hold', async () => {
    const out = await runner.run(program('const a = {};\na.self = a;\nreturn a;'));
    expect(out).toMatchObject({ ok: false, error: { name: 'TypeError' } });
    expect(out.ok ? '' : out.error.message).toContain('not JSON-serialisable');
  });

  it('has no network', async () => {
    const out = await runner.run(program('try { await fetch("https://example.com/"); return "reached"; } catch (e) { return "blocked"; }'));
    expect(out).toMatchObject({ ok: true, json: '"blocked"' });
  });

  it('cannot import modules, even through new Function', async () => {
    const out = await runner.run(
      program('try { await new Function("return import(\'node:fs\')")(); return "reached"; } catch (e) { return "blocked"; }'),
    );
    expect(out).toMatchObject({ ok: true, json: '"blocked"' });
  });

  it('sees no env, no process and no host this', async () => {
    const out = await runner.run(program('return [typeof env, typeof process, typeof this, typeof docs.rpc];'));
    expect(out).toMatchObject({ ok: true, json: '["undefined","undefined","undefined","undefined"]' });
  });

  it('times out code that never settles', async () => {
    const quick = makeRunner({ ...EXECUTE_LIMITS, wallMs: 300 });
    const out = await quick.run(program('await new Promise(() => {});\nreturn 1;'));
    expect(out).toMatchObject({ ok: false, error: { name: 'TimeoutError' } });
  });
}

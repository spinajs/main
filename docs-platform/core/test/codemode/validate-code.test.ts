import { describe, expect, it } from 'vitest';

import { prepareProgram } from '../../src/codemode/validate-code.ts';

const MAX = 20_000;

describe('prepareProgram', () => {
  it('wraps a function body with one wrapper line before it', () => {
    const program = prepareProgram('const n = 1;\nreturn n;', MAX);
    expect(program).toMatchObject({ ok: true, shape: 'body', lineOffset: 1 });
    expect(program.ok && program.functionSource).toBe('async function run(docs, console) {\nconst n = 1;\nreturn n;\n}\n');
  });

  it('strips a surrounding markdown fence', () => {
    const program = prepareProgram('```js\nreturn 1;\n```', MAX);
    expect(program.ok && program.code).toBe('return 1;');
  });

  it('calls a single async arrow function', () => {
    const program = prepareProgram('async () => {\n  return 2;\n}', MAX);
    expect(program).toMatchObject({ ok: true, shape: 'function', lineOffset: 2 });
    expect(program.ok && program.functionSource).toContain('return await (\nasync () => {');
  });

  it('returns the last expression when the body has no return', () => {
    const program = prepareProgram('const a = 2;\na * 21', MAX);
    expect(program.ok && program.code).toBe('const a = 2;\nreturn a * 21');
  });

  it("reports syntax errors at the agent's line and column", () => {
    expect(prepareProgram('const a = 1;\nconst = 2;', MAX)).toEqual({
      ok: false,
      message: 'SyntaxError: Unexpected token',
      line: 2,
      column: 7,
    });
  });

  it('rejects dynamic import and import.meta', () => {
    expect(prepareProgram('const m = await import("node:fs");\nreturn m;', MAX)).toMatchObject({ ok: false, line: 1 });
    expect(prepareProgram('return import.meta.url;', MAX)).toMatchObject({ ok: false });
  });

  it('rejects code that tries to close the wrapper function', () => {
    expect(prepareProgram('}\nexport const leak = 1;\nfunction x() {', MAX)).toMatchObject({ ok: false });
  });

  it("rejects strict-mode violations found only in the module parse, at the agent's line", () => {
    expect(prepareProgram('const o = {};\nwith (o) {}', MAX)).toMatchObject({ ok: false, line: 2 });
  });

  it('rejects empty and oversized code', () => {
    expect(prepareProgram('   ', MAX)).toEqual({ ok: false, message: 'code is empty' });
    expect(prepareProgram('x'.repeat(MAX + 1), MAX)).toEqual({
      ok: false,
      message: `code has ${String(MAX + 1)} characters, the limit is ${String(MAX)}`,
    });
  });
});

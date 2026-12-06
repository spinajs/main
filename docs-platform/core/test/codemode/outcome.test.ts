import { describe, expect, it } from 'vitest';

import { EXECUTE_LIMITS } from '../../src/codemode/limits.ts';
import { formatOutcome, formatProgramError, parseOutcome, truncationNote, userLocation } from '../../src/codemode/outcome.ts';

const L = { ...EXECUTE_LIMITS, maxResultChars: 10, maxLogChars: 20 };

describe('outcome', () => {
  it('returns a short result unchanged', () => {
    const text = formatOutcome({ ok: true, json: '[1,2]', totalChars: 5, logs: [], droppedLogs: 0 }, 1, L);
    expect(text).toEqual({ content: [{ type: 'text', text: '[1,2]' }] });
  });

  it('cuts a long result and says how long it was', () => {
    const json = `"${'x'.repeat(30)}"`;
    const out = formatOutcome({ ok: true, json: json.slice(0, 10), totalChars: json.length, logs: [], droppedLogs: 0 }, 1, L);
    expect(out.content[0]?.text).toBe(`${json.slice(0, 10)}\n${truncationNote(32, 10)}`);
  });

  it('re-caps a result the sandbox did not cap', () => {
    const out = formatOutcome({ ok: true, json: 'y'.repeat(500), totalChars: 1, logs: [], droppedLogs: 0 }, 1, L);
    expect(out.content[0]?.text.startsWith(`${'y'.repeat(10)}\n[truncated: the result has 500 characters`)).toBe(true);
  });

  it('appends console output, capped, with the dropped count', () => {
    const out = formatOutcome({ ok: true, json: '1', totalChars: 1, logs: ['a'.repeat(15), 'b'.repeat(15)], droppedLogs: 2 }, 1, L);
    expect(out.content[0]?.text).toBe(`1\n--- console ---\n${'a'.repeat(15)}\n${'b'.repeat(4)}\n[2 console lines dropped]`);
  });

  it("maps a stack frame in user.js to the agent's line", () => {
    const outcome = parseOutcome({
      ok: false,
      error: { name: 'TypeError', message: 'x is not a function', stack: '    at run (user.js:4:7)\n    at __evaluate (harness.js:112:27)\n' },
      logs: [],
      droppedLogs: 0,
    });
    expect(formatOutcome(outcome, 1, EXECUTE_LIMITS)).toEqual({
      content: [{ type: 'text', text: 'TypeError: x is not a function (line 3, column 7)' }],
      isError: true,
    });
  });

  it('accepts stack frames without a column', () => {
    expect(userLocation('at run (user.js:5)', 2)).toEqual({ line: 3 });
  });

  it('turns anything else into a SandboxError', () => {
    expect(parseOutcome('nope')).toMatchObject({ ok: false, error: { name: 'SandboxError' } });
    expect(parseOutcome({ ok: true, json: 5 })).toMatchObject({ ok: false, error: { name: 'SandboxError' } });
  });

  it('formats a program error with its location', () => {
    expect(formatProgramError({ ok: false, message: 'SyntaxError: Unexpected token', line: 2, column: 7 })).toEqual({
      content: [{ type: 'text', text: 'SyntaxError: Unexpected token (line 2, column 7)' }],
      isError: true,
    });
  });
});

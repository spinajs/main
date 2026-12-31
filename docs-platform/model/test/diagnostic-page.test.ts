import { expect, it } from 'vitest';
import { diagnosticProblems, parseDiagnostic } from '../src/diagnostic-page.ts';

const page = (first: string): string => `# DI002\n\n${first}\n\n## Fix\n\nChange it.\n`;

it('reads the title, the facts and the text after them', () => {
  expect(parseDiagnostic(page('**`runAs()` without a reason.** Severity: error / warning, an error from 5.0. Reported by: `spinajs build`, `spinajs doctor --config`. A warning when an `optional` edge\nbreaks it.'))).toEqual({
    title: [{ text: 'runAs()', code: true }, { text: ' without a reason', code: false }],
    severities: ['error', 'warning'],
    notes: ['an error from 5.0'],
    commands: ['spinajs build', 'spinajs doctor --config'],
    text: [{ text: 'A warning when an ', code: false }, { text: 'optional', code: true }, { text: ' edge breaks it.', code: false }],
  });
});

it.each([
  '**A cycle.** Severity: error. Reported by: `spinajs doctor`.',
  '**A cycle.** Severity: error / warning. Reported by: `spinajs doctor`, `spinajs build`.',
])('accepts %s', (first) => {
  expect(diagnosticProblems(page(first))).toEqual([]);
});

it.each([
  'A cycle. Severity: error. Reported by: `spinajs doctor`.',
  '**A cycle.** Severity: fatal. Reported by: `spinajs doctor`.',
  '**A cycle.** Severity: error; warning with `--config`. Reported by: `spinajs doctor`.',
  '**A cycle.** Severity: error. Reported by: `spinajs doctor`, and by the build.',
])('refuses %s', (first) => {
  expect(diagnosticProblems(page(first))).toMatchObject([{ line: 3, rule: 'diagnostic' }]);
});

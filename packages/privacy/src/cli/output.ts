import { CliCommand } from '@spinajs/cli';

import { ErasureFailed } from '../errors.js';
import type { ErasureReport, ErasureStepReport } from '../listener.js';
import type { BlockedStep, ErasurePlan, PlanStep } from '../plan.js';
import type { PersonalModelSpec } from '../registry.js';
import { expiriesOf } from '../retention.js';
import type { RetentionResult } from '../retention.js';
import { describedScope } from '../scope.js';

/** Writes its result to stdout and a failure to stderr, which also sets exit code 1. */
export abstract class PrivacyCliCommand extends CliCommand {
  protected out(line: string): void {
    process.stdout.write(`${line}\n`);
  }

  protected err(line: string): void {
    process.stderr.write(`${line}\n`);
  }

  protected fail(line: string): void {
    this.err(line);
    process.exitCode = 1;
  }

  /** The report is the last line on stderr; a console logger also writes warnings there, before it. */
  protected failed(e: unknown): void {
    if (e instanceof ErasureFailed) {
      const { steps } = e.report;
      const committed = steps.some((s) => s.committed);
      const replayable = e.audit.length > 0 && committed && steps.every((s) => s.committed || s.action === 'shared');
      // e.message names the forgetAudit() replay whenever a listener failed; privacy:forget-audit refuses a report without a committed step.
      const hint = replayable ? ', for privacy:forget-audit --report <file>' : e.audit.length > 0 && !committed ? '; rerun privacy:erase, the report cannot be replayed' : '';
      this.out(`${e.message}; the report is on stderr${hint}`);
      this.fail(JSON.stringify(e.report));
      return;
    }
    this.fail(e instanceof Error ? e.message : String(e));
  }
}

const BLOCKED: Readonly<Record<BlockedStep['reason'], string>> = {
  'references-deleted-rows': 'a NOT NULL key into rows the erasure deletes',
  'unknown-nullability': 'check nullability: erasure refuses a key into deleted rows unless the column is nullable',
  'delete-in-cycle': 'deleted inside a cycle of keys',
};

function actionOf(step: PlanStep): string {
  if (step.action === 'delete') return 'delete the rows';
  if (step.action === 'keep') return 'keep, keys followed only';
  return `blank ${step.columns.join(', ')}`;
}

function stepLine(step: PlanStep): string {
  const only = step.onlyThrough ? `; entered only through ${step.onlyThrough.join(', ')}` : '';
  return `  ${step.model} (${step.table}): ${actionOf(step)}${only}`;
}

function blockedLine(b: BlockedStep): string {
  return b.edge ? `${b.model}.${b.edge.column} into ${b.edge.to}: ${BLOCKED[b.reason]}` : `${b.model}: ${BLOCKED[b.reason]}`;
}

/** The plan as `privacy:plan` and `privacy:erase` without `--yes` print it. */
export function planLines(plan: ErasurePlan): string[] {
  const subject = plan.steps.find((s) => s.model === plan.subject);
  const lines = [`erasure plan of ${plan.subject} (${subject?.table ?? '?'}), referencing tables first:`, ...plan.steps.map(stepLine)];
  for (const o of plan.outward) lines.push(`outward: ${o.model} (${o.table}) through ${o.edge.from}.${o.edge.column}: blank ${o.columns.join(', ')} unless a row outside the erasure references it`);
  for (const n of plan.nullify) lines.push(`nullify first: ${n.model}.${n.edge.column} (${n.table}) where it holds a key of a deleted ${n.edge.to}`);
  for (const b of plan.blocked) lines.push(`blocked: ${blockedLine(b)}`);
  if (plan.otherSubjects.length > 0) lines.push(`personal models of other data subjects, not erased with this one: ${plan.otherSubjects.join(', ')}`);
  if (plan.unreachable.length > 0) lines.push(`personal models no plan reaches: ${plan.unreachable.join(', ')}`);
  return lines;
}

function countLine(s: ErasureStepReport): string {
  const shared = s.action === 'shared' ? ', left as they are: rows outside the erasure reference them' : '';
  return `  ${s.action} ${s.model} (${s.table}): ${s.rows} row(s)${shared}`;
}

/** What stayed of the audit payloads after an erasure. */
export function auditLines(report: ErasureReport): string[] {
  if (!report.audit) return ['audit: no listener reported on audit payloads'];
  const { erased, partial, notErasable } = report.audit;
  return [
    ...(erased.length > 0 ? [`audit: erased on ${erased.join(', ')}`] : []),
    ...partial.map((p) => `audit: ${p.trail} erased per row only (${p.reason})`),
    ...notErasable.map((n) => `audit: ${n.trail} not erasable, left as it is (${n.reason})`),
  ];
}

const UNITS: readonly (readonly [string, number])[] = [['d', 86_400_000], ['h', 3_600_000], ['m', 60_000], ['s', 1000], ['ms', 1]];

function durationText(ms: number): string {
  const [unit, size] = UNITS.find(([, n]) => ms % n === 0) ?? ['ms', 1];
  return `${ms / size}${unit}`;
}

/** What a retention run covers, as `privacy:retention` without `--yes` prints it. */
export function coverageLines(models: readonly PersonalModelSpec[], where: string): string[] {
  const lines = models.flatMap((spec) =>
    expiriesOf(spec).map((x) => `  ${spec.id} (${spec.table}): ${x.columns === 'delete' ? 'delete the rows' : `blank ${x.columns.map((c) => c.column).join(', ')}`} ${durationText(x.ms)} after ${x.from}`),
  );
  return [`retention ${where} covers:`, ...(lines.length > 0 ? lines : ['  no personal model with a retention'])];
}

/** The rows a retention run wrote per model; `tables` maps model ids to their tables. */
export function retentionLines(result: RetentionResult, where: string, tables: ReadonlyMap<string, string>): string[] {
  const count = (action: string, [model, rows]: [string, number]) => `  ${action} ${model} (${tables.get(model) ?? '?'}): ${rows} row(s)`;
  const lines = [...Object.entries(result.deleted).map((e) => count('delete', e)), ...Object.entries(result.blanked).map((e) => count('blank', e))];
  return [`retention ${where}:`, ...(lines.length > 0 ? lines : ['  no rows written'])];
}

/** The step counts of a report, without its keys, and what stayed of the audit payloads. */
export function reportLines(report: ErasureReport): string[] {
  if (report.dryRun) return [`dry run of ${report.subject} ${describedScope(report.scope)}, nothing written:`, ...report.steps.map(countLine)];
  return [`erased ${report.subject} ${describedScope(report.scope)}:`, ...report.steps.map(countLine), ...auditLines(report)];
}

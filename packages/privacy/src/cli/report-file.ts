import type { ErasureReport, ErasureStepReport } from '../listener.js';
import type { ErasureScope } from '../scope.js';

const ACTIONS: readonly ErasureStepReport['action'][] = ['blank', 'delete', 'keep', 'nullify', 'outward', 'shared'];

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isAction = (v: unknown): v is ErasureStepReport['action'] => ACTIONS.some((a) => a === v);
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

function scopeOf(v: unknown): ErasureScope | undefined {
  if (!isRecord(v) || typeof v.acrossTenants !== 'boolean') return undefined;
  if (v.tenant === undefined) return { acrossTenants: v.acrossTenants };
  return typeof v.tenant === 'string' ? { tenant: v.tenant, acrossTenants: v.acrossTenants } : undefined;
}

function stepOf(v: unknown): ErasureStepReport | undefined {
  if (!isRecord(v)) return undefined;
  const { model, table, action, rows, connection, committed, keys } = v;
  if (typeof model !== 'string' || typeof table !== 'string' || !isAction(action) || typeof rows !== 'number' || typeof committed !== 'boolean') return undefined;
  if ((connection !== undefined && typeof connection !== 'string') || (keys !== undefined && !isTexts(keys))) return undefined;
  return { model, table, action, rows, connection, committed, ...(keys === undefined ? {} : { keys }) };
}

/**
 * An ErasureReport read back from the JSON privacy:erase printed; undefined for anything else. Fields it does not
 * check are kept for `forgetAudit` to judge; `audit` is left out, since replaying computes it again.
 */
export function reportOf(value: unknown): ErasureReport | undefined {
  if (!isRecord(value) || typeof value.subject !== 'string' || typeof value.dryRun !== 'boolean' || !Array.isArray(value.steps)) return undefined;
  const scope = scopeOf(value.scope);
  const steps = value.steps.map(stepOf);
  if (!scope || steps.some((s) => s === undefined)) return undefined;
  const unchecked = Object.fromEntries(Object.entries(value).filter(([k]) => k !== 'audit'));
  return { ...unchecked, subject: value.subject, dryRun: value.dryRun, scope, steps: steps.filter((s): s is ErasureStepReport => s !== undefined) };
}

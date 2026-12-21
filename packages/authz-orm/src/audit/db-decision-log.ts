import { AuthzConfigError, DecisionLog, SYSTEM, engineLog, parseResourceKey, resourceKey, runWithPrincipal, thrownError } from '@spinajs/authz';
import type { AuthzLog, DecisionRecord } from '@spinajs/authz';
import { Singleton } from '@spinajs/di';
import { ConstraintViolation, DataException, UniqueViolation, modelDriver } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { DateTime } from 'luxon';

import { AuthzDecisionLogEntry, DECISION_LOG_TABLE } from './decision-log-model.js';
import { originalText, storedText } from './stored-text.js';

// A value longer than its column fails the whole insert on some databases, and the batch would be lost.
const fit = (s: string, max: number): string => {
  const chars = Array.from(s);
  return chars.length <= max ? s : chars.slice(0, max).join('');
};

const WIDTHS = { domain: 64, principal: 100, actor: 100, permission: 160, resource: 255 } as const;

/** What the column `column` holds for `text`: its stored form, cut to the column. */
export const columnText = (driver: OrmDriver, column: keyof typeof WIDTHS, text: string): string => fit(storedText(driver, text), WIDTHS[column]);

const json = (v: unknown): string | null => {
  try {
    return JSON.stringify(v) ?? null;
  } catch {
    return null;
  }
};

/**
 * Writes each batch of decision records to `authz_decision_log` (migrations `AuthzDecisionLog_2026_11_04_00_00_00`,
 * `AuthzDecisionLogFacts_2026_11_06_00_00_00` and `AuthzDecisionLogTenant_2026_11_26_00_00_00`) in one insert, on the `authz-audit` connection. Append-only: nothing here
 * updates or deletes a row. Not registered by importing it: the app registers it as the `DecisionLog`. When the database
 * refuses a row, the batch is written record by record and only the refused ones are dropped; any other failure drops the
 * batch. What is dropped is logged; `write` never rejects.
 *
 * The insert runs outside any transaction open where the batch was flushed: a rollback there must not take the records
 * of other requests with it. On a connection that serves one transaction at a time (SQLite, PGlite) it waits for the end
 * of that transaction, so never await `write` inside one.
 */
@Singleton()
export class DbDecisionLog extends DecisionLog {
  private log: Pick<AuthzLog, 'error'> | undefined;

  /** `log` is for tests; DI constructs the class without arguments. */
  constructor(log?: Pick<AuthzLog, 'error'>) {
    super();
    this.log = log;
  }

  async write(records: DecisionRecord[]): Promise<void> {
    if (records.length === 0) return;
    try {
      await insert(records);
    } catch (e) {
      if (records.length === 1 || !refusesRow(e)) return this.dropped(e, records.length);
      const refused: unknown[] = [];
      for (const r of records) await insert([r]).catch((err: unknown) => void refused.push(err));
      if (refused.length > 0) this.dropped(refused[0], refused.length);
    }
  }

  private dropped(e: unknown, count: number): void {
    (this.log ??= engineLog('authz-decision-log')).error({ error: thrownError(e), count, table: DECISION_LOG_TABLE }, 'authz decision log: writing ${count} record(s) to ${table} failed, they are dropped');
  }
}

/** The database answered, and refused what a row holds; a lost connection or a missing table would fail every record alike. */
const refusesRow = (e: unknown): boolean => e instanceof DataException || e instanceof ConstraintViolation || e instanceof UniqueViolation;

async function insert(records: readonly DecisionRecord[]): Promise<void> {
  const driver = modelDriver(AuthzDecisionLogEntry);
  const rows = records.map((r) => rowOf(r, driver));
  // As SYSTEM: an app that scopes this model must not scope (or audit) the log's own write.
  await driver.Transactions.outsideTransaction(() =>
    runWithPrincipal(SYSTEM, async () => {
      await AuthzDecisionLogEntry.insert(rows);
    }),
  );
}

function rowOf(r: DecisionRecord, driver: OrmDriver): Partial<AuthzDecisionLogEntry> {
  const text = (s: string, max: number) => fit(storedText(driver, s), max);
  const row: Partial<AuthzDecisionLogEntry> = {
    id: storedText(driver, r.id),
    at: DateTime.fromISO(r.at, { zone: 'utc' }),
    trace_id: r.traceId === undefined ? null : storedText(driver, r.traceId),
    span_id: r.spanId === undefined ? null : storedText(driver, r.spanId),
    domain: text(r.domain, WIDTHS.domain),
    principal: text(r.principal, WIDTHS.principal),
    actor: r.actor === undefined ? null : text(r.actor, WIDTHS.actor),
    permission: text(r.permission, WIDTHS.permission),
    resource: text(resourceKey(r.resource), WIDTHS.resource),
    allowed: r.allowed,
    reason: r.reason === undefined ? null : text(r.reason, 255),
    cached: r.cached,
    policy_hash: text(r.policyHash, 128),
    model_versions: json(r.modelVersions),
    inputs_hash: storedText(driver, r.inputsHash),
    inputs: r.inputs === undefined ? null : json(r.inputs),
    facts: r.facts === undefined ? null : json(r.facts),
    // An integer column: rounded up, so the window it widens never shrinks.
    duration_ms: r.durationMs === undefined ? null : Math.ceil(r.durationMs),
    tenant: r.tenant === undefined ? null : text(r.tenant, 64),
  };
  if (r.loggedAt !== undefined) row.logged_at = DateTime.fromISO(r.loggedAt, { zone: 'utc' });
  return row;
}

type Truncated = 'principal' | 'actor' | 'resource';

const flag = (v: unknown): boolean => v === true || v === 1;

function parsed(row: AuthzDecisionLogEntry, column: 'model_versions' | 'inputs' | 'facts'): unknown {
  const text = row[column];
  if (text === null || text === undefined) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch (err) {
    throw new AuthzConfigError(`${DECISION_LOG_TABLE} row ${row.id}: ${column} is not JSON`, { cause: err });
  }
}

export function recordOf(row: AuthzDecisionLogEntry): DecisionRecord {
  const driver = modelDriver(AuthzDecisionLogEntry);
  const text = (s: string) => originalText(driver, s);
  const optionalText = (s: string | null | undefined) => (s == null ? undefined : text(s));
  const record: DecisionRecord = {
    id: text(row.id),
    at: row.at.toJSDate().toISOString(),
    domain: text(row.domain),
    principal: text(row.principal),
    permission: text(row.permission),
    resource: parseResourceKey(text(row.resource)),
    allowed: flag(row.allowed),
    cached: flag(row.cached),
    policyHash: text(row.policy_hash),
    modelVersions: (parsed(row, 'model_versions') as Record<string, string> | undefined) ?? {},
    inputsHash: text(row.inputs_hash),
  };
  const optional: Partial<DecisionRecord> = {
    traceId: optionalText(row.trace_id),
    spanId: optionalText(row.span_id),
    actor: optionalText(row.actor),
    reason: optionalText(row.reason),
    inputs: parsed(row, 'inputs') as DecisionRecord['inputs'],
    facts: parsed(row, 'facts') as DecisionRecord['facts'],
    loggedAt: row.logged_at?.isValid ? row.logged_at.toJSDate().toISOString() : undefined,
    durationMs: row.duration_ms ?? undefined,
    tenant: optionalText(row.tenant),
  };
  for (const [k, v] of Object.entries(optional)) if (v !== undefined) Object.assign(record, { [k]: v });
  return record;
}

const truncatedOf = (row: AuthzDecisionLogEntry): Truncated[] => (['principal', 'actor', 'resource'] as const).filter((k) => Array.from(row[k] ?? '').length >= WIDTHS[k]);

/**
 * The decision record logged under `id`, read from the primary; `truncated` names the keys the log cut to their column
 * width, which no longer name what the decision named. Undefined when no record has that id.
 */
export async function readDecisionRecord(id: string): Promise<{ record: DecisionRecord; truncated: Truncated[] } | undefined> {
  if (typeof id !== 'string') throw new AuthzConfigError('readDecisionRecord: the id must be a string');
  const row = await decisionLogRow(id);
  return row === undefined ? undefined : { record: recordOf(row), truncated: truncatedOf(row) };
}

/**
 * The log row of `id`, read from the primary. Each row records its tenant, so inside a tenant scope a package that
 * confines statements reads only that tenant's rows. Every read of a log row by id in authz-orm and authz-replay goes
 * through it, so none of them misses the mark.
 */
export function decisionLogRow(id: string): Promise<AuthzDecisionLogEntry | undefined> {
  // As SYSTEM, like the write: an app that scopes this model must not scope the log's own read.
  return runWithPrincipal(SYSTEM, async () => {
    const query = AuthzDecisionLogEntry.query().onPrimary().where('id', id);
    query.Context.scopedBy = 'tenant' satisfies keyof AuthzDecisionLogEntry;
    return await query.first();
  });
}

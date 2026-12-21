import { DecisionLogReader, SYSTEM, runWithPrincipal } from '@spinajs/authz';
import type { DecisionLogQuery, DecisionLogSummary, DecisionRecord } from '@spinajs/authz';
import { Injectable } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { modelDriver } from '@spinajs/orm';
import type { BuilderContext } from '@spinajs/orm';
import { DateTime } from 'luxon';

import { columnText, recordOf } from './db-decision-log.js';
import { AuthzDecisionLogEntry } from './decision-log-model.js';
import { originalText, storedText } from './stored-text.js';

const MAX_LIMIT = 1000;

type Range = Parameters<DecisionLogReader['summary']>[0];

const isDate = (d: unknown): d is Date => d instanceof Date && !Number.isNaN(d.getTime());

function instants(range: Range): { from: DateTime; to: DateTime } {
  if (!isDate(range.from)) throw new InvalidArgument('DecisionLogReader: from must be a valid Date');
  if (!isDate(range.to)) throw new InvalidArgument('DecisionLogReader: to must be a valid Date');
  return { from: DateTime.fromJSDate(range.from, { zone: 'utc' }), to: DateTime.fromJSDate(range.to, { zone: 'utc' }) };
}

/** A read of every tenant's records is marked so a package that confines statements refuses it inside a narrower scope. */
function markScope(query: { readonly Context: BuilderContext }, range: Range): void {
  if (range.allScopes) query.Context.unconfined = 'DecisionLogReader';
  else query.Context.scopedBy = 'tenant' satisfies keyof AuthzDecisionLogEntry;
}

const isFlag = (v: unknown): boolean => v === true || v === 1;

/**
 * Reads `authz_decision_log` on the `authz-audit` connection, as `DbDecisionLog` wrote it. Registered as the
 * `DecisionLogReader` by importing `@spinajs/authz-orm/audit`. Reads run as SYSTEM, as the log's write does, so an
 * app that scopes the log's model cannot narrow them; expose the reader only behind an access check.
 */
@Injectable(DecisionLogReader)
export class DbDecisionLogReader extends DecisionLogReader {
  async list(query: DecisionLogQuery): Promise<readonly DecisionRecord[]> {
    const { from, to } = instants(query);
    if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > MAX_LIMIT) throw new InvalidArgument(`DecisionLogReader: limit must be an integer from 1 to ${MAX_LIMIT}, got ${query.limit}`);
    const driver = modelDriver(AuthzDecisionLogEntry);
    const rows = await runWithPrincipal(SYSTEM, async () => {
      const select = AuthzDecisionLogEntry.query().where('at', '>=', from).where('at', '<=', to);
      if (query.allowed !== undefined) select.where('allowed', query.allowed);
      if (query.principal !== undefined) select.where('principal', columnText(driver, 'principal', query.principal));
      if (query.permission !== undefined) select.where('permission', columnText(driver, 'permission', query.permission));
      if (query.domain !== undefined) select.where('domain', columnText(driver, 'domain', query.domain));
      if (query.afterId !== undefined) select.where('id', '>', storedText(driver, query.afterId));
      markScope(select, query);
      return await select.orderBy('id').take(query.limit);
    });
    return rows.map(recordOf);
  }

  async summary(range: Range): Promise<DecisionLogSummary> {
    const { from, to } = instants(range);
    const driver = modelDriver(AuthzDecisionLogEntry);
    const groups = await runWithPrincipal(SYSTEM, async () => {
      const select = AuthzDecisionLogEntry.query().count('id', 'n').select('permission').select('allowed').where('at', '>=', from).where('at', '<=', to);
      if (range.domain !== undefined) select.where('domain', columnText(driver, 'domain', range.domain));
      select.groupBy('permission').groupBy('allowed');
      markScope(select, range);
      return await select.asRaw<{ permission: string; allowed: unknown; n: number | string }[]>();
    });
    // No prototype: a permission named like an Object.prototype member stays a plain key.
    const byPermission: Record<string, { allowed: number; denied: number }> = Object.create(null);
    let total = 0;
    let denied = 0;
    for (const group of groups) {
      // Postgres returns a count as a bigint string.
      const n = Number(group.n);
      const counts = (byPermission[originalText(driver, group.permission)] ??= { allowed: 0, denied: 0 });
      if (isFlag(group.allowed)) counts.allowed += n;
      else {
        counts.denied += n;
        denied += n;
      }
      total += n;
    }
    return { total, denied, byPermission };
  }
}

import { DI } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { Orm } from '@spinajs/orm';
import { tenantScope } from '@spinajs/tenancy';
import type { TenantRecord } from '@spinajs/tenancy';

// A spinajs run imports the command files, not the package entry: this brings the registrations an application gets
// by importing @spinajs/tenancy-orm (the registry, the query middleware, the lifecycle and its defaults).
import '../index.js';
import { TenantLifecycle } from '../lifecycle/contracts.js';

export type Print = (line: string) => void;

/** A tenant:* command acts on the tenant its argument names; `--tenant` would admit another one. */
export function refuseTenantOption(command: string): void {
  const scope = tenantScope();
  if (scope?.kind === 'tenant') throw new InvalidOperation(`${command} acts on the tenant its argument names; run it without --tenant (it is ${scope.tenant.id} here)`);
}

/** The Orm first: in a spinajs run nothing has resolved it before the command, and the lifecycle's first query needs it. */
export async function cliLifecycle(): Promise<TenantLifecycle> {
  await DI.resolve(Orm);
  return DI.resolve(TenantLifecycle);
}

export function recordLine(record: TenantRecord): string {
  return [record.id, record.state, record.slug, record.placement?.schema ?? '-', record.domains.join(',') || '-', record.name].join('  ');
}

export function settingsOption(value: string | undefined): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    parsed = undefined;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new InvalidArgument('--settings is a JSON object', 'settings');
  return { ...parsed };
}

import type { TenantQueryHolder } from '../vendor/tenancy-orm/index.js';

export function widenContext(query: TenantQueryHolder): void {
  query.Context.tenancy = { across: 'set by hand' };
}

export function readContext(query: TenantQueryHolder): string | undefined {
  return query.Context.tenancy?.across;
}

export interface OwnSettings { tenancy?: string }

export function ownTenancy(settings: OwnSettings): void {
  settings.tenancy = 'acme';
}

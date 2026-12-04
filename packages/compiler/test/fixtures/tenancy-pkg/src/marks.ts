import type { TenantQueryHolder } from '../vendor/tenancy-orm/index.js';

const ACROSS = Symbol.for('@spinajs/tenancy-orm:across');
export const OTHER = Symbol.for('@spinajs/tenancy-orm:other');

export function widen(query: object): void {
  Object.defineProperty(query, ACROSS, { value: 'set by hand' });
}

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

import { AuthzAdminFailure, memoryTx, resourceKey } from '@spinajs/authz';
import type { AuthzTx, PrincipalRef, ResourceRef } from '@spinajs/authz';

import type { RuleDef } from '../../contracts.js';
import { AdminRuleStore } from '../ports.js';
import type { ListResult, Page } from '../ports.js';
import { deepFreeze, isLiveAt, sameRef } from '../rows.js';
import { MemoryRows } from './memory-rows.js';

// structuredClone keeps Dates and drops nothing a RuleDef holds (plain data).
const copy = (r: RuleDef): RuleDef => deepFreeze(structuredClone(r));

/** Scoped rules in a map, written inside a MemoryAuthzAdminBackend transaction; holds any rule. Not registered. */
export class MemoryRuleStore extends AdminRuleStore {
  readonly name: string;
  private readonly rows = new MemoryRows<RuleDef>();

  constructor(opts: { readonly name?: string; readonly rules?: readonly RuleDef[] } = {}) {
    super();
    this.name = opts.name ?? 'memory';
    for (const r of opts.rules ?? []) this.rows.write(r.id, copy(r));
  }

  async forPath(path: readonly ResourceRef[], at: Date): Promise<readonly RuleDef[]> {
    const keys = new Set(path.map(resourceKey));
    return this.rows.all().filter((r) => keys.has(resourceKey(r.scope)) && isLiveAt(r.expiresAt, at)).map(copy);
  }

  async byId(id: string): Promise<RuleDef | null> {
    const r = this.rows.get(id);
    return r ? copy(r) : null;
  }

  assertStorable(_rule: Omit<RuleDef, 'source'>): void {}

  async put(rule: Omit<RuleDef, 'source'>, _actor: PrincipalRef, tx: AuthzTx): Promise<void> {
    const undo = memoryTx(tx);
    this.rows.write(rule.id, copy({ ...rule, source: 'memory' }), undo);
  }

  async delete(id: string, tx: AuthzTx): Promise<void> {
    const undo = memoryTx(tx);
    if (!this.rows.get(id)) throw new AuthzAdminFailure('not_found', `no rule ${JSON.stringify(id)}`, 'id');
    this.rows.write(id, undefined, undo);
  }

  async find(q: { readonly scope?: ResourceRef }, page?: Page): Promise<ListResult<RuleDef>> {
    return this.rows.page((r) => q.scope === undefined || sameRef(r.scope, q.scope), copy, page, `${this.name}.find`);
  }

  async forgetScope(scope: ResourceRef, tx: AuthzTx): Promise<readonly RuleDef[]> {
    const undo = memoryTx(tx);
    const gone = this.rows.all().filter((r) => sameRef(r.scope, scope));
    for (const r of gone) this.rows.write(r.id, undefined, undo);
    return gone.map(copy);
  }

  async version(): Promise<string> {
    return this.rows.version();
  }
}

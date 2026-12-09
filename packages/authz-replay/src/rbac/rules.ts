import { parseStoredPolicyName, storedPolicyName } from '@spinajs/authz-ir';
import type { KeyState, OpaqueRef, PolicyIR, RelationName, ReplayChange, Rewrite, StoredEdge, StoredPlaceholder, TypeName } from '@spinajs/authz-ir';
import { AUTHZ_RULE_TABLE, DB_RULE_STORE_NAME, RuleRecord, rbacDenyRelation } from '@spinajs/authz-rbac';
import { Injectable, Singleton } from '@spinajs/di';

import { RowSplicers, oneEntity } from '../index.js';
import type { KindLayout } from '../index.js';
import { canMatch, currentRows, ruleOf } from './rows.js';

/**
 * Splices the rules of `DbRuleStore` (`authz_rule`, kind `rule`, keyed by rule id) as they were at a decision's instant
 * into the deny relation of each permission. The IR cannot express a rule, so each one that can match the permission
 * stays opaque, named after it, and the others drop out. Other rule stores keep their placeholders.
 */
@Singleton()
@Injectable(RowSplicers)
export class RuleRowSplicer extends RowSplicers {
  readonly kind = 'rule' as const;

  readonly layout: KindLayout = oneEntity('rule', AUTHZ_RULE_TABLE);

  locate(opaqueName: string, type: TypeName, relation: RelationName, ir: PolicyIR): StoredPlaceholder | undefined {
    const stored = parseStoredPolicyName(opaqueName);
    const permissions = Object.entries(ir.permissions).filter(([p, b]) => b.type === type && rbacDenyRelation(p) === relation);
    // Two permissions whose names differ only in the characters a relation name cannot hold share the relation.
    return stored === undefined || permissions.length !== 1 ? undefined : { ...stored, permission: permissions[0][0], side: 'deny' };
  }

  /** Every rule row, expired ones included: the splicer does not know the `now` an expiry was judged at. */
  async current(store: string): Promise<Array<{ key: string; image: unknown }>> {
    if (store !== DB_RULE_STORE_NAME) return [];
    const rows = await currentRows(RuleRecord, {});
    return [...rows].map(([id, image]) => ({ key: this.layout.keyOf(AUTHZ_RULE_TABLE, id), image }));
  }

  /** Every `authz_rule` row is `DbRuleStore`'s. */
  edge(change: ReplayChange): StoredEdge {
    return { store: DB_RULE_STORE_NAME, key: change.key };
  }

  splice(at: StoredPlaceholder, items: ReadonlyArray<{ key: string; state: KeyState }>, ir: PolicyIR): { term: Rewrite; opaque?: OpaqueRef[] } {
    if (at.store !== DB_RULE_STORE_NAME) return { term: { opaque: storedPolicyName(at.model, at.store) } };
    const type = Object.entries(ir.permissions).find(([p]) => p === at.permission)?.[1].type;
    const names = items.flatMap(({ key, state }) => {
      if (state.known && state.value === undefined) return [];
      const rule = state.known ? ruleOf(state.value) : undefined;
      return rule !== undefined && type !== undefined && !canMatch(rule, at.permission, type) ? [] : [`rbac rule ${key}`];
    });
    const terms: Rewrite[] = names.map((name) => ({ opaque: name }));
    return { term: terms.length === 0 ? { priority: [] } : terms.length === 1 ? terms[0] : { union: terms }, opaque: names.map((name): OpaqueRef => ({ kind: 'rewrite', name })) };
  }
}

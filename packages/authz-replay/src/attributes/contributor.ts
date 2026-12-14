import { SCOPE_ATTRIBUTE_LIMITS } from '@spinajs/authz';
import type { ResourceRef } from '@spinajs/authz';
import type { AttributeLeafImage, ReplayChange } from '@spinajs/authz-ir';
import { SCOPE_ATTRIBUTE_TABLE, ScopeAttributeRecord, scopeAttributeId } from '@spinajs/authz-orm/scope-attributes';
import { Injectable, Singleton } from '@spinajs/di';
import { historyOf } from '@spinajs/orm-history';
import { ReplayBudgetExceeded, replayLimits } from '@spinajs/replay';

import { oneEntity } from '../layout.js';
import { AUTHZ_REPLAY_DOMAIN } from '../names.js';
import { RowAttributeContributors } from '../tokens.js';
import { leafChange, leafImage } from './leaf.js';

/**
 * The leaves of `DbScopeAttributeStore` nodes for replay's captured-state check, from the rows of
 * `authz_scope_attribute` and their events on the `authz-state` trail. A leaf's key is its row's `id`, the subject id of
 * its events.
 */
@Singleton()
@Injectable(RowAttributeContributors)
export class ScopeAttributeRowContributor extends RowAttributeContributors {
  readonly kind = 'attribute' as const;
  readonly layout = oneEntity('attribute', SCOPE_ATTRIBUTE_TABLE);

  key(scope: ResourceRef, path: string): string {
    return scopeAttributeId(scope.type, scope.id ?? '', path);
  }

  /**
   * On the primary, each row encoded as an event's image.
   * @throws ReplayBudgetExceeded for a node with more leaves than the replay's key budget: every leaf is a key, and a partial read would leave leaves unchecked
   */
  async current(scope: ResourceRef): Promise<AttributeLeafImage[]> {
    const scopeId = scope.id ?? '';
    if (scope.type.length > SCOPE_ATTRIBUTE_LIMITS.scopeType || scopeId.length > SCOPE_ATTRIBUTE_LIMITS.scopeId) return [];
    const { maxKeys } = replayLimits(AUTHZ_REPLAY_DOMAIN);
    const rows = await historyOf(ScopeAttributeRecord).currentWhere({ scope_type: scope.type, scope_id: scopeId }, maxKeys + 1);
    if (rows.size > maxKeys) throw new ReplayBudgetExceeded('maxKeys', rows.size);
    return [...rows.values()].flatMap((row) => leafImage(row) ?? []);
  }

  project(change: ReplayChange): ReplayChange {
    return leafChange(change);
  }
}

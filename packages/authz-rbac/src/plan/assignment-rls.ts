import type { RlsRow } from '@spinajs/authz-orm/plan';
import { outer } from '@spinajs/orm';
import type { ISelectQueryBuilder, IWhereBuilder } from '@spinajs/orm';

import { AUTHZ_ASSIGNMENT_TABLE } from '../stores/tables.js';
import type { RbacAssignmentPlanArgs, RbacPlanRole, RbacTagHolders } from './args.js';
import { live } from './live.js';

type Where = IWhereBuilder<unknown>;

const GLOBAL_TYPE = '$global';

/**
 * Where the assignment of `q` counts for the row, `levels` sub-queries below it: at the row or its bare type, at an
 * ancestor, at $global. A type-only scope of an ancestor's type reaches no row, as scopeMatcher reads it.
 */
function scope(q: Where, row: RlsRow, levels: number, descendantsOnly: boolean, global: boolean): void {
  const ancestor = row
    .from(row.ancestorTable, 'authz_a')
    .where('resource_type', row.type)
    .whereColumn('resource_id', '=', outer(row.id, levels + 1))
    .whereColumn('ancestor_type', '=', outer('scope_type'))
    .whereColumn('ancestor_id', '=', outer('scope_id'));
  q.where(function () {
    if (!descendantsOnly) {
      this.orWhere(function () {
        this.where('scope_type', row.type).where(function () {
          this.whereColumn('scope_id', '=', outer(row.id, levels)).orWhere('scope_id', '');
        });
      });
    }
    this.orWhere(function () {
      this.whereExist(ancestor);
    });
    if (global) this.orWhere('scope_type', GLOBAL_TYPE);
  });
}

/** The assignment names a permit role at a scope type that role may be held at: the rows a check keeps in `live`. */
function holder(q: Where, groups: readonly RbacTagHolders[]): void {
  const usable = groups.filter((g) => g.roles.length > 0 && (g.scopeTypes === undefined || g.scopeTypes.length > 0));
  if (usable.length === 0) {
    q.where(false);
    return;
  }
  q.where(function () {
    for (const g of usable) {
      this.orWhere(function () {
        this.whereIn('role', [...g.roles]);
        if (g.scopeTypes !== undefined) this.whereIn('scope_type', [...g.scopeTypes]);
      });
    }
  });
}

/**
 * The role's tag, where a check reads it: on the granting assignment, or on a live assignment of the principal on
 * the row's path that `holders` admits. Without `holders` only the granting assignment's own tag counts.
 */
function tag(q: Where, t: string, holders: readonly RbacTagHolders[] | undefined, row: RlsRow, deny: boolean): void {
  if (holders === undefined) {
    q.whereInSet('tags', [t]);
    return;
  }
  const g = row.from(AUTHZ_ASSIGNMENT_TABLE, 'authz_g');
  row.subjectKeyIn(g, 'subject_key');
  row.roleInCeiling(g, 'role');
  live(g, row, deny);
  holder(g, holders);
  scope(g, row, 2, false, true);
  g.whereInSet('tags', [t]);
  q.where(function () {
    this.whereInSet('tags', [t]).orWhere(function () {
      this.whereExist(g);
    });
  });
}

function role(q: Where, r: RbacPlanRole, args: RbacAssignmentPlanArgs, row: RlsRow): void {
  q.where('role', r.role);
  if (r.scopeTypes !== undefined) {
    if (r.scopeTypes.length === 0) q.where(false);
    else q.whereIn('scope_type', [...r.scopeTypes]);
  }
  if (r.tag !== undefined) tag(q, r.tag, args.tagHolders, row, args.deny === true);
  scope(q, row, 1, r.descendantsOnly === true, args.global);
}

/** Live assignments of the session's subject keys naming one of `roles` where it reaches the row. */
function assignments(row: RlsRow, args: RbacAssignmentPlanArgs, roles: readonly RbacPlanRole[]): ISelectQueryBuilder<unknown> {
  const s = row.from(AUTHZ_ASSIGNMENT_TABLE, 'authz_s');
  row.subjectKeyIn(s, 'subject_key', args.deny === true);
  if (args.deny !== true) row.roleInCeiling(s, 'role');
  live(s, row, args.deny === true);
  s.where(function () {
    for (const r of roles) {
      this.orWhere(function () {
        role(this, r, args, row);
      });
    }
  });
  return s;
}

/**
 * `rbac.assignment` for a row level security policy: a live assignment of one of the roles, held by one of the
 * session's subject keys (never `args.subjects`), that reaches the row. A relation reads only the row, so it stands
 * next to its own sub-query, as in the list form.
 */
export function applyRbacAssignmentRls(args: RbacAssignmentPlanArgs, where: Where, row: RlsRow): void {
  if (args.roles.length === 0) {
    where.where(false);
    return;
  }
  const plain = args.roles.filter((r) => r.relation === undefined);
  const related = args.roles.filter((r): r is RbacPlanRole & { relation: string } => r.relation !== undefined);
  where.where(function () {
    if (plain.length > 0) {
      this.orWhere(function () {
        this.whereExist(assignments(row, args, plain));
      });
    }
    for (const r of related) {
      const columns = row.relation(r.relation);
      this.orWhere(function () {
        // A relation the table does not have holds for no row, as fitting() leaves its principals out in lists.
        if (columns === undefined) {
          this.where(false);
          return;
        }
        this.whereExist(assignments(row, args, [r]));
        row.principalIn(this, columns);
      });
    }
  });
}

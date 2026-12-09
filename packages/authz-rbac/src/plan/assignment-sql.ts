import { sessionPrincipalsMatch } from '@spinajs/authz-orm/plan';
import type { RlsSqlContext } from '@spinajs/authz-orm/plan';

import { AUTHZ_ASSIGNMENT_TABLE } from '../stores/tables.js';
import type { RbacAssignmentPlanArgs, RbacPlanRole, RbacTagHolders } from './args.js';

const GLOBAL_TYPE = '$global';

// isfinite misses dates past JavaScript's range (275760-09-13), which pg hands back as an invalid Date.
const finite = (alias: string): string => `(isfinite(${alias}.expires_at) AND ${alias}.expires_at <= '275760-09-13T00:00:00Z')`;

/** Not expired; an unreadable expiry (an infinity, a date past JavaScript's range) ends a grant and keeps a deny in force. */
const live = (alias: string, ctx: RlsSqlContext, deny: boolean): string =>
  deny ? `(${alias}.expires_at IS NULL OR ${alias}.expires_at > ${ctx.now} OR NOT ${finite(alias)})` : `(${alias}.expires_at IS NULL OR (${alias}.expires_at > ${ctx.now} AND ${finite(alias)}))`;

const hasTag = (alias: string, tag: string, ctx: RlsSqlContext): string => `${ctx.literal(tag)} = ANY(string_to_array(${alias}.tags, ','))`;

/**
 * Where assignment `alias` counts for the row: at the row or at its bare type (`scope_id = ''`), at an ancestor, at
 * $global. A type-only scope of an ancestor's type reaches no row, as scopeMatcher reads it for checks and lists.
 */
function scope(alias: string, descendantsOnly: boolean, global: boolean, ctx: RlsSqlContext): string {
  const type = ctx.literal(ctx.type);
  const parts: string[] = [];
  if (!descendantsOnly) parts.push(`(${alias}.scope_type = ${type} AND (${alias}.scope_id = ${ctx.id} OR ${alias}.scope_id = ''))`);
  parts.push(`EXISTS (SELECT 1 FROM ${ctx.ancestorTable} a WHERE a.resource_type = ${type} AND a.resource_id = ${ctx.id} AND a.ancestor_type = ${alias}.scope_type AND a.ancestor_id = ${alias}.scope_id)`);
  if (global) parts.push(`${alias}.scope_type = '${GLOBAL_TYPE}'`);
  return parts.length === 1 ? parts[0] : `(${parts.join(' OR ')})`;
}

/** Assignment `alias` names a permit role at a scope type that role may be held at: the rows a check keeps in `live`. */
function holder(alias: string, groups: readonly RbacTagHolders[], ctx: RlsSqlContext): string {
  const list = (names: readonly string[]): string => names.map((n) => ctx.literal(n)).join(', ');
  const parts = groups
    .filter((g) => g.roles.length > 0 && (g.scopeTypes === undefined || g.scopeTypes.length > 0))
    .map((g) => (g.scopeTypes === undefined ? `${alias}.role IN (${list(g.roles)})` : `(${alias}.role IN (${list(g.roles)}) AND ${alias}.scope_type IN (${list(g.scopeTypes)}))`));
  return parts.length === 0 ? 'FALSE' : `(${parts.join(' OR ')})`;
}

/**
 * The role's tag, where a check reads it: on the granting assignment, or on a live assignment of the principal on
 * the row's path that `holders` admits. Without `holders` only the granting assignment's own tag counts.
 */
function tag(t: string, holders: readonly RbacTagHolders[] | undefined, ctx: RlsSqlContext, deny: boolean): string {
  if (holders === undefined) return hasTag('s', t, ctx);
  const held = `EXISTS (SELECT 1 FROM ${AUTHZ_ASSIGNMENT_TABLE} g WHERE g.subject_key IN (${ctx.subjectKeys}) AND ${live('g', ctx, deny)} AND ${holder('g', holders, ctx)} AND ${scope('g', false, true, ctx)} AND ${hasTag('g', t, ctx)})`;
  return `(${hasTag('s', t, ctx)} OR ${held})`;
}

function relation(name: string, ctx: RlsSqlContext): string {
  const columns = ctx.relation(name);
  // A relation the table does not have holds for no row, as fitting() leaves its principals out in lists.
  return columns === undefined ? 'FALSE' : sessionPrincipalsMatch(ctx, columns);
}

function role(r: RbacPlanRole, args: RbacAssignmentPlanArgs, ctx: RlsSqlContext): string {
  const parts = [`s.role = ${ctx.literal(r.role)}`];
  if (r.scopeTypes !== undefined) parts.push(r.scopeTypes.length === 0 ? 'FALSE' : `s.scope_type IN (${r.scopeTypes.map((t) => ctx.literal(t)).join(', ')})`);
  if (r.tag !== undefined) parts.push(tag(r.tag, args.tagHolders, ctx, args.deny === true));
  parts.push(scope('s', r.descendantsOnly === true, args.global, ctx));
  if (r.relation !== undefined) parts.push(relation(r.relation, ctx));
  return `(${parts.join(' AND ')})`;
}

/**
 * `rbac.assignment` for a row level security policy: a live assignment of one of the roles, held by one
 * of the session's subject keys (`spina.subject_keys`, never `args.subjects`), that reaches the row.
 */
export function rbacAssignmentSql(args: RbacAssignmentPlanArgs, ctx: RlsSqlContext): string {
  if (args.roles.length === 0) return 'FALSE';
  const deny = args.deny === true;
  const roles = args.roles.map((r) => role(r, args, ctx)).join(' OR ');
  return `EXISTS (SELECT 1 FROM ${AUTHZ_ASSIGNMENT_TABLE} s WHERE s.subject_key IN (${ctx.subjectKeys}) AND ${live('s', ctx, deny)} AND (${roles}))`;
}

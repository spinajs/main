import { AuthzAdminFailure, GLOBAL, changeLog, principalKey } from '@spinajs/authz';
import type { AuthzTx, PrincipalRef, ResourceRef } from '@spinajs/authz';
import { storedTexts } from '@spinajs/authz-orm/records';
import type { AssignmentSubject, RuleDef } from '../contracts.js';
import { Autoinject, Container, Inject, Injectable, PerChildInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Orm, UniqueViolation } from '@spinajs/orm';
import type { IWhereBuilder } from '@spinajs/orm';
import { chunk, compareStrings, uniqueBy } from '@spinajs/util';

import { AdminRuleStore } from '../admin/ports.js';
import type { ListResult, Page } from '../admin/ports.js';
import { DELETE_CHUNK, capped } from './capture-limit.js';
import { scopeFromColumns, scopeToColumns, subjectFromColumns, subjectToColumns } from './columns.js';
import type { ScopeRefColumns } from './columns.js';
import { requireTransaction } from './context.js';
import { withDbRbacStore } from './db-store.js';
import { applyWindow, pageWindow, requireScopeNode, trimWindow, whereLive, whereTexts } from './queries.js';
import type { ListWindow } from './queries.js';
import { RuleRecord, RuleSubjectRecord, VersionRecord, expiryOf, recordValues, toDateTime, withExpirySet } from './records.js';
import type { RuleFields, RuleSubjectFields } from './records.js';
import { toRuleRows } from './rule-rows.js';
import type { RuleSubjectList } from './rule-rows.js';
import { bumpVersion, readVersion } from './version.js';

/** `AuthzAdmin.list({ kind: 'rules' })` without the kind. */
export interface RuleListQuery {
  readonly scope?: ResourceRef;
  readonly page?: { readonly limit: number; readonly offset: number; readonly after?: string };
}

/** An `authz_rule_subject` row as a subject of a rule's list. */
export interface RuleSubjectRef {
  readonly ruleId: string;
  readonly list: RuleSubjectList;
  readonly subject: AssignmentSubject;
}

/** What `forgetScope` deleted: the rules at the scope, and the list entries of other rules naming a subject set there. */
export interface RuleForgetResult {
  readonly rules: readonly RuleDef[];
  readonly subjects: readonly RuleSubjectRef[];
}

/** `DbRuleStore.name`, which the stored rules' placeholder names; the only rule store that logs its changes. */
export const DB_RULE_STORE_NAME = 'DbRuleStore';

/** The most rules one `list` call returns, with or without a page. */
export const RULE_LIST_MAX_LIMIT = 1000;

/**
 * `RuleStore` over `authz_rule` and `authz_rule_subject`: scoped DB rules, check-only: the rule is its
 * `definition`. It lives on the `authz` connection; writes run on the `AuthzTx` of `AuthzAdmin` and bump
 * `authz_version` of the store's domain once per call. Registered by class name only; a domain uses it
 * by registering it as `AdminRuleStore` and `RuleStore`.
 */
@PerChildInstance()
@Injectable()
@Inject(Container)
export class DbRuleStore extends withDbRbacStore(AdminRuleStore) {
  /** Never read: injecting it resolves the Orm, which binds the models, before the first query. */
  @Autoinject(Orm)
  protected Orm: Orm;

  readonly name: string = DB_RULE_STORE_NAME;

  protected readonly records = [RuleRecord, RuleSubjectRecord, VersionRecord];

  protected readonly maxListLimit: number = RULE_LIST_MAX_LIMIT;

  constructor(protected readonly container: IContainer) {
    super();
    changeLog().track('rule');
  }

  /**
   * Live rules (`expires_at` null or after `at`) held at a node of `path` or at GLOBAL, which every
   * path ends in; so an empty path gives the GLOBAL rules.
   */
  async forPath(path: readonly ResourceRef[], at: Date): Promise<readonly RuleDef[]> {
    const query = withExpirySet(RuleRecord.query());
    whereScopes(query, uniqueScopes([...path, GLOBAL]));
    whereLive(query, at);

    const rows = await query;
    return this.rulesOf(rows.sort((a, b) => compareStrings(a.id, b.id)));
  }

  async version(): Promise<string> {
    return readVersion(this.domain());
  }

  /** Expired rules too; null for an unknown id. */
  async byId(id: string): Promise<RuleDef | null> {
    const row = await ruleById(id);
    return row ? (await this.rulesOf([row]))[0] : null;
  }

  /** Inserts the rule, or replaces the one with its id (row and subject rows; the first `created_at` and `created_by` stay). */
  async put(rule: Omit<RuleDef, 'source'>, actor: PrincipalRef, tx: AuthzTx): Promise<void> {
    const where = `${this.name}.put`;
    requireTransaction(RuleRecord, tx, where);
    const rows = toRuleRows(rule);
    const { id, expires_at, ...columns } = rows.rule;
    const values = { ...columns, expires_at: toDateTime(expires_at) };

    const existing = await this.existingRule(id);
    const before = existing ? (await this.rulesOf([existing]))[0] : undefined;
    if (existing) {
      await RuleRecord.update(recordValues<RuleRecord>(values)).where('id', id);
      await RuleSubjectRecord.destroy().where('rule_id', id);
    } else {
      try {
        await RuleRecord.insert(recordValues<RuleRecord>({ id, ...values, created_by: principalKey(actor), created_at: toDateTime(this.now()) }));
      } catch (err) {
        if (!(err instanceof UniqueViolation)) throw err;
        throw new AuthzAdminFailure('conflict', `${where}: another transaction wrote rule ${JSON.stringify(id)}; retry`, 'id', { cause: err });
      }
    }

    await RuleSubjectRecord.insert(rows.subjects.map((s) => ({ ...s })));
    await bumpVersion(tx, this.domain(), where);
    const payload = rowToRule({ ...rows.rule, expires_at: toDateTime(expires_at) }, rows.subjects);
    await this.logChanges([{ kind: 'rule', op: existing ? 'put' : 'add', key: id, payload, ...(before ? { before } : {}), actor: principalKey(actor) }]);
  }

  /** What the columns cannot hold, refused before the batch transaction ({@link toRuleRows}). */
  assertStorable(rule: Omit<RuleDef, 'source'>): void {
    toRuleRows(rule);
  }

  /** `rule.delete` as {@link remove}. */
  async delete(id: string, tx: AuthzTx): Promise<void> {
    await this.remove(id, tx);
  }

  /** Deletes the rule and its subject rows and returns it; unknown id ⇒ `not_found`. */
  async remove(id: string, tx: AuthzTx): Promise<RuleDef> {
    const where = `${this.name}.delete`;
    requireTransaction(RuleRecord, tx, where);
    const row = await ruleById(id);
    if (!row) throw new AuthzAdminFailure('not_found', `Rule ${JSON.stringify(id)} does not exist`, 'id');

    const [rule] = await this.rulesOf([row]);
    await RuleSubjectRecord.destroy().where('rule_id', id);
    await RuleRecord.destroy().where('id', id);
    await bumpVersion(tx, this.domain(), where);
    await this.logChanges([{ kind: 'rule', op: 'remove', key: id, payload: rule }]);
    return rule;
  }

  /** `scope.forget` as {@link forgetScopeEntries}; returns the deleted rules. */
  async forgetScope(scope: ResourceRef, tx: AuthzTx): Promise<readonly RuleDef[]> {
    return (await this.forgetScopeEntries(scope, tx)).rules;
  }

  /**
   * Deletes the rules AT `scope` (not below it; expired ones too) with their subject rows, and the
   * `allow` entries of other rules that name a subject set living at `scope`, so a later scope with
   * the same id is never allowed by them. GLOBAL and type-level refs are refused
   * (`wrong_scope_type`).
   */
  async forgetScopeEntries(scope: ResourceRef, tx: AuthzTx): Promise<RuleForgetResult> {
    const where = `${this.name}.forgetScope`;
    requireScopeNode(scope, where, 'only a scope node can be forgotten');
    requireTransaction(RuleRecord, tx, where);
    const columns = scopeToColumns(scope);

    const atScope = withExpirySet(RuleRecord.query().orderBy('id'));
    whereTexts(atScope, RuleRecord, columns);
    const ruleRows = await atScope;
    const rules = await this.rulesOf(ruleRows);
    // spinajs-orm-ignore ORM102: deliberate batching, two statements per DELETE_CHUNK rules
    for (const ids of chunk(ruleRows.map((r) => r.id), capped(DELETE_CHUNK))) {
      await RuleSubjectRecord.destroy().whereIn('rule_id', ids);
      await RuleRecord.destroy().whereIn('id', ids);
    }

    const setAtScope = { subject_type: columns.scope_type, subject_id: columns.scope_id };
    const naming = RuleSubjectRecord.query().where('subject_role', '!=', '');
    whereTexts(naming, RuleSubjectRecord, setAtScope);
    const subjectRows = await naming;
    // A rule that lost a subject entry changed: read it before the delete, so its change carries both states.
    const narrowedRows = subjectRows.length === 0 ? [] : await withExpirySet(RuleRecord.query().whereIn('id', [...new Set(subjectRows.map((s) => s.rule_id))]).orderBy('id'));
    const held = await this.subjectsOf(narrowedRows);
    if (subjectRows.length > 0) await RuleSubjectRecord.destroy().where(setAtScope).where('subject_role', '!=', '');

    await bumpVersion(tx, this.domain(), where);
    const dropped = new Set(subjectRows.map(subjectRowKey));
    const narrowed = narrowedRows.map((r) => {
      const all = held.get(r.id) ?? [];
      return { kind: 'rule' as const, op: 'put' as const, key: r.id, payload: rowToRule(r, all.filter((s) => !dropped.has(subjectRowKey(s)))), before: rowToRule(r, all) };
    });
    await this.logChanges([...rules.map((r) => ({ kind: 'rule' as const, op: 'remove' as const, key: r.id, payload: r })), ...narrowed]);
    return {
      rules,
      subjects: subjectRows.map((s) => ({ ruleId: s.rule_id, list: s.list as RuleSubjectList, subject: subjectFromColumns(s.subject_type, s.subject_id, s.subject_role) })),
    };
  }

  /**
   * Page for `AuthzAdmin.list` (kind `rules`), expired rules included, oldest first; `total` counts
   * the unpaged result. At most {@link RULE_LIST_MAX_LIMIT} rows; a negative or fractional `limit`
   * or `offset` is `invalid_page`.
   * `page.after` (the `next` of an earlier page) continues behind that row instead of skipping `offset`
   * rows; a cursor this list did not issue, or one with an `offset`, is `invalid_page`. `next` is set
   * when more rows follow and the page has no `offset`.
   */
  async list(q: RuleListQuery = {}): Promise<ListResult<RuleDef>> {
    return this.select(q.scope, pageWindow(q.page, this.maxListLimit, `${this.name}.list`));
  }

  /** `AdminRuleStore.find`: with a page, as {@link list}; without one, every rule of the scope (one rule query). */
  async find(q: { readonly scope?: ResourceRef }, page?: Page): Promise<ListResult<RuleDef>> {
    return this.select(q.scope, page ? pageWindow(page, this.maxListLimit, `${this.name}.find`) : undefined);
  }

  /** Rules oldest first; `window` undefined reads every match in one rule query. */
  private async select(scope: ResourceRef | undefined, window: ListWindow | undefined): Promise<ListResult<RuleDef>> {
    const filtered = () => {
      const query = RuleRecord.query();
      if (scope) whereTexts(query, RuleRecord, scopeToColumns(scope));
      return query;
    };

    if (!window) {
      const items = await this.rulesOf(await withExpirySet(filtered()).orderBy('created_at').orderBy('id'));
      return { items, total: items.length };
    }

    const total = await filtered().selectCount();
    if (window.limit === 0) return { items: [], total };

    const { rows, next } = trimWindow(await applyWindow(withExpirySet(filtered()).orderBy('created_at').orderBy('id'), window), window);

    return { items: await this.rulesOf(rows), total, ...(next === undefined ? {} : { next }) };
  }

  protected existingRule(id: string): Promise<RuleRecord | undefined> {
    return ruleById(id);
  }

  /** The rows as rules, with their subject rows read in one query. */
  private async rulesOf(rows: readonly RuleFields[]): Promise<RuleDef[]> {
    const subjects = await this.subjectsOf(rows);
    return rows.map((r) => rowToRule(r, subjects.get(r.id) ?? []));
  }

  /** The subject rows of these rules by rule id, in one query. */
  private async subjectsOf(rows: readonly RuleFields[]): Promise<Map<string, RuleSubjectFields[]>> {
    const subjects = new Map<string, RuleSubjectFields[]>();
    if (rows.length === 0) return subjects;
    for (const s of await RuleSubjectRecord.query().whereIn(
      'rule_id',
      rows.map((r) => r.id),
    )) {
      subjects.set(s.rule_id, [...(subjects.get(s.rule_id) ?? []), s]);
    }
    return subjects;
  }
}

/**
 * A stored rule: `definition` plus the id, kind, scope and expiry columns, `source: 'db'`. `allow`
 * and `subjects.refs` keep only the entries that still have a subject row, so what `forgetScope`
 * removed is gone.
 */
export function rowToRule(row: Pick<RuleFields, 'id' | 'kind' | 'scope_type' | 'scope_id' | 'definition' | 'expires_at' | 'expires_at_set'>, subjectRows: readonly RuleSubjectFields[]): RuleDef {
  const def = row.definition as Partial<RuleDef>;
  const held = new Set(subjectRows.map((s) => subjectKey(s.list, s)));
  const keep = <T extends AssignmentSubject>(list: RuleSubjectList, xs: readonly T[]) => xs.filter((s) => held.has(subjectKey(list, subjectToColumns(s))));

  return {
    ...def,
    ...(def.allow ? { allow: keep('allow', def.allow) } : {}),
    ...(def.subjects?.refs ? { subjects: { ...def.subjects, refs: keep('refs', def.subjects.refs) } } : {}),
    id: row.id,
    kind: row.kind as RuleDef['kind'],
    scope: scopeFromColumns(row.scope_type, row.scope_id),
    expiresAt: expiryOf(row),
    source: 'db',
  };
}

function subjectKey(list: string, s: { subject_type: string; subject_id: string; subject_role: string }): string {
  return JSON.stringify([list, s.subject_type, s.subject_id, s.subject_role]);
}

const subjectRowKey = (s: RuleSubjectFields): string => JSON.stringify([s.rule_id, subjectKey(s.list, s)]);

function uniqueScopes(refs: readonly ResourceRef[]): ScopeRefColumns[] {
  return uniqueBy(refs.map(scopeToColumns), (c) => JSON.stringify([c.scope_type, c.scope_id]));
}

/** `(scope_type = ? AND scope_id IN (…)) OR …`, one group per type; row-value `IN` is not portable. */
function whereScopes(query: IWhereBuilder<unknown>, scopes: readonly ScopeRefColumns[]): void {
  const byType = new Map<string, string[]>();
  for (const s of scopes) byType.set(s.scope_type, [...(byType.get(s.scope_type) ?? []), s.scope_id]);

  query.where(function () {
    for (const [type, ids] of byType) {
      this.orWhere(function () {
        whereTexts(this, RuleRecord, { scope_type: type });
        this.whereIn('scope_id', storedTexts(RuleRecord, ids));
      });
    }
  });
}

async function ruleById(id: string): Promise<RuleRecord | undefined> {
  const query = withExpirySet(RuleRecord.query());
  whereTexts(query, RuleRecord, { id });
  return (await query)[0];
}

import { AuthzConfigError } from '@spinajs/authz';
import type { AuthorizationModel, ModelListPlan, PermissionDef, PlanTerm, ResourceType } from '@spinajs/authz';
import { RawQuery } from '@spinajs/orm';
import type { CreatePolicyQueryBuilder, ICompilerOutput, IWhereBuilder, OrmDriver } from '@spinajs/orm';

import type { PlanTermCompiler, RlsPlanSource, RlsRow } from '../plan/index.js';
import { rlsRow } from './row.js';
import { RLS_SETTINGS, pgIdent, pgLiteral, rlsContext } from './sql.js';
import type { RlsTable } from './sql.js';

/** `@AccessResource(type, { rls })`: `true` refuses what the database cannot evaluate (AUTHZ020), `'partial'` widens it (AUTHZ021). */
export type RlsMode = true | 'partial';

export interface RlsResource extends RlsTable {
  readonly mode: RlsMode;
}

export interface RlsDiagnostic {
  readonly code: 'AUTHZ020' | 'AUTHZ021';
  readonly severity: 'error' | 'warning';
  readonly type: ResourceType;
  readonly permission: string;
  readonly message: string;
}

export interface RlsGenerateInput {
  /** The domain's models, in routing order. */
  readonly models: readonly AuthorizationModel[];
  /** The domain's permissions; a name it does not know is reported (AUTHZ020) and its policy matches no row. */
  readonly permissions: { get(name: string): PermissionDef | undefined };
  readonly resources: readonly RlsResource[];
  /** By model name. */
  readonly sources: ReadonlyMap<string, RlsPlanSource>;
  /** By op. */
  readonly compilers: ReadonlyMap<string, PlanTermCompiler>;
  /** The database role SYSTEM connects as; it alone may use `spina.bypass`. */
  readonly bypassRole?: string;
  /** The connection the policies go on; its dialect writes them. */
  readonly driver: OrmDriver;
}

export interface RlsOutput {
  readonly up: readonly string[];
  readonly down: readonly string[];
  readonly diagnostics: readonly RlsDiagnostic[];
}

const COMMANDS = [
  ['SELECT', 'read'],
  ['UPDATE', 'update'],
  ['DELETE', 'delete'],
] as const;

const ALL: ModelListPlan = Object.freeze({ kind: 'all' });

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** What one policy could not render: an error under `rls: true`, a widening under `'partial'` (permit side TRUE, deny side dropped). */
class Findings {
  constructor(
    private readonly mode: RlsMode,
    private readonly type: ResourceType,
    private readonly permission: string,
    private readonly out: RlsDiagnostic[],
  ) {}

  get partial(): boolean {
    return this.mode === 'partial';
  }

  opaque(what: string, side: 'permit' | 'deny'): void {
    const base = { type: this.type, permission: this.permission };
    if (this.mode === true) this.out.push({ ...base, code: 'AUTHZ020', severity: 'error', message: `${this.type} ${this.permission}: ${what} cannot be evaluated by the database; set rls: 'partial' to widen it` });
    else this.out.push({ ...base, code: 'AUTHZ021', severity: 'warning', message: `${this.type} ${this.permission}: ${what} ${side === 'permit' ? 'widened to TRUE' : 'dropped from the exclusion'}` });
  }
}

async function modelPlans(input: RlsGenerateInput, def: PermissionDef, type: ResourceType, f: Findings): Promise<ModelListPlan[]> {
  const plans: ModelListPlan[] = [];
  for (const model of input.models.filter((m) => m.applies(def, type))) {
    const source = input.sources.get(model.name);
    try {
      if (source === undefined) throw new Error('no RlsPlanSource');
      plans.push(await source.plan(model, def, type));
    } catch (e) {
      f.opaque(`model '${model.name}' (${message(e)})`, 'permit');
      if (f.partial) plans.push(ALL);
    }
  }
  return plans;
}

type Part = (where: IWhereBuilder<unknown>) => void;

function parts(terms: readonly PlanTerm[], side: 'permit' | 'deny', r: RlsResource, row: RlsRow, input: RlsGenerateInput, f: Findings): { parts: Part[]; widened: boolean } {
  const out: Part[] = [];
  let widened = false;
  for (const term of terms) {
    const compiler = input.compilers.get(term.op);
    if (compiler?.applyRls !== undefined) {
      const apply = compiler.applyRls.bind(compiler);
      out.push((where) => {
        apply(term.args, where, row);
        // An empty group is dropped from the OR around it: a deny that adds nothing would stop denying.
        if (!where.hasCondition()) throw new AuthzConfigError(`authz:rls: term ${JSON.stringify(term.op)} added no condition for ${row.type}; a term that matches no row adds where(false)`);
      });
    } else if (compiler?.renderSql !== undefined) {
      const sql = compiler.renderSql(term.args, rlsContext(r));
      out.push((where) => void where.where(RawQuery.create(`(${sql})`)));
    } else {
      f.opaque(`term ${JSON.stringify(term.op)}`, side);
      if (side === 'permit' && f.partial) widened = true;
    }
  }
  return { parts: out, widened };
}

function anyOf(where: IWhereBuilder<unknown>, list: readonly Part[]): void {
  for (const part of list) {
    where.orWhere(function () {
      part(this);
    });
  }
}

/** The engine's combination (deny-overrides over the models' plans): any deny-all is FALSE, no permit is FALSE. */
function using(policy: CreatePolicyQueryBuilder, plans: readonly ModelListPlan[], r: RlsResource, row: RlsRow, input: RlsGenerateInput, f: Findings): void {
  if (plans.some((p) => p.kind === 'deny-all')) {
    policy.where(false);
    return;
  }
  let all = false;
  const permits: Part[] = [];
  const denies: Part[] = [];
  for (const plan of plans) {
    if (plan.kind === 'all') {
      all = true;
      denies.push(...parts(plan.deny ?? [], 'deny', r, row, input, f).parts);
    } else if (plan.kind === 'terms') {
      const permit = parts(plan.permit, 'permit', r, row, input, f);
      all ||= permit.widened;
      permits.push(...permit.parts);
      denies.push(...parts(plan.deny, 'deny', r, row, input, f).parts);
    }
  }
  if (all) {
    // USING stays 1 = 1, but a broken permit term must still fail generation as it would without the widening.
    for (const part of permits) part(input.driver.select<unknown>());
    policy.where(true);
  } else if (permits.length === 0) policy.where(false);
  else
    policy.where(function () {
      anyOf(this, permits);
    });
  if (denies.length > 0)
    policy.whereNot(function () {
      anyOf(this, denies);
    });
}

const policyName = (type: ResourceType, suffix: string): string => `spina_${type.replace(/[^A-Za-z0-9_]/g, '_')}_${suffix}`;

/** A policy statement as the migration runs it: without parameters. */
function statement(builder: { toDB(): ICompilerOutput }): string {
  const { expression, bindings } = builder.toDB();
  const kept = bindings?.length ?? 0;
  if (kept > 0) throw new Error(`authz:rls: a policy statement kept ${kept} bound value(s)`);
  return expression as string;
}

async function tablePolicies(r: RlsResource, input: RlsGenerateInput, diagnostics: RlsDiagnostic[]): Promise<{ up: string[]; down: string[] }> {
  const schema = input.driver.schema();
  const row = rlsRow(input.driver, r);
  const table = pgIdent(r.table);
  const up = [`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`, `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`];
  const names: string[] = [];
  for (const [command, action] of COMMANDS) {
    const permission = `${r.type}:${action}`;
    const f = new Findings(r.mode, r.type, permission, diagnostics);
    const def = input.permissions.get(permission);
    if (def === undefined) f.opaque(`permission '${permission}' is not registered`, 'permit');
    const plans = def === undefined ? undefined : await modelPlans(input, def, r.type, f);
    const name = policyName(r.type, action);
    names.push(name);
    up.push(
      statement(
        schema.createPolicy(name, r.table, (p) => {
          p.for(command);
          if (plans === undefined) p.where(f.partial);
          else using(p, plans, r, row, input, f);
          // UPDATE would check the new row against USING too; the application stays the only gate on written values (G17).
          if (command === 'UPDATE') p.withCheck(true);
        }),
      ),
    );
  }
  // No INSERT policy would refuse every insert under FORCE; inserts are the application's to gate (G17).
  names.push(policyName(r.type, 'insert'));
  up.push(
    statement(
      schema.createPolicy(policyName(r.type, 'insert'), r.table, (p) => {
        p.for('INSERT').withCheck(true);
      }),
    ),
  );
  if (input.bypassRole !== undefined) {
    const bypassRole = input.bypassRole;
    names.push(policyName(r.type, 'bypass'));
    up.push(
      statement(
        schema.createPolicy(policyName(r.type, 'bypass'), r.table, (p) => {
          p.for('ALL').to(bypassRole).whereSessionSetting(RLS_SETTINGS.bypass, 'on').withCheck(true);
        }),
      ),
    );
  }
  const down = [...names.map((n) => statement(schema.dropPolicy(n, r.table).ifExists())), disableWhenNoPolicyLeft(table)];
  return { up, down };
}

/** `tenant:rls` may keep its own policies on the table; switching RLS off would leave them unenforced. */
function disableWhenNoPolicyLeft(table: string): string {
  const body = `BEGIN IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = ${pgLiteral(table)}::regclass) THEN ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY; ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY; END IF; END`;
  // a quoted table name may hold '$$', which would end a plain dollar quote
  let tag = '$$';
  for (let n = 0; body.includes(tag); n++) tag = `$spina${n}$`;
  return `DO ${tag} ${body} ${tag}`;
}

/**
 * The row level security of every `rls` resource: per table ENABLE + FORCE, one policy per command
 * (SELECT `<type>:read`, UPDATE `<type>:update`, DELETE `<type>:delete`) rendering the permission's
 * plan for any principal, a permissive INSERT policy, and the SYSTEM bypass policy for `bypassRole`.
 * Under AUTHZ020 errors the caller must not write the migration.
 */
export async function generateRls(input: RlsGenerateInput): Promise<RlsOutput> {
  const diagnostics: RlsDiagnostic[] = [];
  const up: string[] = [];
  const down: string[] = [];
  for (const r of input.resources) {
    const t = await tablePolicies(r, input, diagnostics);
    up.push(...t.up);
    down.unshift(...t.down);
  }
  return { up, down, diagnostics };
}

/** The migration file for `output`, a class named `className` on `connection`. */
export function rlsMigrationSource(output: RlsOutput, className: string, connection: string): string {
  const list = (sql: readonly string[]) => sql.map((s) => `  ${JSON.stringify(s)},`).join('\n');
  return [
    '// Generated by `spinajs authz:rls`. Regenerate it after a policy change instead of editing it.',
    "import { Migration, OrmMigration, QueryContext } from '@spinajs/orm';",
    "import type { OrmDriver } from '@spinajs/orm';",
    '',
    `const UP = [\n${list(output.up)}\n];`,
    '',
    `const DOWN = [\n${list(output.down)}\n];`,
    '',
    'type Raw = { executeOnDb(sql: string, params: unknown[], context: QueryContext): Promise<unknown> };',
    '',
    `@Migration(${JSON.stringify(connection)})`,
    `export class ${className} extends OrmMigration {`,
    '  public async up(connection: OrmDriver): Promise<void> {',
    '    for (const sql of UP) await (connection as unknown as Raw).executeOnDb(sql, [], QueryContext.Schema);',
    '  }',
    '',
    '  public async down(connection: OrmDriver): Promise<void> {',
    '    for (const sql of DOWN) await (connection as unknown as Raw).executeOnDb(sql, [], QueryContext.Schema);',
    '  }',
    '}',
    '',
  ].join('\n');
}

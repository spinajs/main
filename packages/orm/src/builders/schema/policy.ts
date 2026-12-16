import { Container, NewInstance } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import type { IContainer } from '@spinajs/di';
import { use } from 'typescript-mix';
import { QueryMethod } from '../../enums.js';
import { CreatePolicyCompiler, DropPolicyCompiler, QueryContext } from '../../interfaces.js';
import type { ICompilerOutput, IWhereBuilder } from '../../interfaces.js';
import type { IQueryStatement } from '../../statements.js';
import type { OrmDriver } from '../../driver.js';
import type { WhereFunction } from '../../types.js';
import type { SchemaTouch } from '../../schema-touches.js';
import { assertOneOf, foldEmbedded } from '../internal.js';
import { QueryBuilder } from '../base.js';
import { WhereBuilder } from '../where.js';

export type PolicyCommand = 'ALL' | 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';

const POLICY_COMMANDS: readonly string[] = ['ALL', 'SELECT', 'INSERT', 'UPDATE', 'DELETE'];

export type PolicyKind = 'PERMISSIVE' | 'RESTRICTIVE';

const POLICY_KINDS: readonly string[] = ['PERMISSIVE', 'RESTRICTIVE'];

export interface CreatePolicyQueryBuilder extends IWhereBuilder<unknown> { }

/**
 * CREATE POLICY on `table`. Its where conditions are the USING clause; the engine stores them as text, so a driver's
 * compiler writes their values as literals. A driver without row level security throws NotSupported.
 */
@NewInstance()
export class CreatePolicyQueryBuilder extends QueryBuilder {
  protected get queryMethod(): QueryMethod {
    return QueryMethod.SCHEMA;
  }

  public Command: PolicyCommand = 'ALL';
  public Roles: string[] = [];

  /** Unset writes no AS clause: the engine's default, permissive. */
  public Kind?: PolicyKind;

  public Check?: boolean | IWhereBuilder<unknown>;

  protected _statements: IQueryStatement[];

  @use(WhereBuilder)
  // @ts-expect-error -- read by typescript-mix only, so TS reports it unused
  private this: this;

  constructor(container: IContainer, driver: OrmDriver, public readonly Name: string, table: string) {
    super(container, driver, undefined);

    this._statements = [];
    this.setTable(table);
    this.QueryContext = QueryContext.Schema;
  }

  public for(command: PolicyCommand) {
    this.Command = assertOneOf(command, POLICY_COMMANDS, 'policy command');
    return this;
  }

  /** Role names, quoted as identifiers. Without `to()` the policy applies to PUBLIC; CURRENT_USER and SESSION_USER cannot be written. */
  public to(...roles: string[]) {
    this.Roles = roles;
    return this;
  }

  /** ANDed with every other policy of the command: no permissive policy can widen it. */
  public restrictive() {
    this.Kind = 'RESTRICTIVE';
    return this;
  }

  public permissive() {
    this.Kind = 'PERMISSIVE';
    return this;
  }

  /** Conditions a written row must meet: `true` / `false`, or conditions built like the USING clause. */
  public withCheck(check: boolean | WhereFunction<unknown>) {
    if (typeof check === 'boolean') {
      this.Check = check;
      return this;
    }
    // A second policy builder of this table is a where-builder over the same row without another mixin class.
    const conditions = new CreatePolicyQueryBuilder(this._container, this.Driver, this.Name, this.Table);
    check.call(conditions);
    this.Check = conditions;
    return this;
  }

  protected schemaTouches(): SchemaTouch {
    return [this.Table];
  }

  public toDB(): ICompilerOutput {
    assertOneOf(this.Command, POLICY_COMMANDS, 'policy command');
    if (this.Kind !== undefined) assertOneOf(this.Kind, POLICY_KINDS, 'policy kind');
    // The engine refuses both only when the statement runs, which for a migration is at deploy time.
    if (this.Check !== undefined && (this.Command === 'SELECT' || this.Command === 'DELETE')) {
      throw new InvalidArgument(`policy ${this.Name} on ${this.Table}: a FOR ${this.Command} policy has no WITH CHECK clause, since it writes no row; leave out withCheck()`);
    }
    if (this.Command === 'INSERT' && this._statements.length > 0) {
      throw new InvalidArgument(`policy ${this.Name} on ${this.Table}: a FOR INSERT policy has no USING clause, since it reads no row; put its conditions in withCheck()`);
    }
    // Sub-selects of the conditions are compiled into this statement and never run on their own, like a view body.
    foldEmbedded(this._statements, this);
    if (typeof this.Check === 'object') foldEmbedded(this.Check.Statements, this);
    return this._container.resolve<CreatePolicyCompiler>(CreatePolicyCompiler, [this]).compile();
  }
}

@NewInstance()
export class DropPolicyQueryBuilder extends QueryBuilder {
  protected get queryMethod(): QueryMethod {
    return QueryMethod.SCHEMA;
  }

  public Exists = false;

  constructor(container: Container, driver: OrmDriver, public readonly Name: string, table: string) {
    super(container, driver, undefined);

    this.setTable(table);
    this.QueryContext = QueryContext.Schema;
  }

  public ifExists() {
    this.Exists = true;
    return this;
  }

  protected schemaTouches(): SchemaTouch {
    return [this.Table];
  }

  public toDB(): ICompilerOutput {
    return this._container.resolve<DropPolicyCompiler>(DropPolicyCompiler, [this]).compile();
  }
}

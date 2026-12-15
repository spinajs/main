import { Container, NewInstance } from '@spinajs/di';
import { use } from 'typescript-mix';
import { QueryMethod } from '../../enums.js';
import { CreatePolicyCompiler, DropPolicyCompiler, QueryContext } from '../../interfaces.js';
import type { ICompilerOutput, IWhereBuilder } from '../../interfaces.js';
import type { IQueryStatement } from '../../statements.js';
import type { OrmDriver } from '../../driver.js';
import type { SchemaTouch } from '../../schema-touches.js';
import { assertOneOf, foldEmbedded } from '../internal.js';
import { QueryBuilder } from '../base.js';
import { WhereBuilder } from '../where.js';

export type PolicyCommand = 'ALL' | 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';

const POLICY_COMMANDS: readonly string[] = ['ALL', 'SELECT', 'INSERT', 'UPDATE', 'DELETE'];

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
  public Check?: boolean;

  protected _statements: IQueryStatement[];

  @use(WhereBuilder)
  // @ts-expect-error -- read by typescript-mix only, so TS reports it unused
  private this: this;

  constructor(container: Container, driver: OrmDriver, public readonly Name: string, table: string) {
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

  public withCheck(check: boolean) {
    this.Check = check;
    return this;
  }

  protected schemaTouches(): SchemaTouch {
    return [this.Table];
  }

  public toDB(): ICompilerOutput {
    // Sub-selects of the conditions are compiled into this statement and never run on their own, like a view body.
    foldEmbedded(this._statements, this);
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

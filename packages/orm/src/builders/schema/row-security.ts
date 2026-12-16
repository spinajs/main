import { Container, NewInstance } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { QueryMethod } from '../../enums.js';
import { QueryContext, RowSecurityCompiler } from '../../interfaces.js';
import type { ICompilerOutput } from '../../interfaces.js';
import type { OrmDriver } from '../../driver.js';
import type { SchemaTouch } from '../../schema-touches.js';
import { QueryBuilder } from '../base.js';

/** Switches row level security of `table`. A driver without row level security throws NotSupported. */
@NewInstance()
export class RowSecurityQueryBuilder extends QueryBuilder {
  protected get queryMethod(): QueryMethod {
    return QueryMethod.SCHEMA;
  }

  /** `true` ENABLE, `false` DISABLE, unset leaves it. */
  public Enabled?: boolean;

  /** `true` FORCE (the table owner is subject to the policies too), `false` NO FORCE, unset leaves it. */
  public Forced?: boolean;

  public OnlyWithoutPolicies = false;

  constructor(container: Container, driver: OrmDriver, table: string) {
    super(container, driver, undefined);

    this.setTable(table);
    this.QueryContext = QueryContext.Schema;
  }

  public enable() {
    this.Enabled = true;
    return this;
  }

  public disable() {
    this.Enabled = false;
    return this;
  }

  public force() {
    this.Forced = true;
    return this;
  }

  public noForce() {
    this.Forced = false;
    return this;
  }

  /** Runs only while no policy is left on the table, so another feature's policies stay enforced; with disable() / noForce() only. */
  public whenNoPolicyLeft() {
    this.OnlyWithoutPolicies = true;
    return this;
  }

  protected schemaTouches(): SchemaTouch {
    return [this.Table];
  }

  public toDB(): ICompilerOutput {
    if (this.Enabled === undefined && this.Forced === undefined) {
      throw new InvalidArgument(`rowSecurity(${this.Table}): call enable(), disable(), force() or noForce()`);
    }
    if (this.OnlyWithoutPolicies && (this.Enabled === true || this.Forced === true)) {
      throw new InvalidArgument(`rowSecurity(${this.Table}): whenNoPolicyLeft() only switches row level security off`);
    }
    return this._container.resolve<RowSecurityCompiler>(RowSecurityCompiler, [this]).compile();
  }
}

import { Container, NewInstance } from '@spinajs/di';
import type { Constructor } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { use } from 'typescript-mix';
import { QueryMethod } from '../enums.js';
import { DeleteQueryCompiler, QueryContext } from '../interfaces.js';
import type { ICompilerOutput, IQueryLimit, IUpdateResult, IDeleteQueryBuilder } from '../interfaces.js';
import type { IQueryStatement } from '../statements.js';
import type { OrmDriver } from '../driver.js';
import type { ModelBulkOperation } from '../model-hooks.js';
import { assertNarrowed, refuseSubSelectsOfEmptyGroups, refuseWhereOfEmptyGroups } from './internal.js';
import { embeddedIn } from './embedded.js';
import { QueryBuilder } from './base.js';
import { LimitBuilder } from './limit.js';
import { WhereBuilder } from './where.js';

export interface DeleteQueryBuilder<T> extends IDeleteQueryBuilder<T> { }

/** @spinajs query delete */
@NewInstance()
export class DeleteQueryBuilder<T> extends QueryBuilder<IUpdateResult> {
  protected get queryMethod(): QueryMethod {
    return QueryMethod.DELETE;
  }

  /**
   * where query props
   */
  protected _statements: IQueryStatement[];

  protected _limit: IQueryLimit;

  @use(WhereBuilder, LimitBuilder)
  /// @ts-ignore
  private this: this;

  constructor(container: Container, driver: OrmDriver, model: Constructor<any>) {
    super(container, driver, model);

    this._statements = [];

    this._limit = {
      limit: -1,
      offset: -1,
    };

    this.QueryContext = QueryContext.Delete;

    // Query middlewares (e.g. rbac ownership enforcement) must run for deletes
    // too, not only selects — otherwise :own permission constraints are never
    // applied and any row can be deleted.
    this._runCreationHooks();
  }

  /** Conditions written before this call carry the alias they were written under; they follow the new one. The builder's own alias is set first: a where group re-stamps only when its live alias already equals the new one. */
  public setAlias(alias: string) {
    super.setAlias(alias);
    this._statements.forEach((s) => (s.TableAlias = alias));
    return this;
  }

  protected _whereFloor?: number;

  /** Refuses to execute until the caller adds a WHERE; constraints already present (middleware ones) do not count. */
  public requireWhere(): this {
    this._whereFloor = this._statements.length;
    return this;
  }

  protected bulkOperation(): ModelBulkOperation {
    return 'delete';
  }

  protected async _run(): Promise<IUpdateResult> {
    assertNarrowed('DELETE', this.Table, this._statements, this._whereFloor);
    refuseWhereOfEmptyGroups('delete', this.Table, this._statements);
    refuseSubSelectsOfEmptyGroups('delete', this.Table, this._statements);
    return super._run();
  }

  public toDB(): ICompilerOutput {
    // At compile time the query middlewares have run, so a condition of the framework counts.
    if (!this.hasCondition()) {
      throw new InvalidArgument(`delete of ${this.Table} has no where clause; add .where(true) to delete every row, or call truncate()`);
    }
    return this._compileStatement(false, () => this._container.resolve<DeleteQueryCompiler>(DeleteQueryCompiler, [this]).compile());
  }

  protected _embeddedQueries(): QueryBuilder[] {
    return embeddedIn(this._statements);
  }
}

/* eslint-disable prettier/prettier */
import { InvalidOperation, NotSupported } from '@spinajs/exceptions';
import { RelationType } from './interfaces.js';
import type { IRelationDescriptor, IModelDescriptor, ForwardRefFunction, ISelectQueryBuilder, IColumnDescriptor } from './interfaces.js';
import { JoinStatement } from './statements.js';
import { DI, NewInstance, Inject, Container } from '@spinajs/di';
import type { Constructor } from '@spinajs/di';

import { BelongsToPopulateDataMiddleware, BelongsToRelationRecursiveMiddleware, BelongsToRelationResultTransformMiddleware, DiscriminationMapMiddleware, HasManyRelationMiddleware, HasManyToManyRelationMiddleware, QueryRelationMiddleware, VirtualRelationMiddleware } from './middlewares.js';
import type { ModelBase } from './model.js';
import type { OrmDriver } from './driver.js';
import type _ from 'lodash';
import { JoinMethod } from './enums.js';
import { extractModelDescriptor } from './descriptor.js';
import { registerRelation } from './relation-registry.js';
import { whereVisible, whereVisibleOn } from './visibility.js';
import { ORM_CONNECTION } from './tokens.js';
import type { BuilderExecution } from './extensions.js';


/**
 * The columns a populate may SELECT from a model's table. A `Virtual` descriptor entry is a
 * filter-only property (`@Filterable` on something that has no DB column) - the own-table
 * select and the insert/update converters already skip it, and a relation query has to as
 * well, or every populate of the model as a relation target selects a column the table does
 * not have. An `@Ignore()` property is skipped for the same reason: it usually has no column.
 */
function selectableColumns(descriptor: IModelDescriptor): IColumnDescriptor[] {
  return descriptor.Columns.filter((c) => !c.Virtual && !c.Ignore);
}

export interface IOrmRelation {
  /**
   * Executes relation, should be called only once.
   *
   * @param callback - optional callback to perform actions on relations eg. populate more, filter relational data etc.
   */
  execute(callback?: (this: ISelectQueryBuilder, relation: NativeOrmRelation) => void): void;

  compile(): void;

  /**
   * Execute actions on relation query, does not initialize relation. Use it only AFTER execute was called.
   *
   * @param callback - execute callback to perform actions on relations eg. populate more, filter relational data etc.
   */
  executeOnQuery(callback: (this: ISelectQueryBuilder, relation: NativeOrmRelation) => void): void;

  /**
   * Relation name
   */
  Name: string;

  Descriptor: IRelationDescriptor;

  /** The select this relation was created on, whose rows it populates. */
  readonly SourceQuery?: ISelectQueryBuilder;

  /**
   * This relation for `query`, a clone of the query it belongs to whose owning relation is `owner`.
   * Without it a clone shares the relation, which compiles into the original query only.
   */
  cloneFor?(query: ISelectQueryBuilder, owner: IOrmRelation | undefined): IOrmRelation;

  /**
   * The relation's query while it waits to be folded into the owner's statement (a to-one populate that did not
   * compile yet); `undefined` once it compiled, and for a relation whose query runs as a statement of its own.
   */
  pendingQuery?(): ISelectQueryBuilder | undefined;
}

function _paramCheck<T>(callback: () => T, err: string): NonNullable<T> {
  const val = callback();
  if (!val) {
    throw new Error(err);
  }

  return val;
}


export abstract class OrmRelation implements IOrmRelation {
  /**
   * Guards `compile()` against running twice. Relation compilation mutates the owning
   * builder — it adds joins, merges columns and registers result middlewares — and
   * `toDB()` calls it, so without this guard compiling the same query twice produced a
   * different builder each time ( B19 ).
   */
  protected _compiled: boolean = false;

  public get Name() {
    return this._description.Name;
  }

  public get Descriptor() {
    return this._description;
  }

  public get SourceQuery(): ISelectQueryBuilder {
    return this._query;
  }

  get Alias(): string {
    return "";
  }

  constructor(protected _container: Container, protected _query: ISelectQueryBuilder, protected _description: IRelationDescriptor, public parentRelation?: NativeOrmRelation) {
  }

  public abstract compile(): void;

  public abstract execute(callback?: (this: ISelectQueryBuilder, relation: NativeOrmRelation) => void): void;
  public abstract executeOnQuery(callback: (this: ISelectQueryBuilder<any>, relation: NativeOrmRelation) => void): void;

  // A compiled relation is shared: the clone already copied the joins, columns and middlewares it added.
  public cloneFor(query: ISelectQueryBuilder, owner: IOrmRelation | undefined): IOrmRelation {
    if (this._compiled) {
      return this;
    }

    // a copy of the instance, not a new one: constructors differ per relation and the populate callbacks already ran
    const copy = Object.assign(Object.create(Object.getPrototypeOf(this) as object) as this, this);
    copy._query = query;
    if (this.parentRelation) {
      copy.parentRelation = owner as NativeOrmRelation;
    }

    return copy;
  }
}

@Inject(Container)
export abstract class NativeOrmRelation extends OrmRelation {
  protected _targetModel: Constructor<ModelBase> | ForwardRefFunction;
  protected _targetModelDescriptor: IModelDescriptor;
  protected _relationQuery: ISelectQueryBuilder;
  protected _separator: string;
  protected _driver: OrmDriver;

  public get Name() {
    return this._description.Name;
  }

  public get Descriptor() {
    return this._description;
  }

  /** The query that selects the related rows: merged into the owning select for a to-one relation, run on its own otherwise. */
  public get RelationQuery(): ISelectQueryBuilder {
    return this._relationQuery;
  }

  get Alias(): string {
    return this.parentRelation ? `${this.parentRelation.Alias}.${this._separator}${this._description.Name}${this._separator}` : `${this._separator}${this._description.Name}${this._separator}`;
  }

  /**
   * `$Model$` for the owning query, unless one of its joins already uses that name in any letter case: a join of this
   * same model (a self relation joined as well as populated) is aliased `$Model$` too, and a belongs-to populate joins
   * under its relation's name, which may be the model's.
   */
  protected ownerAlias(): string {
    const joins = this._query.JoinStatements.flatMap((j) => (j instanceof JoinStatement && j.Joined.alias !== undefined ? [j.Joined.alias] : []));
    const populates = this._query.Relations.flatMap((r) => (r instanceof BelongsToRelation && r.parentRelation === undefined ? [r.Alias] : []));
    const taken = new Set([...joins, ...populates].map((a) => a.toLowerCase()));
    const name = this._description.SourceModel!.name;
    let alias = `${this._separator}${name}${this._separator}`;
    for (let n = 1; taken.has(alias.toLowerCase()); n++) {
      alias = `${this._separator}${name}_${n}${this._separator}`;
    }
    return alias;
  }

  constructor(protected _container: Container, protected _query: ISelectQueryBuilder, protected _description: IRelationDescriptor, public parentRelation?: NativeOrmRelation) {
    super(_container, _query, _description, parentRelation);
    this._targetModel = this._description.TargetModel;
    this._targetModelDescriptor = _paramCheck(() => extractModelDescriptor(this._targetModel), `Model ${this._targetModel?.name} does not have model descriptor set`);
    this._driver = _paramCheck(() => DI.resolve(ORM_CONNECTION, [this._targetModelDescriptor.Connection, this._description.TargetModel]), `Connection ${this._targetModelDescriptor.Connection} is not set in configuration file`);
    const execution = this.relationQueryExecution();
    this._relationQuery = this._container.resolve('SelectQueryBuilder', [this._driver, this._targetModel, this, true, execution]);
    // A relation merged into the owner's select is a LEFT JOIN: in WHERE the filter would drop an owner whose target is deleted.
    const onJoin = execution.kind === 'merged' && execution.into === 'parent';
    for (const filter of whereVisible(this._relationQuery, this._targetModelDescriptor)) {
      filter.OnJoin = onJoin;
    }
    this._separator = this._driver.Options.AliasSeparator ?? '';

    if (this._driver.Options.Database) {
      this._relationQuery.database(this._driver.Options.Database);
    }
  }

  public abstract compile(): void;

  /** How this relation's query reaches the database. A relation that folds its query into another builder overrides it. */
  protected relationQueryExecution(): BuilderExecution {
    return { kind: 'own' };
  }

  public cloneFor(query: ISelectQueryBuilder, owner: IOrmRelation | undefined): IOrmRelation {
    const copy = super.cloneFor(query, owner) as this;
    if (copy !== this) {
      copy._relationQuery = this._relationQuery.clone(copy);
    }

    return copy;
  }

  public execute(callback?: (this: ISelectQueryBuilder, relation: NativeOrmRelation) => void) {
    if (callback) {
      callback.call(this._relationQuery, this);
    }
  }

  public executeOnQuery(callback: (this: ISelectQueryBuilder<any>, relation: NativeOrmRelation) => void): void {
    if (callback) {
      callback.call(this._query, this);
    }
  }
}

@NewInstance()
@Inject(Container)
export class BelongsToRelation extends NativeOrmRelation {
  constructor(_container: Container, _query: ISelectQueryBuilder<any>, _description: IRelationDescriptor, _parentRelation?: NativeOrmRelation) {
    super(_container, _query, _description, _parentRelation);

    this._relationQuery.from(this._targetModelDescriptor.TableName, this.Alias);
    selectableColumns(this._targetModelDescriptor).forEach((c) => {
      this._relationQuery.select(c.Name, `${this.Alias}.${c.Name}`);
    });
  }

  protected relationQueryExecution(): BuilderExecution {
    return { kind: 'merged', into: 'parent', relation: this._description };
  }

  // After the compile the owner holds these statements itself, and a clone of the owner holds copies of them.
  public pendingQuery(): ISelectQueryBuilder | undefined {
    return this._compiled ? undefined : this._relationQuery;
  }

  public compile() {
    if (this._compiled) {
      return;
    }

    if (!this.parentRelation && !this._query.TableAlias) {
      this._query.setAlias(this.ownerAlias());
    }

    // No columns compiles to `SELECT *`, but the merge below adds the joined ones, and the queried model's would be lost.
    if (this._query.getColumns().length === 0) {
      this._query.select('*');
    }

    // whereOnJoin() conditions go to the LEFT JOIN ON clause - folded into parent WHERE
    // they would silently narrow the outer join into an inner one and drop parent rows
    const onStatements = this._relationQuery.Statements.filter((s) => s.OnJoin);

    // Joins added in the populate callback are taken OUT of the relation query here, before
    // the nested relations compile ( their joins stay flat, as always ), and ride nested
    // inside this relation's LEFT JOIN. Flat in the parent FROM they would decide which
    // PARENT rows survive - an INNER JOIN there drops campaigns whose client misses the
    // filter - and two populates of the same model would collide on the synthesised alias.
    const separator = this._targetModelDescriptor.Driver?.Options.AliasSeparator ?? '';
    const nestedJoins = this._relationQuery.JoinStatements.splice(0);
    for (const join of nestedJoins) {
      if (join instanceof JoinStatement) {
        join.nestUnder(this.Alias, separator);
      }
    }

    this._query.leftJoin({
      joinTable: this._targetModelDescriptor.TableName,
      joinTableAlias: this.Alias,
      sourceTablePrimaryKey: this._description.ForeignKey,
      joinTableDatabase: this._targetModelDescriptor.Driver?.Options.Database,
      joinTableForeignKey: this._description.PrimaryKey,
      joinTableDriver: this._targetModelDescriptor.Driver!,
      onStatements: onStatements.length ? onStatements : undefined,
      nestedJoins: nestedJoins.length ? nestedJoins : undefined,
      relation: this._description,
    });

    this._relationQuery.Relations.forEach((r) => r.compile());

    // merge relation builder into parent, but skip join-scoped conditions ( routed to ON above )
    this._query.mergeBuilder(this._relationQuery, false);
    // grouped: compile() runs after every beforeQueryExecution hook, so a flat orWhere would escape what they added
    this._query.mergeStatementsAsGroup(this._relationQuery, (s) => !s.OnJoin);

    this._query.attachMiddleware(new BelongsToPopulateDataMiddleware(this._description, this._relationQuery));
    if (!this.parentRelation || !(this.parentRelation instanceof BelongsToRelation)) {
      // if we are on top of the belongsTo relation stack
      // add transform middleware
      // we do this becouse belongsTo modifies query (not creating new like oneToMany and manyToMany)
      // and we only need to run transform once
      this._query.attachMiddleware(new BelongsToRelationResultTransformMiddleware(this._separator || '$'));
    }

    this._compiled = true;
  }
}

@NewInstance()
@Inject(Container)
export class BelongsToRecursiveRelation extends NativeOrmRelation {
  constructor(_container: Container, _query: ISelectQueryBuilder<any>, _description: IRelationDescriptor, _parentRelation?: NativeOrmRelation) {
    // Refused here, not in the decorator: a throw at class definition would break module load for a model that never populates it.
    // Before super(), which fails first on a @Query or @Virtual relation: it has no target model.
    if (_description.Type !== RelationType.Many) {
      throw new NotSupported(`@Recursive() is supported on a has-many relation only: ${_description.Name} of ${_description.SourceModel?.name ?? _query.Table} is not one; a recursive populate loads descendants, so load the parent chain with a query of its own`);
    }

    super(_container, _query, _description, _parentRelation);

    this._relationQuery.withRecursive(this._description.ForeignKey, this._description.PrimaryKey).from(this._targetModelDescriptor.TableName, this.Alias);
    // Unaliased: the CTE list names columns by their output names, and the tree is built from rows keyed by column.
    selectableColumns(this._targetModelDescriptor).forEach((c) => {
      this._relationQuery.select(c.Name);
    });
  }

  protected relationQueryExecution(): BuilderExecution {
    return { kind: 'recursive', relation: this._description };
  }

  public compile() {
    if (this._compiled) {
      return;
    }

    this._relationQuery.Relations.forEach((r) => r.compile());
    this._query.attachMiddleware(new BelongsToRelationRecursiveMiddleware(this._relationQuery, this._description, this._targetModelDescriptor));

    this._compiled = true;
  }
}

@NewInstance()
@Inject(Container)
export class QueryRelation extends OrmRelation {

  // IOrmRelation hands every callback a NativeOrmRelation; this one is not, it only scopes the owner's query.
  public execute(callback?: (this: ISelectQueryBuilder, relation: NativeOrmRelation) => void) {
    if (callback) {
      callback.call(this._query, this as unknown as NativeOrmRelation);
    }
  }

  public executeOnQuery(callback: (this: ISelectQueryBuilder<any>, relation: NativeOrmRelation) => void): void {
    if (callback) {
      callback.call(this._query, this as unknown as NativeOrmRelation);
    }
  }

  public compile(): void {
    if (this._compiled) {
      return;
    }

    this._query.attachMiddleware(new QueryRelationMiddleware(this._description.Callback!, this._description.Mapper!, this._description));

    this._compiled = true;
  }
}

@NewInstance()
@Inject(Container)
export class VirtualRelation extends OrmRelation {

  protected _relationCallback: ((this: ISelectQueryBuilder, relation: NativeOrmRelation) => void) | undefined;

  public execute(callback?: (this: ISelectQueryBuilder, relation: NativeOrmRelation) => void): void {
    this._relationCallback = callback;
  }

  public executeOnQuery(_callback: (this: ISelectQueryBuilder<any>, relation: NativeOrmRelation) => void): void {

  }

  public compile(): void {
    if (this._compiled) {
      return;
    }

    this._query.attachMiddleware(new VirtualRelationMiddleware(this._relationCallback!, this._description.Callback!, this._description.Mapper!, this._description));

    this._compiled = true;
  }
}

@NewInstance()
@Inject(Container)
export class OneToManyRelation extends NativeOrmRelation {
  constructor(_container: Container, _query: ISelectQueryBuilder<any>, _description: IRelationDescriptor, _parentRelation?: NativeOrmRelation) {
    super(_container, _query, _description, _parentRelation);

    this._relationQuery.from(this._targetModelDescriptor.TableName, this.Alias);
    this._relationQuery.columns(
      selectableColumns(this._targetModelDescriptor).map((c) => {
        return c.Name;
      }),
    );
  }


  public compile(): void {
    if (this._compiled) {
      return;
    }

    if (!this.parentRelation && !this._query.TableAlias) {
      this._query.setAlias(this.ownerAlias());
    }

    this._relationQuery.Relations.forEach((r) => r.compile());

    this._relationQuery.attachMiddleware(new DiscriminationMapMiddleware(this._targetModelDescriptor));
    this._query.attachMiddleware(new HasManyRelationMiddleware(this._relationQuery, this._description, ''));

    this._compiled = true;
  }
}

@NewInstance()
@Inject(Container)
export class ManyToManyRelation extends NativeOrmRelation {
  protected _joinModel: Constructor<ModelBase>;
  protected _joinModelDescriptor: IModelDescriptor;
  protected _joinQuery: ISelectQueryBuilder;

  public get TableJoinQuery() {
    return this._joinQuery;
  }

  protected relationQueryExecution(): BuilderExecution {
    return { kind: 'merged', into: 'junction', relation: this._description };
  }

  public cloneFor(query: ISelectQueryBuilder, owner: IOrmRelation | undefined): IOrmRelation {
    const copy = super.cloneFor(query, owner) as this;
    if (copy !== this) {
      copy._joinQuery = this._joinQuery.clone(copy);
    }

    return copy;
  }

  constructor(_container: Container, _query: ISelectQueryBuilder<any>, _description: IRelationDescriptor, _parentRelation?: NativeOrmRelation) {
    super(_container, _query, _description, _parentRelation);

    this._joinModel = this._description.JunctionModel!;
    this._joinModelDescriptor = _paramCheck(() => extractModelDescriptor(this._joinModel), `Model ${this._joinModel.name} does not have model descriptor set`);

    const driver = DI.resolve(ORM_CONNECTION, [this._joinModelDescriptor.Connection, this._joinModel]);
    if (!driver) {
      throw new InvalidOperation(`model ${this._joinModelDescriptor.Name} have invalid connection ${this._joinModelDescriptor.Connection}`);
    }

    // Set by the Orm for each model it registered; without it the junction's columns were never read.
    if (!this._joinModelDescriptor.Driver) {
      throw new InvalidOperation(`junction model ${this._joinModel.name} of relation ${_description.Name} is not registered in the Orm; import its file before the Orm is resolved`);
    }

    const cnt = driver.Container;

    /**
     * Carries the TARGET model — the rows it returns are target rows, and `Builder._run()`
     * hydrates them through `this._model` — but selects FROM the JUNCTION table ( `from()`
     * below ). That combination is why the query middlewares must NOT see it.
     *
     * A middleware is handed the builder at construction, before `from()` has run, and keys
     * its work off `builder.Model`. So a rule declared for the target model produced a
     * statement here that `setAlias()` then stamped with the junction table's alias — a
     * constraint on `$junction$.<target column>`, which the driver rejects as an unknown
     * column. rbac's `:own` hooks are exactly this shape, and models in the wild worked
     * around it by deferring the constraint with `Lazy` and bailing out on a table-name
     * check.
     *
     * Nothing is lost by skipping them: `_relationQuery` below is built from the same target
     * model, selects FROM the target table under this relation's alias, IS shown to the
     * middlewares, and `compile()` folds its statements into this query with
     * `mergeBuilder()`. The constraint therefore still reaches the executed join query — once,
     * and qualified against the table that actually has the column.
     */
    this._joinQuery = cnt.resolve<ISelectQueryBuilder>('SelectQueryBuilder', [driver, this._targetModel, this, false]);

    if (driver.Options.Database) {
      this._joinQuery.database(driver.Options.Database);
    }

    const junctionAlias = `${this._separator}${this._joinModelDescriptor.TableName}${this._separator}`;
    this._joinQuery.from(this._joinModelDescriptor.TableName, junctionAlias);
    // The junction's own filters, which the lazy and static populate get from createQuery().
    whereVisibleOn(this._joinQuery, this._joinModelDescriptor, junctionAlias);
    this._joinQuery.columns(
      selectableColumns(this._joinModelDescriptor).map((c) => {
        return c.Name;
      }),
    );

    this._relationQuery.from(this._targetModelDescriptor.TableName, this.Alias);
    selectableColumns(this._targetModelDescriptor).forEach((c) => {
      this._relationQuery.select(c.Name, `${this.Alias}.${c.Name}`);
    });
  }


  public compile(): void {
    if (this._compiled) {
      return;
    }

    this._joinQuery.join(this._description.JoinMode === 'RightJoin' ? JoinMethod.RIGHT : JoinMethod.LEFT,
      {
        joinTable: this._targetModelDescriptor.TableName,
        joinTableAlias: this.Alias,
        sourceTablePrimaryKey: this._description.JunctionModelTargetModelFKey_Name,
        joinTableDatabase: this._targetModelDescriptor.Driver?.Options.Database,
        joinTableForeignKey: this._description.ForeignKey,
        joinTableDriver: this._targetModelDescriptor.Driver!,
        relation: this._description,
      }
    )


    this._relationQuery.Relations.forEach((r) => r.compile());

    const joinRelationDescriptor = {
      Name: this._description.Name,
      Type: RelationType.Many,
      TargetModelType: this._description.JunctionModel!,
      TargetModel: this._description.JunctionModel as any,
      SourceModel: this._description.SourceModel as any,
      ForeignKey: this._description.JunctionModelSourceModelFKey_Name ?? '',
      PrimaryKey: this._description.PrimaryKey,
      Recursive: false,
    };

    this._joinQuery.mergeBuilder(this._relationQuery);
    this._joinQuery.mergeRelations(this._relationQuery);

    this._query.attachMiddleware(new HasManyToManyRelationMiddleware(this._joinQuery, joinRelationDescriptor, this._targetModelDescriptor, this._description));

    this._compiled = true;
  }
}

registerRelation('recursive', BelongsToRecursiveRelation);
registerRelation(RelationType.One, BelongsToRelation);
registerRelation(RelationType.Many, OneToManyRelation);
registerRelation(RelationType.ManyToMany, ManyToManyRelation);
registerRelation(RelationType.Query, QueryRelation);
registerRelation(RelationType.Virtual, VirtualRelation);

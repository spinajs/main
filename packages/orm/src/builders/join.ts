import { Container, NewInstance, isConstructor } from '@spinajs/di';
import type { Constructor } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import _ from 'lodash';
import { JoinMethod } from '../enums.js';
import { RelationType } from '../interfaces.js';
import type { IWhereBuilder, IJoinBuilder, ISelectQueryBuilder, IJoinStatementOptions, IRelationDescriptor } from '../interfaces.js';
import { JoinStatement } from '../statements.js';
import type { IQueryStatement } from '../statements.js';
import type { ModelBase } from '../model.js';
import { extractModelDescriptor } from '../descriptor.js';
import { findRelation } from '../relation-registry.js';
import { whereVisible } from '../visibility.js';
import { RawQuery } from './raw.js';

@NewInstance()
export class JoinBuilder implements IJoinBuilder {
  protected _model?: Constructor<ModelBase>;

  public get JoinStatements() {
    return this._joinStatements;
  }

  protected _joinStatements: IQueryStatement[] = [];
  protected _container: Container;
  protected _tableAlias: string;

  constructor(container: Container) {
    this._container = container;
    this._joinStatements = [];
  }

  public clearJoins(): this {
    this._joinStatements = [];

    return this;
  }


  public innerJoin<R = ModelBase>(arg1: string | IJoinStatementOptions<R> | Constructor<R> | RawQuery, arg2?: (this: IWhereBuilder<R>) => void, arg3?: (this: ISelectQueryBuilder<R>) => void): this {
    this.join<R>(JoinMethod.INNER, arg1, arg2, arg3);
    return this;
  }

  public leftJoin<R = ModelBase>(arg1: string | IJoinStatementOptions<R> | Constructor<R> | RawQuery, arg2?: (this: IWhereBuilder<R>) => void, arg3?: (this: ISelectQueryBuilder<R>) => void): this {
    this.join<R>(JoinMethod.LEFT, arg1, arg2, arg3);
    return this;
  }
  public leftOuterJoin<R = ModelBase>(arg1: string | IJoinStatementOptions<R> | Constructor<R> | RawQuery, arg2?: (this: IWhereBuilder<R>) => void, arg3?: (this: ISelectQueryBuilder<R>) => void): this {
    this.join<R>(JoinMethod.LEFT_OUTER, arg1, arg2, arg3);
    return this;
  }
  public rightJoin<R = ModelBase>(arg1: string | IJoinStatementOptions<R> | Constructor<R> | RawQuery, arg2?: (this: IWhereBuilder<R>) => void, arg3?: (this: ISelectQueryBuilder<R>) => void): this {
    this.join<R>(JoinMethod.RIGHT, arg1, arg2, arg3);
    return this;
  }
  public rightOuterJoin<R = ModelBase>(arg1: string | IJoinStatementOptions<R> | Constructor<R> | RawQuery, arg2?: (this: IWhereBuilder<R>) => void, arg3?: (this: ISelectQueryBuilder<R>) => void): this {
    this.join<R>(JoinMethod.RIGHT_OUTER, arg1, arg2, arg3);
    return this;
  }
  public fullOuterJoin<R = ModelBase>(arg1: string | IJoinStatementOptions<R> | Constructor<R> | RawQuery, arg2?: (this: IWhereBuilder<R>) => void, arg3?: (this: ISelectQueryBuilder<R>) => void): this {
    this.join<R>(JoinMethod.FULL_OUTER, arg1, arg2, arg3);
    return this;
  }
  public crossJoin<R = ModelBase>(arg1: string | IJoinStatementOptions<R> | Constructor<R> | RawQuery, arg2?: (this: IWhereBuilder<R>) => void, arg3?: (this: ISelectQueryBuilder<R>) => void): this {
    this.join<R>(JoinMethod.CROSS, arg1, arg2, arg3);
    return this;
  }

  public join<R = ModelBase>(method: JoinMethod, arg1: string | IJoinStatementOptions<R> | Constructor<R> | RawQuery, arg2?: (this: IWhereBuilder<R>) => void, arg3?: (this: ISelectQueryBuilder<R>) => void): this {

    let options: IJoinStatementOptions<R> | undefined;



    if (arg1 instanceof RawQuery) {
      options = {
        query: arg1
      }
    }
    else if (_.isString(arg1) || isConstructor(arg1)) {

      if (this._model === undefined) {
        throw new InvalidOperation(`Cannot use relation join without model defined in builder`);
      }

      const descriptor = extractModelDescriptor(this._model);
      const relations = descriptor?.Relations;

      if (!relations || relations.size === 0) {
        throw new InvalidOperation(`Model ${this._model.name} does not have any relations defined. Cannot use relation join.`);
      }

      const relation = this._model ? _.isString(arg1) ? findRelation(descriptor, arg1) : relations.values().find((r) => r.TargetModel === (arg1 as Constructor<ModelBase>)) : null;
      if (!relation) {
        throw new InvalidArgument(`Cannot find relation ${arg1} in model ${this._model ? this._model.name : 'undefined'}`);
      }

      const junctionAlias = relation.Type === RelationType.ManyToMany ? this.joinJunction(method, relation) : undefined;
      const sourceKey = relation.Type === RelationType.One ? relation.ForeignKey : relation.PrimaryKey;

      options = {
        joinModel: relation.TargetModel,

        joinTableForeignKey: relation.Type === RelationType.One ? relation.PrimaryKey : relation.ForeignKey,
        sourceTableAlias: junctionAlias,
        sourceTablePrimaryKey: junctionAlias === undefined ? sourceKey : relation.JunctionModelTargetModelFKey_Name,
        callback: arg2,
        queryCallback: arg3,
        relation,
      };
    }
    else if (_.isObject(arg1)) {
      options = arg1;
    } else {
      throw new InvalidArgument(`Invalid argument passed to innerJoin: ${arg1}`);
    }

    const statement = this._container.resolve<JoinStatement>(JoinStatement, [{
      ...(options ?? {}),
      method,
      builder: this,
    }]);

    this.JoinStatements.push(
      statement
    )
    return this;
  }

  /** Joins the junction table of a many-to-many relation and returns its alias, which the join of the target starts from. */
  private joinJunction(method: JoinMethod, relation: IRelationDescriptor): string {
    const junction = extractModelDescriptor(relation.JunctionModel);
    const separator = junction?.Driver?.Options.AliasSeparator ?? '';
    // Named after this query too: two populates that join one relation in their callbacks share one FROM.
    const name = [this._tableAlias, relation.Name, 'link'].filter(Boolean).join('_').replaceAll(separator, '');
    const alias = `${separator}${name}${separator}`;

    this.join(method, {
      joinModel: relation.JunctionModel,
      joinTableAlias: alias,
      joinTableForeignKey: relation.JunctionModelSourceModelFKey_Name,
      sourceTablePrimaryKey: relation.PrimaryKey,
      // the caller has no callback for this table, so a deleted link is hidden here, as populate() and whereExist() hide it
      queryCallback: function () {
        if (junction) whereVisible(this, junction);
      },
    });
    return alias;
  }

}

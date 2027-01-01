import { _check_arg, _non_empty } from '@spinajs/util';
import type { _non_nil } from '@spinajs/util';
import type { IRelationDescriptor } from './interfaces.js';
import { createQuery, SelectQueryBuilder } from './builders.js';
import { ModelBase } from './model.js';
import { Primary, UniversalConverter } from './decorators.js';
import { OneToManyRelationList } from './relation-objects.js';
import GlobToRegExp from 'glob-to-regexp';
import _ from "lodash";
import { DateTime } from 'luxon';

/**
 * Relation object for user metadata
 * Base class for all metadata related models.
 *
 * Metadata is used to store additional information about particular model, that we dont know at design time.
 */
export abstract class MetadataModel<T> extends ModelBase<MetadataModel<T>> {
  protected _value: any;
  protected _key: string;

  @Primary()
  public Id: number;

 

  public Type: 'number' | 'float' | 'string' | 'json' | 'boolean' | 'datetime';

  @UniversalConverter()
  public get Value() {
    return this._value;
  }

  public set Value(value: any) {
    this._value = value;
    this.Type = this.getType(value);
  }

  public get Key() { 
    return this._key;
  }

  public set Key(value: string) {
    this._key = value;
  }

  protected getType(val: any): 'number' | 'float' | 'string' | 'json' | 'boolean' | 'datetime' {
    if (val instanceof DateTime) {
      return 'datetime';
    }

    if (val === null || val === undefined) {
      return 'string';
    }

    if (typeof val === 'number') {
      return Number.isInteger(val) ? 'number' : 'float';
    }

    if (typeof val === 'object') {
      return 'json';
    }

    return (typeof val).toLocaleLowerCase() as any;
  }
}

/**
 *
 * Base class for all metadata related relations.
 * It allows to access metadata as relation object properties. use it for example like this:
 *
 * ```typescript
 * const user = await User.find(1);
 * user.Metadata['test:test'] = 'test';
 * await user.Metadata.sync();
 * ```
 */
export class MetadataRelation<R extends MetadataModel<R>, O extends ModelBase<O>> extends OneToManyRelationList<R, O> {
  [key: string]: any;

  /**
   * 
   * Delete metadata by key in DB
   * 
   * @param key key of the metadata to get
   * @returns 
   */
  public async delete(key: string) {
    const k = _check_arg(_non_empty())(key, 'key');
    this.assertOwnerKey('delete');

    const model = await this.Relation.TargetModel.where({
      Key: k,
      [this.Relation.ForeignKey]: this.OwnerJoinValue,
    }).first();

    if (_.isNil(model)) {
      return;
    }

    await model.destroy();
    this.remove((x) => x.Key === k);
  }


  /**
   * A row is identified by (owner, Key), a composite unique index the generic upsert cannot target:
   * it conflicts on the primary key only. A new entry whose key already exists in the DB ( the
   * relation was not populated first ) becomes that stored row with the columns the caller set, so the
   * write is an UPDATE: @spinajs/tenancy-orm refuses an upsert inside a tenant.
   */
  protected override async _update() {
    const fresh = this.filter((x) => _.isNil(x.PrimaryKeyValue));

    if (fresh.length !== 0) {
      const stored = await this.ownStatement(createQuery(this.Relation.TargetModel, SelectQueryBuilder<unknown>).query)
        .onPrimary()
        .where(this.Relation.ForeignKey, this.OwnerJoinValue)
        .whereIn(
          'Key',
          fresh.map((x) => x.Key),
        );

      for (const row of stored as unknown as R[]) {
        const match = fresh.find((x) => x.Key === row.Key);
        if (match) {
          const { Type } = match;
          const columns = [...row.Snapshot!.Columns.keys()];
          const notSet = [...match.defaultedColumns(), ...match.PrimaryKeyName, match.ModelDescriptor!.Timestamps.CreatedAt];
          const own = _.omitBy(_.pick(match, _.difference(columns, notSet)), (value) => value === undefined);

          Object.assign(match, _.pick(row, columns));
          match.takeSnapshot();
          // Hydration re-types a row ( a `json` one without a value reads as `string` ), so what the table holds is unknown.
          match.snapshotColumn('Type', undefined);
          Object.assign(match, own, { Type });
        }
      }
    }

    await super._update();
  }

  constructor(owner: O, relation: IRelationDescriptor, objects?: R[]) {
    super(owner, relation, objects);



    return new Proxy(this, {
      set: (target: this, p: string | symbol, value: any) => {
        const prop = p as string;
        if (prop in target || !isNaN(Number(prop))) {
          target[prop] = value;
          return true;
        }

        const g = GlobToRegExp(prop);
        const test = (m: MetadataModel<unknown>) => g.test(m.Key);
        if (_.isNil(value)) {
          target.remove(test);
        } else {
          const found = target.filter(test);
          if (found.length === 0) {
            const userMeta = new this.Relation.TargetModel() as R;
            userMeta.Key = prop;
            userMeta.Value = value;
            this.Owner.attach(userMeta);
          } else {
            found.forEach((x) => {
              if (x.Value === value) return;
              x.Value = value;
            });
          }
        }
        return true;
      },

      get: (target: this, p: string | symbol) => {
        const prop = p as string;
        if (prop in target) {
          return target[prop];
        }

        const g = GlobToRegExp(prop);
        const test = (m: MetadataModel<unknown>) => g.test(m.Key);
        const found = target.filter(test);

        if (found.length === 0) {
          return null;
        }

        if (found.length === 1) {
          return found[0].Value;
        }

        return found.map(x => x.Value);
      },
    });
  }
}

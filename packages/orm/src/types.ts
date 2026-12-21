import type { IWhereBuilder, QueryScope } from './interfaces.js';
import type { Relation, SingleRelation } from './relation-objects.js';
 

export type WhereFunction<T> = (this: IWhereBuilder<T>) => void;

/** The query scopes `S` on a builder: their methods, and `QueryScopes`, through which its where groups get the same. */
// Self-referencing on purpose: a group type that intersects `S` with a second marker costs a fifth more instantiations.
// A model without scopes adds nothing, so a plain `ISelectQueryBuilder` is still accepted where its builder is asked for.
export type Scoped<S> = QueryScope extends S ? S : S & { readonly QueryScopes: Scoped<S> };

/** A where group callback; the group has the scopes `S` of the builder it is opened on. */
export type ScopedWhereFunction<T, S> = (this: IWhereBuilder<T> & S) => void;

export type Unbox<T> = T extends Array<infer U> ? U : T;

export type UnboxRelation<T> = T extends Relation<infer U, any, any> ? U[] : T extends SingleRelation<infer Z> ? Z : never;
export type UnboxRelationWithModelDataSearchable<T> = T extends Relation<infer U, any, any> ? Partial<ModelDataWithRelationDataSearchable<U>>[] : T extends SingleRelation<infer Z> ? Partial<ModelDataWithRelationDataSearchable<Z>> | number : T;
export type UnboxRelationWithModelData<T> = T extends Relation<infer U, any, any> ? Omit<ModelDataWithRelationData<U>, ExcludedModelProperties>[] : T extends SingleRelation<infer Z> ? Omit<ModelDataWithRelationData<Z>, ExcludedModelProperties> : T;

export type PickRelations<T> = {
  [P in keyof T as T[P] extends Relation<any, any, any> | SingleRelation<any> ? P : never]: UnboxRelation<T[P]>;
};

export type PickRelationsWithModelDataSearchable<T> = {
  [P in keyof T as T[P] extends Relation<any, any, any> | SingleRelation<any> ? P : never]: UnboxRelationWithModelDataSearchable<T[P]>;
};
export type PickRelationsWithModelData<T> = {
  [P in keyof T as T[P] extends Relation<any, any, any> | SingleRelation<any> ? P : never]: UnboxRelationWithModelData<T[P]>;
};

export type PartialModel<T> = { [P in keyof T]?: T[P] extends SingleRelation<infer W> ? W : T[P] | undefined };
export type NonFunctionAndRelationPropertyNames<T> = { [K in keyof T]: T[K] extends Function | Relation<any, any, any> | SingleRelation<any> ? never : K }[keyof T];
export type NonFunctionPropertyNames<T> = { [K in keyof T]: T[K] extends Function ? never : K }[keyof T];

export type ExcludedModelProperties = 'PrimaryKeyValue' | 'PrimaryKeyName' | 'ModelDescriptor' | 'Container' | 'JunctionModelProps';
export type ModelData<T> = Omit<Pick<T, NonFunctionAndRelationPropertyNames<T>>, ExcludedModelProperties>;
export type ModelDataWithRelationData<T> = Omit<Pick<T, NonFunctionAndRelationPropertyNames<T>>, ExcludedModelProperties> & PickRelationsWithModelData<T>;
export type ModelDataWithRelationDataSearchable<T> = Omit<Pick<T, NonFunctionAndRelationPropertyNames<T>>, ExcludedModelProperties> & PickRelationsWithModelDataSearchable<T>;

export type PartialArray<T> = {
  [P in keyof T]: T[P] | T[P][];
};
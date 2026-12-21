import type { IWhereBuilder } from '../../../src/interfaces.js';
import { Connection, Model } from '../../../src/decorators.js';
import { ModelWithScope, ModelWithScopeQueryScope } from './ModelWithScope.js';

export class ModelWithInheritedScopeQueryScope extends ModelWithScopeQueryScope {
  public whereBarStartsWith<B extends IWhereBuilder<ModelWithInheritedScope> & ModelWithInheritedScopeQueryScope>(this: B, prefix: string): B {
    return this.whereStartsWith('Bar', prefix);
  }
}

@Connection('sqlite')
@Model('TestTable1')
export class ModelWithInheritedScope extends ModelWithScope {
  public static readonly _queryScopes: ModelWithInheritedScopeQueryScope = new ModelWithInheritedScopeQueryScope();
}

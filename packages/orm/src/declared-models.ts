import { Autoinject, Container } from '@spinajs/di';
import type { IContainer, Token } from '@spinajs/di';
import { extractModelDescriptor } from './descriptor.js';
import type { IModelDescriptor } from './interfaces.js';
import type { ModelBase } from './model.js';
import { Orm } from './orm.js';
import { MODELS } from './tokens.js';

/** What the decorator of a package writes on a model descriptor. */
export interface ModelDeclaration {
  /** The class that declared it. The descriptor of a subclass holds a copy of its base's fields, this one too. */
  readonly model: object;
}

const onlyClasses = (types: readonly unknown[]): object[] => types.filter((type): type is object => typeof type === 'function');

/**
 * The models that opted in to a feature of another package. The package's decorator writes a `Declaration` on the
 * model descriptor and registers the class under `Recorded`; `Index` is what the package looks up per statement.
 */
export abstract class DeclaredModels<Declaration extends ModelDeclaration, Index> {
  @Autoinject(Container)
  protected Container: IContainer;

  // Orm.Models is fixed once the Orm resolved, the declared classes are not: an index holds for its Orm and the newest
  // declared class.
  protected indexed: { readonly orm: Orm; readonly newest: unknown; readonly index: Index } | undefined;

  /** The token of the declared classes, as `MODELS` is the one of `@Model()`. */
  protected abstract readonly Recorded: Token<ModelBase>;

  protected abstract declarationOn(descriptor: IModelDescriptor): Declaration | undefined;

  protected abstract createIndex(models: readonly object[]): Index;

  /** For a declared class with a table that the Orm does not list: its statements run as the listed model it extends. */
  protected abstract unlisted(model: object, listed: readonly object[]): Error;

  /** The declaration of `model` or of its nearest declaring ancestor. */
  protected declared(model: unknown): Declaration | undefined {
    for (let c: unknown = model; typeof c === 'function' && c !== Function.prototype; c = Object.getPrototypeOf(c)) {
      const descriptor = extractModelDescriptor(c);
      const declaration = descriptor === null ? undefined : this.declarationOn(descriptor);
      // A decorated subclass holds a copy of what its base declared, an old one when the base was declared later.
      if (declaration?.model === c) return declaration;
    }
    return undefined;
  }

  /** The Orm's models; before the Orm resolved, every class `@Model()` registered. */
  protected classes(): object[] {
    const orm = this.Container.get(Orm);
    return orm ? onlyClasses(orm.Models.map((m): unknown => m.type)) : this.registered(MODELS);
  }

  /** Undefined until the Orm resolved. */
  protected index(): Index | undefined {
    // DI caches the Orm only once its resolve() finished, so Orm.Models is complete here.
    const orm = this.Container.get(Orm);
    if (!orm) return undefined;
    const newest: unknown = this.Container.getRegisteredTypes<unknown>(this.Recorded.key)?.at(-1);
    if (this.indexed?.orm !== orm || this.indexed.newest !== newest) {
      const listed = this.classes();
      const missing = this.registered(this.Recorded).find((model) => !listed.includes(model) && extractModelDescriptor(model)?.TableName);
      if (missing !== undefined) throw this.unlisted(missing, listed);
      this.indexed = { orm, newest, index: this.createIndex(listed) };
    }
    return this.indexed.index;
  }

  private registered(token: Token<ModelBase>): object[] {
    return onlyClasses(this.Container.getRegisteredTypes<unknown>(token.key) ?? []);
  }
}

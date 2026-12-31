import { DI } from '@spinajs/di';
import type { Class, Constructor } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { Orm, extractDecoratorDescriptor } from '@spinajs/orm';
import type { IModelDescriptor, ModelBase } from '@spinajs/orm';
import { DECLARED_CACHEABLE_MODELS, nameOf } from './cacheable-models.js';
import type { CacheableDeclaration, CacheableOptions } from './cacheable-models.js';
import { cacheOption, checkedOptions, durationOption, listOption } from './options.js';

type Declared = Omit<CacheableDeclaration, 'model'>;
type EntryPoint = '@Cacheable()' | 'registerCacheable()';

function check(model: object, options: unknown, entryPoint: EntryPoint): Declared {
  const where = `${nameOf(model)}: ${entryPoint}`;
  const given = checkedOptions(where, options === undefined ? {} : options, ['ttl', 'partitionBy', 'cache']);
  return {
    ttl: given.ttl === undefined ? undefined : durationOption(where, 'ttl', given.ttl, 'above 0'),
    partitionBy: Object.freeze(listOption(where, 'partitionBy', 'column names', given.partitionBy) ?? []),
    cache: cacheOption(where, given.cache),
  };
}

const sameOptions = (a: Declared, b: Declared): boolean => a.ttl === b.ttl && a.cache === b.cache && a.partitionBy.join('\u0000') === b.partitionBy.join('\u0000');

function record(target: Class<ModelBase>): void {
  if (!(DI.getRegisteredTypes<unknown>(DECLARED_CACHEABLE_MODELS.key) ?? []).includes(target)) DI.register(target).asToken(DECLARED_CACHEABLE_MODELS);
}

function declareCacheable(entryPoint: EntryPoint, options: unknown): ClassDecorator {
  return extractDecoratorDescriptor((descriptor: IModelDescriptor, target: Class<ModelBase>) => {
    const next = check(target, options, entryPoint);
    // Until the class declares its own, its descriptor holds the declaration of a base class.
    const own = descriptor.Cacheable?.model === target ? descriptor.Cacheable : undefined;
    if (own !== undefined) {
      if (!sameOptions(own, next)) throw new InvalidArgument(`${nameOf(target)} is already declared cacheable with other options`);
      // A disposed test application drops the record but not the declaration on the descriptor.
      if (DI.get(Orm) === undefined) record(target);
      return;
    }
    // CacheableModels indexes the Orm's models, and checks the declared classes, once per Orm.
    if (DI.get(Orm) !== undefined) {
      throw new InvalidOperation(`${entryPoint}: ${nameOf(target)} cannot become cacheable after the application booted; declare cacheable models before the application boots`);
    }
    descriptor.Cacheable = Object.freeze({ model: target, ...next });
    record(target);
  }) as ClassDecorator;
}

/** Declares the model cacheable: its writes are tracked, and with a ttl its lookups by primary key are cached. */
export function Cacheable(options?: CacheableOptions): ClassDecorator {
  return declareCacheable('@Cacheable()', options);
}

/** `@Cacheable` for a model of another package. Call it before the application boots, like a decorator. */
export function registerCacheable(model: Constructor<ModelBase>, options?: CacheableOptions): void {
  if (typeof model !== 'function') throw new InvalidArgument('registerCacheable(): the model must be a class');
  declareCacheable('registerCacheable()', options)(model);
}

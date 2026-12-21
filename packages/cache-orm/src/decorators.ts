import { parseDuration } from '@spinajs/cache';
import { DI } from '@spinajs/di';
import type { Class, Constructor } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { Orm, extractDecoratorDescriptor } from '@spinajs/orm';
import type { IModelDescriptor, ModelBase } from '@spinajs/orm';
import { unique } from '@spinajs/util';
import { DECLARED_CACHEABLE_MODELS, nameOf } from './cacheable-models.js';
import type { CacheableDeclaration, CacheableOptions } from './cacheable-models.js';

type Declared = Omit<CacheableDeclaration, 'model'>;
type EntryPoint = '@Cacheable()' | 'registerCacheable()';

const OPTION_NAMES = new Set(['ttl', 'partitionBy', 'cache']);

function ttlOf(value: unknown, where: string): number | string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw new InvalidArgument(`${where}: ttl must be milliseconds or a duration such as '5m', got ${JSON.stringify(value)}`, 'ttl');
  }
  if (!(parseDuration(value, `${where}: ttl`) > 0)) {
    throw new InvalidArgument(`${where}: ttl must be above 0, got ${JSON.stringify(value)}`, 'ttl');
  }
  return value;
}

function partitionsOf(value: unknown, where: string): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((column): column is string => typeof column === 'string' && column !== '')) {
    throw new InvalidArgument(`${where}: partitionBy must be a list of column names, got ${JSON.stringify(value)}`, 'partitionBy');
  }
  return Object.freeze(unique(value));
}

function cacheOf(value: unknown, where: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value === '') {
    throw new InvalidArgument(`${where}: cache must be a cache name, got ${JSON.stringify(value)}`, 'cache');
  }
  return value;
}

function check(model: object, options: unknown, entryPoint: EntryPoint): Declared {
  const where = `${nameOf(model)}: ${entryPoint}`;
  if (options === undefined) return { ttl: undefined, partitionBy: [], cache: undefined };
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new InvalidArgument(`${where}: options must be an object`);
  }
  for (const key of Object.keys(options)) {
    if (!OPTION_NAMES.has(key)) throw new InvalidArgument(`${where}: unknown option '${key}'`);
  }
  return { ttl: ttlOf(Reflect.get(options, 'ttl'), where), partitionBy: partitionsOf(Reflect.get(options, 'partitionBy'), where), cache: cacheOf(Reflect.get(options, 'cache'), where) };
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

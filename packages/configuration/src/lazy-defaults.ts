import _ from 'lodash';
import { ConfigVar } from '@spinajs/configuration-common';
import { subSchemaOf, type Unwrap } from './dropped-keys.js';

/** A lazy value that reads as the schema default of its key until it has a value of its own. */
class DefaultedVar extends ConfigVar {
  constructor(
    public readonly source: ConfigVar,
    private readonly fallback: unknown,
  ) {
    super(() => source.get() as unknown);
  }

  // Not cached: the default must give way as soon as the source has a value.
  public override get(): unknown {
    return (this.source.get() as unknown) ?? this.fallback;
  }
}

/** True for a lazy value without a value of its own, whether or not a default stands in for it. */
export const isUnresolved = (v: unknown): boolean => v instanceof ConfigVar && ((v instanceof DefaultedVar ? v.source : v).get() ?? null) === null;

/**
 * Gives each lazy value inside `value` the default `schema` declares for its key: Ajv fills a default only for
 * undefined, and coerces the null of a value that is not ready. Loads no lazy value.
 */
export function defaultLazyVars(schema: unknown, value: unknown, unwrap: Unwrap): void {
  if (!_.isPlainObject(schema) || typeof value !== 'object' || value === null) return;
  const node = unwrap(value) as Record<string, unknown>;
  if (!Array.isArray(node) && !_.isPlainObject(node)) return;
  for (const [key, held] of Object.entries(node)) {
    const sub = subSchemaOf(schema as Record<string, unknown>, key);
    if (!(held instanceof ConfigVar)) {
      defaultLazyVars(sub, held, unwrap);
    } else if (!(held instanceof DefaultedVar) && _.has(sub, 'default')) {
      node[key] = new DefaultedVar(held, _.cloneDeep(_.get(sub, 'default')));
    }
  }
}

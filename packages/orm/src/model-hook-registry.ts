import type { Constructor } from '@spinajs/di';

import type { ModelHook, ModelRowEvent } from './model-hooks.js';

export interface MethodHook {
  readonly event: ModelRowEvent;
  readonly name: string | symbol;
  readonly order: number;
}

// Beside the class, not in the model descriptor: the descriptor merger shares inherited members with the base.
const hookTypes = new WeakMap<object, readonly Constructor<ModelHook>[]>();
const methodHooks = new WeakMap<object, readonly MethodHook[]>();
let declared = false;

export function attachHookTypes(model: object, types: readonly Constructor<ModelHook>[]): void {
  hookTypes.set(model, [...(hookTypes.get(model) ?? []), ...types]);
  declared = true;
}

export function addMethodHook(model: object, hook: MethodHook): void {
  methodHooks.set(model, [...(methodHooks.get(model) ?? []), hook]);
  declared = true;
}

export const hasDeclaredHooks = (): boolean => declared;

/** `model` and its ancestors, the base first. */
function lineage(model: object): object[] {
  const chain: object[] = [];
  for (let c: unknown = model; typeof c === 'function' && c !== Function.prototype; c = Object.getPrototypeOf(c)) chain.unshift(c);
  return chain;
}

export const hookTypesOf = (model: object): Constructor<ModelHook>[] => lineage(model).flatMap((c) => hookTypes.get(c) ?? []);

/** A name decorated for one event on several levels of the chain is listed once, with the first declaration's order. */
export function methodHooksOf(model: object): MethodHook[] {
  const seen = new Set<string>();
  const out: MethodHook[] = [];
  for (const hook of lineage(model).flatMap((c) => methodHooks.get(c) ?? [])) {
    const key = `${hook.event}:${String(hook.name)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(hook);
  }
  return out;
}

import { ts } from '@spinajs/compiler-api';
import { isClassOrInterfaceType, type ExtractorContext } from '../context.js';
import { baseChain } from '../symbols.js';

const CONFIG_TYPES = new Set(['Configuration', 'FrameworkConfiguration']);

function matches(type: ts.Type, ctx: ExtractorContext): boolean {
  if (type.isUnion()) return type.types.some((t) => matches(t, ctx));
  const named = (t: ts.Type): boolean => CONFIG_TYPES.has(t.getSymbol()?.name ?? '');
  return named(type) || (isClassOrInterfaceType(type) && baseChain(ctx.checker, type).some(named));
}

/** True for Configuration, FrameworkConfiguration, their subclasses and nullable unions of them. */
export function isConfigurationReceiver(type: ts.Type, ctx: ExtractorContext): boolean {
  return matches(ctx.checker.getNonNullableType(type), ctx);
}

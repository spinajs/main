import type { ts } from '@spinajs/compiler-api';
import type { ExtractorContext } from '../context.js';
import { literalValue } from '../decorators.js';
import { declaredDecorator } from './decorator-origin.js';

const HTTP_PACKAGE = '@spinajs/http';

/** The reason given to `@Public(reason)` on the class or method, if the decorator is the one from `@spinajs/http`. */
export function publicOf(node: ts.HasDecorators, ctx: ExtractorContext): string | undefined {
  const decorator = declaredDecorator(node, HTTP_PACKAGE, ['Public'], ctx)?.decorator;
  if (!decorator) return undefined;
  const reason = literalValue(decorator.args[0], ctx);
  return typeof reason === 'string' ? reason : 'unknown';
}

/** Whether the class or method carries `@Deprecated()` of `@spinajs/http`. */
export function isDeprecated(node: ts.HasDecorators, ctx: ExtractorContext): boolean {
  return declaredDecorator(node, HTTP_PACKAGE, ['Deprecated'], ctx) !== undefined;
}

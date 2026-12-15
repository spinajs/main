import { decoratorsOf, type DecoratorInfo, type ts } from '@spinajs/compiler-api';

export { calleeName, decoratorsOf, identifierName, initializerOf, isArrayOfType, literalValue, propertyInitializer, propertyNameText, type DecoratorInfo, type LiteralContext } from '@spinajs/compiler-api';

/** By bare name. New code matches a decorator through `declaredDecorator` with the owner's package. */
export function findDecorator(node: ts.HasDecorators, ...names: string[]): DecoratorInfo | undefined {
  return decoratorsOf(node).find((d) => names.includes(d.name));
}

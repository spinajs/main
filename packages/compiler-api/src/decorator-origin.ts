import type { PluginContext } from './contract.js';
import { decoratorsOf, type DecoratorInfo } from './decorators.js';
import { declaringPackage, isDeclaredIn } from './packages.js';
import { resolveAlias } from './symbols.js';
import { ts } from './ts.js';

const programPackages = new WeakMap<ts.Program, Set<string>>();

/**
 * A file of the program belongs to `packageName`. Without one, no symbol can resolve to that package, under any alias or
 * re-export. It resolves packages as `isDeclaredIn` does, so the gate is never stricter than the checks it guards.
 */
export function programDeclares(program: ts.Program, packageName: string): boolean {
  let names = programPackages.get(program);
  if (!names) {
    names = new Set(program.getSourceFiles().map(declaringPackage));
    programPackages.set(program, names);
  }
  return names.has(packageName);
}

/** The declared name of what `expr` names, whatever name it is imported under, and the package that declares it. */
export function originOf(expr: ts.Expression | undefined, ctx: Pick<PluginContext, 'checker'>): { name: string; package?: string } | undefined {
  const name = expr && ts.isPropertyAccessExpression(expr) ? expr.name : expr;
  const symbol = resolveAlias(ctx.checker, name && ctx.checker.getSymbolAtLocation(name));
  const declaration = symbol?.declarations?.[0];
  if (!symbol || !declaration) return undefined;
  return { name: symbol.name, package: declaringPackage(declaration) };
}

/** The declared name of the function a decorator calls, whatever name it is imported under, and the package that declares it. */
export function decoratorOrigin(decorator: DecoratorInfo, ctx: Pick<PluginContext, 'checker'>): { name: string; package?: string } | undefined {
  const expr = decorator.node.expression;
  return originOf(ts.isCallExpression(expr) ? expr.expression : expr, ctx);
}

/** The first decorator of `node` that `packageName` declares under one of `names`, whatever name it is imported under. */
export function declaredDecorator<N extends string>(node: ts.HasDecorators, packageName: string, names: readonly N[], ctx: Pick<PluginContext, 'checker'>): { name: N; decorator: DecoratorInfo } | undefined {
  for (const decorator of decoratorsOf(node)) {
    const origin = decoratorOrigin(decorator, ctx);
    const name = origin?.package === packageName ? names.find((n) => n === origin.name) : undefined;
    if (name !== undefined) return { name, decorator };
  }
  return undefined;
}

/** `callee` names the function `name` that `packageName` declares, under an import alias too; a member access counts only under that name. */
export function isFunctionOf(callee: ts.Expression, name: string, packageName: string, checker: ts.TypeChecker): boolean {
  const member = ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.name) && callee.name.text === name ? callee.name : undefined;
  const id = ts.isIdentifier(callee) ? callee : member;
  if (!id) return false;
  const symbol = resolveAlias(checker, checker.getSymbolAtLocation(id));
  return symbol?.name === name && isDeclaredIn(symbol.valueDeclaration ?? symbol.declarations?.[0], packageName);
}

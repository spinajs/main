import { AST_NODE_TYPES, ESLintUtils } from '@typescript-eslint/utils';
import type { TSESLint, TSESTree } from '@typescript-eslint/utils';

export const createRule = ESLintUtils.RuleCreator<{ recommended: boolean; requiresTypeChecking: boolean }>((name) => `https://github.com/spinajs/main/blob/master/packages/eslint-plugin-authz/README.md#${name}`);

/** `Name` and `ns.Name` both yield `Name`. */
export function nameOf(node: TSESTree.Node | null | undefined): string | undefined {
  if (node?.type === AST_NODE_TYPES.Identifier) return node.name;
  if (node?.type === AST_NODE_TYPES.MemberExpression && !node.computed && node.property.type === AST_NODE_TYPES.Identifier) return node.property.name;
  return undefined;
}

/** `@Name`, `@Name(...)` and `@ns.Name(...)` all yield `Name`. */
export function decoratorName(decorator: TSESTree.Decorator): string | undefined {
  return nameOf(decorator.expression.type === AST_NODE_TYPES.CallExpression ? decorator.expression.callee : decorator.expression);
}

export const hasAny = (decorators: readonly TSESTree.Decorator[], names: ReadonlySet<string>): boolean => decorators.some((d) => names.has(decoratorName(d) ?? ''));

export function className(node: TSESTree.ClassDeclaration | TSESTree.ClassExpression): string {
  if (node.id) return node.id.name;
  const parent = node.parent;
  if (parent.type === AST_NODE_TYPES.VariableDeclarator && parent.id.type === AST_NODE_TYPES.Identifier) return parent.id.name;
  return '<anonymous>';
}

export function memberKeyName(node: TSESTree.MethodDefinition, sourceCode: Readonly<TSESLint.SourceCode>): string {
  const key = node.key;
  if (!node.computed && key.type === AST_NODE_TYPES.Identifier) return key.name;
  return key.type === AST_NODE_TYPES.Literal ? String(key.value) : sourceCode.getText(key);
}

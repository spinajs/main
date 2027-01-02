import { AST_NODE_TYPES } from '@typescript-eslint/utils';
import type { TSESTree } from '@typescript-eslint/utils';

import { className, createRule, decoratorName, hasAny, nameOf } from './decorators.js';

export type RequireHandlerAccessMessageIds = 'undeclaredJob' | 'undeclaredSystemJob';

const SYSTEM_TASK: ReadonlySet<string> = new Set(['SystemTask']);

const propertyNamed = (options: TSESTree.ObjectExpression, name: string): TSESTree.Property | undefined =>
  options.properties.find((p): p is TSESTree.Property => p.type === AST_NODE_TYPES.Property && !p.computed && ((p.key.type === AST_NODE_TYPES.Identifier && p.key.name === name) || (p.key.type === AST_NODE_TYPES.Literal && p.key.value === name)));

/** The literal options object of `@Job({...})`; `undefined` for `@Job()` or a non-literal argument. */
function jobOptions(node: TSESTree.ClassDeclaration | TSESTree.ClassExpression): TSESTree.ObjectExpression | undefined {
  const job = node.decorators.find((d) => decoratorName(d) === 'Job');
  const arg = job?.expression.type === AST_NODE_TYPES.CallExpression ? job.expression.arguments[0] : undefined;
  return arg?.type === AST_NODE_TYPES.ObjectExpression ? arg : undefined;
}

function isLiteral(options: TSESTree.ObjectExpression | undefined, name: string, value: string): boolean {
  const node = options && propertyNamed(options, name)?.value;
  return node?.type === AST_NODE_TYPES.Literal && node.value === value;
}

export const requireHandlerAccess = createRule<[], RequireHandlerAccessMessageIds>({
  name: 'require-handler-access',
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Require @Job({ access }) or @SystemTask(reason) on every queue job (compiler rule AUTHZ004)',
      recommended: true,
      requiresTypeChecking: false,
    },
    messages: {
      undeclaredJob: '{{job}} is a queue job with no @Job({ access }) and no @SystemTask(reason).',
      undeclaredSystemJob: "{{job}} runs as SYSTEM with no access: runAs: 'system' needs @SystemTask(reason).",
    },
    schema: [],
  },
  defaultOptions: [],
  create(context) {
    const check = (node: TSESTree.ClassDeclaration | TSESTree.ClassExpression): void => {
      const isJob = node.decorators.some((d) => decoratorName(d) === 'Job') || nameOf(node.superClass) === 'QueueJob';
      if (!isJob || node.abstract || hasAny(node.decorators, SYSTEM_TASK)) return;
      const options = jobOptions(node);
      const system = isLiteral(options, 'runAs', 'system');
      const open = isLiteral(options, 'access', 'none');
      // `access: 'none'` is a declaration only with its reason, and never enough for a system job.
      const declared = options && propertyNamed(options, open ? 'reason' : 'access');
      if (declared && !(open && system)) return;
      context.report({ node: node.id ?? node, messageId: system ? 'undeclaredSystemJob' : 'undeclaredJob', data: { job: className(node) } });
    };
    return { ClassDeclaration: check, ClassExpression: check };
  },
});

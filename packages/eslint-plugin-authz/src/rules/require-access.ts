import { AST_NODE_TYPES, ESLintUtils } from '@typescript-eslint/utils';

import { className, hasAny, memberKeyName } from './decorators.js';

/** Route verb decorators of `@spinajs/http`. */
export const ROUTE_DECORATORS: ReadonlySet<string> = new Set(['Get', 'Post', 'Put', 'Patch', 'Del', 'Head']);

/** Decorators that guard a route: `Access`, `Policy` and `AllowAnonymous` of `@spinajs/authz-http`, `Public` of `@spinajs/http`. */
export const GUARD_DECORATORS: ReadonlySet<string> = new Set(['Access', 'Policy', 'AllowAnonymous', 'Public']);

export interface RequireAccessOptions {
  /** Extra decorator names that mark a method as an http route, next to `Get`, `Post`, `Put`, `Patch`, `Del` and `Head`. */
  readonly routeDecorators?: readonly string[];
  /** Extra decorator names that guard a route, next to `Access`, `Policy`, `AllowAnonymous` and `Public`. */
  readonly guardDecorators?: readonly string[];
}

export type RequireAccessMessageIds = 'unguardedRoute';

const createRule = ESLintUtils.RuleCreator<{ recommended: boolean; requiresTypeChecking: boolean }>((name) => `https://github.com/spinajs/main/blob/master/packages/eslint-plugin-authz/README.md#${name}`);

export const requireAccess = createRule<[RequireAccessOptions], RequireAccessMessageIds>({
  name: 'require-access',
  meta: {
    type: 'problem',
    docs: {
      description: 'Require @Access, @Policy, @AllowAnonymous or @Public on every http route method or on its controller class',
      recommended: true,
      requiresTypeChecking: false,
    },
    messages: {
      unguardedRoute: '{{controller}}.{{method}} is a route with no @Access, @Policy, @AllowAnonymous or @Public on it or on its class.',
    },
    schema: [
      {
        type: 'object',
        properties: {
          routeDecorators: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true },
          guardDecorators: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true },
        },
        additionalProperties: false,
      },
    ],
  },
  defaultOptions: [{ routeDecorators: [], guardDecorators: [] }],
  create(context, [options]) {
    const routes = new Set([...ROUTE_DECORATORS, ...(options.routeDecorators ?? [])]);
    const guards = new Set([...GUARD_DECORATORS, ...(options.guardDecorators ?? [])]);

    return {
      MethodDefinition(node): void {
        if (!hasAny(node.decorators, routes) || hasAny(node.decorators, guards)) return;
        const owner = node.parent.parent;
        if (owner.type !== AST_NODE_TYPES.ClassDeclaration && owner.type !== AST_NODE_TYPES.ClassExpression) return;
        if (hasAny(owner.decorators, guards)) return;

        context.report({ node: node.key, messageId: 'unguardedRoute', data: { controller: className(owner), method: memberKeyName(node, context.sourceCode) } });
      },
    };
  },
});

const CHECK = /^(check|assert|validate|ensure)([A-Z]\w*)?(Params|Config|Configuration|Settings)$/;

/** The JSON schema owns type, bounds and default of a configuration value; a second check in code drifts from it. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { check: '"{{name}}" checks configuration by hand. Put the rule into the JSON schema and read the value with @Config.' },
  },
  create: (context) => {
    const check = (node, id) => {
      if (CHECK.test(id?.name ?? '')) context.report({ node: id, messageId: 'check', data: { name: id.name } });
    };
    return {
      FunctionDeclaration: (node) => check(node, node.id),
      'VariableDeclarator[init.type=/^(ArrowFunctionExpression|FunctionExpression)$/]': (node) => check(node, node.id),
    };
  },
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/authn/src/service/boot/check-config.ts': 1,
  'packages/authn/src/service/boot/env.ts': 1,
  'packages/tenancy/src/services.ts': 1,
};

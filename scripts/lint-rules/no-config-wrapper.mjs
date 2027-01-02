const LOOSE = ':matches(FunctionDeclaration, VariableDeclarator > ArrowFunctionExpression, VariableDeclarator > FunctionExpression)';
const isLiteral = (node) => node?.type === 'Literal' || (node?.type === 'ArrayExpression' && node.elements.every(isLiteral));
const isConfiguration = (param) => param.typeAnnotation?.typeAnnotation.typeName?.name === 'Configuration';

/** A function that only returns a configuration value hides the key from the service that uses it. Reads through DI are for no-di-in-function. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { wrapper: 'This function only reads configuration. Put @Config({{path}}) into the service that uses the value; where no class is possible, such as in a decorator, call cfg({{path}}) there.' },
  },
  create: (context) => ({
    [LOOSE](node) {
      const { body } = node.body;
      const result = node.body.type === 'BlockStatement' ? body.length === 1 && body[0].type === 'ReturnStatement' && body[0].argument : node.body;
      if (result?.type !== 'CallExpression' || !isLiteral(result.arguments[0])) return;
      const { callee } = result;
      const reads = callee.name === 'cfg' || (callee.property?.name === 'get' && node.params.some((param) => isConfiguration(param) && param.name === callee.object.name));
      if (reads) context.report({ node: result, messageId: 'wrapper', data: { path: context.sourceCode.getText(result.arguments[0]) } });
    },
  }),
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/authn-http/src/v3/responses.ts': 1,
  'packages/authz-orm/src/ancestors/cleanup.ts': 1,
  'packages/authz-orm/src/changelog/retention.ts': 1,
  'packages/authz-orm/src/changelog/schema.ts': 1,
  'packages/authz-orm/src/host.ts': 1,
  'packages/authz-orm/src/lists/access-field.ts': 1,
  'packages/tenancy-orm/src/authz/host.ts': 1,
};

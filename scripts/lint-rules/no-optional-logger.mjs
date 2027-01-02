const isLoggerProperty = (member) => member.decorators?.some(({ expression }) => expression.callee?.name === 'Logger');

/** `@Logger` always gives a logger, a silent one when the app loads none, so a `?` tells the reader of a case that does not exist. */
export const rule = {
  meta: {
    type: 'problem',
    fixable: 'code',
    schema: [],
    messages: { optional: 'A @Logger property is never empty: declare it as `protected Log!: Log` and call `this.Log.warn(...)` without `?.`.' },
  },
  create(context) {
    const replaceAfter = (node, text) => (fixer) => fixer.replaceText(context.sourceCode.getTokenAfter(node), text);
    return {
      'PropertyDefinition[optional=true]'(node) {
        if (isLoggerProperty(node)) context.report({ node, messageId: 'optional', fix: replaceAfter(node.key, '!') });
      },
      "MemberExpression[optional=true][computed=false][object.object.type='ThisExpression']"(node) {
        const owner = context.sourceCode.getAncestors(node).findLast(({ type }) => type === 'ClassBody');
        const property = owner?.body.find((member) => member.key?.name === node.object.property.name);
        if (property && isLoggerProperty(property)) context.report({ node, messageId: 'optional', fix: replaceAfter(node.object, '.') });
      },
    };
  },
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/authn-http/src/middleware/csrf.ts': 1,
  'packages/authn-oidc/src/controllers/OidcController.ts': 5,
  'packages/authn-oidc/src/providers.ts': 2,
  'packages/http/src/middlewares/Cors.ts': 1,
  'packages/http/src/middlewares/Csrf.ts': 1,
  'packages/log/src/targets/wrappers/FallbackGroupTarget.ts': 1,
  'packages/queue-templates-pdf/src/RenderPdfJob.ts': 1,
  'packages/telemetry/src/middleware.ts': 4,
};

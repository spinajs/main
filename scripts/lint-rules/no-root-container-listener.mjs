const CALL = 'CallExpression[callee.property.name=/^(on|once|addListener|prependListener|prependOnceListener|emit)$/]';

/** Events stay in the container that emits them, so a listener on the root misses an application in a child container. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { root: 'DI listens and emits on the root container only, so an application in a child container is missed. Use the injected one: @Autoinject(Container). At module level, move the listener into a Bootstrapper.' },
  },
  create: (context) => ({
    [`:matches(${CALL}[callee.object.name='DI'], ${CALL}[callee.object.object.name='DI'][callee.object.property.name='RootContainer'])`](node) {
      const [event] = node.arguments;
      // Decorators run at import time and always work on the root: @Injectable registers there, @Tenant declares there.
      if (event?.name === 'TENANT_MODEL_DECLARED' || /^.di\.registered\./.test(event && context.sourceCode.getText(event))) return;
      context.report({ node, messageId: 'root' });
    },
  }),
};

// One logger per process: it writes to the Log of the root, so it waits for the Configuration of the root.
export const ignores = ['packages/internal-logger/src/**'];

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/authz-http/src/principals/middleware.ts': 2,
  'packages/authz-replay/src/resources/streams.ts': 1,
  'packages/cache-orm/src/recent.ts': 1,
  'packages/configuration-db-source/src/bootstrap.ts': 2,
  'packages/http-socket/src/server.ts': 1,
  'packages/http/src/response-methods/sse.ts': 1,
  'packages/orm-history/src/coverage.ts': 1,
  'packages/orm-http/src/index.ts': 1,
  'packages/privacy/src/audit-orm/reads.ts': 1,
  'packages/queue/src/bootstrap.ts': 1,
  'packages/tenancy-orm/src/lifecycle/delete.ts': 1,
  'packages/tenancy-orm/src/lifecycle/follow.ts': 1,
  'packages/tenancy-orm/src/lifecycle/known-bridges.ts': 1,
  'packages/tenancy-orm/src/placed-columns.ts': 1,
};

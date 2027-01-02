const LEVEL = '/^(trace|debug|info|success|warn|error|fatal|security)$/';

/** A logger handed on through a function or a small object hides who logs, and under which name. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { wrapper: "The class that logs has its own property: @Logger('area.part') protected Log!: Log. Do not return a logger, forward to one or pass a part of one; a function that needs it is a method of that class." },
  },
  create: (context) => {
    const report = (node) => context.report({ node, messageId: 'wrapper' });
    return {
      // A class that is itself a logger returns one from child().
      "[returnType.typeAnnotation.typeName.name='Log']:not(ClassDeclaration[superClass.name='Log'] *)": (node) => report(node.returnType),
      "TSTypeReference[typeName.name='Pick'][typeArguments.params.0.typeName.name='Log']": report,
      [`CallExpression[callee.property.name=${LEVEL}][arguments.0.type='SpreadElement']`](node) {
        if (/\blog(ger)?\b/i.test(context.sourceCode.getText(node.callee.object))) report(node);
      },
    };
  },
};

// The command line runs without @spinajs/log and falls back to the internal logger.
export const ignores = ['packages/{internal-logger,log,log-common}/src/**', 'packages/cli/src/{cliLog,index}.ts'];

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/audit-orm/src/retention.ts': 1,
  'packages/audit-orm/src/seal/seal.ts': 1,
  'packages/audit-orm/src/ship/ship.ts': 1,
  'packages/audit-scheduler/src/action-hook.ts': 1,
  'packages/audit/src/audit.ts': 1,
  'packages/audit/src/log-store.ts': 1,
  'packages/audit/src/queue/hook.ts': 1,
  'packages/authn-http/src/v3/logout-extension.ts': 1,
  'packages/authn-local/src/audit.ts': 1,
  'packages/authn-local/src/strategy.ts': 1,
  'packages/authn-oidc/src/controllers/OidcController.ts': 3,
  'packages/authn-oidc/src/login.ts': 1,
  'packages/authn-oidc/src/logout-extension.ts': 2,
  'packages/authn-oidc/src/options/options.ts': 1,
  'packages/authn-oidc/src/providers.ts': 1,
  'packages/authn/src/audit/authn-audit.ts': 3,
  'packages/authz/src/host/log.ts': 3,
  'packages/http/src/error.ts': 1,
  'packages/privacy/src/erase.ts': 1,
  'packages/privacy/src/listener.ts': 1,
  'packages/privacy/src/service.ts': 1,
  'packages/scheduler/src/lifecycle.ts': 1,
  'packages/users/src/mail/dispatcher.ts': 1,
};

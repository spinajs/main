const BUILT_IN = /^(Aggregate|Eval|Range|Reference|Syntax|Type|URI)?Error$/;

/** The text of an error goes to the client or one log line; the error itself, with its stack and code, is what finds the fault. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { lost: 'Only the text of "{{name}}" is kept. Pass the error itself too: `inner` of an @spinajs/exceptions class, `cause` of any other.' },
  },
  create: (context) => ({
    'CatchClause ThrowStatement > NewExpression'(node) {
      const scope = context.sourceCode.getAncestors(node).findLast(({ type }) => type === 'CatchClause' || /Function/.test(type));
      // preserve-caught-error checks the built-in classes
      if (scope.type !== 'CatchClause' || scope.param?.type !== 'Identifier' || BUILT_IN.test(node.callee.name)) return;
      const { name } = scope.param;
      // `if (e instanceof Refused) throw new Forbidden(e.message)`: one known error becomes another, nothing is lost
      const tested = [...context.sourceCode.getText(scope.body).matchAll(new RegExp(String.raw`\b${name} instanceof (\w+)`, 'g'))];
      if (tested.some(([, type]) => !BUILT_IN.test(type))) return;
      const given = node.arguments.map((argument) => context.sourceCode.getText(argument)).join(', ');
      const rest = given.replace(new RegExp(String.raw`\b(errorMessage|describeError|messageOf|String)\(${name}\)|\(${name} as \w+\)\??\.message\b|(?<![\w.])${name}\??\.message\b`, 'g'), '');
      if (rest !== given && !new RegExp(String.raw`\b${name}\b`).test(rest)) context.report({ node, messageId: 'lost', data: { name } });
    },
  }),
};

// It prints the usage text of a command line, nothing logs the error.
export const ignores = ['packages/create-spinajs/src/**'];

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/authn-local/src/policy.ts': 1,
  'packages/authz-convert/src/cli.ts': 1,
  'packages/authz-convert/src/facts.ts': 1,
  'packages/authz-convert/src/load.ts': 1,
  'packages/authz/src/admin/admin.ts': 3,
  'packages/compliance/src/sections/access-matrix.ts': 1,
  'packages/configuration/src/configuration.ts': 1,
  'packages/fs-ftp/src/index.ts': 1,
  'packages/fs/src/temp-cleanup-strategy.ts': 1,
  'packages/http/src/middlewares/Csrf.ts': 1,
  'packages/log/src/archive/strategies/CronLogArchiveStrategy.ts': 1,
  'packages/manifest/src/runtime.ts': 1,
  'packages/privacy/src/retention.ts': 1,
  'packages/scheduler/src/cli-support/params.ts': 1,
  'packages/scheduler/src/time/spec.ts': 1,
};

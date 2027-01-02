/** The methods called in `await a.b().c()`. */
function methodsOf({ argument: node }) {
  const names = new Set();
  for (; node.type === 'CallExpression' && node.callee.type === 'MemberExpression'; node = node.callee.object) names.add(node.callee.property.name);
  return names;
}

/** `select<Row[]>()` types the rows where the columns are named; a cast behind the query is a second place that has to follow. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { cast: 'Give the type of the rows to the query, `driver.select<Row[]>()`, and take the cast away.' },
  },
  create: (context) => ({
    // `as unknown as T` belongs to no-double-cast.
    ':not(TSAsExpression) > TSAsExpression[expression.type="AwaitExpression"]': (node) => {
      const methods = methodsOf(node.expression);
      if (methods.has('select') && methods.has('from')) context.report({ node, messageId: 'cast' });
    },
  }),
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/authn-token/src/service/owner-resolver.ts': 2,
  'packages/authz-orm/src/ancestors/full.ts': 3,
  'packages/authz-orm/src/ancestors/store.ts': 4,
  'packages/authz-rbac/src/admin/db/backend.ts': 1,
  'packages/durable/src/row-lease.ts': 1,
  'packages/email-verification-orm/src/store.ts': 6,
  'packages/scheduler/src/run/journal.ts': 1,
  'packages/users/src/identity/password-store.ts': 1,
  'packages/workflow/src/registry.ts': 1,
};

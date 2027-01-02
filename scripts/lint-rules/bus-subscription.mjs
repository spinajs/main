const isEmpty = ({ type, body } = {}) => /Function/.test(type) && (body.type === 'BlockStatement' ? body.body.length === 0 : body.name === 'undefined');

/** Without the end of its subscription a disposed service keeps handling messages; without `onGap` it keeps values that changed meanwhile. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      dropped: 'Nothing ends this subscription. Keep the function that subscribe() returns and call it in dispose().',
      gap: 'Messages were missed when onGap runs: drop everything that a message could have changed.',
    },
  },
  create(context) {
    let hasBus = false;
    return {
      "ImportDeclaration[source.value='@spinajs/message-bus']": () => (hasBus = true),
      "CallExpression[callee.property.name='subscribe'][arguments.length=2]"(node) {
        if (!hasBus) return;
        if (isEmpty(node.arguments[1])) context.report({ node: node.arguments[1], messageId: 'gap' });

        const { sourceCode } = context;
        const parents = sourceCode.getAncestors(node).reverse();
        const user = parents.find(({ type }) => !/^(ConditionalExpression|LogicalExpression|ChainExpression)$/.test(type));
        const field = user.type === 'AssignmentExpression' && user.left.object?.type === 'ThisExpression' ? sourceCode.getText(user.left) : undefined;
        const source = field && sourceCode.getText(parents.find(({ type }) => type === 'ClassBody'));
        const isCalled = field === undefined || ['(', '?.(', '!('].some((call) => source.includes(field + call));
        if (user.type === 'ExpressionStatement' || !isCalled) context.report({ node, messageId: 'dropped' });
      },
    };
  },
};

// It hears the bus until the bus ends: a request that finishes during the shutdown still drops its tags (packages/cache/CLAUDE.md).
export const ignores = ['packages/cache/src/service.ts'];

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/authz-cache/src/bus.ts': 1,
  'packages/cache-orm/src/recent.ts': 1,
  'packages/tenancy-cache/src/bus.ts': 1,
};

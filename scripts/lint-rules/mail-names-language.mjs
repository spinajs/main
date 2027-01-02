/** The names of the keys an object has; undefined when it spreads something this file does not show. */
const keysOf = (node) => {
  if (node.type === 'ConditionalExpression') return merge([node.consequent, node.alternate]);
  if (node.type === 'LogicalExpression') return keysOf(node.right);
  if (node.type !== 'ObjectExpression') return undefined;
  return merge(node.properties);
};
const merge = (nodes) => {
  const keys = nodes.map((node) => (node.type === 'Property' ? [node.key.name ?? node.key.value] : keysOf(node.type === 'SpreadElement' ? node.argument : node)));
  return keys.includes(undefined) ? undefined : keys.flat();
};

/** Without `lang` a queued mail is rendered in `intl.defaultLocale`, and one sent in a request in the language of the caller. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      lang: 'This mail has a template but no `lang`. Set the language of the recipient; when it is not known, take one from configuration, as `email.password.lang` does.',
    },
  },
  create: (context) => ({
    ObjectExpression(node) {
      const keys = keysOf(node);
      if (keys && ['to', 'subject', 'template'].every((key) => keys.includes(key)) && !keys.includes('lang')) context.report({ node, messageId: 'lang' });
    },
  }),
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/email/src/cli/SendEmail.ts': 1,
  'packages/teams/src/invitations/mailer.ts': 1,
  'packages/users/src/actions.ts': 1,
};

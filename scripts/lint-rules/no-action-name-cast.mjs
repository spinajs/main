const NAME = 'TSTypeReference[typeName.name=/^Action(Name|Pattern)$/]';
const CAST = ':matches(TSAsExpression, TSTypeAssertion)';

/** The type is the only check of an action name: a hook on a misspelled or renamed action compiles and never runs. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { cast: 'A cast hides a wrong action name, which then never matches. Write the names as a constant: `[...] as const satisfies readonly ActionName[]`.' },
  },
  create: (context) => ({
    [`${CAST} > ${NAME}, ${CAST} > TSArrayType > ${NAME}, ${CAST} > TSTypeOperator > TSArrayType > ${NAME}`]: (node) => context.report({ node, messageId: 'cast' }),
  }),
};

// The runner reads `actions` of hooks it does not know and checks the value itself.
export const ignores = ['packages/hooks/src/**'];

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/authn-http/src/v3/controllers/AuthnCredentialAdminController.ts': 1,
  'packages/authn-http/src/v3/responses.ts': 1,
  'packages/users-http/src/services/account-disable-hook.ts': 1,
  'packages/users/src/email-domains/hook.ts': 1,
  'packages/users/src/hooks/lifecycle-mail.ts': 1,
};

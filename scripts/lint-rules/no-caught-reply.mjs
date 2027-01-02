import { SUCCESS_REPLIES, isController } from '../lint-controllers.mjs';

/** The `catch` clause whose own code holds `node`, not one around a callback. */
function catchOf(node) {
  for (let n = node.parent; n && !n.type.includes('Function'); n = n.parent) if (n.type === 'CatchClause') return n;
  return undefined;
}

const unwrap = (node) => (node?.type === 'AwaitExpression' ? node.argument : node);
const isReply = (node) => ['NewExpression', 'CallExpression'].includes(node?.type) && !SUCCESS_REPLIES.has(node.callee.name);

/** An error mapped in one action answers differently, or not at all, in the next one that meets it. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { mapped: 'Do not turn a caught error into an answer here. Let it through and map it once: @OnError(ErrorClass, handler) on the class, or @HandleException on the response.' },
  },
  create: (context) => ({
    ':matches(ReturnStatement, ThrowStatement)'(node) {
      const clause = catchOf(node);
      const answer = unwrap(node.argument);
      if (!clause || !context.sourceCode.getAncestors(node).some(isController)) return;
      const rethrown = answer?.type === 'Identifier' && answer.name === clause.param?.name;
      if (node.type === 'ThrowStatement' ? !rethrown : isReply(answer)) context.report({ node, messageId: 'mapped' });
    },
  }),
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/authn-http/src/v3/controllers/AuthnActiveRoleController.ts': 1,
  'packages/authn-http/src/v3/controllers/AuthnCodeLoginController.ts': 1,
  'packages/authn-http/src/v3/controllers/AuthnCredentialAdminController.ts': 2,
  'packages/authn-http/src/v3/controllers/AuthnLoginController.ts': 1,
  'packages/authn-http/src/v3/controllers/AuthnMfaEnrolmentController.ts': 4,
  'packages/authn-http/src/v3/controllers/AuthnPasskeyController.ts': 3,
  'packages/authn-http/src/v3/controllers/AuthnRegistrationController.ts': 1,
  'packages/authn-http/src/v3/controllers/AuthnSessionsController.ts': 2,
  'packages/authn-http/src/v3/controllers/AuthnTokensController.ts': 4,
  'packages/authz-http/src/explain/decisions-controller.ts': 2,
  'packages/users-http/src/admin/controllers/Users/Users.ts': 1,
};

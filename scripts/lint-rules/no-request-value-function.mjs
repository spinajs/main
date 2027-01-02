const ROUTES = new Set(['Get', 'Post', 'Put', 'Patch', 'Del', 'Head']);

const isAction = (node) => node.type === 'MethodDefinition' && node.decorators.some(({ expression }) => ROUTES.has(expression.callee?.name));
const calledFunction = (init) => {
  const call = init?.type === 'AwaitExpression' ? init.argument : init;
  return call?.type === 'CallExpression' && call.callee.type === 'Identifier' ? call : undefined;
};

// `client`, `session.handle`, `this.Container` or a literal: the call only takes apart what the action already has.
const isPlain = (node) => node.type === 'Identifier' || node.type === 'ThisExpression' || node.type === 'Literal' || (node.type === 'MemberExpression' && isPlain(node.object));
const nameOf = (node) => (node.type === 'MemberExpression' ? nameOf(node.object) : node.name);

/** An action gets the value it works with as a route argument, already checked. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { value: '"{{name}}" takes a value out of a route argument. Make it a route argument of its own: a decorator on a RouteArgs class that gives the valid value or throws.' },
  },
  create: (context) => ({
    VariableDeclarator(node) {
      const call = calledFunction(node.init);
      const action = call && context.sourceCode.getAncestors(node).find(isAction);
      if (!action) return;
      const params = new Set(action.value.params.map((p) => p.name ?? p.left?.name));
      if (call.arguments.every(isPlain) && call.arguments.some((a) => params.has(nameOf(a)))) context.report({ node, messageId: 'value', data: { name: call.callee.name } });
    },
  }),
};

/** Files that broke the rule before it existed: a warning there. Take files out, never add one. */
export const oldBreaks = [
  'packages/authn-http/src/v3/controllers/AuthnActiveRoleController.ts',
  'packages/authn-http/src/v3/controllers/AuthnCodeLoginController.ts',
  'packages/authn-http/src/v3/controllers/AuthnImpersonationController.ts',
  'packages/authn-http/src/v3/controllers/AuthnKeysController.ts',
  'packages/authn-http/src/v3/controllers/AuthnLoginController.ts',
  'packages/authn-http/src/v3/controllers/AuthnMfaEnrolmentController.ts',
  'packages/authn-http/src/v3/controllers/AuthnPasskeyController.ts',
  'packages/authn-http/src/v3/controllers/AuthnPasswordController.ts',
  'packages/authn-http/src/v3/controllers/AuthnReauthController.ts',
  'packages/authn-http/src/v3/controllers/AuthnRegistrationController.ts',
  'packages/authn-http/src/v3/controllers/AuthnSessionsController.ts',
  'packages/authn-http/src/v3/controllers/AuthnTokensController.ts',
  'packages/authn-http/src/v3/controllers/AuthnVerificationController.ts',
  'packages/teams-http/src/controllers/GroupsController.ts',
  'packages/teams-http/src/controllers/TeamGroupsController.ts',
  'packages/teams-http/src/controllers/TeamInvitationsController.ts',
  'packages/teams-http/src/controllers/TeamMembersController.ts',
  'packages/teams-http/src/controllers/TeamsController.ts',
  'packages/telemetry/src/controllers/Telemetry.ts',
  'packages/users-http/src/admin/controllers/Users/Security.ts',
  'packages/users-http/src/admin/controllers/Users/Users.ts',
];

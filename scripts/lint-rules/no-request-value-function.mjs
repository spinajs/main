import { SUCCESS_REPLIES, decoratorName, isAction } from '../lint-controllers.mjs';

// `client`, `session.handle`, `this.Container` or a literal: the call only takes apart what the action already has.
const isPlain = (node) => node.type === 'Identifier' || node.type === 'ThisExpression' || node.type === 'Literal' || (node.type === 'MemberExpression' && isPlain(node.object));
const nameOf = (node) => (node.type === 'MemberExpression' ? nameOf(node.object) : node.name);
const paramName = (param) => param.name ?? param.left?.name;

// `f(await g(x))` and `f({ ctx: g(x) })` hand the value of `g` on, as `const ctx = g(x)` does.
const WRAPPERS = new Set(['AwaitExpression', 'Property', 'ObjectExpression', 'SpreadElement']);
function useOf(node) {
  let use = node.parent;
  while (WRAPPERS.has(use.type)) use = use.parent;
  return use.type;
}

// A global such as `Number` gives no value of the request; a `run…` function does work.
const doesOtherWork = ({ name }) => name in globalThis || /^run[A-Z]/.test(name);
// `targetOf(caller, id)` with the `@Param() id`: work on the record the route names is the operation itself.
const worksOnTarget = ({ arguments: args }, { value: { params } }) =>
  args.length > 1 && params.some((p) => p.decorators.some((d) => decoratorName(d) === 'Param') && args.some((a) => nameOf(a) === paramName(p)));

/** A parameter of the action, or a variable that only names a part of one: `const session = client.session`. */
function isRequestValue({ defs: [{ type, node } = {}], scope }) {
  if (type === 'Parameter') return true;
  const source = type === 'Variable' && node.init && isPlain(node.init) && scope.set.get(nameOf(node.init));
  return Boolean(source) && isRequestValue(source);
}

function refuses(statement) {
  const last = statement.type === 'BlockStatement' ? statement.body.at(-1) : statement;
  return last?.type === 'ThrowStatement' || (last?.type === 'ReturnStatement' && last.argument?.type === 'NewExpression' && !SUCCESS_REPLIES.has(last.argument.callee.name));
}

/** An action gets the value it works with as a route argument, already checked. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      value: '"{{name}}" takes a value out of a route argument. Make it a route argument of its own: a decorator on a RouteArgs class that gives the valid value or throws.',
      guard: 'The action checks a route argument itself. Let the argument give a valid value or throw: its RouteArgs class, or the @Schema of its DTO.',
    },
  },
  create: (context) => {
    const actionOf = (node) => context.sourceCode.getAncestors(node).find(isAction);
    return {
      'CallExpression[callee.type="Identifier"]'(node) {
        const action = actionOf(node);
        if (!action || !['VariableDeclarator', 'CallExpression'].includes(useOf(node)) || doesOtherWork(node.callee) || worksOnTarget(node, action)) return;
        const params = new Set(action.value.params.map(paramName));
        if (node.arguments.every(isPlain) && node.arguments.some((a) => params.has(nameOf(a)))) context.report({ node, messageId: 'value', data: { name: node.callee.name } });
      },
      IfStatement(node) {
        if (actionOf(node)?.value.body !== node.parent || !refuses(node.consequent)) return;
        if (context.sourceCode.getTokens(node.test).some(({ value }) => value === 'this' || value === 'await')) return;
        const scope = context.sourceCode.getScope(node);
        const [from, to] = node.test.range;
        const locals = scope.references.filter(({ identifier, resolved }) => identifier.range[0] >= from && identifier.range[1] <= to && resolved?.scope === scope);
        if (locals.length > 0 && locals.every(({ resolved }) => isRequestValue(resolved))) context.report({ node, messageId: 'guard' });
      },
    };
  },
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/authn-http/src/v3/controllers/AuthnActiveRoleController.ts': 4,
  'packages/authn-http/src/v3/controllers/AuthnCodeLoginController.ts': 1,
  'packages/authn-http/src/v3/controllers/AuthnImpersonationController.ts': 5,
  'packages/authn-http/src/v3/controllers/AuthnKeysController.ts': 9,
  'packages/authn-http/src/v3/controllers/AuthnLoginController.ts': 2,
  'packages/authn-http/src/v3/controllers/AuthnMfaController.ts': 5,
  'packages/authn-http/src/v3/controllers/AuthnMfaEnrolmentController.ts': 10,
  'packages/authn-http/src/v3/controllers/AuthnPasskeyController.ts': 8,
  'packages/authn-http/src/v3/controllers/AuthnPasswordController.ts': 6,
  'packages/authn-http/src/v3/controllers/AuthnReauthController.ts': 4,
  'packages/authn-http/src/v3/controllers/AuthnRegistrationController.ts': 2,
  'packages/authn-http/src/v3/controllers/AuthnSessionsController.ts': 3,
  'packages/authn-http/src/v3/controllers/AuthnTokenRevocationController.ts': 1,
  'packages/authn-http/src/v3/controllers/AuthnTokensController.ts': 12,
  'packages/authn-http/src/v3/controllers/AuthnVerificationController.ts': 3,
  'packages/http-swagger/src/controllers/SwaggerController.ts': 1,
  'packages/scheduler-http/src/controllers/SchedulesController.ts': 1,
  'packages/teams-http/src/controllers/GroupsController.ts': 3,
  'packages/teams-http/src/controllers/TeamGroupsController.ts': 1,
  'packages/teams-http/src/controllers/TeamInvitationsController.ts': 1,
  'packages/teams-http/src/controllers/TeamMembersController.ts': 4,
  'packages/teams-http/src/controllers/TeamsController.ts': 3,
  'packages/upload/src/http/upload-controller.ts': 2,
  'packages/users-http/src/admin/controllers/Users/Security.ts': 8,
  'packages/users-http/src/admin/controllers/Users/Users.ts': 9,
  'packages/users-http/src/controllers/UserMetadataController.ts': 5,
};

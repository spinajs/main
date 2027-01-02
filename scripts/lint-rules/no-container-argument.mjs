const LOOSE = ':matches(FunctionDeclaration, VariableDeclarator > ArrowFunctionExpression, VariableDeclarator > FunctionExpression)';
const CONTAINER = '[typeAnnotation.typeAnnotation.typeName.name=/^I?Container$/]';

const isRegistered = ({ identifier }) => identifier.parent.type === 'CallExpression' && identifier.parent.callee !== identifier && identifier.parent.callee.property?.name === 'register';

/** A loose function that gets the container is a service without its injection. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { container: 'A function that needs the container is a method of a service. Inject what it uses there.' },
  },
  create(context) {
    const check = (node, fn) => {
      const [name] = context.sourceCode.getDeclaredVariables(fn.type === 'FunctionDeclaration' ? fn : fn.parent);
      // A factory given to `DI.register()`: the container calls it with itself.
      if (!name.references.some(isRegistered)) context.report({ node, messageId: 'container' });
    };
    return {
      [`${LOOSE} > Identifier.params${CONTAINER}`]: (node) => check(node, node.parent),
      // `container = DI.RootContainer`: a caller that forgets the argument gets the root.
      [`${LOOSE} > AssignmentPattern.params > Identifier.left${CONTAINER}`]: (node) => check(node, node.parent.parent),
    };
  },
};

/** The container, and the decorators and readers that get the container of their owner. */
export const ignores = ['packages/{configuration,di,reflection}/src/**'];

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/audit-http/src/middleware.ts': 2,
  'packages/audit/src/audit.ts': 2,
  'packages/audit/src/context.ts': 1,
  'packages/audit/src/data-subject.ts': 2,
  'packages/audit/src/mask.ts': 5,
  'packages/audit/src/section.ts': 1,
  'packages/audit/src/stores.ts': 1,
  'packages/audit/src/trail.ts': 3,
  'packages/audit/src/trails.ts': 3,
  'packages/authn-http/src/mfa/fields.ts': 1,
  'packages/authn-http/src/mfa/gate.ts': 1,
  'packages/authn-http/src/middleware/client-ip.ts': 1,
  'packages/authn-http/src/policies/v3/audit.ts': 1,
  'packages/authn-http/src/policies/v3/fresh-auth.ts': 5,
  'packages/authn-http/src/policies/v3/mfa.ts': 1,
  'packages/authn-http/src/resolvers/credential.ts': 1,
  'packages/authn-http/src/resolvers/session.ts': 1,
  'packages/authn-http/src/v3/logout-extension.ts': 1,
  'packages/authn-http/src/v3/register.ts': 3,
  'packages/authn-http/src/v3/routes.ts': 6,
  'packages/authn-keys/src/jws/register.ts': 1,
  'packages/authn-oidc/src/providers.ts': 1,
  'packages/authn/src/contracts/session-state.ts': 1,
  'packages/authn/src/hooks.ts': 1,
  'packages/authn/src/service/boot/check-config.ts': 5,
  'packages/authz-fs/src/access-config/acl-config.ts': 1,
  'packages/authz-fs/src/access-config/index.ts': 1,
  'packages/authz-fs/src/acl/shared.ts': 1,
  'packages/authz-fs/src/http/from-fs-path.ts': 1,
  'packages/authz-fs/src/middleware/decide.ts': 2,
  'packages/authz-rbac/src/admin/role-index.ts': 1,
  'packages/authz-rbac/src/host/wire.ts': 3,
  'packages/authz-rbac/src/membership/closure.ts': 1,
  'packages/authz-rbac/src/stores/context.ts': 1,
  'packages/authz-rbac/src/stores/register.ts': 2,
  'packages/authz-rbac/src/token/rules.ts': 2,
  'packages/authz-replay/src/parts.ts': 1,
  'packages/authz/src/admin/forget.ts': 2,
  'packages/authz/src/admin/scope-attributes/schemas.ts': 1,
  'packages/authz/src/conditions/functions.ts': 1,
  'packages/authz/src/host/changelog.ts': 1,
  'packages/authz/src/host/contributor.ts': 1,
  'packages/authz/src/host/di.ts': 2,
  'packages/authz/src/host/listed-models.ts': 2,
  'packages/authz/src/host/model-config.ts': 1,
  'packages/cache/src/service.ts': 1,
  'packages/fs/src/index.ts': 1,
  'packages/http-socket/src/idempotency.ts': 1,
  'packages/http/src/configured-types.ts': 3,
  'packages/http/src/contract.ts': 1,
  'packages/http/src/error.ts': 1,
  'packages/http/src/errors/on-error.ts': 2,
  'packages/http/src/global-route-middlewares.ts': 1,
  'packages/http/src/response.ts': 1,
  'packages/http/src/route-args/FromForm.ts': 2,
  'packages/http/src/route-builder.ts': 2,
  'packages/idempotency/src/orm-store.ts': 1,
  'packages/orm-sql/src/column-sql.ts': 1,
  'packages/orm-sql/src/statements.ts': 2,
  'packages/orm/src/builders/schema/schema-builders.ts': 1,
  'packages/orm/src/extension-install.ts': 1,
  'packages/orm/src/orm.ts': 3,
  'packages/privacy/src/service.ts': 1,
  'packages/replay/src/config.ts': 1,
  'packages/tenancy-http/src/admission.ts': 1,
  'packages/tenancy-http/src/resolvers.ts': 1,
  'packages/tenancy-orm/src/lifecycle/follow.ts': 1,
  'packages/tenancy/src/changes.ts': 1,
  'packages/tenancy/src/services.ts': 5,
  'packages/users/src/identity/registrar.ts': 1,
  'packages/users/src/mail/dispatcher.ts': 1,
};

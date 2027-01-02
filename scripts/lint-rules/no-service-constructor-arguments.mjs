// A class with only @PerChildInstance stands for no contract: its owner resolves it by class, with options, in a container of its own.
const SHARED = new Set(['Injectable', 'Singleton']);
// Two lifetimes take the arguments of each resolve, @Inject names what the container passes, and the http package
// passes the error to the response that handles it.
const TAKES_ARGUMENTS = new Set(['NewInstance', 'PerInstanceCheck', 'Inject', 'HandleException']);

const decoratorNames = (node) => node.decorators.map(({ expression }) => expression.callee?.name);

/** The container builds a shared service once, without arguments, so only a test or a hand-made `new` passes them. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { argument: 'The container passes nothing to the constructor of a shared service. Use @Autoinject or @Config properties; a class resolved with arguments needs @NewInstance().' },
  },
  create: (context) => ({
    "MethodDefinition[kind='constructor']"(node) {
      const names = decoratorNames(node.parent.parent);
      if (node.value.params.length && names.some((n) => SHARED.has(n)) && !names.some((n) => TAKES_ARGUMENTS.has(n))) context.report({ node, messageId: 'argument' });
    },
  }),
};

export const ignores = ['packages/di/src/**'];

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/authn-keys/src/registry/registry.ts': 1,
  'packages/authn-local/src/email-code/step.ts': 1,
  'packages/authn-local/src/email-code/strategy.ts': 1,
  'packages/authn-local/src/expiration.ts': 1,
  'packages/authn-local/src/hasher.ts': 1,
  'packages/authn-local/src/hibp.ts': 1,
  'packages/authn-local/src/policy.ts': 1,
  'packages/authn-local/src/service.ts': 1,
  'packages/authn-local/src/strategy.ts': 1,
  'packages/authn-oidc/src/http/client.ts': 1,
  'packages/authn-orm/src/mfa/db-mfa-enrolment-marks.ts': 1,
  'packages/authn-orm/src/mfa/db-mfa-enrolments.ts': 1,
  'packages/authn-orm/src/throttle/db-throttle.ts': 1,
  'packages/authn-token/src/service/token-service.ts': 1,
  'packages/authn-totp/src/service/totp-service.ts': 1,
  'packages/authn-totp/src/step/totp-step.ts': 1,
  'packages/authn-totp/src/store/db.ts': 1,
  'packages/authn-webauthn/src/service/passkey-service.ts': 1,
  'packages/authn-webauthn/src/step/webauthn-step.ts': 1,
  'packages/authn-webauthn/src/store/orm.ts': 1,
  'packages/authn-webauthn/src/strategy/passkey-strategy.ts': 1,
  'packages/authn/src/throttle/memory-throttle.ts': 1,
  'packages/authz-abac/src/model/model.ts': 1,
  'packages/authz-fs/src/adapter/index.ts': 1,
  'packages/authz-fs/src/http/upload.ts': 1,
  'packages/authz-fs/src/middleware/index.ts': 1,
  'packages/authz-queue/src/hook/initiator.ts': 1,
  'packages/authz-rbac/src/model/model.ts': 1,
  'packages/authz-workflow/src/principal.ts': 1,
  'packages/authz/src/admin/sink.ts': 1,
  'packages/authz/src/host/audit.ts': 1,
  'packages/configuration-common/src/variables-common.ts': 2,
  'packages/configuration/src/configuration.browser.ts': 1,
  'packages/configuration/src/configuration.ts': 1,
  'packages/configuration/src/manifest-source.ts': 1,
  'packages/idempotency/src/memory-store.ts': 1,
  'packages/log/src/targets/JsonTarget.ts': 1,
  'packages/log/src/targets/MemoryTarget.ts': 1,
  'packages/orm/src/builders/select.ts': 1,
  'packages/teams/src/invitations/mailer.ts': 1,
  'packages/telemetry-otel/src/decision-log.ts': 1,
  'packages/users/src/authn/credential-admin-rule.ts': 1,
  'packages/users/src/authn/impersonation-guard.ts': 1,
  'packages/users/src/identity/password-age.ts': 1,
  'packages/users/src/identity/password-store.ts': 1,
};

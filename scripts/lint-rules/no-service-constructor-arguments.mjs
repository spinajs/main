const SHARED = new Set(['Injectable', 'Singleton', 'PerChildInstance']);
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

/** Files that broke the rule before it existed: a warning there. Take files out, never add one. */
export const oldBreaks = [
  'packages/authn-keys/src/registry/registry.ts',
  'packages/authn-local/src/email-code/step.ts',
  'packages/authn-local/src/email-code/strategy.ts',
  'packages/authn-local/src/expiration.ts',
  'packages/authn-local/src/hasher.ts',
  'packages/authn-local/src/hibp.ts',
  'packages/authn-local/src/policy.ts',
  'packages/authn-local/src/service.ts',
  'packages/authn-local/src/strategy.ts',
  'packages/authn-oidc/src/http/client.ts',
  'packages/authn-orm/src/mfa/db-mfa-enrolment-marks.ts',
  'packages/authn-orm/src/mfa/db-mfa-enrolments.ts',
  'packages/authn-orm/src/throttle/db-throttle.ts',
  'packages/authn-token/src/service/token-service.ts',
  'packages/authn-totp/src/service/totp-service.ts',
  'packages/authn-totp/src/step/totp-step.ts',
  'packages/authn-totp/src/store/db.ts',
  'packages/authn-webauthn/src/service/passkey-service.ts',
  'packages/authn-webauthn/src/step/webauthn-step.ts',
  'packages/authn-webauthn/src/store/orm.ts',
  'packages/authn-webauthn/src/strategy/passkey-strategy.ts',
  'packages/authn/src/throttle/memory-throttle.ts',
  'packages/authz-abac/src/model/model.ts',
  'packages/authz-fs/src/adapter/index.ts',
  'packages/authz-fs/src/http/upload.ts',
  'packages/authz-fs/src/middleware/index.ts',
  'packages/authz-queue/src/hook/initiator.ts',
  'packages/authz-rbac/src/model/model.ts',
  'packages/authz-workflow/src/principal.ts',
  'packages/authz/src/admin/sink.ts',
  'packages/authz/src/host/audit.ts',
  'packages/configuration-common/src/variables-common.ts',
  'packages/configuration/src/configuration.browser.ts',
  'packages/configuration/src/configuration.ts',
  'packages/configuration/src/manifest-source.ts',
  'packages/idempotency/src/memory-store.ts',
  'packages/log/src/targets/JsonTarget.ts',
  'packages/log/src/targets/MemoryTarget.ts',
  'packages/orm/src/builders/select.ts',
  'packages/orm/src/migration-guard.ts',
  'packages/teams/src/invitations/mailer.ts',
  'packages/telemetry-otel/src/decision-log.ts',
  'packages/users/src/authn/credential-admin-rule.ts',
  'packages/users/src/authn/impersonation-guard.ts',
  'packages/users/src/identity/password-age.ts',
  'packages/users/src/identity/password-store.ts',
];

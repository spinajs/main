import { readFileSync } from 'node:fs';

const UTIL = '@spinajs/util';
const CRYPTO = '@spinajs/util/crypto';
const EXCEPTIONS = '@spinajs/exceptions';

const operands = (node, operator) => (node.type === 'LogicalExpression' && node.operator === operator ? [...operands(node.left, operator), ...operands(node.right, operator)] : [node]);

/** Whether a chain of `&&` makes each test on one and the same value; a chain of `||` makes the negated tests. */
const chain = (...forms) => (node, text) => {
  if (node.parent.type === 'LogicalExpression' && node.parent.operator === node.operator) return false;
  const tests = forms.map((form) => form[node.operator]);
  if (tests.includes(undefined)) return false;
  const parts = operands(node, node.operator).map((part) => text(part).replaceAll('"', "'"));
  const values = parts.flatMap((part) => tests[0].exec(part)?.[1] ?? []);
  return values.some((value) => tests.slice(1).every((test) => parts.some((part) => test.exec(part)?.[1] === value)));
};

const IS_OBJECT = { '&&': /^typeof (.+) === 'object'$/, '||': /^typeof (.+) !== 'object'$/ };
const NOT_NULL = { '&&': /^(.+?)(?: !==? null)?$/, '||': /^(?=!|.* null$)!?(.+?)(?: ={2,3} null)?$/ };
const NOT_ARRAY = { '&&': /^!Array\.isArray\((.+)\)$/, '||': /^Array\.isArray\((.+)\)$/ };

const CONDITION = 'ConditionalExpression';
const MESSAGE_OR_STRING = "ConditionalExpression[test.operator='instanceof'][test.right.name='Error'][consequent.property.name='message'][alternate.callee.name='String']";
const REPLACE = 'CallExpression[callee.property.name=/^replace(All)?$/]';
const SORT_OF_SET = 'CallExpression[callee.property.name=/^(toS|s)ort$/]';
// A `while` loop trims a map that is cleaned in other ways too, so it has to be iterated: BoundedMap cannot be.
const OLDEST_KEY = "CallExpression[callee.property.name='delete']:not(WhileStatement CallExpression)";
const SET_PROPERTY = "ExpressionStatement > CallExpression[callee.object.name='Object'][callee.property.name='defineProperty']";

// One `update`, of bytes or UTF-8 text, and an output that the helper has.
const SHA256 =
  "CallExpression[callee.property.name='digest']:not([arguments.0.value=/^(?!hex$|base64url$)/])[callee.object.callee.property.name='update']:not([callee.object.arguments.1.value=/^(?!utf-?8$)/])" +
  "[callee.object.callee.object.callee.name='createHash'][callee.object.callee.object.arguments.0.value='sha256']";

/** What a copy looks like: [helper, module, selector, test of the node's text on one line, or of the node]. Only forms that give the same result as the helper. */
const COPIES = [
  ['errorMessage', EXCEPTIONS, MESSAGE_OR_STRING],
  ['errorMessage', EXCEPTIONS, "MemberExpression[property.name='message'][object.type='TSAsExpression'][object.typeAnnotation.typeName.name='Error']"],
  ['toError', EXCEPTIONS, CONDITION, /^(.+) instanceof Error \? \1 : new Error\((String|errorMessage|describeError)\(\1\)\)$/],
  ['errorCode', EXCEPTIONS, "MemberExpression[property.name='code'][object.type='TSAsExpression']", /^\((e|err|error|cause) as ((NodeJS\.)?ErrnoException|\{ code\?: string \})\)/],
  ['isPlainObject', UTIL, 'LogicalExpression', chain(IS_OBJECT, NOT_NULL, NOT_ARRAY)],
  ['isStringArray', UTIL, 'LogicalExpression', chain({ '&&': /^Array\.isArray\((.+)\)$/ }, { '&&': /^(.+)\.every\(\((\w+)\)(?:: \2 is string)? => typeof \2 === 'string'\)$/ })],
  ['isValidDate', UTIL, 'LogicalExpression', chain({ '&&': /^(.+) instanceof Date$/ }, { '&&': /^!(?:Number\.)?isNaN\((.+)\.getTime\(\)\)$/ })],
  ['asNonEmptyString', UTIL, CONDITION, /^(typeof (.+) === ['"]string['"] && \2 !== ['"]{2} \? \2|isNonEmptyString\((.+)\) \? \3) : undefined$/],
  ['omitUndefined', UTIL, "CallExpression[callee.object.name='Object'][callee.property.name='fromEntries']", /^Object\.fromEntries\(Object\.entries\(.+\)\.filter\(\(\[, (\w+)\]\) => \1 !== undefined\)\)$/],
  ['defineOwn', UTIL, SET_PROPERTY, /\{ value\b(?=.* enumerable: true)(?=.* writable: true)(?=.* configurable: true)/],
  ['compareStrings', UTIL, CONDITION, /^([^?]+) < ([^?]+) \? -1 : \1 > \2 \? 1 : 0$/],
  ['sortedUnique', UTIL, `${SORT_OF_SET}[callee.object.elements.length=1][callee.object.elements.0.argument.callee.name='Set']`, /\]\.(sort|toSorted)\((compareStrings|compareCodePoints|\(a, b\) => a - b)?\)$/],
  ['chunk', UTIL, 'ForStatement', /^for \(let (\w+) = 0; \1 < (.+?)\.length; \1 \+= ([\w.]+)\) .*\b\2\.slice\(\1, \1 \+ \3\)/],
  ['BoundedMap', UTIL, OLDEST_KEY, /^(.+)\.delete\(\1\.keys\(\)\.next\(\)\.value/],
  ['escapeRegExp', UTIL, `${REPLACE}[arguments.1.value='\\\\$&'][arguments.0.regex.pattern=/[*][+].*[{].*[(]/]`],
  ['escapeJsonPointer', UTIL, REPLACE, /\.replace\(\/~\/g, '~0'\)\.replace\(\/\\\/\/g, '~1'\)$/],
  ['unescapeJsonPointer', UTIL, REPLACE, /\.replace\(\/~1\/g, '\/'\)\.replace\(\/~0\/g, '~'\)$/],
  ['capitalize', UTIL, ":matches(BinaryExpression, TemplateLiteral) > CallExpression[callee.property.name='toUpperCase']", (node, text) => /([\w.]+)(\[0\]|\.charAt\(0\))\.toUpperCase\(\)(\}\$\{| \+ )\1\.slice\(1\)/.test(text(node.parent))],
  ['sleep', UTIL, "NewExpression[callee.name='Promise'][arguments.0.body.callee.name='setTimeout']", /\((\w+)\) => setTimeout\(\1, /],
  ['sha256', CRYPTO, SHA256],
  ['randomToken', CRYPTO, "CallExpression[callee.property.name='toString'][callee.object.callee.name='randomBytes'][arguments.0.value=/^(hex|base64url)$/]"],
  ['encodeB64url', CRYPTO, "CallExpression[callee.property.name='toString'][arguments.0.value='base64url']:not([callee.object.callee.name='randomBytes'])"],
];

const packageOf = (file) => file.replaceAll('\\', '/').match(/^.*\/packages\/[^/]+(?=\/)/)[0];
const dependenciesOf = (file) => JSON.parse(readFileSync(`${packageOf(file)}/package.json`, 'utf8')).dependencies ?? {};

/** A copy of a shared helper misses the repairs that the helper gets. It counts only in a package that has the helper's package already. */
export const rule = {
  meta: {
    type: 'suggestion',
    schema: [],
    messages: { copy: 'Use {{helper}} of {{from}}.' },
  },
  create(context) {
    // A released migration is never edited.
    if (/[\\/]migrations[\\/]/.test(context.filename)) return {};
    const dependencies = dependenciesOf(context.filename);
    const text = (node) => context.sourceCode.getText(node).replace(/\s+/g, ' ');
    const visitors = {};
    for (const [helper, from, selector, test] of COPIES) {
      if (!(from.replace('/crypto', '') in dependencies)) continue;
      (visitors[selector] ??= []).push((node) => {
        if (test === undefined || (test instanceof RegExp ? test.test(text(node)) : test(node, text))) context.report({ node, messageId: 'copy', data: { helper, from } });
      });
    }
    return Object.fromEntries(Object.entries(visitors).map(([selector, list]) => [selector, (node) => list.forEach((visit) => visit(node))]));
  },
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/audit-http/src/capture.ts': 1,
  'packages/audit-orm/src/retention.ts': 1,
  'packages/audit-orm/src/seal/seal.ts': 1,
  'packages/audit-orm/src/ship/backlog.ts': 1,
  'packages/audit-orm/src/table-reader.ts': 1,
  'packages/audit/src/hash.ts': 2,
  'packages/audit/src/queue/hook.ts': 1,
  'packages/authn-keys/src/challenge/challenge.ts': 1,
  'packages/authn-keys/src/jwk/keys.ts': 2,
  'packages/authn-keys/src/registry/registry.ts': 3,
  'packages/authn-keys/src/strategies/nonce-key.ts': 1,
  'packages/authn-local/src/hasher.ts': 1,
  'packages/authn-local/src/policy.ts': 1,
  'packages/authn-local/src/service.ts': 1,
  'packages/authn-oidc/src/flow/cookie.ts': 1,
  'packages/authn-oidc/src/id-token-key.ts': 1,
  'packages/authn-oidc/src/options/options.ts': 1,
  'packages/authn-oidc/src/token/id-token.ts': 1,
  'packages/authn-oidc/src/token/logout-token.ts': 2,
  'packages/authn-orm/src/secrets/db-secret-store.ts': 1,
  'packages/authn-token/src/cli/CreateToken.ts': 1,
  'packages/authn-token/src/generator.ts': 1,
  'packages/authn-token/src/jwt/JwtBearerStrategy.ts': 1,
  'packages/authn-token/src/strategy/TokenStrategy.ts': 1,
  'packages/authn-webauthn/src/store/orm.ts': 1,
  'packages/authn/src/contracts/session-state.ts': 2,
  'packages/authn/src/service/boot/client-address.ts': 1,
  'packages/authz-abac/src/model/model.ts': 1,
  'packages/authz-abac/src/model/stores/config.ts': 1,
  'packages/authz-convert/src/grants.ts': 1,
  'packages/authz-fs/src/adapter/index.ts': 1,
  'packages/authz-http-admin/src/routes/answers.ts': 1,
  'packages/authz-ir/src/canonical.ts': 3,
  'packages/authz-ir/src/compile/policy.ts': 1,
  'packages/authz-ir/src/dsl/openfga-write.ts': 1,
  'packages/authz-ir/src/eval/list.ts': 1,
  'packages/authz-ir/src/parse.ts': 1,
  'packages/authz-ir/src/replay/source.ts': 1,
  'packages/authz-orm/src/ancestors/lock.ts': 1,
  'packages/authz-orm/src/changelog/db-changelog.ts': 2,
  'packages/authz-orm/src/changelog/horizon.ts': 1,
  'packages/authz-orm/src/cli/commands/compile.ts': 2,
  'packages/authz-orm/src/host.ts': 1,
  'packages/authz-orm/src/lists/augment.ts': 1,
  'packages/authz-orm/src/policy/compile.ts': 1,
  'packages/authz-orm/src/registry.ts': 3,
  'packages/authz-orm/src/scope-attributes/db-store.ts': 1,
  'packages/authz-orm/src/scope-attributes/records.ts': 1,
  'packages/authz-queue/src/hook/initiator.ts': 1,
  'packages/authz-rbac/src/admin/db/backend.ts': 1,
  'packages/authz-rbac/src/admin/holders.ts': 2,
  'packages/authz-rbac/src/admin/memory/link-store.ts': 1,
  'packages/authz-rbac/src/admin/rules.ts': 2,
  'packages/authz-rbac/src/model/fields.ts': 1,
  'packages/authz-rbac/src/model/grants.ts': 1,
  'packages/authz-rbac/src/model/ladder/implies.ts': 1,
  'packages/authz-rbac/src/model/ladder/ladders.ts': 1,
  'packages/authz-rbac/src/model/patterns.ts': 1,
  'packages/authz-rbac/src/model/roles.ts': 1,
  'packages/authz-rbac/src/model/rows.ts': 1,
  'packages/authz-rbac/src/model/rules/steps.ts': 1,
  'packages/authz-rbac/src/stores/config-role-store.ts': 1,
  'packages/authz-rbac/src/stores/config-rule-store.ts': 1,
  'packages/authz-rbac/src/stores/db-link-store.ts': 2,
  'packages/authz-rebac/src/model/caveats.ts': 1,
  'packages/authz-rebac/src/model/filter.ts': 2,
  'packages/authz-rebac/src/model/model.ts': 1,
  'packages/authz-rebac/src/namespace/compile.ts': 1,
  'packages/authz-verify/src/diff.ts': 2,
  'packages/authz-verify/src/matrix.ts': 1,
  'packages/authz-verify/src/monotone.ts': 1,
  'packages/authz-verify/src/smt/encode.ts': 1,
  'packages/authz-verify/src/smt/solve.ts': 1,
  'packages/authz-verify/src/smt/universe.ts': 1,
  'packages/authz-verify/src/verdict.ts': 1,
  'packages/authz-verify/src/views.ts': 1,
  'packages/authz/src/admin/admin.ts': 1,
  'packages/authz/src/admin/forget.ts': 1,
  'packages/authz/src/admin/scope-attributes/schemas.ts': 1,
  'packages/authz/src/cli/base.ts': 1,
  'packages/authz/src/conditions/functions.ts': 2,
  'packages/authz/src/conditions/parse.ts': 5,
  'packages/authz/src/contracts/decision.ts': 1,
  'packages/authz/src/contracts/fields.ts': 1,
  'packages/authz/src/engine/authorizer.ts': 1,
  'packages/authz/src/engine/cache-key.ts': 1,
  'packages/authz/src/engine/fields.ts': 1,
  'packages/authz/src/engine/reasons.ts': 1,
  'packages/authz/src/engine/refs.ts': 1,
  'packages/authz/src/engine/summary/covers.ts': 1,
  'packages/authz/src/engine/support/misc.ts': 1,
  'packages/authz/src/engine/support/reads.ts': 2,
  'packages/authz/src/engine/vote.ts': 1,
  'packages/authz/src/host/decision-log-tap.ts': 2,
  'packages/authz/src/host/push.ts': 1,
  'packages/cache-http/src/options.ts': 1,
  'packages/cache-redis/src/message-transport.ts': 1,
  'packages/cache/src/keys.ts': 1,
  'packages/cache/src/memory-store.ts': 1,
  'packages/cli/src/cliLog.ts': 1,
  'packages/compiler/src/doctor/rules/unknown-route-middleware.ts': 2,
  'packages/compiler/src/doctor/rules/workflow-too-many-versions.ts': 1,
  'packages/compiler/src/extractors/cache-models.ts': 1,
  'packages/compiler/src/extractors/effective-dirs.ts': 1,
  'packages/compiler/src/extractors/policies.ts': 1,
  'packages/compiler/src/fragments.ts': 1,
  'packages/compiler/src/generate/config-declarations.ts': 1,
  'packages/compiler/src/sql/resolve.ts': 1,
  'packages/configuration/src/config-files.ts': 3,
  'packages/configuration/src/manifest-runtime.ts': 1,
  'packages/configuration/src/non-finite.ts': 1,
  'packages/configuration/src/util.ts': 1,
  'packages/custom-fields/src/types.ts': 2,
  'packages/di/src/describe.ts': 2,
  'packages/durable/src/replica.ts': 1,
  'packages/email-smtp-transport/src/index.ts': 1,
  'packages/email-verification/src/service.ts': 4,
  'packages/email-verification/src/sync.ts': 2,
  'packages/email-verification/src/verifiers/dns.ts': 1,
  'packages/email-verification/src/verifiers/http.ts': 1,
  'packages/email-verification/src/verifiers/rdap.ts': 1,
  'packages/email/src/events/EmailSendFailed.ts': 1,
  'packages/fs/src/file-info.ts': 2,
  'packages/fs/src/interfaces.ts': 1,
  'packages/fs/src/local-provider.ts': 3,
  'packages/fs/src/temp-cleanup-strategy.ts': 1,
  'packages/http-socket/src/contract.ts': 3,
  'packages/http-socket/src/errors.ts': 2,
  'packages/http-socket/src/policies.ts': 1,
  'packages/http-socket/src/registry.ts': 1,
  'packages/http-swagger/src/openapi-builder.ts': 1,
  'packages/http-swagger/src/swagger-service.ts': 1,
  'packages/http/src/cache.ts': 2,
  'packages/http/src/configured-types.ts': 1,
  'packages/http/src/contract.ts': 1,
  'packages/http/src/idempotency/options.ts': 2,
  'packages/http/src/manifest-runtime-types.ts': 1,
  'packages/http/src/middlewares/Csrf.ts': 1,
  'packages/http/src/responses.ts': 1,
  'packages/http/src/route-args/FromForm.ts': 1,
  'packages/http/src/route-args/manifest-schema.ts': 2,
  'packages/http/src/route-builder.ts': 1,
  'packages/http/src/util/redact.ts': 1,
  'packages/intl-http/src/index.ts': 1,
  'packages/log-otlp/src/index.ts': 1,
  'packages/log/src/archive/strategies/CronLogArchiveStrategy.ts': 1,
  'packages/log/src/filters/MatchFilter.ts': 1,
  'packages/log/src/scalar-context.ts': 2,
  'packages/log/src/targets/ColoredConsoleTarget.ts': 1,
  'packages/manifest/src/hash.ts': 1,
  'packages/manifest/src/tenancy-diff.ts': 1,
  'packages/message-bus/src/bus.ts': 1,
  'packages/openapi/src/build.ts': 1,
  'packages/openapi/src/components.ts': 1,
  'packages/openapi/src/paths.ts': 1,
  'packages/openapi/src/responses.ts': 1,
  'packages/orm-cli/src/cli/MigrateCreate.ts': 1,
  'packages/orm-cli/src/cli/MigrateDiff.ts': 1,
  'packages/orm-cli/src/cli/MigrateStatus.ts': 1,
  'packages/orm-history/src/coverage.ts': 2,
  'packages/orm-history/src/current.ts': 1,
  'packages/orm-mssql/src/migration-lock.ts': 1,
  'packages/orm-mssql/src/statements.ts': 1,
  'packages/orm-mysql/src/index.ts': 1,
  'packages/orm-postgres/src/index.ts': 1,
  'packages/orm-sqlite/src/index.ts': 2,
  'packages/orm/src/builders/insert.ts': 1,
  'packages/orm/src/migration-guard.ts': 1,
  'packages/orm/src/migration-lock.ts': 2,
  'packages/orm/src/migration-runner.ts': 1,
  'packages/orm/src/migration-service.ts': 3,
  'packages/orm/src/migrator.ts': 1,
  'packages/orm/src/schema-diff/render-sql.ts': 1,
  'packages/orm/src/sql-helpers.ts': 1,
  'packages/privacy/src/audit-orm/reads.ts': 1,
  'packages/privacy/src/cli/output.ts': 1,
  'packages/privacy/src/erase.ts': 1,
  'packages/privacy/src/listener.ts': 1,
  'packages/privacy/src/per-tenant.ts': 1,
  'packages/privacy/src/plan.ts': 1,
  'packages/privacy/src/retention.ts': 1,
  'packages/privacy/src/rows.ts': 1,
  'packages/queue-amqp-transport/src/connection.ts': 1,
  'packages/reflection/src/index.ts': 3,
  'packages/replay/src/history-scan.ts': 1,
  'packages/scheduler/src/cli-support/SchedulerCommand.ts': 1,
  'packages/scheduler/src/cli-support/follow.ts': 2,
  'packages/scheduler/src/cli-support/params.ts': 2,
  'packages/scheduler/src/emit/emit.ts': 1,
  'packages/scheduler/src/registry/definitions.ts': 3,
  'packages/scheduler/src/run/RunContext.ts': 2,
  'packages/scheduler/src/run/RunEventWriter.ts': 1,
  'packages/scheduler/src/service/DefaultSchedulerService.ts': 2,
  'packages/scheduler/src/store/DefinitionSync.ts': 1,
  'packages/scheduler/src/store/ScheduleInstances.ts': 1,
  'packages/scheduler/src/time/spec.ts': 1,
  'packages/scheduler/src/tracking/ErrorTracker.ts': 1,
  'packages/scheduler/src/tracking/fingerprint.ts': 1,
  'packages/teams-http/src/http/request.ts': 1,
  'packages/teams/src/membership.ts': 1,
  'packages/teams/src/services/team-service.ts': 1,
  'packages/telemetry/src/health.ts': 1,
  'packages/telemetry/src/policies/TelemetryAccessPolicy.ts': 1,
  'packages/templates-handlebars/src/index.ts': 1,
  'packages/templates-xlsx/src/tabular.ts': 1,
  'packages/tenancy-http/src/resolvers.ts': 1,
  'packages/tenancy-orm/src/cli/support.ts': 1,
  'packages/tenancy-orm/src/lifecycle/announce.ts': 1,
  'packages/tenancy-orm/src/lifecycle/bridges.ts': 2,
  'packages/tenancy-orm/src/lifecycle/known-bridges.ts': 1,
  'packages/tenancy-orm/src/teams/acceptance.ts': 1,
  'packages/tenancy-orm/src/upsert.ts': 1,
  'packages/tenancy/src/fs.ts': 1,
  'packages/threading/src/identity.ts': 1,
  'packages/users-http/src/services/AccountGuard.ts': 1,
  'packages/users/src/actions.ts': 1,
  'packages/users/src/authn/rbac-role-source.ts': 1,
  'packages/users/src/workflow/signal-principal-factory.ts': 1,
  'packages/util/src/args.ts': 1,
  'packages/util/src/compile-cache.ts': 1,
  'packages/util/src/json.ts': 1,
  'packages/util/src/string.ts': 1,
  'packages/validation/src/manifest-source.ts': 1,
  'packages/validation/src/validator.ts': 1,
  'packages/workflow/src/lineage.ts': 1,
  'packages/workflow/src/policy.ts': 1,
};

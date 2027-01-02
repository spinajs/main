const COLLECTIONS = new Set(['Map', 'Set', 'WeakMap', 'WeakSet']);
const MUTATORS = new Set(['add', 'clear', 'delete', 'fill', 'pop', 'push', 'reverse', 'runExclusive', 'set', 'shift', 'sort', 'splice', 'unshift']);

/** `x = 1`, `x++`, `delete x`, `x.set()`, and the same on `x.y`. */
function isWritten(node) {
  const { parent } = node;
  if (parent.type === 'MemberExpression' && parent.object === node) {
    const isCall = parent.parent.type === 'CallExpression' && parent.parent.callee === parent;
    return isCall ? MUTATORS.has(parent.property.name) : isWritten(parent);
  }
  return (parent.type === 'AssignmentExpression' && parent.left === node) || parent.type === 'UpdateExpression' || (parent.type === 'UnaryExpression' && parent.operator === 'delete');
}

/** Module state is shared by every container of the process and outlives all of them. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      state: 'State lives on a service instance, not in the module.',
      instance: 'No container can replace this object. Make {{name}} a service and inject it.',
    },
  },
  create(context) {
    const { sourceCode } = context;
    const statics = [];
    const writtenFields = new Set();
    const statefulClasses = new Set();
    // A callback of a call, as in `NAMES.forEach((name) => ...)`, can run while the module loads.
    const runsLater = (node) => sourceCode.getAncestors(node).some(({ type, parent }) => /Function/.test(type) && parent.type !== 'CallExpression');

    /** `this.x = 1` in a method: a static one writes the field of the class, another one the state of the instance. */
    const writeThis = (node) => {
      const method = sourceCode.getAncestors(node).findLast(({ type }) => type === 'MethodDefinition');
      const owner = method?.parent.parent.id?.name;
      if (method?.static) writtenFields.add(`${owner}.${node.property.name}`);
      else if (method && method.kind !== 'constructor') statefulClasses.add(owner);
    };

    const checkConst = (variable, { node, parent }, classes) => {
      const { init } = node;
      const isExported = parent.parent.type === 'ExportNamedDeclaration' || variable.references.some(({ identifier }) => identifier.parent.type === 'ExportSpecifier');
      const isOpen = isExported || variable.references.some(({ identifier }) => isWritten(identifier));
      if (init?.type === 'NewExpression') {
        const { name } = init.callee;
        if (COLLECTIONS.has(name) && init.arguments.length === 0 && isOpen) return context.report({ node, messageId: 'state' });
        if (statefulClasses.has(name) || (isExported && classes.has(name))) return context.report({ node, messageId: 'instance', data: { name } });
      }
      if (/^(New|Array|Object)Expression$/.test(init?.type) && variable.references.some(({ identifier }) => isWritten(identifier) && runsLater(identifier))) context.report({ node, messageId: 'state' });
    };

    return {
      'PropertyDefinition[static=true]': (node) => statics.push(node),
      MemberExpression(node) {
        if (!isWritten(node) || !runsLater(node)) return;
        if (node.object.type === 'ThisExpression') writeThis(node);
        else if (node.object.type === 'Identifier') writtenFields.add(`${node.object.name}.${node.property.name}`);
      },
      'Program:exit'(program) {
        for (const node of statics) if (writtenFields.has(`${node.parent.parent.id?.name}.${node.key.name}`)) context.report({ node, messageId: 'state' });

        const { variables } = sourceCode.getScope(program).childScopes[0];
        const classes = new Set(variables.filter(({ defs }) => defs[0]?.type === 'ClassName').map(({ name }) => name));
        for (const variable of variables) {
          const [def] = variable.defs;
          if (def?.type !== 'Variable' || def.parent.declare) continue;
          if (def.parent.kind === 'let') context.report({ node: def.node, messageId: 'state' });
          else checkConst(variable, def, classes);
        }
      },
    };
  },
};

/** These packages run without a container. */
export const ignores = ['packages/{authz-verify,client,compiler,compiler-api,di,eslint-plugin-*,manifest,usage,util}/src/**'];

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/audit-http/src/middleware.ts': 1,
  'packages/audit-orm/src/own-tables.ts': 1,
  'packages/audit-orm/src/reads/rules.ts': 1,
  'packages/audit-orm/src/reads/select-list.ts': 1,
  'packages/audit-orm/src/seal/seal.ts': 1,
  'packages/audit-orm/src/ship/ship.ts': 1,
  'packages/audit/src/queue/hook.ts': 1,
  'packages/audit/src/queue/rules.ts': 3,
  'packages/audit/src/testing.ts': 5,
  'packages/authn-keys/src/jwk/keys.ts': 1,
  'packages/authn-keys/src/options/options.ts': 1,
  'packages/authn-orm/src/throttle/db-throttle.ts': 1,
  'packages/authn/src/contracts/session-state.ts': 1,
  'packages/authn/src/hooks.ts': 1,
  'packages/authn/src/schemas/fields.ts': 2,
  'packages/authz-http/src/access/decorators.ts': 1,
  'packages/authz-http/src/access/domain-resolver.ts': 1,
  'packages/authz-orm/src/changelog/db-changelog.ts': 1,
  'packages/authz-orm/src/host.ts': 1,
  'packages/authz-orm/src/registry.ts': 4,
  'packages/authz-rbac/src/admin/role-index.ts': 1,
  'packages/authz-replay/src/resources/streams.ts': 1,
  'packages/authz/src/admin/scope-attributes/handler.ts': 1,
  'packages/authz/src/conditions/functions.ts': 3,
  'packages/authz/src/contracts/filter.ts': 2,
  'packages/authz/src/engine/support/ids.ts': 1,
  'packages/authz/src/engine/support/misc.ts': 2,
  'packages/authz/src/engine/types.ts': 1,
  'packages/authz/src/fields/redact.ts': 1,
  'packages/authz/src/host/service.ts': 3,
  'packages/authz/src/schemas/compile.ts': 1,
  'packages/configuration-common/src/static-source.ts': 1,
  'packages/configuration-common/src/variables-common.ts': 3,
  'packages/configuration/src/ajv-plugins.ts': 1,
  'packages/configuration/src/config-files.ts': 2,
  'packages/configuration/src/configuration.ts': 3,
  'packages/configuration/src/manifest-runtime.ts': 3,
  'packages/configuration/src/manifest-source.ts': 1,
  'packages/configuration/src/options-schema.ts': 1,
  'packages/fs/src/interfaces.ts': 1,
  'packages/http-socket/src/access.ts': 2,
  'packages/http-socket/src/context.ts': 1,
  'packages/http-socket/src/contract.ts': 1,
  'packages/http-socket/src/errors.ts': 1,
  'packages/http-swagger/src/param-types.ts': 1,
  'packages/http/src/cache.ts': 1,
  'packages/http/src/cookie.ts': 1,
  'packages/http/src/lazy-modules.ts': 2,
  'packages/http/src/problem.ts': 1,
  'packages/http/src/reply-pipeline.ts': 1,
  'packages/http/src/response-methods/sse.ts': 1,
  'packages/http/src/route-args/FromHeaderArg.ts': 1,
  'packages/http/src/route-args/manifest-schema.ts': 1,
  'packages/http/src/route-index.ts': 1,
  'packages/internal-logger/src/index.ts': 4,
  'packages/log-common/src/index.ts': 5,
  'packages/log-common/src/perf.ts': 2,
  'packages/log-common/src/serializers.ts': 1,
  'packages/log/src/bootstrap.ts': 3,
  'packages/log/src/context.browser.ts': 1,
  'packages/log/src/context.ts': 1,
  'packages/log/src/log.ts': 1,
  'packages/orm-history/src/registry.ts': 1,
  'packages/orm-http/src/decorators.ts': 1,
  'packages/orm-http/src/dto-relation.ts': 1,
  'packages/orm-http/src/list-route-args.ts': 1,
  'packages/orm-http/src/model.ts': 1,
  'packages/orm-http/src/route-arg.ts': 1,
  'packages/orm-pglite/src/shared.ts': 1,
  'packages/orm-postgres/src/index.ts': 1,
  'packages/orm/src/builders/base.ts': 1,
  'packages/orm/src/builders/internal.ts': 2,
  'packages/orm/src/capture/middleware.ts': 2,
  'packages/orm/src/execution-build.ts': 1,
  'packages/orm/src/explain/execution.ts': 1,
  'packages/orm/src/explain/raw-sql.ts': 2,
  'packages/orm/src/extension-install.ts': 1,
  'packages/orm/src/model-extension.ts': 1,
  'packages/orm/src/model-hook-registry.ts': 3,
  'packages/orm/src/model-registry.ts': 1,
  'packages/orm/src/orm.ts': 1,
  'packages/orm/src/relation-registry.ts': 1,
  'packages/privacy/src/decorators.ts': 3,
  'packages/queue-templates-pdf/src/render.ts': 2,
  'packages/queue/src/outbox/migration.ts': 1,
  'packages/replay-orm/src/registry.ts': 1,
  'packages/scheduler/src/Scheduler.ts': 1,
  'packages/scheduler/src/decorators.ts': 2,
  'packages/scheduler/src/run/journal.ts': 1,
  'packages/scheduler/src/time/spec.ts': 1,
  'packages/telemetry-common/src/metrics.ts': 1,
  'packages/tenancy-orm/src/lifecycle/known-bridges.ts': 1,
  'packages/tenancy-orm/src/transaction.ts': 1,
  'packages/tenancy-tracing/src/bootstrap.ts': 1,
  'packages/tenancy-tracing/src/processor.ts': 1,
  'packages/tenancy/src/scope.ts': 1,
  'packages/threading/src/identity.ts': 1,
  'packages/threading/src/index.ts': 1,
  'packages/tracing/src/api.ts': 1,
  'packages/tracing/src/bootstrap.ts': 4,
  'packages/upload/src/http/upload-controller.ts': 1,
  'packages/validation/src/decorators.ts': 1,
  'packages/validation/src/exceptions/index.ts': 1,
  'packages/validation/src/manifest-source.ts': 1,
};

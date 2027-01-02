const ORM = '@spinajs/orm';

// Where an unknown count answers the same as 0. `=== 0` is not one of them: `undefined === 0` is false, which is the fault the rule is for.
function readsTheSame(node) {
  const { parent } = node;
  if (parent.type !== 'BinaryExpression' || parent.left !== node || typeof parent.right.value !== 'number') return false;
  return parent.operator === '>' ? parent.right.value === 0 : ['===', '!=='].includes(parent.operator) && parent.right.value !== 0;
}

/** A count the driver did not report is `undefined`, and `undefined === 0` is false: a write that changed nothing reads as success. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    fixable: 'code',
    messages: { byHand: 'Read the number of changed rows with `rowsAffected(result)` from @spinajs/orm: it gives 0 when the driver reports no number.' },
  },
  create: (context) => {
    const { sourceCode } = context;
    const fixOf = (node) => {
      const imported = sourceCode.ast.body.find((s) => s.type === 'ImportDeclaration' && s.source.value === ORM && s.importKind !== 'type')?.specifiers.filter((s) => s.type === 'ImportSpecifier');
      // Without an import of values from the ORM nothing says that the package may use it.
      if (!imported?.length || !readsTheSame(node)) return null;
      const call = (fixer) => fixer.replaceText(node, `rowsAffected(${sourceCode.getText(node.object)})`);
      return imported.some((s) => s.local.name === 'rowsAffected') ? call : (fixer) => [fixer.insertTextAfter(imported.at(-1), ', rowsAffected'), call(fixer)];
    };
    return {
      'MemberExpression[property.name="RowsAffected"]': (node) => context.report({ node: node.property, messageId: 'byHand', fix: fixOf(node) }),
      'VariableDeclarator > ObjectPattern > Property[key.name="RowsAffected"]': (node) => context.report({ node, messageId: 'byHand' }),
    };
  },
};

export const ignores = [
  // The packages that make the count.
  'packages/{orm,orm-sql,orm-sqlite,orm-mysql,orm-postgres,orm-pglite,orm-mssql}/src/**',
  // Both need to see that the driver reported no number.
  'packages/authn-token/src/service/token-service.ts',
  'packages/cache-orm/src/write-tags.ts',
  // Released migrations are never edited.
  'packages/authz-orm/src/migrations/AuthzScopeAttributeKey_2026_11_25_00_00_00.ts',
];

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/audit-orm/src/seal/prune.ts': 1,
  'packages/audit-orm/src/ship/outbox.ts': 2,
  'packages/audit-orm/src/table-reader.ts': 3,
  'packages/authn-orm/src/links/db-link-store.ts': 1,
  'packages/authn-orm/src/mfa/db-mfa-store.ts': 4,
  'packages/authn-orm/src/nonces/nonce-store.ts': 2,
  'packages/authn-orm/src/secrets/db-secret-store.ts': 2,
  'packages/authn-orm/src/throttle/db-throttle-store.ts': 5,
  'packages/authn-webauthn/src/store/orm.ts': 4,
  'packages/authz-abac/src/model/stores/db.ts': 1,
  'packages/authz-orm/src/ancestors/reparent.ts': 1,
  'packages/authz-orm/src/changelog/retention.ts': 1,
  'packages/authz-orm/src/scope-attributes/db-store.ts': 2,
  'packages/authz-rbac/src/admin/db/backend.ts': 1,
  'packages/authz-rbac/src/stores/db-link-store.ts': 2,
  'packages/authz-rbac/src/stores/version.ts': 1,
  'packages/configuration-http/src/write.ts': 1,
  'packages/idempotency/src/orm-store.ts': 6,
  'packages/orm-threading/src/index.ts': 4,
  'packages/privacy/src/erase.ts': 2,
  'packages/privacy/src/retention.ts': 2,
  'packages/queue/src/services/JobRetentionService.ts': 1,
  'packages/scheduler/src/Scheduler.ts': 1,
  'packages/scheduler/src/emit/emit.ts': 1,
  'packages/scheduler/src/retention/RetentionService.ts': 3,
  'packages/scheduler/src/run/cancel.ts': 1,
  'packages/scheduler/src/service/DefaultSchedulerService.ts': 3,
  'packages/scheduler/src/store/LeaseStore.ts': 10,
  'packages/scheduler/src/tracking/ErrorTracker.ts': 2,
  'packages/scheduler/src/tracking/HealthTracker.ts': 2,
  'packages/teams/src/invitations/service.ts': 1,
  'packages/tenancy-orm/src/models/TenantModel.ts': 1,
  'packages/tenancy-orm/src/states.ts': 1,
  'packages/users/src/actions.ts': 1,
  'packages/users/src/identity/sql.ts': 1,
  'packages/workflow/src/context.ts': 1,
  'packages/workflow/src/service.ts': 3,
  'packages/workflow/src/store.ts': 3,
};

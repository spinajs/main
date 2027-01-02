// A table name and a connection name say what the migration works on; `node:` and the two packages are what it is written with.
const ALLOWED_NAMES = /_(TABLES?|CONNECTION)$/;
const ALLOWED_SOURCES = /^(@spinajs\/(orm|exceptions)$|node:)/;

// data() and afterCommit() run when the schema is done, and an error class changes nothing in the database.
const runsBesideTheSchema = (node) =>
  node.type === 'ThrowStatement' || (node.type === 'MethodDefinition' && node.key.name === 'data') || (node.type === 'CallExpression' && node.callee.property?.name === 'afterCommit');

/** What a migration imports is part of it: a later edit there changes what a released migration does. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      import: 'A later change of "{{name}}" changes this migration, also when it is released. up() and down() use only the driver they get: write the value or the statement here. Work that needs a model goes to data().',
    },
  },
  create: ({ report, sourceCode }) => ({
    'ClassDeclaration:has(> Decorator[expression.callee.name="Migration"])'(migration) {
      const isUsed = (specifier) =>
        sourceCode.getDeclaredVariables(specifier)[0].references.some(({ identifier, isTypeReference }) => !isTypeReference && identifier !== migration.superClass && !sourceCode.getAncestors(identifier).some(runsBesideTheSchema));

      for (const node of sourceCode.ast.body.filter(({ type, source }) => type === 'ImportDeclaration' && !ALLOWED_SOURCES.test(source.value))) {
        for (const specifier of node.specifiers.filter(({ local }) => !ALLOWED_NAMES.test(local.name)).filter(isUsed)) report({ node: specifier, messageId: 'import', data: { name: specifier.local.name } });
      }
    },
  }),
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/authz-orm/src/migrations/AuthzChangeLogHorizon_2026_11_06_00_00_00.ts': 1,
  'packages/authz-orm/src/migrations/AuthzChangeLog_2026_11_04_00_00_00.ts': 1,
  'packages/authz-orm/src/migrations/AuthzScopeAttributeKey_2026_11_25_00_00_00.ts': 1,
  'packages/authz-replay/src/migrations/AuthzStateCoverage_2026_11_25_01_00_01.ts': 2,
  'packages/authz-replay/src/migrations/AuthzStateTrail_2026_11_25_01_00_00.ts': 3,
  'packages/authz-replay/src/migrations/fs/FsAclStateCoverage_2026_11_25_02_00_01.ts': 2,
  'packages/authz-replay/src/migrations/fs/FsAclStateTrail_2026_11_25_02_00_00.ts': 4,
  'packages/orm-history/src/migrations/OrmHistoryCoverage_2026_11_25_00_00_00.ts': 1,
  'packages/orm-history/src/migrations/OrmHistory_2026_11_16_00_00_00.ts': 2,
};

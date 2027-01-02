const ENGINE = '/^(orm-driver-\\w+|postgres(ql)?|pglite|mysql|mariadb|mssql|sqlite)$/i';
const CATALOG = /\b(information_schema|sqlite_master|sqlite_schema|pg_(catalog|class|index|indexes|constraint|attribute|namespace|tables)|sys\.(tables|columns|indexes|objects))\b|^\s*PRAGMA\s/i;

/** What differs per database engine has one place, the engine package: a check elsewhere is forgotten when an engine is added. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      engine: 'Do not ask which database engine this is. Ask the driver what it can do (`supportedFeatures()`) or take `SqlExpressions` or `IdentifierQuoter` from `driver.Container`; what is missing there goes on the driver.',
      catalog: 'Do not read the catalog of one database engine. Use `driver.schema()` (`tableExists`, `tableInfo`, `tableIndexes`); what is missing there goes on the driver.',
    },
  },
  create: (context) => ({
    [`:matches(BinaryExpression[operator=/^[!=]==?$/], SwitchCase, CallExpression[callee.property.name="includes"], MemberExpression[property.name="includes"] > ArrayExpression) > Literal[value=${ENGINE}]`]: (node) => context.report({ node, messageId: 'engine' }),
    'CallExpression[callee.name="sqlDialectOf"]': (node) => context.report({ node, messageId: 'engine' }),
    Literal: (node) => typeof node.value === 'string' && CATALOG.test(node.value) && context.report({ node, messageId: 'catalog' }),
    TemplateElement: (node) => CATALOG.test(node.value.raw) && context.report({ node, messageId: 'catalog' }),
  }),
};

export const ignores = [
  // The engine packages, and the tools that name engines: the app generator, the SQL checker and the engine comparison.
  'packages/{orm,orm-sql,orm-sqlite,orm-mysql,orm-postgres,orm-pglite,orm-mssql}/src/**',
  'packages/{create-spinajs,compiler,orm-conformance}/src/**',
  // Released migrations are never edited.
  'packages/authz-abac/src/migrations/AuthzAbacBinaryIds_2026_11_26_00_00_00.ts',
  'packages/authz-orm/src/migrations/AuthzResourceAncestorBinaryIds_2026_11_27_00_00_00.ts',
  'packages/authz-orm/src/migrations/AuthzScopeAttributeKey_2026_11_25_00_00_00.ts',
  'packages/authz-rbac/src/migrations/AuthzRbacBinaryIds_2026_11_26_00_00_00.ts',
  'packages/authz-rebac/src/migrations/AuthzRebacBinaryIds_2026_11_26_00_01_00.ts',
  'packages/authz-rebac/src/migrations/AuthzRebacSubjectIndex_2026_11_26_00_00_00.ts',
];

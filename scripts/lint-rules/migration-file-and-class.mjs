const STAMP = /_\d{4}(_\d\d){5}$/;
const isDecorated = (node) => node.decorators.some(({ expression }) => expression.callee?.name === 'Migration');

// Elsewhere a class without both is a base class: an application adds the connection and the date in a subclass of its own.
const isMigration = (node, inFolder) => node.type === 'ClassDeclaration' && !node.abstract && (isDecorated(node) || STAMP.test(node.id?.name) || (inFolder && node.superClass?.name === 'OrmMigration'));

/** A migration is found by its folder and ordered by the date in its class name; the file carries the same name. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      decorator: '"{{name}}" has no @Migration(connection), so it never runs.',
      name: '"{{name}}" does not end in the date form _YYYY_MM_DD_HH_MM_SS that orders the migrations.',
      folder: 'Move "{{name}}" to src/migrations/, or to a subfolder of it when the application opts in to it.',
      file: 'Put "{{name}}" alone in a file with its name.',
    },
  },
  create: (context) => ({
    Program(program) {
      const path = context.filename.replaceAll('\\', '/');
      // `Name_2026_01_01_00_00_00.dev.ts` runs only in that environment.
      const file = path.split('/').pop().split('.')[0];
      const inFolder = path.includes('/src/migrations/');

      for (const node of program.body.map((statement) => statement.declaration ?? statement).filter((n) => isMigration(n, inFolder))) {
        const name = node.id?.name;
        const report = (messageId) => context.report({ node: node.id ?? node, messageId, data: { name } });
        if (!isDecorated(node)) report('decorator');
        if (!STAMP.test(name)) report('name');
        if (!inFolder) report('folder');
        if (file !== name) report('file');
      }
    },
  }),
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/tenancy-orm/src/custom-fields/migration.ts': 2,
  'packages/tenancy-orm/src/teams/migration.ts': 2,
};

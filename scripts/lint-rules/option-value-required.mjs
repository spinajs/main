const property = (object, name) => object.properties.find((p) => p.key?.name === name)?.value;

/** Commander gives `true`, not a string, for `--name [name]` without a value. */
export const rule = {
  meta: {
    type: 'problem',
    fixable: 'code',
    schema: [],
    messages: { optional: '"{{flags}}" gives `true`, not a string, when the value is missing. Write <value>; if the option works without one, say what it then means with `preset` in the object form of @Option.' },
  },
  create: (context) => ({
    'Decorator > CallExpression[callee.name="Option"]'({ arguments: [first] }) {
      const object = first?.type === 'ObjectExpression';
      const flags = object ? property(first, 'flags') : first;
      if (typeof flags?.value !== 'string' || !/\[[^\]]+\]$/.test(flags.value) || (object && property(first, 'preset'))) return;
      const text = context.sourceCode.getText(flags);
      context.report({ node: flags, messageId: 'optional', data: { flags: flags.value }, fix: (fixer) => fixer.replaceText(flags, text.replace(/\[([^\]]+)\](.)$/, '<$1>$2')) });
    },
  }),
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/email/src/cli/SendEmail.ts': 10,
  'packages/orm-cli/src/cli/MigrateCreate.ts': 4,
  'packages/orm-cli/src/cli/MigrateDiff.ts': 1,
  'packages/orm-cli/src/cli/MigrateDown.ts': 2,
  'packages/orm-cli/src/cli/MigrateResolve.ts': 1,
  'packages/orm-cli/src/cli/MigrateSeed.ts': 2,
  'packages/orm-cli/src/cli/MigrateStatus.ts': 1,
  'packages/orm-cli/src/cli/MigrateUp.ts': 2,
  'packages/templates-image/src/cli/render-image.ts': 6,
  'packages/templates-pdf/src/cli/render-pdf.ts': 4,
  'packages/templates/src/cli/render.ts': 3,
};

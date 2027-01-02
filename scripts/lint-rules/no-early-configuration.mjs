const LOAD = "CallExpression[callee.property.name='resolve'][arguments.0.name='Configuration']";
const BOOT = "ClassDeclaration[superClass.name='Bootstrapper'] MethodDefinition[key.name='bootstrap']";

/** The configuration reads its sources once, when it loads: a source that a later bootstrapper registers is not read. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      early: "A bootstrapper that loads Configuration shuts out the configuration sources of the bootstrappers after it. Wait for it: this.Container.once('di.resolved.Configuration', ...), as packages/telemetry-otel/src/bootstrap.ts does.",
    },
  },
  create: (context) => {
    const functionOf = (node) => context.sourceCode.getAncestors(node).findLast(({ type }) => type.includes('Function'));
    // A callback inside bootstrap() runs later.
    const atBoot = (node) => functionOf(node).parent.type === 'MethodDefinition';
    const loaders = new Set();
    const calls = [];

    return {
      [LOAD]: (node) => loaders.add(functionOf(node)?.id?.name),
      [`${BOOT} ${LOAD}`]: (node) => atBoot(node) && context.report({ node, messageId: 'early' }),
      [`${BOOT} CallExpression[callee.type='Identifier']`]: (node) => atBoot(node) && calls.push(node),
      'Program:exit': () => calls.filter(({ callee }) => loaders.has(callee.name)).forEach((node) => context.report({ node, messageId: 'early' })),
    };
  },
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/authn-keys/src/jws/register.ts': 1,
  'packages/authn-oidc/src/bootstrap.ts': 1,
  'packages/telemetry/src/bootstrap.ts': 1,
};

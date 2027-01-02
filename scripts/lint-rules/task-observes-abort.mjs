const TASK = "ClassDeclaration:matches([superClass.name='ScheduledTask'], :has(> Decorator[expression.callee.name='Schedule']))";

// step() refuses to start after an abort; currentRunContext() gives the same context as the argument.
const OBSERVERS = new Set(['signal', 'step', 'currentRunContext']);

/** A scheduled task stops when its run is cancelled, times out, loses its lease or the process shuts down. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { signal: 'This task goes on after a timeout, a cancel or a shutdown. Pass ctx.signal to the work and call signal.throwIfAborted() in its loop, or split the work into ctx.step() calls.' },
  },
  create: (context) => ({
    [`${TASK} > ClassBody > MethodDefinition[key.name='execute']`](node) {
      const { sourceCode } = context;
      if (sourceCode.getTokens(node).some(({ type, value }) => type === 'Identifier' && OBSERVERS.has(value))) return;

      // `work(ctx)` leaves it to work(), unless the type says that the signal was taken out: `Pick<RunContext, 'result'>`.
      const [ctx] = node.value.params;
      const isWhole = ctx?.typeAnnotation?.typeAnnotation.typeName?.name !== 'Pick';
      const isPassedOn = sourceCode.getDeclaredVariables(node.value).some(({ references }) => references.some(({ identifier }) => identifier.parent.type === 'CallExpression' && identifier.parent.arguments.includes(identifier)));
      if (!isWhole || !isPassedOn) context.report({ node: node.key, messageId: 'signal' });
    },
  }),
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/audit-orm/src/scheduler.ts': 3,
  'packages/authz-orm/src/scheduler.ts': 1,
  'packages/cache-orm/src/scheduler.ts': 1,
  'packages/email-verification/src/scheduler.ts': 1,
  'packages/privacy/src/scheduler.ts': 1,
  'packages/privacy/src/tenancy/scheduler.ts': 1,
};

const TASK = "ClassDeclaration[abstract!=true]:matches([superClass.name='ScheduledTask'], :has(> Decorator[expression.callee.name='Schedule']))";

/** No user stands behind a schedule, so the class says why its work needs none. `spinajs doctor` asks an application for the same (AUTHZ009). */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { reason: "A schedule runs without a user. Say why it may, for example @SystemTask('prunes the change log'), from @spinajs/util." },
  },
  create: (context) => ({
    [`${TASK}:not(:has(> Decorator[expression.callee.name='SystemTask']))`]: (node) => context.report({ node: node.id ?? node, messageId: 'reason' }),
  }),
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/audit-orm/src/scheduler.ts': 3,
  'packages/authz-orm/src/scheduler.ts': 1,
  'packages/cache-orm/src/scheduler.ts': 1,
  'packages/idempotency-scheduler/src/sweep.ts': 1,
  'packages/privacy/src/scheduler.ts': 1,
  'packages/privacy/src/tenancy/scheduler.ts': 1,
  'packages/scheduler/src/retention/SchedulerRetentionTask.ts': 1,
  'packages/upload/src/scheduler.ts': 1,
};

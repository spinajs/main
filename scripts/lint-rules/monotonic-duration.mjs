const WALL = /^(Date\.now\(\)|new Date\(\)|DateTime\.now\(\))(\.(getTime|toMillis)\(\))?$/;
// A column such as `started_at` does not match: a stored time is compared with the wall clock.
const STARTED = /(^|[a-z])(start|started|opened|connected)(At)?$/i;
const LIMIT = /^(deadline|deadlineAt|until|stopAt)$/i;

const nameOf = (node) => node?.property?.name ?? node?.name;
const withoutGetTime = (node) => (node.callee?.property?.name === 'getTime' ? node.callee.object : node);

/** The wall clock is corrected while the process runs, so only `performance.now()` and timers measure how long something took. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      duration:
        'The wall clock can jump, which makes this duration wrong or negative. Only for a dashboard: Perf.measure() of @spinajs/log-common. To limit a wait: Deadline or withTimeout() of @spinajs/util. When the code needs the number: take both times from performance.now().',
    },
  },
  create: (context) => {
    const isWall = (node) => WALL.test(context.sourceCode.getText(node));
    const readsWall = (node) =>
      isWall(node) || (node.type === 'Identifier' && context.sourceCode.getScope(node).references.find((r) => r.identifier === node)?.resolved?.references.some((r) => r.writeExpr && isWall(r.writeExpr)));
    const check = (node, end, start) => {
      if (readsWall(end) && (STARTED.test(nameOf(start)) || readsWall(start))) context.report({ node, messageId: 'duration' });
    };

    return {
      "BinaryExpression[operator='-']": (node) => check(node, node.left, withoutGetTime(node.right)),
      "CallExpression[callee.property.name='diff'][arguments.length>0]": (node) => check(node, node.callee.object, node.arguments[0]),
      "BinaryExpression[operator='+']"(node) {
        const { parent } = node;
        const target = parent.id ?? parent.key ?? (parent.type === 'AssignmentExpression' ? parent.left : undefined);
        if (readsWall(node.left) && LIMIT.test(nameOf(target))) context.report({ node, messageId: 'duration' });
      },
    };
  },
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/audit-orm/src/ship/ship.ts': 1,
  'packages/authz-ir/src/replay/replay.ts': 1,
  'packages/authz-replay/src/cli/commands/replay.ts': 1,
  'packages/authz-replay/src/decision-replay.ts': 1,
  'packages/fs-onedrive/src/index.ts': 1,
  'packages/http-socket-client/src/commands.ts': 1,
  'packages/http-socket-client/src/streams.ts': 1,
  'packages/http/src/middlewares/AccessLog.ts': 1,
  'packages/http/src/middlewares/PerfRollup.ts': 1,
  'packages/http/src/middlewares/ServerTiming.ts': 1,
  'packages/http/src/middlewares/SlowRequestWarning.ts': 1,
  'packages/orm-threading/src/index.ts': 1,
  'packages/orm/src/migration-lock.ts': 1,
  'packages/queue-stomp-transport/src/stomp-connection.ts': 1,
  'packages/replay-orm/src/cli/base.ts': 1,
  'packages/scheduler/src/cli-support/follow.ts': 1,
  'packages/telemetry/src/controllers/Telemetry.ts': 1,
  'packages/telemetry/src/endpoints.ts': 1,
  'packages/telemetry/src/health.ts': 3,
  'packages/templates-puppeteer/src/progress.ts': 1,
  'packages/tracing/src/testing.ts': 1,
  'packages/util/src/resilience/strategies/circuitBreaker.ts': 1,
};

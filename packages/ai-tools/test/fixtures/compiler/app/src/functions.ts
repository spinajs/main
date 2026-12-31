import { defineAiTool, defineAiTool as tool } from '@spinajs/ai-tools';

const REPORT = 'ops.report';

export const ping = defineAiTool({
  name: 'ops.ping',
  description: 'Answers pong.',
  effect: 'read',
  access: { public: 'a liveness probe returns no data' },
  output: { type: 'string' },
  run: async () => 'pong',
});

const report = tool({ name: REPORT, effect: 'read', access: { permission: 'report:read', resource: { type: 'report', id: 'monthly' } }, run: async () => 0 });
export { report };

import { defineAiTool, defineAiTool as tool } from '@spinajs/ai-tools';

const REPORT = 'ops.report';
const TEXT = { $id: 'text', type: 'string' };

export const ping = defineAiTool({
  name: 'ops.ping',
  description: 'Answers pong.',
  effect: 'read',
  access: { public: 'a liveness probe returns no data' },
  output: TEXT,
  async run() {
    return 'pong';
  },
});

const report = tool({ name: REPORT, effect: 'read', access: { permission: 'report:read', resource: { type: 'report', id: 'monthly' } }, output: TEXT, run: async () => '' });
export { report };

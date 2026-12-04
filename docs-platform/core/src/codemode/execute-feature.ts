import type { CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';

import type { DocsFeature, DocsFeatureContext } from '../server/feature.ts';
import { executeDescription } from './api-declaration.ts';
import { DocsFacade } from './docs-facade.ts';
import { EXECUTE_LIMITS, type ExecuteLimits } from './limits.ts';
import { formatOutcome, formatProgramError, type ToolText } from './outcome.ts';
import type { CodeRunner } from './runner.ts';
import { prepareProgram } from './validate-code.ts';

export interface ExecuteFeatureOptions {
  runnerFor(docs: DocsFacade, context: DocsFeatureContext): CodeRunner;
  limits?: ExecuteLimits;
}

const inputSchema = z.object({
  code: z.string().describe('Body of an async function. `docs` and `console` are in scope; return a JSON-serialisable value.'),
});

export function createExecuteFeature(options: ExecuteFeatureOptions): DocsFeature {
  const limits = options.limits ?? EXECUTE_LIMITS;
  return {
    name: 'execute',
    register(server, context) {
      server.registerTool(
        'execute',
        {
          title: 'Run JavaScript against the SpinaJS docs',
          description: executeDescription(limits),
          inputSchema,
          annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        },
        async ({ code }) => {
          const program = prepareProgram(code, limits.maxCodeChars);
          if (!program.ok) return toolResult(formatProgramError(program));
          // A facade per call: a docs rebuild reaches the next call and never changes a running one.
          const outcome = await options.runnerFor(new DocsFacade(context.store), context).run(program);
          return toolResult(formatOutcome(outcome, program.lineOffset, limits));
        },
      );
    },
  };
}

function toolResult(text: ToolText): CallToolResult {
  return { content: text.content, ...(text.isError === true ? { isError: true } : {}) };
}

import type { QueueMessageEntry } from '@spinajs/manifest';
import { decoratedClasses, type Extractor } from '../context.js';
import { findDecorator, literalValue } from '../decorators.js';

export const extractQueueMessages: Extractor<QueueMessageEntry> = (ctx, file) => {
  const out: QueueMessageEntry[] = [];
  for (const { node: st, decorator: d } of decoratedClasses(file, (node) => findDecorator(node, 'Job') ?? findDecorator(node, 'Event'), true)) {
    out.push({
      className: st.name.text,
      kind: d.name === 'Job' ? 'job' : 'event',
      payload: ctx.typeRef(ctx.checker.getTypeAtLocation(st), st),
      options: (literalValue(d.args[0], ctx) ?? {}) as Record<string, unknown>,
      source: ctx.sourceRef(st),
    });
  }
  return out;
};

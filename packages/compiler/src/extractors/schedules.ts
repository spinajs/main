import type { ScheduleEntry } from '@spinajs/manifest';
import { decoratedClasses, type Extractor } from '../context.js';
import { findDecorator, literalValue } from '../decorators.js';
import { stringArg } from './string-arg.js';

export const extractSchedules: Extractor<ScheduleEntry> = (ctx, file) => {
  const out: ScheduleEntry[] = [];
  for (const { node: st, decorator: d } of decoratedClasses(file, (node) => findDecorator(node, 'Schedule'))) {
    out.push({
      name: stringArg(d.args[0], ctx, st.name.text),
      className: st.name.text,
      options: (literalValue(d.args[1], ctx) ?? {}) as Record<string, unknown>,
      source: ctx.sourceRef(st),
    });
  }
  return out;
};

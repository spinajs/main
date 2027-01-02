/** A span attribute is written with its constant, so a renamed key fails to compile instead of splitting the traces. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { literal: "Write '{{name}}' as a SpinaAttr constant of @spinajs/tracing. When the key is missing there, add it." },
  },
  create: (context) => ({
    // Three parts: a Postgres setting such as 'spina.tenant' has two.
    'Literal[value=/^spina\\.\\w+\\.\\w+$/]': (node) => context.report({ node, messageId: 'literal', data: { name: node.value } }),
  }),
};

// The second one cannot import tracing, which loads the trace SDK; a test keeps its keys equal.
export const ignores = ['packages/tracing/src/**', 'packages/cache/src/trace.ts'];

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/telemetry-otel/src/decision-log.ts': 11,
};

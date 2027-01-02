/** process.exit() drops the log lines that a target still buffers and cuts open connections. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { exit: 'This signal handler exits while services still hold log lines and connections. Use onShutdown(() => DI.dispose()) of @spinajs/util, or call DI.dispose() before process.exit().' },
  },
  create: (context) => {
    // Log.flushAll(), or an own function around it with a time limit, saves the log lines: docs/log asks for no more.
    const cleans = ({ callee }) => /^flush/.test(callee.property?.name ?? callee.name) || (callee.property?.name === 'dispose' && /^(DI|container)$/i.test(callee.object.name ?? callee.object.property?.name));
    const handlers = [];
    const inHandler = (node) => handlers.findLast((handler) => context.sourceCode.getAncestors(node).includes(handler.node));

    return {
      "CallExpression[callee.object.name='process'][callee.property.name=/^(on|once)$/]"(node) {
        // `for (const signal of [...]) process.once(signal, ...)` names no event.
        if (node.arguments[0].type !== 'Literal' || node.arguments[0].value.startsWith('SIG')) handlers.push({ node, exits: false, cleans: false });
      },
      CallExpression(node) {
        const handler = inHandler(node);
        if (!handler) return;
        handler.cleans ||= cleans(node);
        handler.exits ||= node.callee.object?.name === 'process' && node.callee.property.name === 'exit';
      },
      'Program:exit': () => handlers.filter((handler) => handler.exits && !handler.cleans).forEach(({ node }) => context.report({ node, messageId: 'exit' })),
    };
  },
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = { 'packages/queue-templates-pdf/src/render-worker.ts': 1 };

/** What a variable was declared with; the node itself when it is no variable. */
const valueOf = (context, node) => {
  const variable = node?.type === 'Identifier' && context.sourceCode.getScope(node).references.find((r) => r.identifier === node)?.resolved;
  const value = variable ? variable.defs[0]?.node.init : node;
  return value?.type === 'AwaitExpression' ? value.argument : value;
};

/** A remote provider stores the file after 'finish', so an upload that fails then is lost without an error. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { close: "The file is stored on 'close', not on 'finish', and pipeline() does not wait for it. Use `await pipeToClose([source], target)` of @spinajs/fs, or `await once(target, 'close')` of node:events." },
  },
  create: (context) => {
    const isWriteStream = (node) => valueOf(context, node)?.callee?.property?.name === 'writeStream';
    return {
      'CallExpression[callee.name="pipeline"]'(node) {
        if (isWriteStream(node.arguments.at(-1))) context.report({ node, messageId: 'close' });
      },
      'CallExpression[callee.property.name=/^(on|once)$/][arguments.0.value="finish"]'(node) {
        if (isWriteStream(node.callee.object)) context.report({ node, messageId: 'close' });
      },
    };
  },
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/fs-onedrive/src/index.ts': 1,
  'packages/fs-s3/src/index.ts': 1,
};

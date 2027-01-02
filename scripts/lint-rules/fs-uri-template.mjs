const nameOf = (call) => call.callee.property?.name ?? call.callee.name ?? '';

/** `download()`, also behind `await` or in a branch of `a ? b : c`. */
const isDownload = (node) => {
  if (node?.type === 'AwaitExpression') return isDownload(node.argument);
  if (node?.type === 'ConditionalExpression') return isDownload(node.consequent) || isDownload(node.alternate);
  return node?.type === 'CallExpression' && nameOf(node) === 'download';
};

/** On a remote provider every `download()` has a new name, and the name is the key of the compiled template: each render adds one to a cache that never evicts. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      uri: '"{{name}}" is the path of a download. Render `fs://<provider>/<path>` instead (`fs://${provider.Name}/${path}`): Templates reads the file itself and compiles it once.',
    },
  },
  create: (context) => {
    const { sourceCode } = context;
    const fields = new Set();

    const isDownloaded = (node) => {
      if (node.type === 'MemberExpression') return fields.has(sourceCode.getText(node));
      if (node.type !== 'Identifier') return isDownload(node);
      const variable = sourceCode.getScope(node).references.find(({ identifier }) => identifier === node)?.resolved;
      // `provider.download(path).then((file) => ...)`
      const then = variable?.defs[0]?.type === 'Parameter' ? variable.defs[0].node.parent : undefined;
      return (then?.type === 'CallExpression' && nameOf(then) === 'then' && isDownload(then.callee.object)) || variable?.references.some(({ writeExpr }) => isDownload(writeExpr));
    };

    return {
      'AssignmentExpression[left.type="MemberExpression"]'({ left, right }) {
        if (isDownload(right)) fields.add(sourceCode.getText(left));
      },
      'CallExpression[arguments.length>0]'(node) {
        const [template] = node.arguments;
        // `_render` and `htmlResponse` of @spinajs/http hand the path on to Templates
        if (/^(_?render(ToFile)?|compile(ToFile)?|htmlResponse)$/.test(nameOf(node)) && isDownloaded(template)) context.report({ node: template, messageId: 'uri', data: { name: sourceCode.getText(template) } });
      },
    };
  },
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/email-smtp-transport/src/index.ts': 1,
  'packages/http/src/response-methods/template.ts': 1,
  'packages/http/src/responses.ts': 3,
};

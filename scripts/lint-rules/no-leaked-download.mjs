const isFunction = (node) => /Function/.test(node.type);
const nameOf = (fn) => fn.id?.name ?? fn.parent.key?.name ?? fn.parent.id?.name ?? '';

/** On a remote provider `download()` makes a copy on the local disk, one per call, and only the caller can remove it. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      leak: '{{name}}() makes a temporary copy when the provider is remote, and nothing here removes it. Take the content with read() or readStream(), or render the template as `fs://<provider>/<path>`. Only for a provider that is always remote: withLocalCopies() of @spinajs/fs.',
    },
  },
  create: (context) => ({
    'CallExpression:matches([callee.name=/^(download|resolveLocalPath)$/], [callee.property.name=/^(download|resolveLocalPath)$/])'(node) {
      const outer = context.sourceCode.getAncestors(node).find(isFunction);
      if (outer) {
        // A function named after the download hands the path on: its callers are checked.
        if (/^(download|resolveLocalPath)/.test(nameOf(outer))) return;
        if (/\b(rm|unlink)\(/.test(context.sourceCode.getText(outer))) return;
      }
      context.report({ node, messageId: 'leak', data: { name: node.callee.name ?? node.callee.property.name } });
    },
  }),
};

/** They implement `download()`. */
export const ignores = ['packages/{fs,fs-s3,fs-ftp,fs-onedrive}/src/**', 'packages/tenancy/src/fs.ts'];

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/email-smtp-transport/src/index.ts': 2,
  'packages/http/src/response-methods/template.ts': 2,
  'packages/http/src/responses.ts': 3,
  'packages/templates-pug/src/index.ts': 1,
  'packages/templates-xlsx/src/index.ts': 1,
};

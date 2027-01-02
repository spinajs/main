const SOURCE = 'CallExpression:matches([callee.name="createReadStream"], [callee.property.name=/^(createReadStream|readStream)$/])';
const PIPED = 'CallExpression[callee.property.name="pipe"] > MemberExpression.callee';

/** `pipe()` does not pass a read error on, and nobody can listen to a source made inside the expression: the error ends the process. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { pipe: 'Nothing handles a read error of this stream. Use `await pipeline(source, target)` of node:stream/promises, or pipeToClose([source], target) of @spinajs/fs when the target is a writeStream() of a provider.' },
  },
  create: (context) => ({
    [`${PIPED} > ${SOURCE}.object, ${PIPED} > AwaitExpression.object > ${SOURCE}`]: (node) => context.report({ node, messageId: 'pipe' }),
  }),
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/http/src/route-args/FromForm.ts': 1,
};

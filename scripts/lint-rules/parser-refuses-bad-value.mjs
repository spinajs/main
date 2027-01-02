const NUMBER = new Set(['Number', 'parseInt', 'parseFloat']);

const isNumber = (node) => NUMBER.has(node?.name) || (node?.type === 'MemberExpression' && node.object.name === 'Number' && NUMBER.has(node.property.name));
const isCommand = (node) => node.type === 'ClassDeclaration' && node.decorators.some(({ expression }) => expression.callee?.name === 'Command');
const property = (object, name) => object.properties.find((p) => p.key?.name === name)?.value;

/** What a bad value becomes in a converter that cannot refuse it; undefined when it can, or is a named function. */
function accepts(parser) {
  if (isNumber(parser)) return 'NaN';
  if (parser?.type !== 'ArrowFunctionExpression') return undefined;
  const result = parser.body.type === 'ConditionalExpression' ? parser.body.test : parser.body;
  if (result.type === 'CallExpression' && isNumber(result.callee)) return 'NaN or a part of it';
  return result.type === 'BinaryExpression' && [result.left.value, result.right.value].includes('true') ? 'false' : undefined;
}

/** `rbac:user-ban 7 yes` removed the ban and `2h` banned for 2 minutes: the command ran with a value nobody gave. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      accepts: 'A bad value becomes {{result}} and the command runs with it. Use `choices`, or a parser that throws InvalidArgumentError from @spinajs/cli.',
      late: '"{{option}}" is converted too late to refuse a bad value. Give its @Option a parser that throws InvalidArgumentError from @spinajs/cli.',
    },
  },
  create: (context) => ({
    'Decorator > CallExpression[callee.name=/^(Option|Argument)$/]'({ arguments: args }) {
      const object = args[0]?.type === 'ObjectExpression' ? args[0] : undefined;
      const parser = object ? property(object, 'parser') : args[4];
      const result = object && property(object, 'choices') ? undefined : accepts(parser);
      if (result) context.report({ node: parser, messageId: 'accepts', data: { result } });
    },
    'CallExpression[arguments.0.object.name="options"]'(node) {
      if (isNumber(node.callee) && context.sourceCode.getAncestors(node).some(isCommand)) context.report({ node, messageId: 'late', data: { option: context.sourceCode.getText(node.arguments[0]) } });
    },
  }),
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/email/src/cli/SendEmail.ts': 2,
  'packages/templates-image/src/cli/render-image.ts': 3,
  'packages/templates-pdf/src/cli/render-pdf.ts': 1,
  'packages/users/src/cli/ActivateUser.ts': 1,
  'packages/users/src/cli/BanUser.ts': 2,
};

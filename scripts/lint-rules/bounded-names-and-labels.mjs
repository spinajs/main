// The last name of a value that grows with users, rows or requests. `req.route.path` is the template of the route: a fixed list.
const GROWS = /(^|[._])(id|uuid|email|ip|url|token|sql|message|stack|tenant|user|principal|session)$|[a-z](Id|Uuid|Email|Ip|Url|Token|Message)$|(?<!route\??)(^|\.)path$/;

const NAMED = "CallExpression:matches([callee.object.name='Perf'], [callee.name='withSpan'], [callee.property.name='startSpan'], [callee.property.name='defineMetrics'])";
const LABELS = [
  'CallExpression[callee.property.name=/^(inc|dec|observe|startTimer|labels)$/] > ObjectExpression.arguments:first-child > Property',
  // With one argument it is the `set()` of a query builder.
  "CallExpression[callee.property.name='set'][arguments.length=2] > ObjectExpression.arguments:first-child > Property",
  "CallExpression[callee.object.name='Perf'][callee.property.name=/^(count|value)$/] > ObjectExpression > Property",
  "CallExpression[callee.object.name='Perf'] > ObjectExpression > Property[key.name='labels'] > ObjectExpression > Property",
].join(', ');
const ERROR_IN_SPAN = [
  "CallExpression[callee.property.name='recordException']",
  'CallExpression[callee.property.name=/^set(Status|Attributes?)$/] MemberExpression[property.name=/^(message|stack)$/]',
  "CallExpression[callee.property.name=/^set(Status|Attributes?)$/] CallExpression[callee.name='errorMessage']",
].join(', ');

const partsOf = (node) => {
  if (node.type === 'TemplateLiteral') return node.expressions;
  if (node.type === 'LogicalExpression' || (node.type === 'BinaryExpression' && node.operator === '+')) return [node.left, node.right];
  if (node.type === 'ConditionalExpression') return [node.consequent, node.alternate];
  return node.type === 'CallExpression' && node.callee.name === 'String' ? node.arguments : [];
};

/** The metrics backend keeps a series for every name and label value it ever saw, and exports what they hold as it is. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      grows: '"{{part}}" gives a new name or label for each user, row or request. Use a fixed name, and a label from a short list such as the route template; an id goes into an attribute of a span.',
      errorText: 'The text of an error can hold user data, and a span is exported as it is. Use markSpanErrorType(span, error) of @spinajs/tracing.',
    },
  },
  create: (context) => {
    const growing = (node) => {
      const text = context.sourceCode.getText(node);
      const isName = ['Identifier', 'MemberExpression', 'ChainExpression'].includes(node.type);
      if ((isName && GROWS.test(text)) || node.callee?.name === 'errorMessage') return text;
      return partsOf(node).map(growing).find(Boolean);
    };
    const check = (node, part = growing(node)) => part && context.report({ node, messageId: 'grows', data: { part } });

    return {
      [`${NAMED} > .arguments:first-child`]: (node) => check(node),
      "CallExpression[callee.property.name='defineMetrics'] Property[key.name='name']": (node) => check(node.value),
      [LABELS]: (node) => check(node.value),
      "Property[key.name='labelNames'] Literal": (node) => check(node, GROWS.test(node.value) && node.value),
      [ERROR_IN_SPAN]: (node) => context.report({ node, messageId: 'errorText' }),
    };
  },
};

// It defines markSpanError(), for an error whose text holds no user data.
export const ignores = ['packages/tracing/src/api.ts'];

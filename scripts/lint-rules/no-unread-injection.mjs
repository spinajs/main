const SERVICES = new Set(['Autoinject', 'LazyInject']);
const VALUES = new Set(['Config', 'Logger']);

const hasDecorator = (node, names) => node.decorators.some(({ expression }) => names.has(expression.callee?.name));
// `@Autoinject(Orm)` is how a service that queries models starts the Orm first (docs/orm/03-model-api.md).
const injectsOrm = (node) => node.decorators.some(({ expression }) => expression.arguments?.[0]?.name === 'Orm');

// A public property, one of an abstract class, and an override have readers in other files. A base class may also read
// the options or the logger that its subclass declares.
const readElsewhere = (node) => {
  const owner = node.parent.parent;
  return !['protected', 'private'].includes(node.accessibility) || node.override || owner.abstract || (owner.superClass && !hasDecorator(node, SERVICES));
};

/** Finds an injected property that nothing reads: a leftover, or a workaround for something else. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { unread: 'Nothing reads the injected property "{{name}}". Delete it.' },
  },
  create: (context) => {
    const injected = [];
    const read = new Set();
    return {
      PropertyDefinition(node) {
        if ((hasDecorator(node, SERVICES) || hasDecorator(node, VALUES)) && !injectsOrm(node) && !readElsewhere(node)) injected.push(node);
      },
      'MemberExpression[computed=false] > Identifier.property': (node) => read.add(node.name),
      'MemberExpression[computed=true] > Literal.property': (node) => read.add(node.value),
      'ObjectPattern > Property > Identifier.key': (node) => read.add(node.name),
      'Program:exit'() {
        for (const node of injected.filter(({ key }) => !read.has(key.name))) context.report({ node, messageId: 'unread', data: { name: node.key.name } });
      },
    };
  },
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/authn-local/src/strategy.ts': 1,
  'packages/authn/src/service/default-authn-service.ts': 1,
  'packages/http/src/server.ts': 1,
  'packages/orm-http/src/index.ts': 1,
  'packages/validation/src/validator.ts': 1,
};

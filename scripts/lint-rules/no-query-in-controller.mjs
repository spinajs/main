import { isController } from '../lint-controllers.mjs';

// Static members of a model that read or write rows. Not `all`: Promise.all().
const QUERIES = /^(query|select|where|whereExists|whereNotExists|insert|insertOrUpdate|update|destroy|create|get|getOrFail|getOrNew|getOrCreate|find|findOrFail|first|last|count|exists)$/;

// `User` or `userModel()`; a constant such as `NAMES` is no model.
const isModel = (node) => (node.type === 'Identifier' ? /^[A-Z]\w*[a-z]/.test(node.name) && !(node.name in globalThis) : node.type === 'CallExpression' && node.callee.type === 'Identifier');

/** A query in a controller, with its rules for hidden and missing rows, is out of reach for a command, a job or a socket. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { query: 'A controller builds no model query. Move it into a service and inject that with @Autoinject.' },
  },
  create: (context) => ({
    'CallExpression[callee.type="MemberExpression"]'(node) {
      const { object, property } = node.callee;
      if (QUERIES.test(property.name) && isModel(object) && context.sourceCode.getAncestors(node).some(isController)) context.report({ node: property, messageId: 'query' });
    },
  }),
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/configuration-http/src/controllers/Configuration.ts': 3,
  'packages/queue-http-progress/src/controllers/JobsControllers.ts': 1,
  'packages/users-http/src/admin/controllers/Users/Profile.ts': 1,
  'packages/users-http/src/admin/controllers/Users/Users.ts': 8,
};

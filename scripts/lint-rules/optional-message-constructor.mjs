import { MESSAGE } from './plain-message-payload.mjs';

const isRequired = (param) => param.type !== 'AssignmentPattern' && param.type !== 'RestElement' && !param.optional;

/** `QueueService.consume()` builds a delivered message without arguments and fills it with `hydrate()`. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { required: 'consume() builds a delivered message without arguments. Make this one optional ("user?: User") and set the fields only when it is given.' },
  },
  create: (context) => ({
    [`${MESSAGE}[abstract!=true] > ClassBody > MethodDefinition[kind='constructor']`](node) {
      for (const param of node.value.params) {
        if (isRequired(param.parameter ?? param)) context.report({ node: param, messageId: 'required' });
      }
    },
  }),
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/users/src/events/UserLoginFailed.ts': 2,
  'packages/users/src/events/UserMetadataChange.ts': 2,
};

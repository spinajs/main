import { decoratorName } from '../lint-controllers.mjs';

const ALTERNATIVES = new Map([['Access', ['Policy']], ['SocketAccess', ['SocketPolicy', 'SocketPolicyGroup']]]);

/** Two policy groups at one place are alternatives: the policy alone opens the route, without the permission. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { alternative: '@{{policy}} beside @{{access}} lets a caller in when the policy alone passes, without the permission. Write @{{access}}(permission, { also: [Policy] }).' },
  },
  create: (context) => ({
    Decorator(node) {
      const access = decoratorName(node);
      const policy = ALTERNATIVES.get(access)?.find((name) => node.parent.decorators.some((d) => decoratorName(d) === name));
      if (policy) context.report({ node, messageId: 'alternative', data: { access, policy } });
    },
  }),
};

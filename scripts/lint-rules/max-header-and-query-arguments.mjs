import { decoratorName, isAction } from '../lint-controllers.mjs';

const MAX = { Header: 2, Query: 3 };

/** Values the action always reads together are one value: otherwise every action puts it together again. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      Header: '{{count}} @Header() arguments, at most {{max}}. Make them one argument: a decorator on a RouteArgs class that reads the headers and gives the value.',
      Query: '{{count}} @Query() arguments, at most {{max}}. Take them as one object: @QueryField() with a @Schema class.',
    },
  },
  create: (context) => ({
    MethodDefinition(node) {
      if (!isAction(node)) return;
      for (const [name, max] of Object.entries(MAX)) {
        const count = node.value.params.filter((p) => p.decorators.some((d) => decoratorName(d) === name)).length;
        if (count > max) context.report({ node: node.key, messageId: name, data: { count, max } });
      }
    },
  }),
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/authn-oidc/src/controllers/OidcController.ts': 5,
  'packages/scheduler-http/src/controllers/RunsController.ts': 1,
  'packages/teams-http/src/controllers/TeamsController.ts': 1,
  'packages/workflow-http/src/controllers/WorkflowInstancesController.ts': 1,
};

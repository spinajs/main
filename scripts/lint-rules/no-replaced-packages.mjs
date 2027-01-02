/** A package for what Node or @spinajs/util already does is one more to update and to audit. */
export const rule = {
  meta: {
    type: 'suggestion',
    schema: [],
    messages: {
      uuid: 'Use randomUUID() of node:crypto. Only v5 and the like need the uuid package.',
      randomstring: 'Use randomToken() of @spinajs/util/crypto.',
    },
  },
  create: (context) => ({
    "ImportDeclaration[source.value='uuid'] > ImportSpecifier[imported.name='v4']": (node) => context.report({ node, messageId: 'uuid' }),
    "ImportDeclaration[source.value='randomstring']": (node) => context.report({ node, messageId: 'randomstring' }),
  }),
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/authn-token/src/models/AccessToken.ts': 1,
  'packages/fs/src/interfaces.ts': 1,
  'packages/http/src/error.ts': 1,
  'packages/http/src/middlewares/RequestId.ts': 1,
  'packages/http/src/responses.ts': 1,
  'packages/orm/src/model.ts': 1,
  'packages/orm/src/primary-keys.ts': 1,
  'packages/queue/src/index.ts': 1,
  'packages/scheduler/src/Scheduler.ts': 1,
  'packages/scheduler/src/run/inline.ts': 1,
  'packages/scheduler/src/service/DefaultSchedulerService.ts': 1,
  'packages/users/src/actions.ts': 1,
  'packages/users/src/models/User.ts': 1,
  'packages/workflow/src/service.ts': 1,
};

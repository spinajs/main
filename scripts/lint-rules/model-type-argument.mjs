/** `new RunModel({ nonsense: 1 })` compiles when the model does not name itself in `ModelBase<RunModel>`. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    fixable: 'code',
    messages: { missing: 'Write `extends ModelBase<{{self}}>`: without it `new {{name}}()` accepts a misspelled column.' },
  },
  create: (context) => ({
    'ClassDeclaration[id][superClass.name="ModelBase"]:not([superTypeArguments])': (node) => {
      const { name } = node.id;
      const parameters = node.typeParameters?.params.map((p) => p.name.name).join(', ');
      const self = parameters ? `${name}<${parameters}>` : name;
      context.report({ node: node.superClass, messageId: 'missing', data: { name, self }, fix: (fixer) => fixer.insertTextAfter(node.superClass, `<${self}>`) });
    },
  }),
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/configuration-db-source/src/models/DbConfig.ts': 1,
  'packages/intl-orm/src/models/IntlResource.ts': 1,
  'packages/intl-orm/src/models/IntlTranslation.ts': 1,
  'packages/orm-conformance/src/models.ts': 8,
  'packages/queue/src/models/JobModel.ts': 1,
  'packages/scheduler/src/models/ErrorGroupModel.ts': 1,
  'packages/scheduler/src/models/RunAttemptModel.ts': 1,
  'packages/scheduler/src/models/RunLogModel.ts': 1,
  'packages/scheduler/src/models/RunModel.ts': 1,
  'packages/scheduler/src/models/RunStepModel.ts': 1,
  'packages/scheduler/src/models/ScheduleModel.ts': 1,
  'packages/session-provider-db/src/models/DbSession.ts': 1,
  'packages/workflow/src/models/WorkflowEventModel.ts': 1,
  'packages/workflow/src/models/WorkflowInstanceModel.ts': 1,
  'packages/workflow/src/models/WorkflowStepModel.ts': 1,
};

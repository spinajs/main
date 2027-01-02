/** `no-di-in-class` and `no-di-in-function` report `DI.resolve(Log)` and send the reader to the injected container; for a logger that is wrong too. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      resolved:
        "A logger comes from a property: @Logger('area.part') protected Log!: Log. A container without @spinajs/log resolves one without level methods, and the first write throws. For a name made at run time use this.Log.child(name).",
    },
  },
  create: (context) => ({
    "CallExpression[callee.property.name=/^(get|resolve|resolveOptional|resolveNamed)$/][callee.object.name!='DI'][arguments.0.name=/^(Log|LOG)$/]": (node) => context.report({ node, messageId: 'resolved' }),
  }),
};

export const ignores = ['packages/{log,log-common}/src/**'];

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/audit/src/audit.ts': 1,
  'packages/audit/src/log-store.ts': 1,
};

/** `Object.hasOwn(x, key)` is the built-in for what `Object.prototype.hasOwnProperty.call(x, key)` spells out. */
export const rule = {
  meta: {
    type: 'suggestion',
    fixable: 'code',
    schema: [],
    messages: { hasOwn: 'Use Object.hasOwn().' },
  },
  create: (context) => ({
    "CallExpression[callee.property.name='call'][callee.object.property.name='hasOwnProperty']"({ callee }) {
      if (/^(Object(\.prototype)?|\{\})$/.test(context.sourceCode.getText(callee.object.object))) context.report({ node: callee, messageId: 'hasOwn', fix: (fixer) => fixer.replaceText(callee, 'Object.hasOwn') });
    },
  }),
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/authn/src/service/boot/client-address.ts': 1,
  'packages/authz-ir/src/dsl/openfga-read.ts': 2,
  'packages/authz-ir/src/dsl/openfga-write.ts': 2,
  'packages/authz-ir/src/ir.ts': 1,
  'packages/authz-rbac/src/model/rules/extension.ts': 1,
  'packages/authz/src/contracts/decision.ts': 1,
  'packages/client/src/formats/equal.ts': 1,
  'packages/client/src/runtime/models.ts': 1,
  'packages/client/src/runtime/plan.ts': 1,
  'packages/compiler/src/doctor/rules/ambiguous-body.ts': 1,
  'packages/compiler/src/sql/infer.ts': 1,
  'packages/http-swagger/src/openapi-builder.ts': 1,
  'packages/http/src/error.ts': 1,
  'packages/http/src/middlewares/RealIp.ts': 1,
  'packages/http/src/route-args/FromBody.ts': 1,
  'packages/log-common/src/template.ts': 1,
  'packages/orm-http/src/index.ts': 1,
  'packages/orm-sql/src/compilers.ts': 1,
  'packages/orm/src/decorators.ts': 1,
  'packages/orm/src/dehydrators.ts': 1,
  'packages/orm/src/descriptor.ts': 1,
  'packages/orm/src/model.ts': 1,
  'packages/orm/src/schema-touches.ts': 1,
  'packages/orm/src/versioning.ts': 1,
  'packages/replay/src/history.ts': 1,
  'packages/validation/src/keywords.ts': 1,
};

const isLiteral = (node) => node?.type === 'Literal' || (node?.type === 'ArrayExpression' && node.elements.every(isLiteral));
// An optional property says that the class also works without a Configuration; a @Config property would throw there.
const isInjectedConfiguration = (member) =>
  member.type === 'PropertyDefinition' && !member.optional && member.typeAnnotation?.typeAnnotation.typeName?.name === 'Configuration' && member.decorators.some(({ expression }) => expression.callee?.name === 'Autoinject');

/** A value read by hand does not show in the class what it depends on, and its path is a string that nothing lists. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { read: 'Declare the value as a property: @Config({{path}}) of @spinajs/configuration. It reads the current value each time, like this call.' },
  },
  create: (context) => {
    const check = (node, isConfiguration) => {
      const ancestors = context.sourceCode.getAncestors(node);
      // Neither a decorator nor a static member has an instance to hold the property.
      if (!isLiteral(node.arguments[0]) || ancestors.some((a) => a.type === 'Decorator' || a.static)) return;
      if (isConfiguration(ancestors.findLast(({ type }) => type === 'ClassBody'))) context.report({ node, messageId: 'read', data: { path: context.sourceCode.getText(node.arguments[0]) } });
    };
    return {
      "ClassBody CallExpression[callee.name='cfg']": (node) => check(node, () => true),
      "ClassBody CallExpression[callee.property.name='get'][callee.object.object.type='ThisExpression']": (node) =>
        check(node, ({ body }) => body.some((member) => member.key?.name === node.callee.object.property.name && isInjectedConfiguration(member))),
    };
  },
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/http/src/base-controller.ts': 1,
  'packages/http-socket/src/contract.ts': 1,
  'packages/http-socket/src/registry.ts': 1,
  'packages/intl/src/index.ts': 2,
  'packages/orm/src/manifest-migration-source.ts': 1,
  'packages/orm/src/migration-guard.ts': 1,
  'packages/orm/src/migration-sources.ts': 2,
  'packages/orm/src/orm.ts': 7,
  'packages/users/src/identity/registrar.ts': 1,
};

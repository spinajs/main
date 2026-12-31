// A class name read with a guard, as opposed to a plain `x.constructor.name`, which is fine.
const GUARDED_CLASS_NAME = [
  "MemberExpression[optional=true][property.name='name'][object.property.name='constructor']",
  ":matches(IfStatement, ConditionalExpression):has(UnaryExpression[operator='typeof'][argument.property.name='constructor']) MemberExpression[computed=false][property.name='name'][object.property.name='constructor']",
].join(', ');

const MESSAGE_OR_STRING = "ConditionalExpression[test.operator='instanceof'][test.right.name='Error'][consequent.property.name='message'][alternate.callee.name='String']";

/** Rejects the hand-written forms of two helpers that code reviews kept missing. */
export const noHelperCopies = {
  meta: {
    type: 'suggestion',
    schema: [],
    messages: {
      className: 'Use getTypeName() of @spinajs/di (it throws on null, undefined and objects without a constructor, and returns a string as it is), or errorClassOf() of @spinajs/exceptions for an error.',
      errorMessage: 'Use errorMessage() of @spinajs/exceptions.',
    },
  },
  create: (context) => ({
    [GUARDED_CLASS_NAME]: (node) => context.report({ node, messageId: 'className' }),
    [MESSAGE_OR_STRING]: (node) => context.report({ node, messageId: 'errorMessage' }),
  }),
};

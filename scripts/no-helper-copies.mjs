const MESSAGE_OR_STRING = "ConditionalExpression[test.operator='instanceof'][test.right.name='Error'][consequent.property.name='message'][alternate.callee.name='String']";

/** Rejects the usual hand-written form of errorMessage(), which code reviews kept missing. */
export const noHelperCopies = {
  meta: {
    type: 'suggestion',
    schema: [],
    messages: {
      errorMessage: 'Use errorMessage() of @spinajs/exceptions.',
    },
  },
  create: (context) => ({
    [MESSAGE_OR_STRING]: (node) => context.report({ node, messageId: 'errorMessage' }),
  }),
};

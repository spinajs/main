const mayBeEmpty = (property) => property.optional || property.typeAnnotation?.typeAnnotation.types?.some(({ type }) => type === 'TSNullKeyword');
const statesUnreadable = (call) => call.arguments[0]?.properties?.some((option) => option.key?.name === 'unreadable');

/** Without `unreadable`, a damaged value reads as `null`: "never expires" or "not revoked". */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      unstated:
        "A damaged value in this column reads as `null`. Write @DateTime({ nullable: true, unreadable: 'invalid' }) from @spinajs/orm where null has a meaning (\"never\", \"not yet\") and test isValid, or unreadable: 'null' where it has none.",
    },
  },
  create: (context) => {
    // A local copy in `teams` and `upload`; it takes no options at all.
    const decorators = new Set(['NullableDateTime']);
    return {
      'ImportDeclaration[source.value="@spinajs/orm"] > ImportSpecifier[imported.name="DateTime"]': (node) => decorators.add(node.local.name),
      'PropertyDefinition > Decorator > CallExpression': (node) => {
        const property = node.parent.parent;
        if (decorators.has(node.callee.name) && mayBeEmpty(property) && !statesUnreadable(node)) context.report({ node: property, messageId: 'unstated' });
      },
    };
  },
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/authn-keys/src/models/AuthnKey.ts': 3,
  'packages/authn-orm/src/models/AuthnIdentity.ts': 1,
  'packages/authn-orm/src/models/AuthnMfa.ts': 1,
  'packages/authn-orm/src/models/AuthnRecoveryCode.ts': 1,
  'packages/authn-orm/src/models/AuthnSecret.ts': 1,
  'packages/authn-token/src/models/AccessToken.ts': 4,
  'packages/authn-webauthn/src/models/AuthnWebauthnCredential.ts': 1,
  'packages/authz-fs/src/acl/record.ts': 1,
  'packages/authz-orm/src/audit/decision-log-model.ts': 1,
  'packages/session-provider-db/src/models/DbSession.ts': 1,
  'packages/teams/src/models/Team.ts': 2,
  'packages/teams/src/models/TeamInvitation.ts': 2,
  'packages/upload/src/models/UploadSession.ts': 4,
  'packages/users/src/models/User.ts': 1,
};

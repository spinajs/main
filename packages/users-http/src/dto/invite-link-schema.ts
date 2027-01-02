import { DI } from '@spinajs/di';
import { SCHEMAS } from '@spinajs/validation';

/** Response schema of the invitation route, annotated with `@returns {InviteLink}`: the `InviteLink` of `@spinajs/authn` as JSON. */
export const InviteLinkSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: 'Invitation link',
  type: 'object',
  properties: {
    url: { type: 'string', description: 'The page that sets the password, with the secret. Whoever holds it can set the password.' },
    expiresAt: { type: 'string', format: 'date-time' },
    mailed: { type: 'boolean', description: 'Whether the same link was also mailed to the account' },
  },
  required: ['url', 'expiresAt', 'mailed'],
};

DI.register(InviteLinkSchema).asMapValue(SCHEMAS.key, 'InviteLink');

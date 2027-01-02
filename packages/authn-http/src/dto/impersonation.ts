import { Schema } from '@spinajs/validation';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { bodyOf, identityRefField } from '@spinajs/authn/schemas';

import { AuthnInput, inlinePasswordField } from './base.js';

@Schema(bodyOf(['target'], { target: { ...identityRefField, description: 'a user id, or { type, id }' }, password: inlinePasswordField }, 'authn.ImpersonationBody'))
export class AuthnImpersonationBody extends AuthnInput {
  public readonly target: string | { readonly type: string; readonly id: string };
  public readonly password?: string;

  /** The target; an id alone is a user's. */
  public targetRef(): IdentityRef {
    return typeof this.target === 'string' ? { type: 'user', id: this.target } : { type: this.target.type, id: this.target.id };
  }
}

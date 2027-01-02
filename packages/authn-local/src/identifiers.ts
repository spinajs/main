import type { IdentityRef, IdentityStore, PasswordPolicyContext } from '@spinajs/authn/contracts';

/** What the similarity rule compares a new password with: `login` as typed, and what the store shows for `id`. */
export async function identifiersOf(identities: IdentityStore, id: IdentityRef, login?: string): Promise<PasswordPolicyContext> {
  const shown = await identities.display(id);
  return { ...(login !== undefined ? { login } : {}), ...(shown.email ? { email: shown.email } : {}), ...(shown.name ? { name: shown.name } : {}) };
}

import type { IdentityRef } from '@spinajs/authn/contracts';
import { ConsentRequired } from '@spinajs/authn-oidc';
import type { ProviderAccessToken, ProviderTokens } from '@spinajs/authn-oidc';
import { InvalidArgument, InvalidOperation, InvalidOption } from '@spinajs/exceptions';

/** The user must act, or the configuration is wrong: waiting does not help. */
const isRefusal = (err: unknown): err is Error => [ConsentRequired, InvalidArgument, InvalidOperation, InvalidOption].some((type) => err instanceof type);

/** One file operation: whose drive it works on, and the token of its latest Graph request. */
export class UserCall {
  protected last: ProviderAccessToken | null = null;
  protected refused: Error | undefined;

  constructor(
    protected readonly providerTokens: () => Promise<ProviderTokens>,
    protected readonly identity: IdentityRef,
    protected readonly provider: string,
    protected readonly scopes: readonly string[],
  ) {}

  /** Why the latest request got no token. The Graph client puts an error of its own in place of the one thrown here. */
  public get refusal(): Error | undefined {
    return this.refused;
  }

  public async token(): Promise<string> {
    this.refused = undefined;
    try {
      const tokens = await this.providerTokens();
      this.last = await tokens.accessToken(this.identity, this.provider, this.scopes);
      return this.last.token;
    } catch (err) {
      if (isRefusal(err)) this.refused = err;
      throw err;
    }
  }

  /** Graph refused the token of the latest request: the next `token()` refreshes instead of handing it out again. */
  public async forget(): Promise<void> {
    if (!this.last) return;
    const tokens = await this.providerTokens();
    await tokens.dropAccessToken(this.identity, this.provider, this.last);
    this.last = null;
  }

  /** Graph refused a fresh token too. */
  public async refuse(): Promise<Error> {
    const tokens = await this.providerTokens();
    this.refused = new ConsentRequired(this.provider, this.scopes, tokens.consentUrl(this.provider, this.scopes));
    return this.refused;
  }
}

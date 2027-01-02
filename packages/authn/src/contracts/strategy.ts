import { AsyncService } from '@spinajs/di';
import type { AuthnContext, Credentials, ExternalSubject, StrategyOutcome } from './credentials.js';
import type { ThrottleKey } from './throttle.js';

/** One provider's own linking switches: JIT provisioning, and linking an unlinked subject by its verified email. */
export interface ExternalLinkingSwitches {
  readonly jit: boolean;
  readonly byVerifiedEmail: boolean;
}

/** A login method. Registered with @Injectable(AuthenticationStrategy); selected by authn.strategies. */
export abstract class AuthenticationStrategy extends AsyncService {
  /** e.g. 'local', 'token', 'jwt', 'keys', 'oidc:google' */
  abstract readonly name: string;
  /** Credential kinds it accepts. */
  abstract readonly kinds: readonly string[];
  /** True: may start a session (password, oidc); false: per request (token, signature). */
  abstract readonly interactive: boolean;
  /**
   * Throttle keys this attempt counts against (account key needs the login string).
   * Non-interactive strategies (token, keys, jwt) return an account key derived from the credential's stable id (e.g. token id, key id; never
   * the raw secret); the service builds the account-ip key itself. Non-interactive strategies count only their failures in the 'login' flow: the
   * service peeks before verify and counts after a failure, so parallel requests on a valid credential never back off (K5), and it
   * scopes their account key by the client ip, so failures sent from elsewhere never delay the credential's owner (K6). A parallel
   * burst is verified in full, so they must take only unguessable credentials (128 bits or more, or signatures).
   */
  abstract throttleKeys(c: Credentials, ctx: AuthnContext): readonly ThrottleKey[];
  /** Verify only; no session, no MFA, no events: AuthnService does those. Must take the same time for unknown accounts (A02). */
  abstract verify(c: Credentials, ctx: AuthnContext): Promise<StrategyOutcome>;
  /**
   * For strategies that share a credential kind, e.g. API tokens and JWTs, both `bearer`: anything but true leaves the
   * strategy out of the candidates for `c`. Without it the strategy is asked for every credential of its kinds and answers
   * `unsupported_credentials` to pass it on.
   */
  accepts?(c: Credentials): boolean;
  /**
   * For strategies that answer external subjects: the switches of the subject's own provider. The service provisions or
   * links by verified email only when both the global `authn.linking` switch and the one answered here are on, so turning
   * JIT on for one provider never opens another. Both are off without it, or when it throws.
   */
  linkingFor?(external: ExternalSubject): ExternalLinkingSwitches;
}

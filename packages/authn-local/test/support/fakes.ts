import { IdentityAddressChange, IdentityAddressVerifier } from '@spinajs/authn/contracts';
import type { AuthnContext, IdentityRef, PrincipalRef, ThrottleFlow, ThrottleKey } from '@spinajs/authn/contracts';
import { DEFAULT_THROTTLE, FakeBackoffThrottle, MemoryPasswordCredentialStore, MemorySecretStore, MemoryTokenService } from '@spinajs/authn-testing';

import { PasswordAgeSource } from '../../src/expiration.js';
import { Argon2PasswordHasher } from '../../src/hasher.js';
import { PasswordMail, PasswordMailer } from '../../src/mailer.js';
import type { AuthnMailRequest } from '../../src/mail/contracts.js';
import { InlineAuthnMailDispatcher } from '../../src/mail/inline.js';

export class RecordingMailer extends PasswordMailer {
  public readonly mails: PasswordMail[] = [];
  public async send(mail: PasswordMail): Promise<void> {
    this.mails.push(mail);
  }
  /** The secret of the newest mail of `purpose` to `id`. */
  public secretFor(id: IdentityRef, purpose: PasswordMail['purpose']): string | undefined {
    return this.mails.findLast((m) => m.identity.type === id.type && m.identity.id === id.id && m.purpose === purpose)?.secret;
  }
}

/** Gets the mail, then fails with its secret and link in the message, as a transport that quotes what it could not send. */
export class LeakingMailer extends RecordingMailer {
  public async send(mail: PasswordMail): Promise<void> {
    await super.send(mail);
    throw new Error(`smtp refused ${mail.secret} ${mail.link}`);
  }
}

/** Delivers in this process and records each request. */
export class RecordingDispatcher extends InlineAuthnMailDispatcher {
  public readonly requests: AuthnMailRequest[] = [];
  public async dispatch(request: AuthnMailRequest): Promise<void> {
    this.requests.push(request);
    await super.dispatch(request);
  }
}

export class RecordingVerifier extends IdentityAddressVerifier {
  public readonly calls: { id: IdentityRef; at: Date; address?: string }[] = [];
  public async markVerified(id: IdentityRef, at: Date, address?: string): Promise<void> {
    this.calls.push({ id, at, address });
  }
}

/** Confirms the pending address it holds, for any identity, and keeps it. */
export class PendingAddress extends IdentityAddressChange {
  public readonly confirmed: { id: IdentityRef; address: string; at: Date }[] = [];
  public refuse = false;
  constructor(public address: string | null = null) {
    super();
  }
  public async pending(): Promise<string | null> {
    return this.address;
  }
  public async confirm(id: IdentityRef, address: string, at: Date): Promise<boolean> {
    this.confirmed.push({ id, address, at });
    return !this.refuse && this.address === address;
  }
}

/** Records every redeem, the ones on throwaway identities included. */
export class CountingSecretStore extends MemorySecretStore {
  public readonly redeems: { identity: IdentityRef; purpose: string }[] = [];
  public async redeem(identity: IdentityRef, purpose: string, raw: string): Promise<boolean> {
    this.redeems.push({ identity, purpose });
    return super.redeem(identity, purpose, raw);
  }
}

/** Records who revoked the tokens of whom. */
export class RecordingTokenService extends MemoryTokenService {
  public readonly revocations: { owner: IdentityRef; actor?: PrincipalRef }[] = [];
  public async revokeAllFor(owner: IdentityRef, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef }): Promise<number> {
    this.revocations.push({ owner, actor: opts?.actor });
    return super.revokeAllFor(owner, ctx);
  }
}

/** The backoff under the default parameters, recording what was counted. */
export class RecordingBackoffThrottle extends FakeBackoffThrottle {
  public readonly attempts: { keys: readonly ThrottleKey[]; flow: ThrottleFlow }[] = [];
  public readonly succeeds: { keys: readonly ThrottleKey[]; flow: ThrottleFlow }[] = [];
  constructor() {
    super(DEFAULT_THROTTLE);
  }
  public async attempt(...args: Parameters<FakeBackoffThrottle['attempt']>) {
    this.attempts.push({ keys: args[0], flow: args[1] });
    return super.attempt(...args);
  }
  public async succeed(...args: Parameters<FakeBackoffThrottle['succeed']>) {
    this.succeeds.push({ keys: args[0], flow: args[1] });
    return super.succeed(...args);
  }
}

/** Records every read and write; runs `interleave` once inside the first conditional write, before its compare-and-set. */
export class WatchedPasswordStore extends MemoryPasswordCredentialStore {
  public interleave: (() => Promise<void>) | null = null;
  public readonly gets: IdentityRef[] = [];
  public readonly sets: { hash: string; expected: string | null | undefined }[] = [];
  /** What the conditional writes answered. */
  public readonly results: boolean[] = [];

  public async get(id: IdentityRef): Promise<string | null> {
    this.gets.push(id);
    return super.get(id);
  }

  public async set(id: IdentityRef, hash: string, expected?: string | null): Promise<boolean> {
    this.sets.push({ hash, expected });
    const other = this.interleave;
    if (expected !== undefined && other) {
      this.interleave = null;
      await other();
    }
    const wrote = await super.set(id, hash, expected);
    if (expected !== undefined) this.results.push(wrote);
    return wrote;
  }

  /** Empties the records, so a test sees only what came after its set-up. */
  public forget(): void {
    for (const record of [this.writes, this.gets, this.sets, this.results]) record.length = 0;
  }
}

/** Holds the next `hash` until the test opens the gate. */
export class GatedHasher extends Argon2PasswordHasher {
  private gate: Promise<void> | null = null;
  private open!: () => void;
  private reached!: () => void;
  public readonly held = new Promise<void>((resolve) => (this.reached = resolve));

  public holdNextHash(): () => void {
    this.gate = new Promise<void>((resolve) => (this.open = resolve));
    return () => this.open();
  }

  public async hash(password: string): Promise<string> {
    if (this.gate) {
      const gate = this.gate;
      this.gate = null;
      this.reached();
      await gate;
    }
    return super.hash(password);
  }
}

export class MapAgeSource extends PasswordAgeSource {
  public readonly setAt = new Map<IdentityRef, Date>();
  public readonly cutoffs: Date[] = [];
  public async passwordsSetBefore(cutoff: Date): Promise<readonly IdentityRef[]> {
    this.cutoffs.push(cutoff);
    return [...this.setAt].filter(([, at]) => at.getTime() < cutoff.getTime()).map(([id]) => id);
  }
}

/** The error `work` fails with; fails itself when `work` does not. */
export async function rejection(work: Promise<unknown>): Promise<Error> {
  try {
    await work;
  } catch (err) {
    return err as Error;
  }
  throw new Error('expected a rejection');
}

/** How many hashes and verifies `hasher` ran during `work`. */
export async function runs(hasher: Argon2PasswordHasher, work: () => Promise<unknown>): Promise<number> {
  const before = hasher.stats.runs;
  await work();
  return hasher.stats.runs - before;
}

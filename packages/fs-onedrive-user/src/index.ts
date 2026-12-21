import { AsyncLocalStorage } from 'node:async_hooks';
import { Client, MiddlewareFactory } from '@microsoft/microsoft-graph-client';
import { principalIdentity, ProviderTokens } from '@spinajs/authn-oidc';
import { currentPrincipal } from '@spinajs/authz';
import { Autoinject, Container, Injectable, PerInstanceCheck } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { InvalidOperation, InvalidOption } from '@spinajs/exceptions';
import type { FsAccess, FsTarget, FsTargetSpec } from '@spinajs/fs';
import { fsOneDrive } from '@spinajs/fs-onedrive';
import type { IOnedriveConfig } from '@spinajs/fs-onedrive';
import { FreshTokenHandler } from './fresh-token-handler.js';
import { UserCall } from './user-call.js';

export * from './fresh-token-handler.js';
export * from './user-call.js';

export interface IUserOnedriveConfig extends Partial<Pick<IOnedriveConfig, 'debug' | 'simpleUploadLimit' | 'uploadFragmentSize'>> {
  name: string;
  /** Key of the provider in `authn.oidc.providers` whose stored tokens reach Microsoft Graph. */
  oidcProvider: string;
}

const READING: readonly FsAccess[] = ['read', 'stat', 'list'];
const APP_OPTIONS: readonly string[] = ['tenantId', 'clientId', 'clientSecret', 'drive'];

/**
 * The OneDrive of the signed-in user: every operation works on `/me/drive` with the stored provider token of the user it
 * was started for. One instance serves all users in parallel; what belongs to one user lives in the `UserCall` of the
 * operation.
 */
@Injectable('fs')
@PerInstanceCheck()
export class fsUserOneDrive extends fsOneDrive {
  protected readonly Calls = new AsyncLocalStorage<UserCall>();

  /** `ProviderTokens` is resolved on the first use: file providers are created at boot, before the stores of the login. */
  @Autoinject(Container)
  protected Container: IContainer;

  constructor(protected readonly Entry: IUserOnedriveConfig) {
    super({ debug: false, ...Entry, tenantId: '', clientId: '', clientSecret: '', drive: '' });
  }

  /** One path is a different file for each user. */
  public override get ScopedPaths(): boolean {
    return true;
  }

  public override async resolve(): Promise<void> {
    const refused = Object.entries(this.Entry).filter(([key, value]) => value !== undefined && APP_OPTIONS.includes(key));
    if (refused.length > 0) {
      throw new InvalidOption(`fs onedrive ${this.Name} takes no ${refused.map(([key]) => key).join(', ')}: it uses the drive and the token of the signed-in user`);
    }
    if (!this.Entry.oidcProvider) {
      throw new InvalidOption(`fs onedrive ${this.Name} has no oidcProvider: name the authn.oidc provider whose tokens reach Microsoft Graph`);
    }
    await super.resolve();
  }

  protected override createClient(): Client {
    const chain = MiddlewareFactory.getDefaultMiddlewareChain({ getAccessToken: () => this.call().token() });
    return Client.initWithMiddleware({
      debugLogging: this.Options.debug,
      middleware: [new FreshTokenHandler(() => this.call()), ...chain],
      ...this.graphHost(),
    });
  }

  /**
   * Every operation gets a call of its own, also one started inside another: a handler on the stream of one user runs in
   * the async context of that user's operation, but may act for somebody else.
   */
  protected override runAction<R>(
    action: string,
    targets: readonly FsTargetSpec[],
    args: unknown[],
    impl: (targets: readonly FsTarget[], args: unknown[]) => Promise<R>,
    opts?: { stream?: boolean },
  ): Promise<R> {
    const principal = currentPrincipal();
    const reads = targets.every((t) => (t.fs ?? this) !== this || t.access.every((a) => READING.includes(a)));
    const scopes = [reads ? 'Files.Read' : 'Files.ReadWrite'];
    const newCall = () => new UserCall(async () => this.Container.resolve(ProviderTokens), principalIdentity(principal), this.Entry.oidcProvider, scopes);
    return super.runAction(action, targets, args, (t, a) => this.Calls.run(newCall(), () => impl(t, a)), opts);
  }

  protected call(): UserCall {
    const call = this.Calls.getStore();
    if (!call) {
      throw new InvalidOperation(`fs onedrive ${this.Name} was called outside a file operation, so for no user: use runAction()`);
    }
    return call;
  }

  protected override driveRoot(): string {
    return '/me/drive';
  }

  /** Read again each time: it differs per user. */
  protected override driveId(): Promise<string> {
    return this.readDriveId();
  }

  protected override ioError(err: unknown, message: string): Error {
    return this.Calls.getStore()?.refusal ?? super.ioError(err, message);
  }

  protected override isPassing(err: unknown): boolean {
    return !this.Calls.getStore()?.refusal && super.isPassing(err);
  }
}

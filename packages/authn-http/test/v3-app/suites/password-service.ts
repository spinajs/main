import { DI } from '@spinajs/di';
import { PasswordService, SessionIssuer } from '@spinajs/authn/contracts';
import type { PasswordPolicy } from '@spinajs/authn/contracts';

type Routed = 'change' | 'requestReset' | 'redeemReset' | 'requestCode' | 'requestVerification' | 'redeemVerification';
type Flows = Required<Pick<PasswordService, Routed>>;
type Args<K extends Routed> = Parameters<Flows[K]>;

const noCalls = (): { [K in Routed]: Args<K>[] } => ({ change: [], requestReset: [], redeemReset: [], requestCode: [], requestVerification: [], redeemVerification: [] });

/** Records the calls of the routes. A flow answers what `answer` holds for it, or the happy path. */
export class RecordingPasswordService extends PasswordService {
  public calls = noCalls();
  public answer: Partial<Flows> = {};
  public described: PasswordPolicy = { minLength: 8, maxLength: 128 };

  public reset(): void {
    this.calls = noCalls();
    this.answer = {};
    this.described = { minLength: 8, maxLength: 128 };
  }

  public async change(...args: Args<'change'>): ReturnType<Flows['change']> {
    this.calls.change.push(args);
    return this.answer.change?.(...args) ?? { status: 'changed', session: await (await DI.resolve(SessionIssuer)).rotate(args[3]) };
  }

  public async requestReset(...args: Args<'requestReset'>): ReturnType<Flows['requestReset']> {
    this.calls.requestReset.push(args);
    return this.answer.requestReset?.(...args) ?? { status: 'accepted' };
  }

  public async redeemReset(...args: Args<'redeemReset'>): ReturnType<Flows['redeemReset']> {
    this.calls.redeemReset.push(args);
    return this.answer.redeemReset?.(...args) ?? { status: 'reset', purpose: 'reset' };
  }

  public async requestCode(...args: Args<'requestCode'>): ReturnType<Flows['requestCode']> {
    this.calls.requestCode.push(args);
    return this.answer.requestCode?.(...args) ?? { status: 'accepted' };
  }

  public async requestVerification(...args: Args<'requestVerification'>): ReturnType<Flows['requestVerification']> {
    this.calls.requestVerification.push(args);
    return this.answer.requestVerification?.(...args) ?? { status: 'accepted' };
  }

  public async redeemVerification(...args: Args<'redeemVerification'>): ReturnType<Flows['redeemVerification']> {
    this.calls.redeemVerification.push(args);
    return this.answer.redeemVerification?.(...args) ?? { status: 'verified' };
  }

  public policy(): PasswordPolicy {
    return this.described;
  }

  public invite(): never {
    throw new Error('not a route');
  }

  public check(): never {
    throw new Error('not a route');
  }

  public set(): never {
    throw new Error('not a route');
  }

  public expire(): never {
    throw new Error('not a route');
  }
}

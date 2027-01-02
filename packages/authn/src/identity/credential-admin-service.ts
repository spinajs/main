import { AsyncService, Autoinject, PerChildInstance } from '@spinajs/di';
import { errorClassOf } from '@spinajs/exceptions';
import { ActionHookFailed, ActionRefused, Hooks } from '@spinajs/hooks';
import { Log, Logger } from '@spinajs/log-common';
import { isStrictPlainObject } from '@spinajs/util';

import { CREDENTIAL_ADMIN_REFUSALS, CredentialAdminRule } from '../contracts/credential-admin.js';
import type { CredentialAdminInput } from '../hooks.js';

const ACTION = 'authn.admin.credentials';

const answerOf = (result: unknown): Readonly<Record<string, unknown>> => (isStrictPlainObject(result) ? result : {});

/** An administrator acting on another user's credentials: the rules decide first, then the hooks of `authn.admin.credentials`, then the effect runs. */
@PerChildInstance()
export class AuthnCredentialAdminService extends AsyncService {
  @Autoinject(Array.chainOf(CredentialAdminRule))
  protected Rules: CredentialAdminRule[];

  @Autoinject(Hooks)
  protected Hooks: Hooks;

  @Logger('authn')
  protected Log: Log;

  /**
   * Answers what `effect` answers. A rule's refusal throws `ActionRefused('authn.admin.credentials', code)` and a rule
   * that throws `ActionHookFailed`, as a hook's do; then neither a hook nor the effect runs. The after hooks get
   * `output(result)`, by default the result when it is a plain object and `{}` otherwise.
   */
  public async run<R>(input: CredentialAdminInput, effect: () => Promise<R>, output: (result: R) => Readonly<Record<string, unknown>> = answerOf): Promise<R> {
    await this.admit(input);
    return this.Hooks.run(ACTION, input, effect, { mutable: [], output });
  }

  private async admit({ actor, target, action }: CredentialAdminInput): Promise<void> {
    if (this.Rules.length === 0) throw new ActionRefused(ACTION, 'forbidden', 'no CredentialAdminRule is registered');
    for (const rule of this.Rules) {
      let verdict: { readonly ok?: unknown; readonly code?: unknown } | null | undefined;
      try {
        verdict = await rule.allowed(actor, target, action);
      } catch (err) {
        const name = rule.constructor.name;
        this.Log.warn({ rule: name, error: errorClassOf(err) }, 'The credential admin rule ${rule} failed: ${error}');
        throw new ActionHookFailed(ACTION, name, 'error');
      }
      // A rule written past the types may answer anything.
      if (verdict?.ok === true) continue;
      const code = verdict?.code;
      throw new ActionRefused(ACTION, typeof code === 'string' && CREDENTIAL_ADMIN_REFUSALS.has(code) ? code : 'forbidden');
    }
  }
}

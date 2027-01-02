import { Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import '@spinajs/authn/register-schema';
import { AuthnEventListener } from '@spinajs/authn/contracts';
import type { AuthnEvent } from '@spinajs/authn/contracts';
import { Log, Logger } from '@spinajs/log';
import { errorClassOf } from '@spinajs/exceptions';
import { postSignedWebhook, webhookOrigin } from '@spinajs/util/crypto';

/** One `authn.webhooks` entry as configured. */
export interface AuthnWebhookTarget {
  readonly url: string;
  readonly secret: { readonly secret: string };
  /** Event types delivered; all when absent. */
  readonly types?: readonly string[];
  readonly timeoutMs?: number;
}

type TargetWithDefaults = AuthnWebhookTarget & { readonly timeoutMs: number };

/**
 * POSTs each matching authentication event, signed, to every `authn.webhooks` target. The body is the event as the
 * other listeners get it. A failed delivery is logged and dropped; `on` never rejects.
 */
@Injectable(AuthnEventListener)
export class WebhookAuthnEventListener extends AuthnEventListener {
  @Config('authn.webhooks')
  protected Webhooks: readonly TargetWithDefaults[];

  @Logger('authn-webhook')
  protected Log: Log;

  public async on(e: AuthnEvent): Promise<void> {
    const targets = this.Webhooks.filter((t) => t.types === undefined || t.types.includes(e.type));
    if (targets.length === 0) return;

    let body: string;
    try {
      body = JSON.stringify(e);
    } catch (err) {
      this.Log.warn({ eventType: e.type, errorClass: errorClassOf(err) }, 'authn webhook: a ${eventType} event is not serialisable (${errorClass})');
      return;
    }
    await Promise.all(targets.map((t) => this.post(t, e.type, body)));
  }

  private async post(target: TargetWithDefaults, eventType: string, body: string): Promise<void> {
    const where = webhookOrigin(target.url);
    try {
      const response = await postSignedWebhook({ url: target.url, secret: target.secret.secret, timeoutMs: target.timeoutMs }, body);
      if (!response.ok) this.Log.warn({ target: where, eventType, status: response.status }, 'authn webhook: ${target} answered HTTP ${status} to a ${eventType} event');
    } catch (err) {
      // An error message can echo the URL, so only the class is logged.
      this.Log.warn({ target: where, eventType, errorClass: errorClassOf(err) }, 'authn webhook: delivery of a ${eventType} event to ${target} failed (${errorClass})');
    }
  }
}

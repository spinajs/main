import { Autoinject, Container, Injectable, PerChildInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { AuditService, LogAuditStore, auditStore, maskReaches } from '@spinajs/audit';
import type { TrailConfig } from '@spinajs/audit';
import { AuthnEventListener } from '@spinajs/authn/contracts';
import type { AuthnEvent } from '@spinajs/authn/contracts';

import { logRedaction, securityInput } from './security-event.js';

/**
 * Records every authentication event as a `security` event of the audit trail named by `audit.authn.trail`.
 * One per container, like AuthnAudit, so a child boot records into the trail its own configuration names.
 */
@PerChildInstance()
@Injectable(AuthnEventListener)
export class AuthnAuditRecorder extends AuthnEventListener {
  @Config('audit.authn.trail')
  protected Trail!: string;

  @Autoinject(AuditService)
  protected Audit!: AuditService;

  @Autoinject(Container)
  protected Container!: IContainer;

  /**
   * Blocking exactly when the trail rejects: AuthnAudit then hands a success event here first, and a write that still
   * fails after the trail's retries stops the operation that raised it. A trail that cannot be read counts as
   * rejecting, so `on` throws its AuditConfigError where AuthnAudit turns it into AuthnListenerFailed.
   */
  public override get blocking(): boolean {
    try {
      return this.trail().onFailure === 'reject';
    } catch {
      return true;
    }
  }

  /** An unknown trail, or one whose store is not registered, throws AuditConfigError here, when AuthnAudit resolves: the boot fails, not every login. */
  public async ready(): Promise<void> {
    await auditStore(this.trail(), this.Container);
  }

  public async on(e: AuthnEvent): Promise<void> {
    const trail = this.trail();
    const { hash, omit } = trail.store === LogAuditStore.name ? logRedaction(e) : { hash: [], omit: [] };
    // The subject column cannot be masked: a trail that drops or masks any part of the identity gets none.
    const hidden = [...trail.omit, ...trail.mask, ...trail.hash, ...hash, ...omit].some((path) => maskReaches(path, 'data.identity'));
    await this.Audit.record(securityInput(e, !hidden), { trail: trail.name, hash, omit });
  }

  /** On a `continue` trail `on` only buffers; this writes the buffer out, for AuthnAudit.settled() and a shutdown. */
  public flush(): Promise<void> {
    return this.Audit.flush();
  }

  // Read on every use, so a trail changed at runtime counts from the next event.
  private trail(): TrailConfig {
    return this.Audit.trail(this.Trail).config;
  }
}

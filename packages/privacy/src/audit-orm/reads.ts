import { auditReadsOf, registerAuditReads } from '@spinajs/audit-orm';
import { Configuration } from '@spinajs/configuration';
import { Bootstrapper, DI, Injectable } from '@spinajs/di';
import { Orm } from '@spinajs/orm';

import { PersonalDataRegistry } from '../registry.js';
import { ModelRows } from '../rows.js';

/**
 * With `privacy.audit.reads: true`, every personal model without a read rule of its own (or of an ancestor) records the
 * selects that return its personal columns: `registerAuditReads(model, { mode: 'query', columns })`. A personal model
 * with no marked column, all of whose rows are personal, records every select. Runs when PersonalDataRegistry resolves.
 */
@Injectable(Bootstrapper)
export class PrivacyReadAuditBootstrapper extends Bootstrapper {
  private readonly listeners: [string, (...args: unknown[]) => void][] = [];

  public bootstrap(): void {
    this.listen('di.resolved.PersonalDataRegistry', (_container: unknown, registry: unknown) => {
      if (registry instanceof PersonalDataRegistry && DI.get(Configuration)?.get<boolean>(['privacy', 'audit', 'reads'], false) === true) this.register(registry);
    });
    this.listen('di.dispose', () => this.unbind());
  }

  protected register(registry: PersonalDataRegistry): void {
    const orm = DI.get(Orm);
    if (!orm) return;
    // The registry was resolved over the Orm's models; ModelRows hands back each as the constructor the ORM loaded.
    const rows = new ModelRows(orm, 1);
    for (const personal of registry.personalModels()) {
      const model = rows.model(personal.id);
      if (auditReadsOf(model) !== undefined) continue;
      const columns = personal.columns.map((c) => c.column);
      registerAuditReads(model, { mode: 'query', ...(columns.length > 0 ? { columns } : {}) });
    }
  }

  /** Removes the DI listeners `bootstrap()` added: a test app boots its bootstrappers again. */
  public unbind(): void {
    for (const [event, listener] of this.listeners) DI.off(event, listener);
    this.listeners.length = 0;
  }

  private listen(event: string, listener: (...args: unknown[]) => void): void {
    DI.on(event, listener);
    this.listeners.push([event, listener]);
  }
}

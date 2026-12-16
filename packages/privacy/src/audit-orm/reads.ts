import { auditReadsOf, registerAuditReads } from '@spinajs/audit-orm';
import { Configuration } from '@spinajs/configuration';
import { Bootstrapper, DI, Injectable } from '@spinajs/di';
import { Log } from '@spinajs/log-common';
import { Orm } from '@spinajs/orm';

import { PersonalDataRegistry } from '../registry.js';
import { ModelRows } from '../rows.js';

const enabled = (): boolean => DI.get(Configuration)?.get<boolean>(['privacy', 'audit', 'reads'], false) === true;

/**
 * With `privacy.audit.reads: true`, every personal model without a read rule of its own (or of an ancestor) records the
 * selects that return its personal columns: `registerAuditReads(model, { mode: 'query', columns })`. A personal model
 * with no marked column, all of whose rows are personal, records every select. Runs when PersonalDataRegistry resolves,
 * which with the flag on the Orm's resolve brings about.
 */
@Injectable(Bootstrapper)
export class PrivacyReadAuditBootstrapper extends Bootstrapper {
  private readonly listeners: [string, (...args: unknown[]) => void][] = [];

  public bootstrap(): void {
    // The registry is lazy: an app that never exports or erases would otherwise record no read at all.
    this.listen('di.resolved.Orm', () => {
      if (!enabled()) return;
      DI.resolve(PersonalDataRegistry).catch((error: unknown) => {
        DI.resolve(Log, ['privacy']).error(error instanceof Error ? error : new Error(String(error)), 'privacy.audit.reads: PersonalDataRegistry did not resolve; reads of personal columns are not recorded');
      });
    });
    this.listen('di.resolved.PersonalDataRegistry', (_container: unknown, registry: unknown) => {
      if (registry instanceof PersonalDataRegistry && enabled()) this.register(registry);
    });
    this.listen('di.dispose', () => this.unbind());
  }

  protected register(registry: PersonalDataRegistry): void {
    const orm = DI.get(Orm);
    if (!orm) return;
    // The registry was resolved over the Orm's models; ModelRows hands back each as the constructor the ORM loaded.
    const rows = new ModelRows(orm, 1);
    // Decided before the first registration: a rule this loop gives a base class must not stand in for a subclass's columns.
    const uncovered = registry
      .personalModels()
      .map((p) => ({ model: rows.model(p.id), table: p.table, columns: p.columns.map((c) => c.column) }))
      .filter((p) => auditReadsOf(p.model) === undefined);
    for (const p of uncovered) {
      // A model on its base's table (a discrimination map) is covered by the base's rule, which takes its columns;
      // two rules on one table would write two events per select.
      if (uncovered.some((b) => b.table === p.table && p.model.prototype instanceof b.model)) continue;
      const shared = uncovered.filter((s) => s.table === p.table && (s === p || s.model.prototype instanceof p.model));
      const columns = shared.some((s) => s.columns.length === 0) ? [] : [...new Set(shared.flatMap((s) => s.columns))];
      registerAuditReads(p.model, { mode: 'query', ...(columns.length > 0 ? { columns } : {}) });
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

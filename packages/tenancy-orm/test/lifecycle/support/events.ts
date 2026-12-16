import { TenantLifecycleEvents } from '../../../src/index.js';
import type { TenantLifecycleEvent } from '../../../src/index.js';

/** Keeps the events; refuses the next `refusals` events of outcome `attempt`. */
export class RecordedEvents extends TenantLifecycleEvents {
  public static readonly events: TenantLifecycleEvent[] = [];

  public static refusals = 0;

  public record(event: TenantLifecycleEvent): Promise<void> {
    if (event.outcome === 'attempt' && RecordedEvents.refusals > 0) {
      RecordedEvents.refusals -= 1;
      return Promise.reject(new Error('the audit trail refused the event'));
    }
    RecordedEvents.events.push(event);
    return Promise.resolve();
  }

  public static clear(): void {
    RecordedEvents.events.length = 0;
    RecordedEvents.refusals = 0;
  }
}

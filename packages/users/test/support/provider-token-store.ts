import { DI } from '@spinajs/di';
import { ProviderTokenStore } from '@spinajs/authn/contracts';
import { MemoryProviderTokenStore } from '@spinajs/authn-testing';

let store: MemoryProviderTokenStore | undefined;

/** The process's one store, registered on first use for the rest of the process (DI has no clean undo). */
export function providerTokenStore(): MemoryProviderTokenStore {
  if (!store) {
    const created = new MemoryProviderTokenStore();
    store = created;
    DI.register(() => created).as(ProviderTokenStore);
  }
  return store;
}

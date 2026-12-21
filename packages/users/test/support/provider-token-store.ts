import { DI } from '@spinajs/di';
import { ProviderTokenStore } from '@spinajs/authn/contracts';
import { MemoryProviderTokenStore } from '@spinajs/authn-testing';

/** Registers one in-memory store. Call `undo` in `after()`: with a store registered, every later ban resolves `AuthnAudit`. */
export function registerProviderTokenStore(): { store: MemoryProviderTokenStore; undo: () => void } {
  const store = new MemoryProviderTokenStore();
  const factory = () => store;
  DI.register(factory).as(ProviderTokenStore);

  return {
    store,
    undo: () => {
      DI.unregister(ProviderTokenStore, factory);
      DI.uncache(ProviderTokenStore);
    },
  };
}

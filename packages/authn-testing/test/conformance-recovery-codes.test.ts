import 'mocha';

import { runRecoveryCodeStoreConformance } from '../src/conformance/index.js';
import { MemoryRecoveryCodeStore } from '../src/fakes/index.js';

runRecoveryCodeStoreConformance('MemoryRecoveryCodeStore conformance', async () => {
  const store = new MemoryRecoveryCodeStore();
  return Object.assign(store, { dump: async (id: { type: string; id: string }) => store.hashes(id).join('\n') });
});

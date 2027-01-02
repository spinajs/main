import 'mocha';

import { runRecoveryCodeStoreConformance } from '../src/conformance/index.js';
import { MemoryRecoveryCodeStore } from '../src/fakes/index.js';

runRecoveryCodeStoreConformance('MemoryRecoveryCodeStore conformance', async () => new MemoryRecoveryCodeStore());

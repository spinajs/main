import 'mocha';
import { runKeyStoreConformance } from '../src/conformance/index.js';
import { MemoryKeyStore } from '../src/fakes/index.js';

runKeyStoreConformance('MemoryKeyStore conformance', async () => new MemoryKeyStore());

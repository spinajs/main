import 'mocha';
import { MemoryProviderTokenStore, runProviderTokenStoreConformance } from '../src/index.js';

runProviderTokenStoreConformance('MemoryProviderTokenStore', async () => new MemoryProviderTokenStore());

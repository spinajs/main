// Run in a process of its own by retention.test.ts: it must import nothing else of this package.
import { createTestApp } from '@spinajs/testing';
import '../../src/scheduler.js';

const app = await createTestApp({ config: {}, bootstrap: false });
process.stdout.write(`settings=${JSON.stringify(app.config.get(['cache', 'orm']))}\n`);
await app.dispose();

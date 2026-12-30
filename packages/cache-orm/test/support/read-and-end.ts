// Run in a process of its own by tail.test.ts: it ends when nothing holds it, without a dispose or an exit().
import sinon from 'sinon';
import { TagLogTail } from '../../src/index.js';
import { bootCacheApp } from './app.js';
import { Customer } from './models.js';

const start = sinon.spy(TagLogTail.prototype, 'start');
await bootCacheApp();
await Customer.where('Id', 1).cache({ ttl: '1m' });
if (start.called) process.stdout.write('polling\n');

import 'mocha';
import { expect } from 'chai';
import { InvalidConfiguration } from '@spinajs/configuration';
import { startServer } from './harness.js';

describe('http.socket.idempotency checks', () => {
  it('fails the server start on a bad idempotency config', async () => {
    await expect(startServer({ http: { socket: { idempotency: { ttlMs: -1 } } } })).to.be.rejectedWith(InvalidConfiguration, 'http.socket.idempotency.ttlMs');
  });
});

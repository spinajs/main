import 'mocha';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { expect } from 'chai';
import { FakeRedis } from '../src/testing/index.js';

describe('FakeRedis', () => {
  const fake = new FakeRedis();

  before(() => fake.open());
  after(() => fake.close());

  it('reads a command that arrives in two pieces, wherever it is cut', async () => {
    const ping = '*1\r\n$4\r\nping\r\n';
    const command = '*2\r\n$3\r\nget\r\n$5\r\nkey-1\r\n';
    const socket = createConnection(fake.port, '127.0.0.1');
    await once(socket, 'connect');
    for (let cut = 1; cut < command.length; cut++) {
      // The answer to PING tells that the first piece has been read before the second is sent.
      socket.write(ping + command.slice(0, cut));
      await once(socket, 'data');
      socket.write(command.slice(cut));
      await once(socket, 'data');
    }
    socket.destroy();
    expect(fake.seen.filter(([name]) => name !== 'ping')).to.deep.equal(Array.from({ length: command.length - 1 }, () => ['get', 'key-1']));
  });
});

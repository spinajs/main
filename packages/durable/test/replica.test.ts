import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { expect } from 'chai';
import sinon from 'sinon';
import { PROCESS_REPLICA_ID } from '../src/index.js';

describe('PROCESS_REPLICA_ID', () => {
  afterEach(() => {
    sinon.restore();
    syncBuiltinESMExports();
  });

  it('is host name, process id and a random part', () => {
    const [random, pid, ...host] = PROCESS_REPLICA_ID.split(':').reverse();
    expect(random).to.match(/^[0-9a-f]{6}$/);
    expect(pid).to.equal(String(process.pid));
    expect(host.reverse().join(':')).to.equal(os.hostname().trim().slice(0, 40));
  });

  it('fits a 64 character column with a host name of any length', async () => {
    sinon.stub(os, 'hostname').returns('h'.repeat(253));
    syncBuiltinESMExports();
    const file = '../src/replica.js?long-host-name';
    const { PROCESS_REPLICA_ID: id } = (await import(file)) as { PROCESS_REPLICA_ID: string };
    expect(id).to.match(/^h{40}:/);
    expect(id.length).to.be.at.most(64);
  });
});

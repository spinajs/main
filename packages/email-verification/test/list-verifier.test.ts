import { expect } from 'chai';
import { DI, Injectable } from '@spinajs/di';
import { DomainVerifier, EmailVerificationStore } from '../src/contracts.js';
import { DomainLists } from '../src/lists.js';
import { EmailVerification } from '../src/service.js';
import { MemoryEmailVerificationStore } from '../src/stores/memory.js';
import { DnsVerifier } from '../src/verifiers/dns.js';
import { ListVerifier } from '../src/verifiers/list.js';
import { boot, shutdown } from './support.js';

const TYPES = [DomainLists, EmailVerificationStore, MemoryEmailVerificationStore];
const verifier = () => boot(ListVerifier, { lists: { refreshSeconds: 1, sources: [] } }, TYPES);
const store = () => DI.resolve(MemoryEmailVerificationStore);
const reload = async () => (await DI.resolve(DomainLists)).reload();

@Injectable(DomainVerifier)
export class OwnListVerifier extends ListVerifier {}

describe('ListVerifier', () => {
  afterEach(shutdown);

  it('answers unknown for a domain on no list', async () => {
    expect(await (await verifier()).verify('x.com')).to.deep.eq({ result: 'unknown' });
  });

  it('refuses a blocked domain and its subdomains, naming the source', async () => {
    const v = await verifier();
    await (await store()).upsertEntries([{ domain: 'mailinator.com', kind: 'block', source: 'admin' }]);
    await reload();
    expect(await v.verify('x.mailinator.com')).to.deep.eq({ result: 'refuse', reason: 'listed', source: 'list:admin' });
  });

  it('lets an allow entry win over a block entry', async () => {
    const v = await verifier();
    const s = await store();
    await s.replaceSource('sync', 'block', ['x.foo.com']);
    await s.upsertEntries([{ domain: 'foo.com', kind: 'allow', source: 'admin' }]);
    await reload();
    expect(await v.verify('x.foo.com')).to.deep.eq({ result: 'allow', source: 'list:admin' });
  });

  it('loads the lists once when an application replaces it next to DnsVerifier', async () => {
    const proto = MemoryEmailVerificationStore.prototype;
    const original = Object.getOwnPropertyDescriptor(proto, 'loadLists')!;
    let loads = 0;
    proto.loadLists = async () => (loads++, []);
    try {
      await boot(EmailVerification, { verifiers: [{ service: 'OwnListVerifier' }, { service: 'DnsVerifier' }], lists: { sources: [] } }, [...TYPES, DomainVerifier, OwnListVerifier, DnsVerifier]);
      expect(loads).to.eq(1);
    } finally {
      Object.defineProperty(proto, 'loadLists', original);
    }
  });

  it('is never cached', async () => {
    const v = await verifier();
    expect(v.cacheable).to.eq(false);
    expect(v.ttlFor()).to.eq(0);
  });
});

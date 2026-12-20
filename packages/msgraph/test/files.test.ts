import { expect } from 'chai';
import 'mocha';

import { GraphClient, GraphNotFound, GraphTooLarge, type GraphError, SIMPLE_UPLOAD_MAX, UPLOAD_FRAGMENT, drivePath, graphId } from '../src/index.js';
import { FakeGraphTokenSource, FakeGraphTransport } from '../src/testing/index.js';

const BASE = 'https://graph.microsoft.com/v1.0';
const ME = { kind: 'me' } as const;
const SP = { kind: 'drive', driveId: 'b!abc' } as const;

function setup(maxBytes?: number) {
  const t = new FakeGraphTransport();
  const tokens = new FakeGraphTokenSource();
  return { t, tokens, files: new GraphClient({ transport: t, tokens, sleep: async () => undefined, ...(maxBytes !== undefined ? { maxBytes } : {}) }).files };
}

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

describe('msgraph: GraphFiles', () => {
  it('builds drive paths with encoded segments and refuses traversal', () => {
    expect(drivePath(ME, '/Reports/Q1 2026.xlsx', '/content')).to.eq('/me/drive/root:/Reports/Q1%202026.xlsx:/content');
    expect(drivePath(SP, '')).to.eq('/drives/b!abc/root');
    expect(() => drivePath(ME, 'a/../b')).to.throw();
    expect(() => drivePath(ME, 'a//b')).to.throw();
  });

  it('lists children with paging, own drive with Files.Read, other drives with Files.Read.All', async () => {
    const s = setup();
    s.t.on('GET', `${BASE}/me/drive/root:/Docs:/children`, () => ({ json: { value: [{ id: '1', name: 'a.txt', size: 3 }], '@odata.nextLink': `${BASE}/me/drive/root:/Docs:/children?$skiptoken=x` } }));
    s.t.on('GET', `${BASE}/drives/b!abc/root/children`, () => ({ json: { value: [] } }));
    const page = await s.files.children(ME, 'Docs', { top: 50 });
    expect(page.items.map((i) => i.name)).to.deep.eq(['a.txt']);
    expect(page.next).to.contain('$skiptoken=x');
    expect(s.t.requests[0].url).to.contain('%24top=50');
    await s.files.children(SP, '');
    expect(s.tokens.asked).to.deep.eq([['Files.Read'], ['Files.Read.All']]);
  });

  it('follows a next link of the same folder, and refuses one of another folder or another collection', async () => {
    const s = setup();
    s.t.on('GET', `${BASE}/me/drive/root:/Docs:/children`, (req) => ({ json: { value: [{ id: req.url.includes('skiptoken') ? '2' : '1', name: 'x' }] } }));
    const page = await s.files.children(ME, 'Docs', { next: `${BASE}/me/drive/root:/Docs:/children?$skiptoken=x` });
    expect(page.items[0].id).to.eq('2');
    const foreign = [
      `${BASE}/me/drive/root:/Other:/children?$skiptoken=x`,
      `${BASE}/drives/b!abc/root:/Docs:/children?$skiptoken=x`,
      `${BASE}/me/calendarView?startDateTime=2026-01-01T00:00:00Z&endDateTime=2026-01-02T00:00:00Z`,
      `${BASE}/sites/s1/lists/l1/items?$expand=fields`,
    ];
    for (const next of foreign) expect(await rejection(s.files.children(ME, 'Docs', { next }))).to.have.property('name', 'InvalidArgument');
    expect(s.t.requests).to.have.length(1);
  });

  it('item answers null for a missing path', async () => {
    expect(await setup().files.item(ME, 'missing.txt')).to.eq(null);
  });

  it('downloads a file, and refuses one over the cap before its content is asked for', async () => {
    const s = setup(64);
    s.t.on('GET', `${BASE}/me/drive/root:/a.bin`, () => ({ json: { id: '1', name: 'a.bin', size: 64 } }));
    s.t.on('GET', `${BASE}/me/drive/root:/a.bin:/content`, () => ({ body: new Uint8Array(64) }));
    s.t.on('GET', `${BASE}/me/drive/root:/big.bin`, () => ({ json: { id: '2', name: 'big.bin', size: 65 } }));
    s.t.on('GET', `${BASE}/me/drive/root:/lied.bin`, () => ({ json: { id: '3', name: 'lied.bin', size: 1 } }));
    s.t.on('GET', `${BASE}/me/drive/root:/lied.bin:/content`, () => ({ body: new Uint8Array(65) }));
    expect((await s.files.download(ME, 'a.bin')).byteLength).to.eq(64);
    const err = (await rejection(s.files.download(ME, 'big.bin'))) as GraphTooLarge;
    expect(err).to.be.instanceOf(GraphTooLarge);
    expect(err.details).to.deep.eq({ max_bytes: 64 });
    expect(s.t.requests.some((r) => r.url.includes('big.bin:/content'))).to.eq(false);
    expect(await rejection(s.files.download(ME, 'lied.bin'))).to.be.instanceOf(GraphTooLarge);
    expect(await rejection(s.files.download(ME, 'missing.bin'))).to.be.instanceOf(GraphNotFound);
  });

  it('refuses an upload over the cap before any request', async () => {
    const s = setup(64);
    expect(await rejection(s.files.upload(ME, 'big.bin', new Uint8Array(65)))).to.be.instanceOf(GraphTooLarge);
    expect(s.t.requests).to.have.length(0);
  });

  it('uploads up to 4 MiB with one PUT and the conflict behaviour', async () => {
    const s = setup();
    s.t.on('PUT', `${BASE}/me/drive/root:/a.txt:/content`, () => ({ status: 201, json: { id: '1', name: 'a.txt' } }));
    expect((await s.files.upload(ME, 'a.txt', new Uint8Array(SIMPLE_UPLOAD_MAX), 'fail')).id).to.eq('1');
    expect(s.t.requests[0].url).to.contain('%40microsoft.graph.conflictBehavior=fail');
    expect(s.tokens.asked).to.deep.eq([['Files.ReadWrite']]);
  });

  it('uploads more than 4 MiB through an upload session in sequential fragments without Authorization', async () => {
    const s = setup();
    const size = UPLOAD_FRAGMENT * 2 + 10;
    s.t.on('POST', `${BASE}/me/drive/root:/big.bin:/createUploadSession`, () => ({ json: { uploadUrl: 'https://tenant.sharepoint.com/upload/1' } }));
    let put = 0;
    s.t.on('PUT', 'https://tenant.sharepoint.com/upload/1', () => (++put < 3 ? { status: 202, json: { nextExpectedRanges: [] } } : { status: 201, json: { id: 'big', name: 'big.bin' } }));
    expect((await s.files.upload(ME, 'big.bin', new Uint8Array(size), 'replace')).id).to.eq('big');
    const puts = s.t.requests.filter((r) => r.method === 'PUT');
    expect(puts.map((r) => r.headers['content-range'])).to.deep.eq([`bytes 0-${UPLOAD_FRAGMENT - 1}/${size}`, `bytes ${UPLOAD_FRAGMENT}-${UPLOAD_FRAGMENT * 2 - 1}/${size}`, `bytes ${UPLOAD_FRAGMENT * 2}-${size - 1}/${size}`]);
    expect(puts.every((r) => r.headers.authorization === undefined)).to.eq(true);
    expect(s.t.jsonOf(0)).to.deep.eq({ item: { '@microsoft.graph.conflictBehavior': 'replace' } });
  });

  it('mkdir, remove, move and copy (copy polls the monitor URL until completed)', async () => {
    const s = setup();
    s.t.on('POST', `${BASE}/me/drive/root:/Docs:/children`, () => ({ status: 201, json: { id: 'd', name: 'New' } }));
    s.t.on('DELETE', `${BASE}/me/drive/root:/Docs/a.txt`, () => ({ status: 204 }));
    s.t.on('PATCH', `${BASE}/me/drive/root:/Docs/a.txt`, () => ({ json: { id: '1', name: 'b.txt' } }));
    s.t.on('POST', `${BASE}/me/drive/root:/Docs/a.txt:/copy`, () => ({ status: 202, headers: { location: 'https://tenant.sharepoint.com/monitor/1' } }));
    let polls = 0;
    s.t.on('GET', 'https://tenant.sharepoint.com/monitor/1', () => ({ json: { status: ++polls < 2 ? 'inProgress' : 'completed' } }));
    await s.files.mkdir(ME, 'Docs/New');
    expect(s.t.jsonOf(0)).to.deep.eq({ name: 'New', folder: {}, '@microsoft.graph.conflictBehavior': 'fail' });
    await s.files.remove(ME, 'Docs/a.txt');
    await s.files.move(ME, 'Docs/a.txt', 'Archive/b.txt');
    expect(s.t.jsonOf(2)).to.deep.eq({ name: 'b.txt', parentReference: { path: '/drive/root:/Archive' } });
    await s.files.copy(ME, 'Docs/a.txt', 'Archive/c.txt');
    expect(polls).to.eq(2);
    expect(s.t.requests.at(-1)!.headers.authorization).to.eq(undefined);
    let err: unknown;
    try {
      await s.files.remove(ME, '/');
    } catch (e) {
      err = e;
    }
    expect((err as Error).name).to.eq('InvalidArgument');
  });
});

describe('msgraph: ids, paths and refused transfers', () => {
  it('refuses an id that URL parsing would resolve to another resource', async () => {
    expect(graphId('19:a@thread.tacv2', 'channelId')).to.eq('19%3Aa%40thread.tacv2');
    for (const id of ['', '.', '..', 'a/b', '..%2Fme', 'a?b', 'a'.repeat(257)]) expect(() => graphId(id, 'driveId')).to.throw('driveId is not a Graph id');
    const s = setup();
    expect(await rejection(s.files.item({ kind: 'drive', driveId: '..' }, 'a.txt'))).to.have.property('name', 'InvalidArgument');
    expect(s.t.requests).to.have.length(0);
  });

  it('refuses the characters no item name can hold, and encodes the others', async () => {
    for (const path of ['a.txt:/content', 'a\\..\\b', 'a*', '<a>', 'a?b', 'a|b', './a', '..', 'a'.repeat(256)]) expect(() => drivePath(ME, path), path).to.throw('not a valid drive path');
    const s = setup();
    await s.files.item(ME, 'a/%2e%2e/100% #1.txt');
    expect(s.t.requests[0].url).to.eq(`${BASE}/me/drive/root:/a/%252e%252e/100%25%20%231.txt`);
  });

  it('sends the target folder of a move percent-encoded and the new name as it is', async () => {
    const s = setup();
    s.t.on('PATCH', `${BASE}/drives/b!abc/root:/a.txt`, () => ({ json: { id: '1', name: 'b c.txt' } }));
    await s.files.move(SP, 'a.txt', 'My Docs/%2e%2e/b c.txt');
    expect(s.t.jsonOf(0)).to.deep.eq({ name: 'b c.txt', parentReference: { path: '/drives/b!abc/root:/My%20Docs/%252e%252e' } });
    await s.files.move(SP, 'a.txt', 'b c.txt');
    expect(s.t.jsonOf(1)).to.deep.eq({ name: 'b c.txt', parentReference: { path: '/drives/b!abc/root:' } });
    expect(s.tokens.asked).to.deep.eq([['Files.ReadWrite.All'], ['Files.ReadWrite.All']]);
  });

  it('asks no token for the fragments, and fails when the last one is not answered with the item', async () => {
    const s = setup();
    const data = new Uint8Array(SIMPLE_UPLOAD_MAX + 1);
    s.t.on('POST', `${BASE}/me/drive/root:/big.bin:/createUploadSession`, () => ({ json: { uploadUrl: 'https://tenant.sharepoint.com/upload/1' } }));
    s.t.on('PUT', 'https://tenant.sharepoint.com/upload/1', () => ({ status: 202, json: { nextExpectedRanges: ['0-'] } }));
    expect(((await rejection(s.files.upload(ME, 'big.bin', data))) as GraphError).details).to.deep.eq({ graph_code: 'uploadIncomplete', graph_status: 500 });
    expect(s.tokens.asked).to.deep.eq([['Files.ReadWrite']]);
    s.t.on('PUT', 'https://tenant.sharepoint.com/upload/1', () => ({ status: 201, body: Buffer.from('<html>secret page</html>') }));
    const err = await rejection(s.files.upload(ME, 'big.bin', data));
    expect(err).to.have.property('name', 'UnexpectedServerError');
    expect(String(err)).not.to.contain('secret');
  });

  it('reports a failed copy and one that does not finish', async () => {
    const s = setup();
    let status = 'failed';
    s.t.on('POST', `${BASE}/me/drive/root:/a.txt:/copy`, () => ({ status: 202, headers: { location: 'https://tenant.sharepoint.com/monitor/1' } }));
    s.t.on('GET', 'https://tenant.sharepoint.com/monitor/1', () => ({ status: 202, json: { status } }));
    expect(((await rejection(s.files.copy(ME, 'a.txt', 'b.txt'))) as GraphError).details).to.deep.eq({ graph_code: 'copyFailed', graph_status: 500 });
    status = 'inProgress';
    expect(((await rejection(s.files.copy(ME, 'a.txt', 'b.txt'))) as GraphError).details).to.deep.eq({ graph_code: 'copyTimeout', graph_status: 504 });
  });

  it('upload refuses the drive root before any request', async () => {
    const s = setup();
    for (const size of [1, SIMPLE_UPLOAD_MAX + 1]) expect(await rejection(s.files.upload(ME, '/', new Uint8Array(size), 'replace'))).to.have.property('name', 'InvalidArgument');
    expect(s.t.requests).to.have.length(0);
  });

  it('move refuses the drive root as the item or as its new path before any request, and takes it as the target folder', async () => {
    const s = setup();
    for (const [from, to] of [['/', 'x'], ['', 'x'], ['a.txt', '/']]) expect(await rejection(s.files.move(ME, from, to))).to.have.property('name', 'InvalidArgument');
    expect(s.t.requests).to.have.length(0);
    s.t.on('PATCH', `${BASE}/me/drive/root:/Docs/a.txt`, () => ({ json: { id: '1', name: 'a.txt' } }));
    await s.files.move(ME, 'Docs/a.txt', '/a.txt');
    expect(s.t.jsonOf(0)).to.deep.eq({ name: 'a.txt', parentReference: { path: '/drive/root:' } });
  });

  it('copy refuses the drive root as the item or as its new path before any request, and takes it as the target folder', async () => {
    const s = setup();
    for (const [from, to] of [['/', 'x'], ['', 'x'], ['a.txt', '/']]) expect(await rejection(s.files.copy(ME, from, to))).to.have.property('name', 'InvalidArgument');
    expect(s.t.requests).to.have.length(0);
    s.t.on('POST', `${BASE}/me/drive/root:/Docs/a.txt:/copy`, () => ({ status: 202 }));
    await s.files.copy(ME, 'Docs/a.txt', '/a.txt');
    expect(s.t.jsonOf(0)).to.deep.eq({ name: 'a.txt', parentReference: { path: '/drive/root:' } });
  });
});

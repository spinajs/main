import { expect } from 'chai';
import 'mocha';

import { GraphClient, GraphError, GraphNotFound, GraphTooLarge, SIMPLE_UPLOAD_MAX, UPLOAD_FRAGMENT, drivePath, graphId } from '../src/index.js';
import type { GraphHttpRequest } from '../src/index.js';
import { FakeGraphTokenSource, FakeGraphTransport } from '../src/testing/index.js';
import type { FakeGraphAnswer } from '../src/testing/index.js';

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

const SESSION = 'https://tenant.sharepoint.com/upload/1';

/** An upload session as Microsoft documents it: 416 for bytes it has, the item after the last one. */
class FakeUploadSession {
  public readonly puts: string[] = [];
  public stored = Buffer.alloc(0);
  public files = 0;
  /** Answers by the number of the PUT (from 1), sent instead of the session's own: after it stored the bytes, or 429 before. */
  public readonly instead = new Map<number, number>();

  constructor(
    t: FakeGraphTransport,
    protected readonly size: number,
  ) {
    t.on('POST', `${BASE}/me/drive/root:/big.bin:/createUploadSession`, () => ({ json: { uploadUrl: SESSION } }));
    t.on('PUT', SESSION, (req) => this.put(req));
    t.on('GET', SESSION, () => ({ json: { nextExpectedRanges: [`${this.stored.length}-`] } }));
  }

  protected put(req: GraphHttpRequest): FakeGraphAnswer {
    const range = req.headers['content-range'];
    this.puts.push(range.slice('bytes '.length, range.indexOf('/')));
    const status = this.instead.get(this.puts.length);
    if (status === 429) return { status };
    if (this.files > 0) return { status: 404 };
    if (Number(this.puts.at(-1)?.split('-')[0]) !== this.stored.length) return { status: 416, json: { error: { code: 'invalidRange', message: 'm' } } };
    this.stored = Buffer.concat([this.stored, Buffer.from(req.body ?? '')]);
    if (this.stored.length === this.size) this.files++;
    if (status !== undefined) return { status };
    return this.files > 0 ? { status: 201, json: { id: 'big', name: 'big.bin' } } : { status: 202, json: { nextExpectedRanges: [`${this.stored.length}-`] } };
  }
}

const detailsOf = async (p: Promise<unknown>): Promise<unknown> => ((await rejection(p)) as GraphError).details;

describe('msgraph: uploads that Graph may have finished', () => {
  it('does not resend an upload with rename or fail that Graph answered 503 or 504', async () => {
    for (const [conflict, status] of [['rename', 504], ['fail', 503], [undefined, 504]] as const) {
      const s = setup();
      let files = 0;
      s.t.on('PUT', `${BASE}/me/drive/root:/a.txt:/content`, () => {
        if (++files === 1) return { status };
        return conflict === 'rename' ? { status: 201, json: { id: '2', name: 'a 1.txt' } } : { status: 409, json: { error: { code: 'nameAlreadyExists', message: 'm' } } };
      });
      expect(await detailsOf(s.files.upload(ME, 'a.txt', new Uint8Array(1), conflict))).to.deep.eq({ graph_code: 'unknown', graph_status: status });
      expect(files).to.eq(1);
    }
  });

  it('resends an upload with replace after 504, and any upload after 429', async () => {
    for (const [conflict, status] of [['replace', 504], ['rename', 429], ['fail', 429]] as const) {
      const s = setup();
      let puts = 0;
      s.t.on('PUT', `${BASE}/me/drive/root:/a.txt:/content`, () => (++puts === 1 ? { status } : { status: 201, json: { id: '1', name: 'a.txt' } }));
      expect((await s.files.upload(ME, 'a.txt', new Uint8Array(1), conflict)).id).to.eq('1');
      expect(puts).to.eq(2);
    }
  });

  it('does not resend a request that got no answer', async () => {
    for (const conflict of ['replace', 'fail', 'rename'] as const) {
      const s = setup();
      s.t.on('PUT', `${BASE}/me/drive/root:/a.txt:/content`, () => new GraphError(502, 'connectionFailed'));
      expect(await detailsOf(s.files.upload(ME, 'a.txt', new Uint8Array(1), conflict))).to.deep.eq({ graph_code: 'connectionFailed', graph_status: 502 });
      expect(s.t.requests).to.have.length(1);
    }
  });

  it('goes on where the session stands when a resent fragment is answered 416', async () => {
    const s = setup();
    const data = Buffer.alloc(UPLOAD_FRAGMENT * 2 + 10, 'abcdefg');
    const session = new FakeUploadSession(s.t, data.length);
    session.instead.set(1, 504);
    expect((await s.files.upload(ME, 'big.bin', data)).id).to.eq('big');
    expect(session.puts).to.deep.eq([`0-${UPLOAD_FRAGMENT - 1}`, `0-${UPLOAD_FRAGMENT - 1}`, `${UPLOAD_FRAGMENT}-${UPLOAD_FRAGMENT * 2 - 1}`, `${UPLOAD_FRAGMENT * 2}-${data.length - 1}`]);
    expect(session.stored.equals(data)).to.eq(true);
    expect(s.t.requests.filter((r) => r.url === SESSION).every((r) => r.headers.authorization === undefined)).to.eq(true);
    expect(s.tokens.asked).to.have.length(1);
  });

  it('resumes in the middle of a fragment with exactly the bytes that are missing', async () => {
    const s = setup();
    const data = Buffer.alloc(UPLOAD_FRAGMENT * 2 + 10_000);
    for (let i = 0; i < data.length; i += 4) data.writeUInt32LE(i, i);
    const from = UPLOAD_FRAGMENT + 1000;
    s.t.on('POST', `${BASE}/me/drive/root:/big.bin:/createUploadSession`, () => ({ json: { uploadUrl: SESSION } }));
    s.t.on('GET', SESSION, () => ({ json: { nextExpectedRanges: [`${from}-`] } }));
    const answers: FakeGraphAnswer[] = [{ status: 202 }, { status: 504 }, { status: 416 }, { status: 202 }, { status: 201, json: { id: 'big', name: 'big.bin' } }];
    let put = 0;
    s.t.on('PUT', SESSION, () => answers[put++]);
    expect((await s.files.upload(ME, 'big.bin', data)).id).to.eq('big');
    expect(s.t.requests.map((r) => r.method)).to.deep.eq(['POST', 'PUT', 'PUT', 'PUT', 'GET', 'PUT', 'PUT']);
    const [resumed, last] = s.t.requests.slice(-2);
    expect(resumed.headers['content-range']).to.eq(`bytes ${from}-${from + UPLOAD_FRAGMENT - 1}/${data.length}`);
    expect(data.subarray(from, from + UPLOAD_FRAGMENT).equals(Buffer.from(resumed.body ?? ''))).to.eq(true);
    expect(last.headers['content-range']).to.eq(`bytes ${from + UPLOAD_FRAGMENT}-${data.length - 1}/${data.length}`);
    expect(data.subarray(from + UPLOAD_FRAGMENT).equals(Buffer.from(last.body ?? ''))).to.eq(true);
  });

  it('does not resend the last fragment after 503 or 504, and does after 429', async () => {
    const data = new Uint8Array(UPLOAD_FRAGMENT + 10);
    for (const conflict of ['fail', 'replace'] as const) {
      const s = setup();
      const session = new FakeUploadSession(s.t, data.length);
      session.instead.set(2, 504);
      expect(await detailsOf(s.files.upload(ME, 'big.bin', data, conflict))).to.deep.eq({ graph_code: 'unknown', graph_status: 504 });
      expect(session.puts).to.have.length(2);
    }
    const s = setup();
    const session = new FakeUploadSession(s.t, data.length);
    session.instead.set(2, 429);
    expect((await s.files.upload(ME, 'big.bin', data)).id).to.eq('big');
    expect(session.files).to.eq(1);
  });

  it('fails with the 416 when the session names no range to go on from, instead of looping', async () => {
    const size = UPLOAD_FRAGMENT * 2;
    const beyondSent = `${UPLOAD_FRAGMENT + 1}-`;
    for (const nextExpectedRanges of [undefined, 'x', [], [7], ['x'], ['-5'], ['0-'], [beyondSent], [`${size}-`], ['1e3-'], [`100-${size}`], ['100-50']]) {
      const s = setup();
      s.t.on('POST', `${BASE}/me/drive/root:/big.bin:/createUploadSession`, () => ({ json: { uploadUrl: SESSION } }));
      s.t.on('PUT', SESSION, () => ({ status: 416 }));
      s.t.on('GET', SESSION, () => ({ json: { nextExpectedRanges } }));
      expect(await detailsOf(s.files.upload(ME, 'big.bin', new Uint8Array(size))), JSON.stringify(nextExpectedRanges)).to.deep.eq({ graph_code: 'unknown', graph_status: 416 });
      expect(s.t.requests.map((r) => r.method)).to.deep.eq(['POST', 'PUT', 'GET']);
    }
  });

  it('does not quote an upload answer that is JSON but not an object', async () => {
    for (const json of ['secret', 5, null]) {
      const s = setup();
      s.t.on('POST', `${BASE}/me/drive/root:/big.bin:/createUploadSession`, () => ({ json: { uploadUrl: SESSION } }));
      s.t.on('PUT', SESSION, () => ({ status: 201, json }));
      const err = await rejection(s.files.upload(ME, 'big.bin', new Uint8Array(SIMPLE_UPLOAD_MAX + 1)));
      expect(err).to.have.property('name', 'UnexpectedServerError');
      expect(String(err)).not.to.contain('secret');
    }
  });

  it("a failed copy carries Graph's error code and never its message", async () => {
    for (const [error, code] of [[{ code: 'nameAlreadyExists', message: 'secret.txt' }, 'nameAlreadyExists'], [{ message: 'secret.txt' }, 'copyFailed'], [{ code: 'secret path/x' }, 'copyFailed'], [{ code: 'timeout' }, 'copyFailed']] as const) {
      const s = setup();
      s.t.on('POST', `${BASE}/me/drive/root:/a.txt:/copy`, () => ({ status: 202, headers: { location: 'https://tenant.sharepoint.com/monitor/1' } }));
      s.t.on('GET', 'https://tenant.sharepoint.com/monitor/1', () => ({ status: 202, json: { status: 'failed', error } }));
      const err = (await rejection(s.files.copy(ME, 'a.txt', 'b.txt'))) as GraphError;
      expect(err.details).to.deep.eq({ graph_code: code, graph_status: 500 });
      expect(JSON.stringify(err)).not.to.contain('secret');
    }
  });

  it('refuses a name with a lone surrogate as a path that is not valid', () => {
    expect(() => drivePath(ME, 'a\ud800.txt')).to.throw('not a valid drive path');
    expect(drivePath(ME, '\u{1f600}.txt')).to.eq('/me/drive/root:/%F0%9F%98%80.txt');
  });
});

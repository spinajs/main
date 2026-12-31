import { expect } from 'chai';
import { createContext } from '../../src/context.js';
import { extractSocketControllers, extractSocketContracts } from '../../src/extractors/socket.js';
import { fixtureProgram } from '../helpers/fixture-programs.js';

describe('socket extractors', () => {
  const loaded = fixtureProgram('pkg-basic');
  const ctx = createContext(loaded, 'pkg-basic', 'test/fixtures/pkg-basic');
  const socket = loaded.sourceFiles.find((f) => f.fileName.endsWith('socket.ts'))!;
  const contract = loaded.sourceFiles.find((f) => f.fileName.endsWith('contract.ts'))!;

  it('controller, commands, events', () => {
    const [docs] = extractSocketControllers(ctx, socket);
    expect(docs).to.deep.include({ id: 'pkg-basic:DocsSocket', className: 'DocsSocket', prefix: 'docs' });
    expect(docs.commands).to.deep.equal([
      { name: 'open', handler: 'open', payload: { text: 'OpenDoc', schema: 'spinajs/pkg-basic/OpenDoc', ref: { package: 'pkg-basic', file: 'src/socket.ts', export: 'OpenDoc' } }, payloadIndex: 0, result: { text: 'DocOpened', schema: 'spinajs/pkg-basic/DocOpened' }, options: { idempotent: true, ordered: 'client', timeoutMs: 5000 }, access: ['doc:read'], fields: 'filter-rows', policies: [[{ type: 'SocketAccessPolicy', options: ['handler'] }]], source: { file: 'src/socket.ts', line: 12, col: 3, package: 'pkg-basic' } },
      { name: 'close', handler: 'close', payload: { text: 'OpenDoc', schema: 'spinajs/pkg-basic/OpenDoc', ref: { package: 'pkg-basic', file: 'src/socket.ts', export: 'OpenDoc' } }, payloadIndex: 0, result: { text: 'void' }, options: {}, policies: [], source: { file: 'src/socket.ts', line: 16, col: 3, package: 'pkg-basic' } },
    ]);
    expect(docs.events).to.deep.equal([{ name: 'created', handler: 'created', payload: { text: 'UserCreated', schema: 'spinajs/pkg-basic/UserCreated', ref: { package: 'pkg-basic', file: 'src/queue.ts', export: 'UserCreated' } }, payloadIndex: 0 }, { name: 'ping', handler: 'ping', payload: { text: 'Ping', schema: 'spinajs/pkg-basic/Ping', ref: { package: 'pkg-basic', file: 'src/socket.ts', export: 'Ping' } }, payloadIndex: 0 }]);
  });
  it('defineContract type argument', () => {
    const [c] = extractSocketContracts(ctx, contract);
    expect(c).to.deep.equal({
      id: 'pkg-basic:DOCS_CONTRACT',
      commands: { 'docs.open': { payload: { text: 'OpenDoc', schema: 'spinajs/pkg-basic/OpenDoc' }, result: { text: 'DocOpened', schema: 'spinajs/pkg-basic/DocOpened' } }, 'docs.close': { payload: { text: 'OpenDoc', schema: 'spinajs/pkg-basic/OpenDoc' }, result: { text: 'void' } } },
      events: { 'docs.changed': { text: 'DocOpened', schema: 'spinajs/pkg-basic/DocOpened' } },
      clientEvents: { 'docs.ping': { text: 'Ping', schema: 'spinajs/pkg-basic/Ping' } },
      source: { file: 'src/contract.ts', line: 9, col: 14, package: 'pkg-basic' },
    });
  });
});

describe('the requests of a socket contract', () => {
  const unit = fixtureProgram('unit');
  const ctx = createContext(unit, 'unit', 'test/fixtures/unit');
  const contractsOf = (file: string) => extractSocketContracts(ctx, unit.sourceFiles.find((f) => f.fileName.endsWith(`/${file}`))!);

  it('records the payload and result of each question the server may ask', () => {
    const [worker] = contractsOf('socket-requests.ts');
    expect(worker.requests).to.deep.equal({
      'pool.status': { payload: { text: '{ poolId: string; }', schema: 'spinajs/unit/WORKER_CONTRACT_request_pool_status_Payload' }, result: { text: 'PoolStatus', schema: 'spinajs/unit/PoolStatus' } },
      'pool.drain': { payload: { text: 'void' }, result: { text: 'void' } },
    });
    expect(Object.keys(worker.commands)).to.deep.equal(['pool.join']);
  });

  it('leaves the section out of a contract without requests', () => {
    expect(contractsOf('contract-paths.ts')[0]).to.not.have.property('requests');
  });
});

describe('the fields option of @SocketAccess', () => {
  const unit = fixtureProgram('unit');
  const ctx = createContext(unit, 'unit', 'test/fixtures/unit');
  const [socket] = extractSocketControllers(ctx, unit.sourceFiles.find((f) => f.fileName.endsWith('socket-fields.ts'))!);
  const fields = (handlers: string[]) => handlers.map((h) => socket.commands.find((c) => c.handler === h)!.fields);

  it('records a fields the build cannot read as filter', () => {
    expect(fields(['unreadable', 'letOptions'])).to.deep.equal(['filter', 'filter']);
  });

  it('reads literals and constants as before', () => {
    expect(fields(['filter', 'filterRows', 'constant', 'constOptions', 'none', 'plain'])).to.deep.equal(['filter', 'filter-rows', 'filter', 'filter', undefined, undefined]);
  });

  it('notes each fields it cannot read once, at the options', () => {
    const notes = ctx.diagnostics.filter((d) => d.code === 'CMP001' && d.message.startsWith('the fields option of @SocketAccess')).map((d) => [d.message, d.source?.line]);
    const note = (options: string) => `the fields option of @SocketAccess cannot be read (${options}): recorded as filtering, the generated client types the result as Redacted<T>`;
    expect(notes).to.deep.equal([
      [note('{ fields: MODE }'), 18],
      [note('OPTIONS'), 19],
    ]);
  });
});

import { expect } from 'chai';
import { createContext } from '../../src/context.js';
import { extractControllers } from '../../src/extractors/controllers.js';
import { extractSocketControllers } from '../../src/extractors/socket.js';
import { createProgramFromTsconfig } from '../../src/program.js';

describe('socket decorators the manifest records', () => {
  const loaded = createProgramFromTsconfig('test/fixtures/unit/tsconfig.json');
  const ctx = createContext(loaded, 'unit', 'test/fixtures/unit');
  const [board] = extractSocketControllers(ctx, loaded.sourceFiles.find((f) => f.fileName.endsWith('socket-decorators.ts'))!);

  it("records @SocketPolicyGroup as one group with each member's own options; an empty group is none", () => {
    expect(board.policies).to.deep.equal([[{ type: 'StaffPolicy', options: ['board'] }]]);
    expect(board.commands[0].policies).to.deep.equal([[{ type: 'StaffPolicy', options: [] }, { type: 'OwnerPolicy', options: [1] }]]);
    expect(board.events[0]).to.not.have.property('policies');
  });

  it('records the schema of @Payload(schema) under an id of its own', () => {
    expect(board.commands[0].payloadSchema).to.equal('spinajs/unit/BoardSocket.move.payload');
    expect(ctx.schemas['spinajs/unit/BoardSocket.move.payload']).to.deep.equal({ type: 'object', properties: { id: { type: 'string', minLength: 1 } }, required: ['id'] });
    expect(board.events[0].payloadSchema).to.equal('spinajs/unit/BoardSocket.seen.payload');
  });

  it('records @UseSocketMiddleware on the controller and on a command, with its literal options', () => {
    expect(board.middlewares).to.deep.equal([{ type: 'Audit', options: [] }]);
    expect(board.commands[0].middlewares).to.deep.equal([{ type: 'Quota', options: [{ perMinute: 60 }] }]);
  });
});

describe('socket decorators the manifest records: the edges', () => {
  const loaded = createProgramFromTsconfig('test/fixtures/unit/tsconfig.json');
  const ctx = createContext(loaded, 'unit', 'test/fixtures/unit');
  const file = loaded.sourceFiles.find((f) => f.fileName.endsWith('socket-decorators-edges.ts'))!;
  const [look] = extractSocketControllers(ctx, file);
  const [pages] = extractControllers(ctx, file);

  it('takes both decorators only from @spinajs/http-socket, under an import alias too', () => {
    expect(look).to.not.have.property('middlewares');
    expect(look.commands[0].policies).to.deep.equal([]);
    expect(look.commands[0].middlewares).to.deep.equal([{ type: 'Trace', options: [1] }]);
  });

  it('records no middleware on an event and no schema for a plain @Payload(), as the runtime mounts and validates none', () => {
    expect(look.events[0]).to.not.have.property('middlewares');
    expect(look.commands[0]).to.not.have.property('payloadSchema');
  });

  it('leaves @SocketPolicyGroup out of an http route, whose transport never reads it', () => {
    expect(pages.routes[0].policies).to.deep.equal([]);
  });
});

describe('socket decorators the manifest records: a group in a constant', () => {
  const loaded = createProgramFromTsconfig('test/fixtures/unit/tsconfig.json');
  const ctx = createContext(loaded, 'unit', 'test/fixtures/unit');
  const file = loaded.sourceFiles.find((f) => f.fileName.endsWith('socket-decorators-edges.ts'))!;
  const shared = extractSocketControllers(ctx, file).find((c) => c.className === 'SharedGroupSocket')!;

  it('reads the group through a const, and notes one it cannot read', () => {
    expect(shared.commands[0].policies).to.deep.equal([[{ type: 'OwnerPolicy', options: [2] }]]);
    expect(shared.commands[1].policies).to.deep.equal([]);
    expect(ctx.diagnostics.filter((d) => d.code === 'CMP001' && d.message.includes('@SocketPolicyGroup')).map((d) => d.message)).to.deep.equal(['the group of @SocketPolicyGroup cannot be read (reassigned): AUTHZ003 may report this handler']);
  });
});

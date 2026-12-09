import 'mocha';
import { expect } from 'chai';
import type { AuthzSection, ManifestFragment } from '@spinajs/manifest';
import { analyzePackage } from '../../src/index.js';

describe('socket event access options in the manifest', function () {
  this.timeout(120_000);
  let fragment: ManifestFragment;
  const entry = (id: string): AuthzSection['entryPoints'][number] | undefined => fragment.authz?.entryPoints.find((e) => e.id === id);
  const policy = (...options: unknown[]) => [[{ type: 'SocketAccessPolicy', options }]];

  before(async () => {
    fragment = await analyzePackage({ tsconfig: 'test/fixtures/socket-event-access/tsconfig.json', packageRoot: 'test/fixtures/socket-event-access' });
  });

  it('records allowAnonymous and the resource of an event-level @SocketAccess, as for a command', () => {
    const open = policy('chat:write', { allowAnonymous: true, resource: { type: 'room' } });
    expect(entry('room.join')?.access).to.deep.equal(open);
    expect(entry('room.typing')?.access).to.deep.equal(open);
    expect(entry('room.left')?.access).to.deep.equal(policy('chat:read', { allowAnonymous: true }));
  });

  it('records the unfiltered-input reason of an event, and nothing for an event without options', () => {
    expect(entry('room.relay')?.access).to.deep.equal(policy('chat:relay', { unfilteredInput: 'the payload is relayed as it came' }));
    expect(entry('room.seen')?.access).to.deep.equal(policy('chat:read'));
  });

  it('lists the events of the listed controllers only, an inherited event under its subclass, not the abstract base', () => {
    expect(fragment.authz?.entryPoints.map((e) => e.id).sort()).to.deep.equal(['lobby.ping', 'room.join', 'room.left', 'room.relay', 'room.seen', 'room.typing']);
    expect(entry('lobby.ping')?.access).to.deep.equal(policy('chat:read', { allowAnonymous: true }));
  });

  it('keeps the written socket controller entries without the handler names', () => {
    const room = fragment.socketControllers.find((c) => c.className === 'RoomSocket');
    expect(room?.events.map((e) => e.name)).to.deep.equal(['typing', 'relay', 'seen', 'left']);
    for (const event of room?.events ?? []) expect(event).to.not.have.property('handler');
  });
});

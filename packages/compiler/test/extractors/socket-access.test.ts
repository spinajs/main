import { expect } from 'chai';
import type { AuthzSection, ManifestFragment, SocketControllerEntry } from '@spinajs/manifest';
import { analyzePackage } from '../../src/analyze-package.js';
import { accessRefs } from '../../src/doctor/rules/authz-entries.js';

describe('socket access in the manifest, as http-socket mounts it', () => {
  let fragment: ManifestFragment;
  let share: SocketControllerEntry;
  before(async () => {
    fragment = await analyzePackage({ tsconfig: 'test/fixtures/authz-pkg/tsconfig.json', packageRoot: 'test/fixtures/authz-pkg' });
    share = fragment.socketControllers.find((c) => c.className === 'ShareSocket')!;
  });

  const owner = { type: 'OwnerPolicy', options: [] };
  const entry = (id: string): AuthzSection['entryPoints'][number] | undefined => fragment.authz?.entryPoints.find((e) => e.id === id);

  it('names SocketAccessPolicy with the scope of the decorator and keeps the also policies in its group', () => {
    expect(share.policies).to.deep.equal([[{ type: 'SocketAccessPolicy', options: ['class'] }, owner]]);
    expect(share.commands.find((c) => c.name === 'blob')?.policies).to.deep.equal([[{ type: 'SocketAccessPolicy', options: ['handler'] }, owner]]);
    expect(share.events.find((e) => e.name === 'seen')?.policies).to.deep.equal([[{ type: 'SocketAccessPolicy', options: ['handler'] }]]);
  });

  it('lists the permissions and the unfiltered-input reason on the entry point', () => {
    const classRule = { type: 'SocketAccessPolicy', options: ['doc:read'] };
    const blob = { type: 'SocketAccessPolicy', options: ['doc:share', { unfilteredInput: 'the payload is a signed blob' }] };
    expect(entry('share.blob')?.access).to.deep.equal([[classRule, owner, blob, owner]]);
    expect(entry('share.seen')?.access).to.deep.equal([[classRule, owner, { type: 'SocketAccessPolicy', options: ['doc:read'] }]]);
  });

  it('reads the unfiltered-input reason under a quoted key, as the runtime does', () => {
    expect(entry('reason.quoted')?.access).to.deep.equal([[{ type: 'SocketAccessPolicy', options: ['doc:share', { unfilteredInput: 'checked by the issuer' }] }]]);
  });

  describe('an unfiltered-input reason that is no inline literal', () => {
    const unfiltered = (id: string): unknown => entry(id)?.access;
    const reason = (text: string) => [[{ type: 'SocketAccessPolicy', options: ['doc:share', { unfilteredInput: text }] }]];

    it('is read through a const of the same file', () => {
      expect(unfiltered('reason.constant')).to.deep.equal(reason('the payload is a signed blob'));
    });

    it('is read through as const', () => {
      expect(unfiltered('reason.asConst')).to.deep.equal(reason('checked by the issuer'));
    });

    it('is read from a template literal without substitutions', () => {
      expect(unfiltered('reason.template')).to.deep.equal(reason('checked by the issuer'));
    });

    it('is kept as its source text when it cannot be read, because the runtime still skips the filter', () => {
      expect(unfiltered('reason.computed')).to.deep.equal(reason('reasonOf()'));
    });
  });

  describe('options that are no inline literal, which the runtime reads all the same', () => {
    const reason = (text: string) => [[{ type: 'SocketAccessPolicy', options: ['doc:share', { unfilteredInput: text }] }]];

    it('are read through a const', () => {
      expect(entry('options.constant')?.access).to.deep.equal(reason('the payload is a signed blob'));
    });

    it('are read through a spread', () => {
      expect(entry('options.spread')?.access).to.deep.equal(reason('the payload is a signed blob'));
    });

    it('are read with a quoted key', () => {
      expect(entry('options.quoted')?.access).to.deep.equal(reason('checked by the issuer'));
    });

    it('are read on the class', () => {
      expect(entry('signed.upload')?.access).to.deep.equal(reason('the payload is a signed blob'));
    });

    it('are kept as their source text and noted when they cannot be read, because the runtime may still skip the filter', () => {
      // Options the build cannot follow may also set allowAnonymous, so the record says the entry is open.
      expect(entry('options.computed')?.access).to.deep.equal([[{ type: 'SocketAccessPolicy', options: ['doc:share', { allowAnonymous: true, unfilteredInput: 'optionsOf()' }] }]]);
      const notes = fragment.diagnostics.filter((d) => d.code === 'CMP001' && d.source?.file === 'src/socket-access-options.ts').map((d) => [d.message, d.source?.line]);
      expect(notes).to.deep.include([
        'the unfilteredInput option of @SocketAccess cannot be read (optionsOf()): recorded as skipping the input field filter, with this text as the reason',
        24,
      ]);
    });

    it('are those of @SocketAccess when @Access is written above it, which guards no socket handler', () => {
      expect(entry('stacked.above')?.access).to.deep.equal(reason('checked by the issuer'));
      expect(entry('stackedclass.upload')?.access).to.deep.equal(reason('the payload is a signed blob'));
      expect(entry('stackedsub.upload')?.access).to.deep.equal(reason('the payload is a signed blob'));
    });

    it('are not read from the options of @Access, which skips no filter', () => {
      expect(entry('GET /options/computed')?.access).to.deep.equal([[{ type: 'AccessPolicy', options: ['doc:share'] }]]);
    });
  });

  describe('allowAnonymous and resource that are no inline literal', () => {
    const open = [[{ type: 'SocketAccessPolicy', options: ['doc:share', { allowAnonymous: true }] }]];

    it('reads allowAnonymous through a const, a spread, a quoted key and on the class', () => {
      for (const id of ['anon.constant', 'anon.spread', 'anon.quoted', 'anonclass.ping']) expect(entry(id)?.access, id).to.deep.equal(open);
    });

    it('records an explicit false as closed', () => {
      expect(entry('anon.closed')?.access).to.deep.equal([[{ type: 'SocketAccessPolicy', options: ['doc:share'] }]]);
    });

    it('records an allowAnonymous it cannot read as open, and notes it', () => {
      // A `let` the build cannot follow may set every option: unfilteredInput is kept as its source text, as for any options it cannot read.
      expect(entry('anon.unread')?.access).to.deep.equal([[{ type: 'SocketAccessPolicy', options: ['doc:share', { allowAnonymous: true, unfilteredInput: 'maybeOpen' }] }]]);
      const notes = fragment.diagnostics.filter((d) => d.code === 'CMP001' && d.message.startsWith('the allowAnonymous option of @SocketAccess cannot be read (maybeOpen)'));
      expect(notes.map((d) => d.source?.file)).to.deep.equal(['src/socket-access-options.ts']);
    });

    it('reads a resource extractor through a const', () => {
      expect(entry('anon.resource')?.access).to.deep.equal([[{ type: 'SocketAccessPolicy', options: ['doc:share', { resource: { type: 'doc' } }] }]]);
    });
  });

  describe('options of spread arguments', () => {
    // The permissions of a spread are the socket extractor's: only the options object the entry point carries is checked here.
    const optionsOf = (id: string): unknown => entry(id)?.access[0]?.find((r) => r.type === 'SocketAccessPolicy')?.options?.find((o) => typeof o === 'object');

    it('reads the options of a const tuple spread', () => {
      expect(optionsOf('spreadargs.tuple')).to.deep.equal({ allowAnonymous: true, resource: { type: 'doc' }, unfilteredInput: 'raw' });
    });

    it('records a spread it cannot read as open and as skipping the input filter, with its source text as the reason', () => {
      const unread = { allowAnonymous: true, unfilteredInput: '...UNREAD_ARGS' };
      expect([optionsOf('spreadargs.unread'), optionsOf('spreadclass.ping')]).to.deep.equal([unread, unread]);
      const notes = fragment.diagnostics.filter((d) => d.code === 'CMP001' && d.message.includes('of @SocketAccess cannot be read (...UNREAD_ARGS)')).map((d) => d.message.slice(0, d.message.indexOf(' cannot')));
      expect(notes).to.include.members(['the unfilteredInput option of @SocketAccess', 'the allowAnonymous option of @SocketAccess']);
    });

    it('records an unread spread after the permission, or inside the tuple, as open', () => {
      const unread = { allowAnonymous: true, unfilteredInput: '...UNREAD_OPTS' };
      expect([optionsOf('spreadargs.mixed'), optionsOf('spreadargs.nested')]).to.deep.equal([unread, unread]);
    });
  });

  it('is an access ref for the doctor rules', () => {
    expect(accessRefs(entry('share.blob')!).map((r) => r.type)).to.deep.equal(['SocketAccessPolicy', 'SocketAccessPolicy']);
  });
});

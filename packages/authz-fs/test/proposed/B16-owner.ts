import assert from 'node:assert/strict';

import { SYSTEM } from '@spinajs/authz';
import { fixtureDsl, laneSteps, userPrincipal } from '@spinajs/authz-testing';
import type { Case, DoStep, World } from '@spinajs/authz-testing';
import type { IZipResult } from '@spinajs/fs';

const { assignment, combine, extension, role } = fixtureDsl;
const { as, fsCall, laneHandle } = laneSteps;

const alice = userPrincipal('alice');
const bob = userPrincipal('bob');
const DENIED = { throws: 'AccessDenied' } as const;
const UPLOADS = [{ type: 'fs', id: 'uploads' }];

/**
 * Design §8.2's owner grant: every user may write in uploads, and reads and deletes only what they own. The harness
 * registers one MemoryFileAclStore per suite, emptied per case.
 */
const ownerWorld: World = {
  permissions: [],
  principals: { alice, bob },
  combine: combine('deny-overrides', 'rbac'),
  config: { fs: { uploads: { mode: 'enforce', stampOwner: true } } },
  rbac: {
    roles: [
      role('user', [
        { permission: 'fs:read', relation: 'owner', on: UPLOADS },
        { permission: 'fs:delete', relation: 'owner', on: UPLOADS },
        { permission: 'fs:write', on: UPLOADS },
      ]),
    ],
    assignments: [assignment('u1', alice, 'user'), assignment('u2', bob, 'user')],
  },
  lane: { fs: { providers: [{ name: 'uploads', files: { 'old.txt': 'O' } }] } },
};

/** The grants of docs/authz-fs/recipes/01, and a file pattern over the other folders. */
const homeWorld: World = {
  ...ownerWorld,
  config: { fs: { uploads: { mode: 'enforce' } } },
  rbac: {
    roles: [
      role('user', [
        ...['fs:read', 'fs:write', 'fs:list', 'fs:delete'].map((permission) => ({ permission, on: [{ type: 'dir', id: 'uploads:users/{principal.id}' }] })),
        { permission: 'fs:delete', on: [{ type: 'file', id: 'uploads:shared/**' }] },
      ]),
    ],
    assignments: [assignment('u1', alice, 'user')],
  },
  lane: { fs: { providers: [{ name: 'uploads', files: { 'users/alice/notes/a.txt': 'A', 'users/bob/b.txt': 'B', 'shared/team/c.txt': 'C' } }] } },
};

const read = (path: string, expect: 'resolves' | typeof DENIED) => fsCall('uploads', 'read', [path], expect);
const write = (path: string) => fsCall('uploads', 'write', [path, 'x'], 'resolves');

// IZipResult.unlink() is an rm of the archive outside the zip action; the case's steps share the result here.
const archive: { zipped?: IZipResult } = {};

const zipTo = (name: string): DoStep => ({
  note: `zip b.txt into ${name}, keeping the result`,
  do: async (ctx) => {
    archive.zipped = (await laneHandle(ctx, 'fs').call('uploads', 'zip', [['b.txt'], { fs: 'uploads' }, name])) as IZipResult;
  },
});

const unlinkArchive = (outcome: 'resolves' | 'denied'): DoStep => ({
  note: `the archive's unlink() ${outcome === 'resolves' ? 'removes it' : 'is AccessDenied'}`,
  do: async () => {
    assert.ok(archive.zipped, 'zipTo ran first');
    if (outcome === 'resolves') await archive.zipped.unlink();
    else await assert.rejects(archive.zipped.unlink(), (e: unknown) => e instanceof Error && e.name === 'AccessDenied');
  },
});

const cases: Case[] = [
  {
    name: 'a file alice writes is stamped with her: she reads it, bob does not',
    steps: [as('alice', write('mine.txt'), read('mine.txt', 'resolves')), as('bob', read('mine.txt', DENIED))],
  },
  {
    name: 'a file written through a stream is stamped once the stream closes',
    steps: [as('alice', fsCall('uploads', 'writeStream', ['s.txt'], 'resolves'), read('s.txt', 'resolves')), as('bob', read('s.txt', DENIED))],
  },
  {
    name: 'a file nobody stamped has no owner: present at setup, or written by SYSTEM',
    steps: [as('alice', read('old.txt', DENIED)), as(SYSTEM, write('sys.txt')), as('alice', read('sys.txt', DENIED))],
  },
  {
    name: 'rm drops the owner: a file SYSTEM writes later at that path is not the old owner’s',
    steps: [as('alice', write('a.txt'), fsCall('uploads', 'rm', ['a.txt'], 'resolves')), as(SYSTEM, write('a.txt')), as('alice', read('a.txt', DENIED))],
  },
  {
    name: "a zip archive alice creates is stamped with her: bob cannot unlink() it, she can",
    steps: [as('alice', write('b.txt'), zipTo('a.zip')), as('bob', unlinkArchive('denied')), as('alice', unlinkArchive('resolves'))],
  },
  {
    name: 'only the owner deletes; a denied rm keeps the file and its owner',
    steps: [as('alice', write('a.txt')), as('bob', fsCall('uploads', 'rm', ['a.txt'], DENIED)), as('alice', read('a.txt', 'resolves'))],
  },
  {
    name: 'move: the owner follows the file, and the old path is no longer theirs',
    steps: [as('alice', write('a.txt'), fsCall('uploads', 'move', ['a.txt', 'docs/b.txt'], 'resolves'), read('docs/b.txt', 'resolves')), as('bob', read('docs/b.txt', DENIED)), as(SYSTEM, write('a.txt')), as('alice', read('a.txt', DENIED))],
  },
  {
    name: 'append keeps the first owner',
    steps: [as('alice', write('a.txt')), as('bob', fsCall('uploads', 'append', ['a.txt', 'more'], 'resolves'), read('a.txt', DENIED)), as('alice', read('a.txt', 'resolves'))],
  },
  {
    name: 'an overwrite keeps the first owner: fs:write on a file gives no owner rights over it',
    steps: [as('alice', write('a.txt')), as('bob', write('a.txt'), read('a.txt', DENIED), fsCall('uploads', 'rm', ['a.txt'], DENIED)), as('alice', read('a.txt', 'resolves'))],
  },
  {
    name: 'renaming a file onto an existing one keeps its first owner',
    steps: [as('alice', write('a.txt')), as('bob', write('b.txt'), fsCall('uploads', 'rename', ['b.txt', 'a.txt'], 'resolves'), read('a.txt', DENIED), fsCall('uploads', 'rm', ['a.txt'], DENIED)), as('alice', read('a.txt', 'resolves'))],
  },
  {
    name: 'the owner of a directory owns what is written under it (a row on a directory covers its subtree)',
    steps: [as('alice', fsCall('uploads', 'mkdir', ['alice-dir'], 'resolves')), as('bob', write('alice-dir/bob.txt'), read('alice-dir/bob.txt', 'resolves')), as('alice', read('alice-dir/bob.txt', 'resolves'))],
  },
  {
    name: "moving a directory onto another user's directory does not take it over, so its files cannot be deleted",
    steps: [
      as('alice', fsCall('uploads', 'mkdir', ['alice-dir'], 'resolves'), write('alice-dir/secret.txt')),
      as('bob', fsCall('uploads', 'mkdir', ['bob-dir'], 'resolves'), write('bob-dir/x.txt'), fsCall('uploads', 'move', ['bob-dir', 'alice-dir', { fs: 'uploads' }], 'resolves'), fsCall('uploads', 'rm', ['alice-dir'], DENIED)),
      as('alice', read('alice-dir/secret.txt', 'resolves')),
    ],
  },
  {
    name: "unzipping into another user's directory does not take it over, so its files cannot be deleted",
    steps: [
      as('alice', fsCall('uploads', 'mkdir', ['alice-dir'], 'resolves'), write('alice-dir/a.txt')),
      as('bob', write('b.txt'), fsCall('uploads', 'zip', [['b.txt'], { fs: 'uploads' }, 'bob.zip'], 'resolves'), fsCall('uploads', 'unzip', ['bob.zip', 'alice-dir', { fs: 'uploads' }], 'resolves'), fsCall('uploads', 'rm', ['alice-dir'], DENIED)),
      as('alice', read('alice-dir/a.txt', 'resolves')),
    ],
  },
  {
    name: 'a grant on the home folder lets its user remove the folder itself, not the folder of another user',
    world: homeWorld,
    steps: [as('alice', fsCall('uploads', 'rm', ['users/bob'], DENIED), fsCall('uploads', 'rm', ['users/alice/notes'], 'resolves'), write('users/alice/b.txt'), fsCall('uploads', 'rm', ['users/alice'], 'resolves'))],
  },
  {
    name: 'a file pattern covers the removal of a file, not of a folder',
    world: homeWorld,
    steps: [as('alice', fsCall('uploads', 'rm', ['shared/team'], DENIED), fsCall('uploads', 'rm', ['shared/team/c.txt'], 'resolves'))],
  },
];

/** B16.fs-owner: the owner grant of design §8.2 through the real RBAC model, AuthzFsMiddleware and the file ACL. */
export const B16Owner = extension('B16', [
  {
    name: 'fs-owner',
    facets: ['engine', 'host', 'rbac', 'fs'],
    lanes: ['L7'],
    note: 'Design §8.2 and study §9.2 "Per file owner": fs:read with relation owner on fs:uploads. AuthzFsMiddleware writes an owner row for the first writer of a path, FsAclRelation reads it from the file ACL (a row on a directory covers what is under it); a conditional permit never passes (D13). IZipResult.unlink() is an rm of the archive, checked like any other.',
    world: ownerWorld,
    cases,
  },
]);

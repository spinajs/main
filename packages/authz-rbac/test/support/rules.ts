/** Rule shapes for the DbRuleStore tests: one or more per rule kind, and design §8.5. */
import type { ResourceRef } from '@spinajs/authz';
import type { RuleDef } from '../../src/contracts.js';

import type { LadderDef } from '../../src/index.js';

export type Rule = Omit<RuleDef, 'source'>;

export const O1: ResourceRef = { type: 'org', id: 'o1' };
export const P1: ResourceRef = { type: 'project', id: 'p1' };
const P2: ResourceRef = { type: 'project', id: 'p2' };
export const F1: ResourceRef = { type: 'file', id: 'f1' };

/** Design §8.5. */
export const CANVAS_LADDERS: LadderDef[] = [
  { name: 'project', roles: ['viewer', 'commenter', 'editor', 'maintainer'], resourceTypes: ['project', 'file', 'branch'] },
  { name: 'org', roles: ['org.file_guest', 'org.guest', 'org.member', 'org.admin', 'org.owner'] },
];

/** Every rule kind, in each of its shapes. */
export const RULE_KINDS: Rule[] = [
  { id: 'restrict-p1', kind: 'restrict', scope: P1, allow: [{ type: 'user', id: 'bob' }] },
  { id: 'restrict-f2', kind: 'restrict', scope: { type: 'file', id: 'f2' }, allow: [] },
  { id: 'cap-o1', kind: 'cap', scope: O1, ladder: 'project', maxRole: 'viewer' },
  { id: 'cap-ref', kind: 'cap', scope: O1, ladder: 'project', maxRole: { ref: 'scope.org.policies.max_role' } },
  { id: 'strip-p1', kind: 'cap', scope: P1, stripTags: true },
  { id: 'drop-p2', kind: 'cap', scope: P2, ladder: 'project', maxRole: null },
  { id: 'cap-services', kind: 'cap', scope: O1, ladder: 'project', maxRole: 'viewer', subjects: { principalTypes: ['service'] } },
  { id: 'cap-externals', kind: 'cap', scope: O1, ladder: 'project', maxRole: 'commenter', subjects: { principalTypes: ['user'], rank: { ladder: 'org', at: 'org', lt: 'org.member' } } },
  { id: 'thr-p2', kind: 'threshold', scope: P2, permissions: ['file:edit'], minRole: 'maintainer', reason: { code: 'policy' } },
  { id: 'thr-ref', kind: 'threshold', scope: O1, permissions: ['file:read', 'file:repo'], minRole: { ref: 'scope.org.policies.min_role' }, reason: { code: 'policy' } },
  { id: 'thr-members', kind: 'threshold', scope: O1, permissions: ['*'], ladder: 'org', at: 'org', minRole: 'org.member', reason: { code: 'members_only' } },
];

/** Design §8.5: the config rules, moved to org o1 as DB rows, and the data rows (file restriction, branch rules). */
export const CANVAS_RULES: Rule[] = [
  { id: 'file-grant-cap', kind: 'cap', scope: O1, ladder: 'project', maxRole: 'editor', assignments: { scopeTypes: ['file'] } },
  { id: 'link-cap', kind: 'cap', scope: O1, ladder: 'project', maxRole: 'commenter', assignments: { subjectTypes: ['link'] } },
  { id: 'link-org-cap', kind: 'cap', scope: O1, ladder: 'project', maxRole: { ref: 'scope.org.policies.max_link_role' }, assignments: { subjectTypes: ['link'] } },
  { id: 'guest-cap', kind: 'cap', scope: O1, ladder: 'project', maxRole: 'editor', subjects: { rank: { ladder: 'org', at: 'org', eq: 'org.guest' } } },
  { id: 'guest-org-cap', kind: 'cap', scope: O1, ladder: 'project', maxRole: { ref: 'scope.org.policies.guest_max_role' }, subjects: { rank: { ladder: 'org', at: 'org', eq: 'org.guest' } } },
  { id: 'external-cap', kind: 'cap', scope: O1, ladder: 'project', maxRole: { ref: 'scope.org.policies.external_max_role' }, subjects: { principalTypes: ['user'], rank: { ladder: 'org', at: 'org', lt: 'org.guest' } } },
  {
    id: 'external-sharing-off',
    kind: 'cap',
    scope: O1,
    ladder: 'project',
    maxRole: null,
    subjects: { principalTypes: ['user'], rank: { ladder: 'org', at: 'org', lt: 'org.guest' } },
    assignments: { subjectTypes: ['user', 'group'] },
    when: { attr: 'scope.org.policies.external_sharing', eq: false },
  },
  { id: 'guest-addons', kind: 'cap', scope: O1, stripTags: true, subjects: { principalTypes: ['user'], rank: { ladder: 'org', at: 'org', lt: 'org.member' } }, when: { attr: 'scope.org.policies.addons_for_guests', eq: false } },
  { id: 'link-addons', kind: 'cap', scope: O1, stripTags: true, assignments: { subjectTypes: ['link'] }, when: { attr: 'scope.org.policies.addons_for_guests', eq: false } },
  { id: 'no-download', kind: 'threshold', scope: O1, permissions: ['project:export', 'repo:read'], minRole: 'editor', when: { attr: 'scope.org.policies.viewers_may_download', eq: false }, reason: { code: 'policy', rule: 'no_download' } },
  { id: 'editors-may-not-invite', kind: 'threshold', scope: O1, permissions: ['grants:invite'], minRole: 'maintainer', when: { attr: 'scope.org.policies.editors_may_invite', eq: false }, reason: { code: 'policy', rule: 'editors_may_not_invite' } },
  { id: 'delete-needs-org-admin', kind: 'threshold', scope: O1, permissions: ['project:delete'], ladder: 'org', at: 'org', minRole: 'org.admin', when: { attr: 'scope.org.policies.maintainers_may_delete', eq: false }, reason: { code: 'policy', rule: 'delete_needs_org_admin' } },
  // data rows
  { id: 'restrict:file:f1', kind: 'restrict', scope: F1, allow: [{ type: 'user', id: 'u1' }, { set: { role: 'group.member', scope: { type: 'group', id: 'g1' } } }] },
  {
    id: 'branch:p1:release/*:push',
    kind: 'threshold',
    scope: P1,
    resourceTypes: ['branch'],
    permissions: ['repo:push', 'branch:create', 'mr:create'],
    resource: { attr: 'resource.name', wildcard: 'release/*' },
    minRole: 'editor',
    reason: { code: 'branch_protected', pattern: 'release/*', needed: 'editor', priority: 700, sortKey: 'release/*' },
  },
  {
    id: 'branch:p1:release/*:merge',
    kind: 'threshold',
    scope: P1,
    resourceTypes: ['branch'],
    permissions: ['branch:merge'],
    resource: { attr: 'resource.name', wildcard: 'release/*' },
    minRole: 'maintainer',
    reason: { code: 'branch_protected', pattern: 'release/*', needed: 'maintainer', priority: 700, sortKey: 'release/*' },
  },
];

/** §8.5's `link-members-only`: its `when` ORs a principal attribute with a scope attribute, which only config rules may do. */
export const LINK_MEMBERS_ONLY: Rule = {
  id: 'link-members-only',
  kind: 'threshold',
  scope: O1,
  permissions: ['*'],
  subjects: { principalTypes: ['link'] },
  when: {
    any: [
      { attr: 'principal.attributes.org_only', eq: true },
      { attr: 'scope.org.policies.public_links', eq: false },
    ],
  },
  ladder: 'org',
  at: 'org',
  minRole: 'org.guest',
  reason: { code: 'link_invalid', priority: 300 },
};

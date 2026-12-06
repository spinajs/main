import * as chai from 'chai';
import 'mocha';

import { principalKey } from '@spinajs/authz';

import { subjectKeyTag } from '../../src/model/sets/keys.js';
import { RbacAssignmentTerm } from '../../src/plan/assignment-term.js';

const expect = chai.expect;

describe('rbac.assignment cacheTags', () => {
  it('names the subject tag of every holder key: a principal by its principalKey, a wildcard or a set key as it is', () => {
    const tags = new RbacAssignmentTerm().cacheTags({ subjects: ['user:alice', 'user:*', 'org:o1#org.member'], roles: [{ role: 'viewer' }], global: false });

    expect(tags).to.have.members(['subject:user:alice', 'subject:user:*', 'subject:org:o1#org.member']);
  });

  it('renders an escaped principal key as the admin publishes the principal', () => {
    expect(subjectKeyTag('user:a%23b')).to.equal(`subject:${principalKey({ type: 'user', id: 'a#b' })}`);
  });
});

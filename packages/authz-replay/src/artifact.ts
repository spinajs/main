import { SYSTEM, runWithPrincipal } from '@spinajs/authz';
import { readPolicyVersion } from '@spinajs/authz-orm/changelog';
import { Injectable } from '@spinajs/di';
import { ArtifactSource } from '@spinajs/replay';

import { AUTHZ_POLICY_ARTIFACT } from './names.js';

// readPolicyVersion throws for a hash that is not sha256 hex; such a hash names no stored version.
const POLICY_HASH = /^[0-9a-f]{64}$/;

/** The policy IR of a recorded decision: the canonical text `authz_policy_version` holds under its hash, read as SYSTEM. */
@Injectable(ArtifactSource)
export class PolicyArtifactSource extends ArtifactSource {
  readonly kind = AUTHZ_POLICY_ARTIFACT;

  load(hash: string): Promise<unknown> {
    if (!POLICY_HASH.test(hash)) return Promise.resolve(undefined);
    return runWithPrincipal(SYSTEM, async () => (await readPolicyVersion(hash))?.ir);
  }
}

import { validateIR } from '@spinajs/authz-ir';
import type { PolicyIR } from '@spinajs/authz-ir';
import { accessOf, permissionMatrix } from '@spinajs/authz-verify';
import type { Access } from '@spinajs/authz-verify';
import { Injectable } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import type { Manifest } from '@spinajs/manifest';

import { EvidenceSource } from '../bundle.js';
import type { EvidenceSection } from '../bundle.js';

export interface AccessMatrixData {
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  /** Role to permission to access, as `accessOf(matrix, 'role:<role>', permission)` rates it. */
  readonly cells: Readonly<Record<string, Readonly<Record<string, Access>>>>;
  /** Per permission, what every principal holds whatever its roles; a permission nobody holds that way is left out. */
  readonly everyone: Readonly<Record<string, Access>>;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

// The top level only: validateIR checks the rest, and throws on what is malformed below it.
function isPolicyIR(v: unknown): v is PolicyIR {
  return isRecord(v) && v.version === 1 && isRecord(v.types) && isRecord(v.permissions) && isRecord(v.caveats) && isRecord(v.combine) && isRecord(v.principal) && isRecord(v.principal.roles) && Array.isArray(v.opaque);
}

/** The policy IR `spinajs build` copied into the manifest as canonical JSON. */
export function manifestPolicy(text: string): PolicyIR {
  const parsed: unknown = JSON.parse(text);
  if (!isPolicyIR(parsed)) throw new InvalidArgument('the manifest authz.ir is not a policy IR');
  const invalid = validateIR(parsed);
  if (invalid.length > 0) throw new InvalidArgument(`the manifest authz.ir is invalid: ${invalid.map((d) => `${d.code} at ${d.path}`).join(', ')}`);
  return parsed;
}

export function accessMatrix(ir: PolicyIR): AccessMatrixData {
  const matrix = permissionMatrix(ir);
  const roles = Object.keys(ir.principal.roles).sort();
  const cells = Object.fromEntries(roles.map((role) => [role, Object.fromEntries(matrix.permissions.map((p) => [p, accessOf(matrix, `role:${role}`, p)]))]));
  return { roles, permissions: matrix.permissions, cells, everyone: matrix.everyone };
}

/** Who can access what: the permission matrix of the manifest's policy IR, one row per role. */
@Injectable(EvidenceSource)
export class AccessMatrixSource extends EvidenceSource {
  public readonly id = 'access-matrix';
  public readonly missing = 'the manifest has no policy IR: run spinajs authz:compile, then spinajs build';

  public collect(manifest: Manifest): Promise<EvidenceSection<AccessMatrixData> | undefined> {
    const ir = manifest.authz?.ir;
    if (ir === undefined) return Promise.resolve(undefined);
    return Promise.resolve({ id: this.id, title: 'Who can access what', data: accessMatrix(manifestPolicy(ir)), sources: ['manifest'] });
  }
}

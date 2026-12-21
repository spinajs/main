import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ENTRA_ORGANIZATIONS_ISSUER } from '../../src/presets.js';
import { FakeIdp } from './fake-idp.js';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'discovery');

/** The recorded organizations discovery document; its `issuer` is the `{tenantid}` template. */
export const DOC = JSON.parse(readFileSync(join(DIR, 'entra-organizations.json'), 'utf8')) as Record<string, unknown>;
export const LOCATION = 'https://login.microsoftonline.com/organizations/v2.0';
export const A = '72f988bf-86f1-41af-91ab-2d7cd011db47';
export const B = '3f2b6a1c-8d4e-4b7a-9c21-5e6f7a8b9c0d';
export const OID = '00000000-0000-0000-66f3-3332eca7ea81';
/** An organizations provider that lists tenant A only. */
export const ORGS = { preset: 'entra', tenant: 'organizations', tenants: [A] };
export const issuerOf = (tid: string): string => `https://login.microsoftonline.com/${tid}/v2.0`;

/** `keyIssuer`: the `issuer` member every published key carries, as Microsoft's shared key set does; null: none. */
export async function orgIdp(keyIssuer: string | null = ENTRA_ORGANIZATIONS_ISSUER): Promise<FakeIdp> {
  const idp = new FakeIdp(DOC.issuer as string);
  idp.keys.push(...(await FakeIdp.withSharedKeys()).keys);
  idp.discovery = { ...DOC };
  idp.discoveryLocation = LOCATION;
  idp.jwks = { keys: idp.keys.map((k) => (keyIssuer === null ? k.publicJwk : { ...k.publicJwk, issuer: keyIssuer })) };
  return idp;
}

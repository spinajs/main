import { optionalPeer } from './optional-peer.js';

/** The part of `@spinajs/authz-ir` the commands call; typed here because authz-ir depends on cli through authz, so cli cannot reference it. */
export interface AuthzIrModule {
  writeOpenFga(ir: unknown, options: { strict: boolean }): { dsl: string; warnings: string[] };
  readOpenFga(dsl: string): unknown;
  irToRebacConfig(ir: unknown): { namespaces: unknown; permissions: unknown; caveats: Record<string, unknown>; problems: string[] };
  canonicalize(ir: unknown): string;
  policyHash(ir: unknown): string;
  validateIR(ir: unknown): Array<{ code: string }>;
  parsePolicyIR(text: string): unknown;
}

export const AUTHZ_IR = '@spinajs/authz-ir';

export const importIr = (): Promise<AuthzIrModule> => import(AUTHZ_IR) as Promise<AuthzIrModule>;

/** Loaded lazily: `@spinajs/authz-ir` is an optional peer, command discovery must not need it. */
export function loadIr(): Promise<AuthzIrModule> {
  return optionalPeer(AUTHZ_IR, 'to use the authz commands', importIr);
}

import { readFileSync } from 'node:fs';
import { createPublicKey } from 'node:crypto';
import { InvalidArgument } from '@spinajs/exceptions';

/** A public JWK given inline as JSON, or a file holding JSON or a PEM public key; private keys are refused. */
export function readPublicJwk(opts: { jwk?: string; file?: string }): unknown {
  if ((opts.jwk === undefined) === (opts.file === undefined)) {
    throw new InvalidArgument('give the key with exactly one of --jwk or --file');
  }
  const text = opts.jwk ?? readFileSync(opts.file!, 'utf8');
  if (text.includes('-----BEGIN')) {
    if (!text.includes('-----BEGIN PUBLIC KEY-----') || text.includes('PRIVATE KEY')) {
      throw new InvalidArgument('the PEM file must hold a public key (SPKI), never a private key');
    }
    return createPublicKey(text).export({ format: 'jwk' });
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new InvalidArgument('the key is neither JSON nor a PEM public key');
  }
}

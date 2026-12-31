// Signs one assertion with nothing but the built `@spinajs/authn-keys/signer`, and prints it with every package the import
// loaded. argv: the private JWK as JSON, the id of the owner (a service), the audience, `iat` in Unix seconds.
import * as nodeModule from 'node:module';
import { randomUUID } from 'node:crypto';

if (typeof nodeModule.registerHooks !== 'function') {
  console.log(JSON.stringify({ unsupported: `module.registerHooks is missing in Node ${process.version}; this probe needs Node >= 22.15` }));
  process.exit(0);
}

const packages = new Set();
nodeModule.registerHooks({
  resolve(specifier, context, nextResolve) {
    const bare = /^(@[^/]+\/[^/]+|[^./][^/:]*)(\/|$)/.exec(specifier);
    if (bare && !specifier.startsWith('node:')) packages.add(bare[1]);
    return nextResolve(specifier, context);
  },
});

const { LocalJwsSigner, assertionIssuer } = await import('@spinajs/authn-keys/signer');

const [jwk, id, aud, now] = process.argv.slice(2);
const iat = Number(now);
const signer = new LocalJwsSigner([JSON.parse(jwk)]);
const jws = await signer.sign({ iss: assertionIssuer({ type: 'service', id }), aud, iat, exp: iat + 60, jti: randomUUID() }, { typ: 'spinajs-client+jwt' });
console.log(JSON.stringify({ packages: [...packages].sort(), jws }));

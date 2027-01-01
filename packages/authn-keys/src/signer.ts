// For a client that only signs: nothing imported here may load the ORM or the configuration.
export { LocalJwsSigner } from './jws/signer.js';
export type { PrivateJwk } from './jws/signer.js';
export { thumbprint } from './jwk/keys.js';
export { signChallenge } from './challenge/challenge.js';
export { assertionIssuer } from './strategies/issuer.js';

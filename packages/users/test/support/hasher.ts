import { PasswordHasher } from '@spinajs/authn-local';
import { createTestApp } from '@spinajs/testing';

const app = await createTestApp({ scope: 'child', bootstrap: false, config: {} });

/** authn-local's hasher at its default configuration, for seeding password hashes and checking stored ones. */
export const testHasher = await app.resolve<PasswordHasher>(PasswordHasher);

await app.dispose();

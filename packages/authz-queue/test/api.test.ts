import 'mocha';

import type { Initiator } from '../src/index.js';
import type { Ceiling, PrincipalType } from '@spinajs/authz';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const yes = <_T extends true>(): void => {};

describe('authz-queue api', () => {
  it('Initiator matches the design exactly', () => {
    yes<Equal<Initiator, { readonly type: PrincipalType; readonly id: string; readonly ceiling?: Ceiling }>>();
  });
});

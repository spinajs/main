import { expect } from 'chai';

/** The error `p` rejects with; `what` is a part of its message. */
export async function rejects(p: Promise<unknown>, what = ''): Promise<Error> {
  const error = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error, 'expected a rejection').to.be.instanceOf(Error);
  expect((error as Error).message).to.contain(what);
  return error as Error;
}

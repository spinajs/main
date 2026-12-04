import 'mocha';

/**
 * For a describe whose cases expect a failing seed: a failing seed keeps its database folder in the temp directory for
 * a replay (`SIM_KEEP_DBS`), and a test never replays it.
 */
export function keepNoFailingDatabases(): void {
  let saved: string | undefined;
  before(() => {
    saved = process.env.SIM_KEEP_DBS;
    process.env.SIM_KEEP_DBS = '0';
  });
  after(() => {
    if (saved === undefined) Reflect.deleteProperty(process.env, 'SIM_KEEP_DBS');
    else process.env.SIM_KEEP_DBS = saved;
  });
}

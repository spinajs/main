import { ownPackage } from '../own-packages.js';
import type { DoctorRule } from '../rule.js';

/** A finding the build wrote into a fragment, repeated for the app and the packages `spinajs.doctor.ownPackages` names. */
const fromBuild = (code: string, describe: string): DoctorRule => ({
  code,
  describe,
  run: (manifest, ctx) => {
    const own = ownPackage(manifest, ctx);
    return manifest.diagnostics.filter((d) => d.code === code && own(d.source?.package));
  },
});

export const cacheCallThatThrows = fromBuild('CACHE005', 'A .cache() call the build can follow does not throw at run time: no .accessible(), only cacheable models, tags for raw SQL and sub-selects, not in a merged query');

export const sharedReplyReadsPerPrincipal = fromBuild('CACHE010', 'A route cached by @ResponseCache does not reach a read filtered per principal');

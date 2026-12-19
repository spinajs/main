import { join } from 'node:path';

/**
 * `spinajs build` on test/fixtures/manifest-app, which declares the models of models/shop.ts and models/graph.ts. To
 * rebuild it, run `npx spinajs build -o ../manifest.json --no-schemas --allow-no-dirs` in that folder, then set
 * `app.root` to "." (the hash leaves it out).
 */
export const FIXTURE_MANIFEST = join(process.cwd(), 'test', 'fixtures', 'manifest.json');

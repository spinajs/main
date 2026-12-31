import { buildDesign, serveDesign } from '../test/build/design-fixture.ts';

await buildDesign();
const { origin } = await serveDesign();
console.log(`${origin}/docs/  every block: ${origin}/blocks/  shared parts: ${origin}/parts/`);

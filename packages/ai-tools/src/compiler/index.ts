import { defineCompilerPlugin } from '@spinajs/compiler-api';
import { AI_TOOLS } from './mark-reader.js';
import { AiToolMarks } from './marks.js';

/** Fills the manifest section `aiTools` from the marks in the source of the package that is built. */
export default defineCompilerPlugin({
  name: AI_TOOLS,
  writes: ['aiTools'],
  reads: ['controllers'],
  analyze: (ctx) => ({ aiTools: new AiToolMarks(ctx).entries() }),
});

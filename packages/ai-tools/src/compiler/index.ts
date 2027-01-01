import { defineCompilerPlugin } from '@spinajs/compiler-api';
import { AI_TOOL_RULES } from './doctor-rules.js';
import { AI_TOOLS } from './mark-reader.js';
import { AiToolMarks } from './marks.js';

/** Fills the manifest section `aiTools` from the marks in the source of the package that is built, and brings the `AIT` rules of `spinajs doctor`. */
export default defineCompilerPlugin({
  name: AI_TOOLS,
  writes: ['aiTools'],
  reads: ['controllers'],
  analyze: (ctx) => ({ aiTools: new AiToolMarks(ctx).entries() }),
  doctorRules: AI_TOOL_RULES,
});

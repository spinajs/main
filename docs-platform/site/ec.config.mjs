// Joined with `codeBlocks` of src/theme/code-theme.ts. Plugins have to be in this file, or the <Code> component cannot load them.
import { codeBar } from './src/markdown/code-bar.ts';

export default { plugins: [codeBar] };

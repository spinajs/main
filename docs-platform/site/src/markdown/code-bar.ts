import { definePlugin } from '@astrojs/starlight/expressive-code';
import { addClassName, select } from '@astrojs/starlight/expressive-code/hast';

const SHELLS: readonly string[] = ['sh', 'bash'];
/** Blank, indented, a comment, or the end of a block of the shell or of a quoted text. */
const NO_COMMAND = /^(?:\s|#|$|\}|(?:done|elif|else|esac|fi)\b)/;
const CONTINUES = /(?:\\|\||&&)\s*$/;

/** Whether a reader types this line at a prompt, or it goes on with the one above. */
export function isCommand(lines: readonly string[], index: number): boolean {
  return !NO_COMMAND.test(lines[index] ?? '') && !CONTINUES.test(lines[index - 1] ?? '');
}

/**
 * An Expressive Code plugin, see ec.config.mjs. A block without a title gets the name for its bar, and the commands of a terminal block
 * get the class that blocks.css draws the prompt on. Both are CSS text: the search does not find them and nobody copies them.
 */
export const codeBar = definePlugin({
  name: 'Code bar',
  hooks: {
    postprocessRenderedLine: ({ codeBlock, lineIndex, renderData }) => {
      if (!SHELLS.includes(codeBlock.language)) return;
      const lines = codeBlock.getLines().map(({ text }) => text);
      if (isCommand(lines, lineIndex)) addClassName(renderData.lineAst, 'dp-command');
    },
    postprocessRenderedBlock: ({ codeBlock, renderData }) => {
      const header = select('figcaption.header', renderData.blockAst);
      if (header && codeBlock.props.title === undefined) header.properties.dataLabel = SHELLS.includes(codeBlock.language) ? 'terminal' : codeBlock.language || 'text';
    },
  },
});

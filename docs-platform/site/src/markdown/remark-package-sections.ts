import type { List, Paragraph, Root } from 'mdast';
import { toString } from 'mdast-util-to-string';
import { callout } from './remark-alerts.ts';

const NOT_HERE = 'Not in this package';

/** On a README only: the command under `## Install` gets the title bar "npm"; `## Not in this package` with its text becomes a green box. */
export function remarkPackageSections() {
  return ({ children }: Root, file: { readonly path?: string }): void => {
    if (!file.path?.endsWith('README.md')) return;
    const headingAt = (name: string): number => children.findIndex((node) => node.type === 'heading' && node.depth === 2 && toString(node).trim() === name);

    const command = children[headingAt('Install') + 1];
    if (command?.type === 'code' && !command.meta && /^npm i(nstall)? /.test(command.value)) command.meta = 'title="npm"';

    const start = headingAt(NOT_HERE);
    if (start === -1) return;
    const body: (Paragraph | List)[] = [];
    for (const node of children.slice(start + 1)) {
      if (node.type !== 'paragraph' && node.type !== 'list') break;
      body.push(node);
    }
    // No heading, so "On this page" leaves it out. The id is the anchor GitHub gives the heading.
    children.splice(start, body.length + 1, callout('note', NOT_HERE, body, 'not-in-this-package'));
  };
}

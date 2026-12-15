import { parseFileTree, type FileTreeEntry } from '@docs-platform/model/markdown-conventions';
import type { Root } from 'mdast';
import { visit } from 'unist-util-visit';

/** A `tree` fence the parser rejects stays a code block here; the loader reports it as a convention problem. */
export function remarkFileTree() {
  return (tree: Root): void => {
    visit(tree, 'code', (node, index, parent) => {
      if (node.lang !== 'tree' || index === undefined || parent === undefined) return;
      let entries: FileTreeEntry[];
      try {
        entries = parseFileTree(node.value);
      } catch {
        return;
      }
      parent.children[index] = { type: 'html', value: renderTree(entries) };
    });
  };
}

/** parseFileTree guarantees each entry is at most one level deeper than the one above. */
function renderTree(entries: readonly FileTreeEntry[]): string {
  let html = '<div class="dp-file-tree">';
  let depth = -1;
  for (const entry of entries) {
    if (entry.depth > depth) html += '<ul>';
    else html += '</li>' + '</ul></li>'.repeat(depth - entry.depth);
    const comment = entry.comment === undefined ? '' : `<span class="dp-comment">${escapeHtml(entry.comment)}</span>`;
    html += `<li class="${entry.folder ? 'dp-folder' : 'dp-file'}"><span>${escapeHtml(entry.name)}</span>${comment}`;
    depth = entry.depth;
  }
  if (depth >= 0) html += '</li>' + '</ul></li>'.repeat(depth) + '</ul>';
  return `${html}</div>`;
}

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

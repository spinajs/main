import { NewLineKind, type Node, type SourceFile } from 'ts-morph';

/** Puts each note on its own line above the node and its JSDoc, indented like it; a note already in the comment lines above is not repeated. */
export function insertNotes(file: SourceFile, notes: Array<{ node: Node; note: string }>): boolean {
  const text = file.getFullText();
  const byLine = new Map<number, Set<string>>();

  for (const { node, note } of notes) {
    const lineStart = text.lastIndexOf('\n', node.getStart(true) - 1) + 1;
    const above = text.slice(0, lineStart).split('\n').slice(0, -1).map((line) => line.trim());
    const comments = above.slice(above.findLastIndex((line) => !line.startsWith('//')) + 1);
    if (!comments.includes(note)) {
      byLine.set(lineStart, (byLine.get(lineStart) ?? new Set()).add(note));
    }
  }
  if (byLine.size === 0) {
    return false;
  }

  // ts-morph writes one newline kind for the whole text, so a mixed file keeps the one most of its lines use
  const crlfCount = text.split('\r\n').length - 1;
  const crlf = crlfCount > text.split('\n').length - 1 - crlfCount;
  let out = text;
  // from the end, so the earlier offsets stay valid
  for (const [lineStart, lineNotes] of [...byLine].sort(([a], [b]) => b - a)) {
    const indent = /^[ \t]*/.exec(text.slice(lineStart))?.[0] ?? '';
    const added = [...lineNotes].map((note) => `${indent}${note}${crlf ? '\r\n' : '\n'}`).join('');
    out = `${out.slice(0, lineStart)}${added}${out.slice(lineStart)}`;
  }

  const settings = file.getProject().manipulationSettings;
  const previous = settings.getNewLineKind();
  settings.set({ newLineKind: crlf ? NewLineKind.CarriageReturnLineFeed : NewLineKind.LineFeed });
  try {
    file.replaceWithText(out);
  } finally {
    settings.set({ newLineKind: previous });
  }
  return true;
}

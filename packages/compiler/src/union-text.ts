/** The members of a union type as the checker prints it, split at its top level only: `Array<string | null> | undefined` has two. */
export function unionMembers(text: string): string[] {
  const members: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text.charAt(i);
    if ('<([{'.includes(char)) depth++;
    // the `>` of an arrow `=>` closes nothing
    else if (')]}'.includes(char) || (char === '>' && text.charAt(i - 1) !== '=')) depth--;
    else if (depth === 0 && text.startsWith(' | ', i)) {
      members.push(text.slice(start, i));
      start = i + 3;
    }
  }
  return [...members, text.slice(start)];
}

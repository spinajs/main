const FENCED_CODE = /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[^\n]*$/gm;
const HTML_TAG = /<\/?[a-zA-Z][^>\n]*>/g;
const LINK = /!?\[([^\]]*)\]\([^)]*\)/g;
const HEADING_MARK = /^#{1,6}[ \t]+/gm;
const DECORATION = /[`*>|~]+/g;
const ALERT = /^[ \t]*>[ \t]*\[!(note|tip|important|warning|caution)\][ \t]*$/gim;

export function toPlainText(markdown: string): string {
  return markdown
    .replace(ALERT, (_marker, kind: string) => `${kind.charAt(0).toUpperCase()}${kind.slice(1).toLowerCase()}:`)
    .replace(FENCED_CODE, ' ')
    .replace(HTML_TAG, ' ')
    .replace(LINK, '$1')
    .replace(HEADING_MARK, '')
    .replace(DECORATION, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

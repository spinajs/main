/** A headline in two tones: the first sentence, and the rest of the text. */
export interface Headline {
  title: string;
  soft?: string;
}

const HEADLINE = /^\s*<p><strong>([^<&]+)<\/strong><\/p>/;

export function twoTone(text: string): Headline {
  const [, title = text, soft] = /^(.+?[.?!])\s+(.+)$/s.exec(text) ?? [];
  return soft === undefined ? { title } : { title, soft };
}

/** Cuts a first paragraph that is bold and nothing else off the HTML below a heading. */
export function splitHeadline(html: string): { headline: string | undefined; rest: string } {
  const [match = '', headline] = HEADLINE.exec(html) ?? [];
  return { headline, rest: html.slice(match.length) };
}

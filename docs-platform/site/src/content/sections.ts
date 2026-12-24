/** Cuts the HTML of a page before each H2. The H2 stands in a box of Starlight's, so the cut is before that box. */
export function splitSections(html: string): { intro: string; sections: string[] } {
  const [intro = '', ...sections] = html.split(/(?=<div class="sl-heading-wrapper level-h2">)/);
  return intro.startsWith('<div class="sl-heading-wrapper level-h2">') ? { intro: '', sections: [intro, ...sections] } : { intro, sections };
}

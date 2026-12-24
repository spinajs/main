/** Cuts the HTML of a page before each H2, or each H3 of a section. The heading stands in a box of Starlight's, so the cut is before that box. */
export function splitSections(html: string, level: 2 | 3 = 2): { intro: string; sections: string[] } {
  const box = `<div class="sl-heading-wrapper level-h${level}">`;
  const [intro = '', ...sections] = html.split(new RegExp(`(?=${box})`));
  return intro.startsWith(box) ? { intro: '', sections: [intro, ...sections] } : { intro, sections };
}

const LEAD = /^\s*<p>(?:(?!<\/p>)[\s\S])*(?<!:)<\/p>/;

/** Cuts the first paragraph off the HTML of a page. One that ends with a colon belongs to the block below it. */
export function splitLead(html: string): { lead: string; rest: string } {
  const lead = LEAD.exec(html)?.[0] ?? '';
  return { lead, rest: html.slice(lead.length) };
}

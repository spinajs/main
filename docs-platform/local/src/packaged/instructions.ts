import { docsRange, type VersionMatch } from './project-version.ts';

export function packageInstructions(docsVersion: string, match: VersionMatch): string {
  const base =
    `Read-only access to the SpinaJS ${docsVersion} documentation. Start with search_docs; open a hit with get_section ` +
    '(id + section) or get_page (id). list_packages lists every package. Cite the GitHub URL (or the Source URL when ' +
    'present) of every page or section you use.';
  if (match.kind !== 'mismatch') return base;
  return (
    `${base} Warning: this project uses @spinajs ${match.installed}, but these docs describe ${match.docs}. ` +
    `Tell the user to run "npm install --save-dev @spinajs/docs-mcp@${docsRange(match.installed)}" and restart this server.`
  );
}

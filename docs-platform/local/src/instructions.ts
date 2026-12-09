export const LOCAL_INSTRUCTIONS =
  'Read-only access to the SpinaJS documentation in this repository working tree. Start with search_docs; open a hit ' +
  'with get_section (id + section) or get_page (id). list_packages lists every package. Results name the Markdown file ' +
  '(File: docs/...) and its GitHub URL: cite the GitHub URL, and edit the file itself when the docs need a change.';

export interface ServerIdentity {
  readonly instructions: string;
  readonly version?: string;
}

export const LOCAL_IDENTITY: ServerIdentity = { instructions: LOCAL_INSTRUCTIONS };

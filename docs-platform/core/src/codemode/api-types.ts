export interface PageInfoData {
  id: string;
  title: string;
  package: string;
  url: string;
  rawUrl: string;
}

export interface SectionData {
  slug: string;
  heading: string;
  depth: number;
  parentSlug?: string;
  markdown: string;
  url: string;
}

export interface CodeBlockData {
  lang: string;
  code: string;
  section?: string;
  url: string;
}

export interface LinkData {
  targetId: string;
  anchor?: string;
  url: string;
}

export interface PageData extends PageInfoData {
  markdown: string;
  score?: number;
  sections: SectionData[];
  codeBlocks: CodeBlockData[];
  links: LinkData[];
}

export interface PackageData {
  package: string;
  title: string;
  url: string;
  pageCount: number;
}

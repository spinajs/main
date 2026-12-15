import type { PackageKind } from './index-groups.ts';
import type { DocStatus } from './markdown-conventions.ts';

export interface IndexSection {
  slug: string;
  heading: string;
  depth: number;
  markdown: string;
  parentSlug?: string;
}

export interface IndexCodeBlock {
  lang: string;
  code: string;
  title?: string;
  sectionSlug?: string;
}

export interface IndexLink {
  targetId: string;
  anchor?: string;
}

export interface IndexPage {
  id: string;
  url: string;
  rawUrl: string;
  sourcePath: string;
  package: string;
  title: string;
  markdown: string;
  sections: IndexSection[];
  codeBlocks: IndexCodeBlock[];
  links: IndexLink[];
  status?: DocStatus;
}

export interface IndexPackage {
  package: string;
  title: string;
  url: string;
  pageCount: number;
  kind?: PackageKind;
}

export interface DocsIndex {
  version: 1;
  commit: string;
  generatedAt: string;
  siteOrigin: string;
  packages: IndexPackage[];
  pages: IndexPage[];
}

export interface SourceFile {
  sourcePath: string;
  markdown: string;
}

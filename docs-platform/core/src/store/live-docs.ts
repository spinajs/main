import type { LoadedDocs } from './memory-store.ts';
import type { DocPage, DocSection, DocsStore, IndexInfo, PackageInfo, SearchHit, StoreSearchOptions } from './types.ts';

export interface PendingIndex {
  commit: string;
  siteOrigin: string;
  message: string;
}

export class DocsIndexNotReadyError extends Error {
  override name = 'DocsIndexNotReadyError';
}

class LiveStore implements DocsStore {
  private readonly live: LiveDocs;

  constructor(live: LiveDocs) {
    this.live = live;
  }

  get siteOrigin(): string {
    return this.live.current?.store.siteOrigin ?? this.live.pending.siteOrigin;
  }

  search(query: string, opts?: StoreSearchOptions): SearchHit[] {
    return this.live.loadedOrThrow().store.search(query, opts);
  }

  getPage(id: string): DocPage | undefined {
    return this.live.loadedOrThrow().store.getPage(id);
  }

  getSection(id: string, section: string): DocSection | undefined {
    return this.live.loadedOrThrow().store.getSection(id, section);
  }

  listPackages(): PackageInfo[] {
    return this.live.loadedOrThrow().store.listPackages();
  }

  pages(): Iterable<DocPage> {
    return this.live.loadedOrThrow().store.pages();
  }
}

class LiveInfo implements IndexInfo {
  private readonly live: LiveDocs;

  constructor(live: LiveDocs) {
    this.live = live;
  }

  get commit(): string {
    return this.live.current?.info.commit ?? this.live.pending.commit;
  }

  get generatedAt(): string {
    return this.live.current?.info.generatedAt ?? '';
  }

  get siteOrigin(): string {
    return this.live.current?.info.siteOrigin ?? this.live.pending.siteOrigin;
  }

  get pageCount(): number {
    return this.live.current?.info.pageCount ?? 0;
  }

  get sectionCount(): number {
    return this.live.current?.info.sectionCount ?? 0;
  }
}

/**
 * A long-lived MCP server (one per stdio connection) registers its tools once; they hold these
 * store and info objects, which always read the index most recently passed to replace().
 */
export class LiveDocs {
  readonly store: DocsStore = new LiveStore(this);
  readonly info: IndexInfo = new LiveInfo(this);
  readonly pending: PendingIndex;
  private loaded: LoadedDocs | undefined;
  private resolveReady: (docs: LoadedDocs) => void = () => undefined;
  readonly ready: Promise<LoadedDocs> = new Promise((resolve) => {
    this.resolveReady = resolve;
  });

  constructor(pending: PendingIndex) {
    this.pending = { ...pending };
  }

  get current(): LoadedDocs | undefined {
    return this.loaded;
  }

  replace(next: LoadedDocs): void {
    this.loaded = next;
    this.resolveReady(next);
  }

  setPendingMessage(message: string): void {
    this.pending.message = message;
  }

  loadedOrThrow(): LoadedDocs {
    if (this.loaded === undefined) throw new DocsIndexNotReadyError(this.pending.message);
    return this.loaded;
  }
}

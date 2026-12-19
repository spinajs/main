import 'mocha';
import { expect } from 'chai';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ClassInfo } from '@spinajs/di';
import { DefaultControllerCache } from '../src/cache.js';
import type { BaseController } from '../src/base-controller.js';
import type { IControllerDocumentation } from '../src/controller-documentation.js';

const SOURCE = `
export class ExportController {
  /**
   * Two media types
   * @produces application/json
   * @produces   text/plain; version=0.0.4
   */
  public metrics() {}

  /**
   * An empty tag
   * @produces
   */
  public empty() {}

  /**
   * No tag
   * @returns The rows
   */
  public plain() {}
}
`;

const noop = () => {};

/** A cache over an in-memory directory: getDocumentation() parses the file and reads back what it wrote. */
function memoryCache(): DefaultControllerCache {
  const entries = new Map<string, string>();
  const cache = new DefaultControllerCache();
  Object.defineProperty(cache, 'Log', { value: { trace: noop, debug: noop, info: noop, warn: noop, error: noop } });
  Object.defineProperty(cache, 'Hasher', { value: { hash: async (file: string) => file, hashData: async (data: string) => data } });
  Object.defineProperty(cache, 'CacheFS', {
    value: {
      exists: async (key: string) => entries.has(key),
      write: async (key: string, data: string) => void entries.set(key, data),
      read: async (key: string) => Buffer.from(entries.get(key) ?? '{}'),
    },
  });
  return cache;
}

describe('DefaultControllerCache @produces tag', () => {
  let dir: string;
  let methods: IControllerDocumentation['methods'];

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'produces-tag-'));
    const file = join(dir, 'ExportController.ts');
    writeFileSync(file, SOURCE);
    const controller = Object.assign(new ClassInfo<BaseController>(), { name: 'ExportController', file });
    methods = (await memoryCache().getDocumentation(controller)).methods;
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it('keeps every tag in order, trimmed, parameters as written', () => {
    expect(methods.metrics.produces).to.deep.equal(['application/json', 'text/plain; version=0.0.4']);
  });

  it('records an empty tag as an empty value, so the document build can refuse it', () => {
    expect(methods.empty.produces).to.deep.equal(['']);
  });

  it('leaves produces unset without the tag', () => {
    expect(methods.plain).to.not.have.property('produces');
  });
});

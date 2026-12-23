import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readPackageFacts, type PackageFacts } from '../src/package-facts.ts';
import { createTempRepo, type TempRepo } from './support/temp-repo.ts';

const SOURCE = { repoUrl: 'https://github.com/acme/app', ref: 'v4' };
const COMMON = { version: '3.0.23', license: 'MIT', type: 'module', engines: { node: '>=22.0.0' } };

let repo: TempRepo;

beforeEach(async () => {
  repo = await createTempRepo();
});

afterEach(async () => {
  await repo.dispose();
});

async function factsOf(manifests: Record<string, object>): Promise<Map<string, PackageFacts>> {
  for (const [folder, manifest] of Object.entries(manifests)) await repo.write(`packages/${folder}/package.json`, JSON.stringify(manifest));
  repo.git('add', '.');
  return readPackageFacts(repo.root, SOURCE);
}

describe('readPackageFacts', () => {
  it('reads the facts, names the package from its manifest and links the folder', async () => {
    const facts = await factsOf({
      di: { ...COMMON, name: '@acme/di' },
      'template-mjml': {
        ...COMMON,
        name: '@acme/templates-mjml',
        repository: { url: 'https://github.com/acme/old' },
        dependencies: { mjml: '^4.0.0', '@acme/di': '3.0.23' },
        devDependencies: { '@acme/http': '3.0.23' },
      },
      http: { ...COMMON, name: '@acme/http' },
    });
    expect(facts.get('template-mjml')).toEqual({
      folder: 'template-mjml',
      name: '@acme/templates-mjml',
      version: '3.0.23',
      license: 'MIT',
      node: '>=22.0.0',
      moduleType: 'module',
      private: false,
      dependsOn: [{ folder: 'di', name: '@acme/di' }],
      usedBy: [],
      sourceUrl: 'https://github.com/acme/app/tree/v4/packages/template-mjml',
      issuesUrl: 'https://github.com/acme/app/issues',
    });
    expect(facts.get('di')?.usedBy).toEqual([{ folder: 'template-mjml', name: '@acme/templates-mjml' }]);
    expect(facts.get('http')?.usedBy).toEqual([]);
  });

  it('counts peer dependencies as used by, once, and leaves private packages out', async () => {
    const facts = await factsOf({
      di: { ...COMMON, name: '@acme/di' },
      orm: { ...COMMON, name: '@acme/orm', peerDependencies: { '@acme/di': '*' } },
      http: { ...COMMON, name: '@acme/http', dependencies: { '@acme/di': '*' }, peerDependencies: { '@acme/di': '*' } },
      example: { ...COMMON, name: '@acme/example', private: true, dependencies: { '@acme/di': '*' } },
    });
    expect(facts.get('di')?.usedBy.map((ref) => ref.folder)).toEqual(['http', 'orm']);
    expect(facts.get('orm')?.dependsOn).toEqual([]);
    expect(facts.get('example')).toMatchObject({ private: true, dependsOn: [{ folder: 'di', name: '@acme/di' }] });
  });

  it('is empty without packages and names a manifest it cannot use', async () => {
    expect(await readPackageFacts(repo.root, SOURCE)).toEqual(new Map());
    await expect(factsOf({ broken: { name: '@acme/broken' } })).rejects.toThrow('packages/broken/package.json has no name or no version');
  });
});

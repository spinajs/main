import { describe, expect, it } from 'vitest';

import { FIXTURE_PAGE_COUNT } from './support/fixture-index.ts';
import { connectClient } from './support/client.ts';

describe('docs:// resources', () => {
  it('lists every page', async () => {
    const client = await connectClient();
    const { resources } = await client.listResources();
    expect(resources).toHaveLength(FIXTURE_PAGE_COUNT);
    expect(resources).toContainEqual(
      expect.objectContaining({ uri: 'docs://di/01-registering-services', title: 'Registering services', mimeType: 'text/markdown' }),
    );
    await client.close();
  });

  it('reads a page by uri, nested ids included', async () => {
    const client = await connectClient();
    const { contents } = await client.readResource({ uri: 'docs://upgrading/4.0' });
    expect(contents[0]).toMatchObject({ uri: 'docs://upgrading/4.0', mimeType: 'text/markdown' });
    expect(JSON.stringify(contents[0])).toContain('Upgrading to 4.0');
    await client.close();
  });

  it('fails for an unknown page', async () => {
    const client = await connectClient();
    await expect(client.readResource({ uri: 'docs://nope' })).rejects.toThrow();
    await client.close();
  });
});

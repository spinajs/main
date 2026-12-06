import { describe, expect, it } from 'vitest';

import { connectClient, hitPageIds, type Era } from './support/client.ts';

describe.each<Era>(['legacy', 'modern'])('MCP client, %s protocol era', (era) => {
  it('connects, lists tools and calls search_docs', async () => {
    const client = await connectClient({ era });
    expect(client.getServerVersion()?.name).toBe('spinajs-docs');
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(4);
    const result = await client.callTool({ name: 'search_docs', arguments: { query: 'child container lifetime' } });
    expect(hitPageIds(result).length).toBeGreaterThan(0);
    await client.close();
  });
});

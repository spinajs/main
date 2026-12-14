import { describe, expect, it } from 'vitest';

import { connectClient } from './support/client.ts';

describe('server identity', () => {
  it('keeps 1.0.0 plus the commit by default', async () => {
    const client = await connectClient();
    expect(client.getServerVersion()?.version).toBe('1.0.0+fixture00000');
    await client.close();
  });

  it('reports the version a host passes', async () => {
    const client = await connectClient({ server: { version: '4.1.0+fixture00000' } });
    expect(client.getServerVersion()?.version).toBe('4.1.0+fixture00000');
    await client.close();
  });
});

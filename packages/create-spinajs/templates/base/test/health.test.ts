import assert from 'node:assert/strict';
import { useTestApp } from '@spinajs/testing';
import { startServer, TestConfiguration } from './support/app.js';

describe('health', () => {
  const app = useTestApp({ configuration: TestConfiguration });

  it('answers ok', async () => {
    const base = await startServer(app());
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: 'ok' });
  });
});

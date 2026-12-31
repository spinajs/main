import 'mocha';
import { expect } from 'chai';
import { RouteType, routeChainName } from '@spinajs/http';
import type { IActionLocalStoregeContext } from '@spinajs/http';
import { responseCacheKey } from '../src/index.js';

const storage: IActionLocalStoregeContext = { requestId: 'r1', responseStart: new Date(0), responseEnd: new Date(0), responseTime: 0, realIp: undefined };

const keyOf = (url: string, headers: Record<string, string> = {}): string | undefined =>
  responseCacheKey({ namespace: routeChainName({ Type: RouteType.GET }, '/items'), scope: 'shared', vary: ['x-region'] }, { originalUrl: url, headers }, storage, [], []);

describe('response cache key vectors', () => {
  it('keeps the digest of fixed requests', () => {
    expect(keyOf('/items?page=1', { accept: 'application/json' })).to.eq('k2b3EcgPEqrcgl1mfbCiFoBPx0AxvwlCmB4xoMbJE24');
    expect(keyOf('/items?q=zażółć%20gęślą', { accept: 'text/html', 'x-region': 'eu' })).to.eq('pQNE86nT8uZhQgchDKR3WhkB1YgmRzKE1C9dTw84XgM');
    expect(keyOf('/items?q=\u{1F600}')).to.eq('XC3diRtcQxfT7O1AzL6s9r6sw_9vYkHae0fu5zBpUC0');
  });
});

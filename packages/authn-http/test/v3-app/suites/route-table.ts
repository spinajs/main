import { DI } from '@spinajs/di';
import type { BaseController } from '@spinajs/http';
import { Controllers } from '@spinajs/http';

interface Layer {
  route?: { path: string; methods: Record<string, boolean> };
}

/** METHOD /path of every route the mounted controllers serve. */
export async function mountedRoutes(): Promise<string[]> {
  const listed = await (DI.get(Controllers) as Controllers).Controllers;
  const out: string[] = [];
  for (const ci of listed) {
    const stack = ((ci.instance as BaseController | undefined)?.Router as unknown as { stack?: Layer[] } | undefined)?.stack ?? [];
    for (const layer of stack) {
      if (!layer.route) continue;
      for (const [method, on] of Object.entries(layer.route.methods)) if (on) out.push(`${method.toUpperCase()} ${layer.route.path}`);
    }
  }
  return out;
}

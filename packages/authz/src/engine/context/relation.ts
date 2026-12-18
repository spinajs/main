import type { RelationResolver } from '../../contracts/adapter.js';
import type { ResourceType } from '../../contracts/principal.js';
import type { Engine } from '../types.js';

export function relation(engine: Engine, type: ResourceType, name: string): RelationResolver | undefined {
  return engine.relationIndex.get(`${type}\u0000${name}`);
}

import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';

export interface LuaScript {
  readonly source: string;
  readonly sha: string;
}

const lua = (source: string): LuaScript => ({ source, sha: createHash('sha1').update(source).digest('hex') });

/**
 * KEYS[1] the entry, ARGV[1] the prefix of version keys. Answers nil for no entry, else '1' (valid) or '0' followed by
 * the entry. A version key that is gone never matches. An invalid or malformed entry is deleted. Version keys are built
 * here, not passed in KEYS: standalone Redis and Sentinel only, not Cluster.
 */
export const READ_ENTRY = lua(`
local raw = redis.call('GET', KEYS[1])
if not raw then return false end
local first = string.find(raw, '\\n', 1, true)
local second = first and string.find(raw, '\\n', first + 1, true)
if not second then
  redis.call('DEL', KEYS[1])
  return false
end
local stored = {}
for version in string.gmatch(string.sub(raw, first + 1, second - 1), ',([^,]*)') do
  stored[#stored + 1] = version
end
local valid = '1'
local i = 0
for tag in string.gmatch(string.sub(raw, 1, first - 1), ',([^,]*)') do
  i = i + 1
  local current = redis.call('GET', ARGV[1] .. tag)
  if not current or tostring(current) ~= stored[i] then valid = '0' end
end
if valid == '0' then redis.call('DEL', KEYS[1]) end
return valid .. raw
`);

/**
 * KEYS the version keys; ARGV[1] how long a version is kept (ms), ARGV[2] a nonce of this call. A kept key is answered
 * and renewed, a missing one gets a new token; one string, the versions one per line. Atomic, so two callers that
 * miss the same key get one token. The time of the run keeps a call Redis runs twice (a command ioredis sends again
 * after a reconnect) from writing its first token again.
 */
export const READ_VERSIONS = lua(`
local now = redis.call('TIME')
local token = ARGV[2] .. '.' .. now[1] .. '.' .. now[2] .. '.'
local out = {}
for i = 1, #KEYS do
  local current = redis.call('GET', KEYS[i])
  if current then
    redis.call('PEXPIRE', KEYS[i], ARGV[1])
  else
    current = token .. i
    redis.call('SET', KEYS[i], current, 'PX', ARGV[1])
  end
  out[i] = current
end
return table.concat(out, '\\n')
`);

/** KEYS the version keys to move; ARGV[1] how long a version is kept (ms), ARGV[2] a nonce of this call. */
export const BUMP_TAGS = lua(`
local now = redis.call('TIME')
local token = ARGV[2] .. '.' .. now[1] .. '.' .. now[2] .. '.'
for i = 1, #KEYS do
  redis.call('SET', KEYS[i], token .. i, 'PX', ARGV[1])
end
return #KEYS
`);

/** EVALSHA; EVAL when Redis does not know the script (first call, a restart, SCRIPT FLUSH), which loads it too. */
export async function runScript(client: Redis, script: LuaScript, keys: readonly string[], args: readonly string[]): Promise<unknown> {
  try {
    return await client.evalsha(script.sha, keys.length, ...keys, ...args);
  } catch (error) {
    if (!(error instanceof Error) || !error.message.startsWith('NOSCRIPT')) throw error;
    return client.eval(script.source, keys.length, ...keys, ...args);
  }
}

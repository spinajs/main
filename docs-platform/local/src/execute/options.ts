export const EXECUTE_ENV = 'DOCS_MCP_EXECUTE';

export function executeEnabled(flag: boolean | undefined, env: Readonly<Record<string, string | undefined>>): boolean {
  if (flag !== undefined) return flag;
  const value = env[EXECUTE_ENV]?.trim().toLowerCase();
  return !(value === 'off' || value === '0' || value === 'false');
}

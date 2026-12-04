export interface ExecuteLimits {
  maxCodeChars: number;
  cpuMs: number;
  wallMs: number;
  /** Read by the Worker Loader runner of lane dx only. */
  subRequests: number;
  maxDocsCalls: number;
  maxResultChars: number;
  maxLogChars: number;
}

export const EXECUTE_LIMITS: Readonly<ExecuteLimits> = {
  maxCodeChars: 20_000,
  cpuMs: 1_000,
  wallMs: 10_000,
  subRequests: 60,
  maxDocsCalls: 50,
  maxResultChars: 24_000,
  maxLogChars: 4_000,
};

export const FACADE_LIMITS = {
  searchDefault: 10,
  searchMax: 25,
  loadMax: 50,
  queryMaxChars: 200,
  idMaxChars: 300,
} as const;

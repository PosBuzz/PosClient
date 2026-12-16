/** Redis key a worker process refreshes while it is alive (expires on its own if the process dies). */
export const HEARTBEAT_INTERVAL_MS = 10_000;
export const HEARTBEAT_TTL_SECONDS = 30;

export function heartbeatKey(redisPrefix: string, workerId: string): string {
  return `${redisPrefix}:worker:heartbeat:${workerId}`;
}

export function heartbeatPattern(redisPrefix: string): string {
  return `${redisPrefix}:worker:heartbeat:*`;
}

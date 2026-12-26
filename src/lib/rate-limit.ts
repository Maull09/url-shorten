import { createHash } from "node:crypto";
import { getRedis } from "./redis";

const WINDOW_MS = 60_000;
const MAX_REQUESTS = 10;
const MAX_BUCKETS = 10_000;
const buckets = new Map<string, { count: number; resetAt: number }>();

export function checkRateLimit(clientIp: string, now = Date.now()): number {
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }

  const bucket = buckets.get(clientIp);

  if (bucket) {
    if (bucket.count >= MAX_REQUESTS) {
      return Math.ceil((bucket.resetAt - now) / 1000);
    }

    bucket.count++;
    return 0;
  }

  if (buckets.size >= MAX_BUCKETS) return 60;

  buckets.set(clientIp, { count: 1, resetAt: now + WINDOW_MS });
  return 0;
}
export async function checkSharedRateLimit(identity: string): Promise<number> {
  const connection = getRedis();
  if (!connection) return checkRateLimit(identity);

  const key = "shortener:rate:" + createHash("sha256").update(identity).digest("hex");
  const redis = await connection;
  const retryMs = await redis.withCommandOptions({ abortSignal: AbortSignal.timeout(1000) }).eval(`
    local ttl = redis.call('PTTL', KEYS[1])
    if ttl < 0 then
      redis.call('SET', KEYS[1], 1, 'PX', ARGV[1])
      return 0
    end
    if tonumber(redis.call('GET', KEYS[1])) >= tonumber(ARGV[2]) then
      return math.max(ttl, 1)
    end
    redis.call('INCR', KEYS[1])
    return 0
  `, { keys: [key], arguments: [String(WINDOW_MS), String(MAX_REQUESTS)] });
  if (typeof retryMs !== "number") throw new Error("Invalid rate limit response");
  return Math.ceil(retryMs / 1000);
}

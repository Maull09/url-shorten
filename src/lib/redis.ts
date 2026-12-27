import "server-only";
import { createClient } from "redis";

function createRedis(url: string) {
  const client = createClient({
    url,
    disableOfflineQueue: true,
    socket: { connectTimeout: 1000, reconnectStrategy: false },
  });
  client.on("error", () => console.error("Redis connection error"));
  return client;
}

let client: ReturnType<typeof createRedis> | undefined;
let connection: Promise<ReturnType<typeof createRedis>> | undefined;

export function getRedis() {
  const url = process.env.REDIS_URL;
  if (!url) return undefined;

  if (!client?.isOpen) {
    const next = createRedis(url);
    client = next;
    connection = next.connect().then(() => next);
  }
  return connection;
}

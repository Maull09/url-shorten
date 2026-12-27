import "server-only";
import { ServiceError } from "./errors";
import { getRedis } from "./redis";
import { getSupabase } from "./supabase";

type Destination = { target_url: string; generation: string };

const cacheKey = (code: string) => `shortener:destination:${code}`;
const cacheTimeout = () => ({ abortSignal: AbortSignal.timeout(1000) });

export async function readCachedDestination(code: string): Promise<Destination | null> {
  try {
    const redis = await getRedis();
    const raw = await redis?.withCommandOptions(cacheTimeout()).get(cacheKey(code));
    if (!raw) return null;
    const destination = JSON.parse(raw) as Destination;
    if (typeof destination?.target_url === "string" && typeof destination.generation === "string") return destination;
  } catch {
    // The authoritative lookup can still serve redirects during a cache outage.
  }
  return null;
}

export async function cacheDestination(code: string, destination: Destination) {
  try {
    const redis = await getRedis();
    await redis?.withCommandOptions(cacheTimeout()).set(cacheKey(code), JSON.stringify(destination), { EX: 60 });
  } catch {
    // The outbox still records the click.
  }
}

export async function invalidateDestination(code: string) {
  try {
    const redis = await getRedis();
    await redis?.withCommandOptions(cacheTimeout()).del(cacheKey(code));
  } catch {
    // The generation check in enqueue_link_click rejects stale entries.
  }
}

export async function findDestination(code: string): Promise<Destination | null> {
  const { data, error } = await getSupabase().from("links")
    .select("target_url, generation").eq("code", code)
    .abortSignal(AbortSignal.timeout(10_000)).maybeSingle();
  if (error) throw new ServiceError("Could not look up link.");
  return data;
}

export async function enqueueClick(code: string, generation: string): Promise<boolean> {
  const { data, error } = await getSupabase().rpc("enqueue_link_click", {
    link_code: code, link_generation: generation,
  }).abortSignal(AbortSignal.timeout(10_000));
  if (error || typeof data !== "boolean") throw new ServiceError("Could not queue link visit.");
  return data;
}

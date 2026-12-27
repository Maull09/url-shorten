import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { createClient } from "@supabase/supabase-js";
import pg from "pg";

const { SUPABASE_URL, SUPABASE_SECRET_KEY, CLICK_SHARD_0_URL, CLICK_SHARD_1_URL, CLICK_SHARD_CREDENTIAL_FILE } = process.env;
if (![SUPABASE_URL, SUPABASE_SECRET_KEY, CLICK_SHARD_0_URL, CLICK_SHARD_1_URL].every(Boolean)
    || CLICK_SHARD_0_URL === CLICK_SHARD_1_URL) {
  throw new Error("Configure Supabase and two distinct PostgreSQL shard URLs.");
}

const credential = CLICK_SHARD_CREDENTIAL_FILE
  ? (await readFile(CLICK_SHARD_CREDENTIAL_FILE, "utf8")).replace(/\n+$/, "")
  : undefined;
if (credential === "") throw new Error("The click shard credential file is empty.");

const supabase = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});
const shards = [CLICK_SHARD_0_URL, CLICK_SHARD_1_URL].map((connectionString) => {
  const url = new URL(connectionString);
  if (credential !== undefined) url.password = encodeURIComponent(credential);
  return new pg.Pool({
    connectionString: url.href, max: 1, connectionTimeoutMillis: 3000, query_timeout: 5000,
  });
});
for (const shard of shards) shard.on("error", () => console.error("Click shard connection lost"));

let stopping = false;
process.on("SIGTERM", () => { stopping = true; });
process.on("SIGINT", () => { stopping = true; });

try {
  while (!stopping) {
    try {
      const claim = await supabase.rpc("claim_link_click").abortSignal(AbortSignal.timeout(5000)).maybeSingle();
      if (claim.error) throw claim.error;
      const event = claim.data;
      if (!event) {
        await delay(500);
        continue;
      }

      // Keep the number and ordering of shards stable for existing event IDs.
      const shard = createHash("sha256").update(event.code).digest()[0] % shards.length;
      await shards[shard].query(
        "insert into click_events (event_id, code, occurred_at) values ($1, $2, $3) on conflict (event_id) do nothing",
        [event.event_id, event.code, event.occurred_at],
      );
      const completed = await supabase.rpc("complete_link_click", {
        click_id: event.event_id, claimed_attempt: event.attempt,
      }).abortSignal(AbortSignal.timeout(5000));
      if (completed.error) throw completed.error;
    } catch {
      console.error("Click processing failed; queued work remains eligible for retry.");
      await delay(1000);
    }
  }
} finally {
  await Promise.all(shards.map((shard) => shard.end()));
}

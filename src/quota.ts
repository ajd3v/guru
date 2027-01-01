import type Database from "better-sqlite3";

export const INITIAL_ASKS = 5;
export const DAILY_ASKS = 5;
type Counter = { used: number; trial_ended: string | null; day: string; daily_used: number };
export type Allowance = { remaining: number; phase: "initial" | "daily"; resetAt: string };
export type Bucket = { key: string; scale?: number; seed?: Partial<Counter> };
const dayOf = (now: Date) => now.toISOString().slice(0, 10);
const nextDay = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();

/** How long an idle guest, and the network address they used, is remembered. */
export const GUEST_DAYS = 30;
export function initAllowances(db: Database.Database, now = new Date()) {
  db.exec("create table if not exists ask_allowance (key text primary key, used integer not null, trial_ended text, day text not null, daily_used integer not null)");
  // A guest who comes back after this long starts with as many questions as the day would have
  // given them, so forgetting them costs nothing.
  db.prepare("delete from ask_allowance where (key like 'device:%' or key like 'ip:%') and (used = 0 or day < ?)").run(dayOf(new Date(now.getTime() - GUEST_DAYS * 86_400_000)));
}
const seeded = (bucket: Bucket, now: Date): Counter => ({ used: bucket.seed?.used ?? 0, trial_ended: bucket.seed?.trial_ended ?? null, day: bucket.seed?.day ?? dayOf(now), daily_used: bucket.seed?.daily_used ?? 0 });
const stored = (db: Database.Database, bucket: Bucket) =>
  db.prepare("select used, trial_ended, day, daily_used from ask_allowance where key = ?").get(bucket.key) as Counter | undefined;
function counter(db: Database.Database, bucket: Bucket, now: Date): Counter {
  const row = seeded(bucket, now);
  db.prepare("insert or ignore into ask_allowance values (?, ?, ?, ?, ?)").run(bucket.key, row.used, row.trial_ended, row.day, row.daily_used);
  return stored(db, bucket)!;
}
function state(row: Counter, scale: number, now: Date): Allowance {
  if (row.used < INITIAL_ASKS * scale) return { remaining: INITIAL_ASKS * scale - row.used, phase: "initial", resetAt: nextDay(now) };
  return { remaining: row.trial_ended === dayOf(now) ? 0 : Math.max(0, DAILY_ASKS * scale - (row.day === dayOf(now) ? row.daily_used : 0)), phase: "daily", resetAt: nextDay(now) };
}
/** Stores nothing. The front page asks this for every visitor, health checks included. */
export function readAllowance(db: Database.Database, bucket: Bucket, now = new Date()) {
  return state(stored(db, bucket) ?? seeded(bucket, now), bucket.scale ?? 1, now);
}
/** Write down usage that so far lives only in the reader's library, before that library goes. */
export const keepAllowance = (db: Database.Database, bucket: Bucket, now = new Date()) => void counter(db, bucket, now);
/** Reserve all counters together before starting model work. A refusal spends nothing. */
export function reserveAsk(db: Database.Database, buckets: Bucket[], now = new Date()) {
  return db.transaction(() => {
    const rows = buckets.map((bucket) => counter(db, bucket, now));
    const states = rows.map((row, i) => state(row, buckets[i].scale ?? 1, now));
    const blocked = states.findIndex((s) => s.remaining === 0);
    if (blocked >= 0) return { allowed: false, network: blocked > 0, allowance: states[0] };
    for (const [i, row] of rows.entries()) {
      const limit = INITIAL_ASKS * (buckets[i].scale ?? 1);
      const initial = row.used < limit;
      db.prepare("update ask_allowance set used = ?, trial_ended = ?, day = ?, daily_used = ? where key = ?").run(
        row.used + 1, initial && row.used + 1 === limit ? dayOf(now) : row.trial_ended,
        dayOf(now), initial ? 0 : (row.day === dayOf(now) ? row.daily_used : 0) + 1, buckets[i].key,
      );
    }
    return { allowed: true, network: false, allowance: readAllowance(db, buckets[0], now) };
  }).immediate();
}
/** Give back one reserved request, for an answer that never came. Safe beside other requests in progress. */
export function refundAsk(db: Database.Database, buckets: Bucket[], now = new Date()) {
  return db.transaction(() => {
    for (const bucket of buckets) {
      const row = counter(db, bucket, now);
      if (!row.used) continue;
      const initial = row.used <= INITIAL_ASKS * (bucket.scale ?? 1);
      db.prepare("update ask_allowance set used = ?, trial_ended = ?, daily_used = ? where key = ?").run(
        row.used - 1, initial ? null : row.trial_ended, Math.max(0, row.daily_used - 1), bucket.key,
      );
    }
    return readAllowance(db, buckets[0], now);
  }).immediate();
}
/** Preserve usage recorded before this policy, including existing readers already past five. */
export function accountSeed(library: Database.Database, now = new Date()): Partial<Counter> {
  const used = (library.prepare("select count(*) n from asks").get() as { n: number }).n;
  const fifth = library.prepare("select substr(at,1,10) day from asks order by at,id limit 1 offset ?").get(INITIAL_ASKS - 1) as { day: string } | undefined;
  const daily = library.prepare("select count(*) n from asks where substr(at,1,10) = ?").get(dayOf(now)) as { n: number };
  return { used, trial_ended: fifth?.day ?? null, day: dayOf(now), daily_used: fifth?.day === dayOf(now) ? 0 : daily.n };
}
export function allowanceText(value: Allowance) {
  return value.phase === "initial" ? `${value.remaining} of ${INITIAL_ASKS} initial Ask requests left. Then ${DAILY_ASKS} per day.` : `${value.remaining} of ${DAILY_ASKS} Ask requests left today. Resets at 00:00 UTC.`;
}
/** Blank question text older than this many days. The event and its time stay, so usage can still be counted. Zero keeps it. */
export function forgetQuestions(db: Database.Database, days: number, now = new Date()) {
  if (!days) return;
  db.prepare("update log set q = '', flag = '' where q <> '' and at < ?").run(new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 19).replace("T", " "));
}

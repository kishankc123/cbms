import { createHash } from "node:crypto";
import { COMBINATION_WINDOW_DAYS, findCombination, type CombinationEntry } from "./combinations";

// Which book entry each unmatched bank line is likely to be. Pure rules, no database: the bank lines and the entries still to be matched
// are read once and everything is worked out together, so a long statement costs no more trips to the database than a short one.

export type LineToMatch = { id: string; date: string; amount: number; description: string; reference: string };
export type EntryToMatch = { journalLineId: string; date: string; amount: number; memo: string | null; description: string | null; reference: string | null };
export type Suggestion = { journalLineId: string; score: number; tier: "exact" | "suggested" };

export const MATCH_WINDOW_DAYS = 10;
const cents = (n: number) => Math.round(n * 100);
const dayOf = (date: string) => Date.parse(date + "T00:00:00Z") / 86_400_000;

function textOverlapScore(a: string, b: string) {
  const na = a.toLowerCase().trim();
  const nb = b.toLowerCase().trim();
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.includes(nb) || nb.includes(na)) return 0.7;
  const tokensA = new Set(na.split(/\s+/).filter((t) => t.length > 2));
  const tokensB = new Set(nb.split(/\s+/).filter((t) => t.length > 2));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let overlap = 0;
  for (const t of tokensA) if (tokensB.has(t)) overlap++;
  return overlap / Math.max(tokensA.size, tokensB.size);
}

/**
 * How well a book entry fits a bank line, or null when it cannot be the one. The amount must be the same and the dates close; the nearness
 * of the dates, the reference and the wording make up the rest. Nothing is matched by this alone: every match still needs a person's OK.
 */
export function scoreMatch(line: LineToMatch, entry: EntryToMatch): number | null {
  if (cents(line.amount) !== cents(entry.amount)) return null;
  const gap = Math.abs(dayOf(line.date) - dayOf(entry.date));
  if (gap > MATCH_WINDOW_DAYS) return null;
  let score = 50;
  if (gap === 0) score += 20;
  else if (gap <= 3) score += 10;
  else if (gap <= 7) score += 5;
  if (line.reference && entry.reference) score += textOverlapScore(line.reference, entry.reference) * 20;
  score += Math.max(textOverlapScore(line.description, entry.description ?? ""), textOverlapScore(line.description, entry.memo ?? "")) * 10;
  return Math.min(100, Math.round(score));
}

/**
 * The best entry for every bank line that has one. The surest pairs are settled first and an entry is given to one line only, so two bank
 * lines of the same amount are never both offered the same entry.
 */
export function suggestMatches(lines: readonly LineToMatch[], entries: readonly EntryToMatch[]): Map<string, Suggestion> {
  const byAmount = new Map<number, EntryToMatch[]>();
  for (const e of entries) {
    const list = byAmount.get(cents(e.amount));
    if (list) list.push(e);
    else byAmount.set(cents(e.amount), [e]);
  }
  const pairs: { lineId: string; journalLineId: string; score: number; gap: number }[] = [];
  for (const line of lines) {
    for (const e of byAmount.get(cents(line.amount)) ?? []) {
      const score = scoreMatch(line, e);
      if (score !== null) pairs.push({ lineId: line.id, journalLineId: e.journalLineId, score, gap: Math.abs(dayOf(line.date) - dayOf(e.date)) });
    }
  }
  // The ids last, so the same books always give the same answer.
  pairs.sort((a, b) => b.score - a.score || a.gap - b.gap || a.lineId.localeCompare(b.lineId) || a.journalLineId.localeCompare(b.journalLineId));
  const out = new Map<string, Suggestion>();
  const taken = new Set<string>();
  for (const p of pairs) {
    if (out.has(p.lineId) || taken.has(p.journalLineId)) continue;
    out.set(p.lineId, { journalLineId: p.journalLineId, score: p.score, tier: p.score >= 90 ? "exact" : "suggested" });
    taken.add(p.journalLineId);
  }
  return out;
}

// Looking for entries that add up is by far the slowest part, and the answer only changes when the entries near a line do. The answers are kept
// (under a fingerprint of everything that went into them), so turning a page or confirming one match does not search for every line again.
const answers = new Map<string, string[] | null>();
const MAX_ANSWERS = 20_000;
function combinationFor(near: CombinationEntry[], target: number, date: string): string[] | null {
  const key = createHash("sha1")
    .update(`${target}|${date}|${near.map((e) => `${e.id}:${e.cents}:${e.date}`).join("|")}`)
    .digest("base64");
  const known = answers.get(key);
  if (known !== undefined) return known;
  const ids = findCombination(near, target, date);
  if (answers.size >= MAX_ANSWERS) answers.delete(answers.keys().next().value!);
  answers.set(key, ids);
  return ids;
}

/** For the lines with no single entry: the entries that add up to each, oldest bank line first, an entry never used twice. */
export function suggestCombinations(lines: readonly LineToMatch[], entries: readonly EntryToMatch[], suggested: ReadonlyMap<string, Suggestion>): Map<string, string[]> {
  const taken = new Set([...suggested.values()].map((s) => s.journalLineId));
  const pool = entries.filter((e) => !taken.has(e.journalLineId)).map((e) => ({ id: e.journalLineId, cents: cents(e.amount), date: e.date, day: dayOf(e.date) }));
  const out = new Map<string, string[]>();
  for (const line of lines.filter((l) => !suggested.has(l.id)).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))) {
    const day = dayOf(line.date);
    const near = pool.filter((e) => !taken.has(e.id) && Math.abs(e.day - day) <= COMBINATION_WINDOW_DAYS);
    const ids = near.length > 1 ? combinationFor(near, cents(line.amount), line.date) : null;
    if (!ids) continue;
    out.set(line.id, ids);
    ids.forEach((id) => taken.add(id));
  }
  return out;
}

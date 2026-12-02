// Project rules that need no database: what a project's state is called, where its bar sits on the timeline, and what a project form may contain.
// The screen and the tests use the same functions.

import { addDays, validateADDate, type CalendarSystem } from "@/lib/calendar";
import { bucketOf } from "@/lib/dashboard/cash-flow-rules";

export type ProjectStatus = "active" | "closed";
export type PhaseTone = "success" | "pending" | "action" | "critical" | "neutral";
export type Phase = { key: "closed" | "not_started" | "over_budget" | "past_end" | "near_budget" | "in_progress"; label: string; tone: PhaseTone };

/** Where a project stands, in the one word shown beside it. `budgetUsed` is costs over the cost budget (1 = all of it), or null when no budget was set. */
export function phaseOf(p: { status: ProjectStatus; startDate: string; endDate: string | null; budgetUsed: number | null }, today: string): Phase {
  if (p.status === "closed") return { key: "closed", label: "Closed", tone: "neutral" };
  if (p.startDate > today) return { key: "not_started", label: "Not started", tone: "pending" };
  if (p.budgetUsed !== null && p.budgetUsed >= 1) return { key: "over_budget", label: "Over budget", tone: "critical" };
  if (p.endDate && p.endDate < today) return { key: "past_end", label: "Past end date", tone: "action" };
  if (p.budgetUsed !== null && p.budgetUsed >= 0.85) return { key: "near_budget", label: "Near budget", tone: "action" };
  return { key: "in_progress", label: "In progress", tone: "success" };
}

// ---------------------------------------------------------------------------------------------------------------------- timeline

export type TimelineMonth = { key: string; label: string; leftPct: number; widthPct: number };
export type Timeline = { from: string; to: string; days: number; months: TimelineMonth[]; todayPct: number };
export type Bar = { leftPct: number; widthPct: number; openEnded: boolean };

const dayNumber = (iso: string) => Math.round(Date.parse(iso + "T00:00:00Z") / 86_400_000);
const daysBetween = (from: string, to: string) => dayNumber(to) - dayNumber(from);

/**
 * The stretch of calendar the timeline draws: whole months of the organization's calendar, from the earliest start (or today) to the latest end (or a
 * month and a half after today, so a project with no end date has room to run). Positions are shares of that stretch, so a month is as wide as it is long.
 */
export function buildTimeline(projects: { startDate: string; endDate: string | null }[], today: string, calendar: CalendarSystem): Timeline {
  let low = today;
  let high = addDays(today, 45);
  for (const p of projects) {
    if (p.startDate < low) low = p.startDate;
    if ((p.endDate ?? p.startDate) > high) high = p.endDate ?? p.startDate;
  }
  const from = bucketOf(low, "month", calendar).start;
  // The last day of the month that holds `high`: the day before the next month starts (no month is longer than 32 days).
  const to = addDays(bucketOf(addDays(bucketOf(high, "month", calendar).start, 32), "month", calendar).start, -1);
  const days = daysBetween(from, to) + 1;

  const months: TimelineMonth[] = [];
  for (let start = from; start <= to; ) {
    const b = bucketOf(start, "month", calendar);
    const next = bucketOf(addDays(b.start, 32), "month", calendar).start;
    months.push({ key: b.key, label: b.label, leftPct: (daysBetween(from, b.start) / days) * 100, widthPct: (daysBetween(b.start, next) / days) * 100 });
    start = next;
  }
  return { from, to, days, months, todayPct: (daysBetween(from, today) / days) * 100 };
}

/** A project's bar: from its start to its end, or to the end of the timeline when it has none. */
export function barFor(p: { startDate: string; endDate: string | null }, t: Timeline): Bar {
  const left = Math.max(daysBetween(t.from, p.startDate), 0);
  const end = p.endDate ? daysBetween(t.from, p.endDate) + 1 : t.days;
  return { leftPct: (left / t.days) * 100, widthPct: (Math.max(end - left, 1) / t.days) * 100, openEnded: !p.endDate };
}

// ---------------------------------------------------------------------------------------------------------------------- the form

export type ProjectInput = {
  name: string;
  code?: string | null;
  customerId?: string | null;
  description?: string | null;
  startDate: string;
  endDate?: string | null;
  contractValue?: number | null;
  budgets: { accountId: string; amount: number }[];
};

/** What is wrong with a project form, in plain words, or null when it can be saved. */
export function projectInputProblem(input: ProjectInput): string | null {
  const name = input.name?.trim() ?? "";
  if (!name) return "Enter a name for the project.";
  if (name.length > 120) return "The project name can be at most 120 characters.";
  if ((input.code?.trim() ?? "").length > 30) return "The project code can be at most 30 characters.";
  if (!input.startDate || !validateADDate(input.startDate)) return "Choose the date the project starts.";
  if (input.endDate) {
    if (!validateADDate(input.endDate)) return "The end date isn't a valid date.";
    if (input.endDate < input.startDate) return "The end date can't be before the start date.";
  }
  if (input.contractValue !== null && input.contractValue !== undefined && !(input.contractValue >= 0)) return "The contract value can't be negative.";
  const seen = new Set<string>();
  for (const b of input.budgets) {
    if (!b.accountId) return "Choose an account for every budget line, or remove the empty line.";
    if (!(b.amount > 0)) return "Every budget line needs an amount above zero.";
    if (seen.has(b.accountId)) return "An account can only appear once in the budget.";
    seen.add(b.accountId);
  }
  return null;
}

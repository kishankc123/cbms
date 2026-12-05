import { and, desc, eq, gte, ilike, inArray, isNull, lte, ne, notInArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { accounts, customers, expenses, journalEntries, journalLines, projectSplits, projects, purchaseBills, salesInvoices, vendors } from "@/db/schema";
import { logAuditEvent } from "@/lib/audit";
import { postReclass } from "@/lib/ledger/reclass";
import type { PostLineInput } from "@/lib/ledger/post";
import { resolveProjectTag } from "./tags";

// Moving a document to another project (or assigning one that has none). The books don't change: a small voucher takes each cost or revenue line off the
// project it is on and puts the same amount, on the same account, on the new one. It carries the document as its source, so editing or voiding the document
// later takes it back with the rest, and the document's own project is changed with it so the edit puts everything where it belongs.

export type MovableKind = "expense" | "purchase_bill" | "sales_invoice";
export const KIND_LABEL: Record<MovableKind, string> = { expense: "Expense", purchase_bill: "Purchase", sales_invoice: "Sale" };

const round2 = (n: number) => Math.round(n * 100) / 100;

type Doc = { id: string; number: string; date: string; projectId: string | null; split: boolean };

/** Whether any stored line names a project of its own (a document whose lines go to different projects can't be moved whole). */
export const linesHaveProjects = (lines: unknown): boolean => Array.isArray(lines) && lines.some((l) => Boolean((l as { projectId?: string | null }).projectId));

async function loadDoc(tenantId: string, kind: MovableKind, id: string): Promise<Doc> {
  if (kind === "expense") {
    const [e] = await db.select().from(expenses).where(and(eq(expenses.id, id), eq(expenses.tenantId, tenantId))).limit(1);
    if (!e) throw new Error("Expense not found.");
    if (e.status === "void") throw new Error(`Expense ${e.expenseNumber} is void, so it can't be moved.`);
    const [split] = await db.select({ id: projectSplits.id }).from(projectSplits).where(and(eq(projectSplits.tenantId, tenantId), eq(projectSplits.sourceType, "expense"), eq(projectSplits.sourceId, id))).limit(1);
    return { id, number: e.expenseNumber, date: e.expenseDate, projectId: e.projectId, split: Boolean(split) };
  }
  if (kind === "purchase_bill") {
    const [b] = await db.select().from(purchaseBills).where(and(eq(purchaseBills.id, id), eq(purchaseBills.tenantId, tenantId))).limit(1);
    if (!b) throw new Error("Bill not found.");
    if (b.status === "void" || b.status === "draft") throw new Error(`Bill ${b.billNumber} is ${b.status}, so it can't be moved.`);
    if (b.purchaseType === "asset") throw new Error(`Bill ${b.billNumber} is an asset purchase, which is not a project cost.`);
    return { id, number: b.billNumber, date: b.billDate, projectId: b.projectId, split: linesHaveProjects(b.lineItems) };
  }
  const [i] = await db.select().from(salesInvoices).where(and(eq(salesInvoices.id, id), eq(salesInvoices.tenantId, tenantId))).limit(1);
  if (!i) throw new Error("Invoice not found.");
  if (i.status === "void" || i.status === "draft") throw new Error(`Invoice ${i.invoiceNumber} is ${i.status}, so it can't be moved.`);
  return { id, number: i.invoiceNumber, date: i.invoiceDate, projectId: i.projectId, split: linesHaveProjects(i.lineItems) };
}

async function writeProject(kind: MovableKind, tenantId: string, id: string, projectId: string | null) {
  if (kind === "expense") await db.update(expenses).set({ projectId }).where(and(eq(expenses.id, id), eq(expenses.tenantId, tenantId)));
  else if (kind === "purchase_bill") await db.update(purchaseBills).set({ projectId }).where(and(eq(purchaseBills.id, id), eq(purchaseBills.tenantId, tenantId)));
  else await db.update(salesInvoices).set({ projectId }).where(and(eq(salesInvoices.id, id), eq(salesInvoices.tenantId, tenantId)));
}

/** What the document has on each project now: its income and expense lines in force, by account and project, debit minus credit. */
async function netByAccountAndProject(tenantId: string, sourceId: string) {
  return db
    .select({ accountId: journalLines.accountId, projectId: journalLines.projectId, net: sql<string>`coalesce(sum(${journalLines.debitAmount} - ${journalLines.creditAmount}), 0)` })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(journalEntries.tenantId, tenantId), eq(journalEntries.sourceId, sourceId), eq(journalEntries.isReversed, false), isNull(journalEntries.reversalOfId), inArray(accounts.category, ["income", "expense"])))
    .groupBy(journalLines.accountId, journalLines.projectId);
}

/** The voucher lines that take the amounts off the projects they are on and put them on `target`. Pure. */
export function moveLines(current: { accountId: string; projectId: string | null; net: number }[], target: string | null): PostLineInput[] {
  const lines: PostLineInput[] = [];
  for (const c of current) {
    const n = round2(c.net);
    if (n === 0 || c.projectId === target) continue;
    if (n > 0) lines.push({ accountId: c.accountId, creditAmount: n, projectId: c.projectId }, { accountId: c.accountId, debitAmount: n, projectId: target });
    else lines.push({ accountId: c.accountId, debitAmount: -n, projectId: c.projectId }, { accountId: c.accountId, creditAmount: -n, projectId: target });
  }
  return lines;
}

export async function moveDocumentToProject(tenantId: string, userId: string, kind: MovableKind, id: string, toProjectId: string | null, reason?: string): Promise<{ moved: boolean; number: string }> {
  const doc = await loadDoc(tenantId, kind, id);
  if (doc.split) throw new Error(`${KIND_LABEL[kind]} ${doc.number} is split across projects. Edit it to change the split.`);
  const target = await resolveProjectTag(tenantId, toProjectId ?? null, doc.projectId);
  if ((target ?? null) === (doc.projectId ?? null)) return { moved: false, number: doc.number };

  const current = (await netByAccountAndProject(tenantId, id)).map((r) => ({ accountId: r.accountId, projectId: r.projectId, net: Number(r.net) }));
  const lines = moveLines(current, target);
  const [from, to] = await Promise.all([doc.projectId ? db.select({ name: projects.name }).from(projects).where(and(eq(projects.id, doc.projectId), eq(projects.tenantId, tenantId))).limit(1) : [], target ? db.select({ name: projects.name }).from(projects).where(and(eq(projects.id, target), eq(projects.tenantId, tenantId))).limit(1) : []]);
  const why = reason?.trim();
  const description = why || "Moved to another project";

  let voucherId: string | null = null;
  if (lines.length > 0) {
    voucherId = await postReclass({
      tenantId,
      userId,
      sourceId: id,
      referenceNumber: doc.number,
      memo: `${KIND_LABEL[kind]} ${doc.number} — project changed from ${from[0]?.name ?? "no project"} to ${to[0]?.name ?? "no project"}${why ? `: ${why}` : ""}`,
      anchorDate: doc.date,
      lines: lines.map((l) => ({ ...l, description })),
    });
  }
  try {
    await writeProject(kind, tenantId, id, target);
  } catch (e) {
    if (voucherId) {
      const { reverseJournalEntry } = await import("@/lib/ledger/post");
      await reverseJournalEntry(tenantId, voucherId, userId, `Project change of ${doc.number} could not be completed`).catch(() => {});
    }
    throw e;
  }
  await logAuditEvent({ tenantId, userId, action: "project_entry_moved", entityType: kind, entityId: id, before: { project: from[0]?.name ?? "—" }, after: { project: to[0]?.name ?? "—", ...(why ? { reason: why } : {}) } });
  return { moved: true, number: doc.number };
}

// ---------------------------------------------------------------------------------------------------------------------- the list

export type AssignFilters = { kind: MovableKind | "all"; /** none: not assigned. any: assigned to some project. a project id. all: everything. */ show: "none" | "any" | "all" | string; search: string; from: string | null; to: string | null };
export type AssignableRow = { kind: MovableKind; id: string; number: string; date: string; party: string; text: string; amount: number; projectId: string | null; projectName: string | null; split: boolean };

const LIMIT = 200;

/** Documents that can be assigned or moved, newest first. At most 200: narrow the filters to see others. */
export async function listAssignable(tenantId: string, f: AssignFilters): Promise<{ rows: AssignableRow[]; more: boolean }> {
  const names = new Map((await db.select({ id: projects.id, name: projects.name }).from(projects).where(eq(projects.tenantId, tenantId))).map((p) => [p.id, p.name]));
  const search = f.search.trim();
  const like = search ? `%${search.replace(/[%_]/g, "")}%` : null;
  const showFilter = <T extends { projectId: unknown }>(col: T["projectId"]) => (f.show === "none" ? isNull(col as never) : f.show === "any" ? sql`${col} is not null` : f.show === "all" ? undefined : eq(col as never, f.show));
  const out: AssignableRow[] = [];

  if (f.kind === "all" || f.kind === "expense") {
    const rows = await db
      .select({ e: expenses, vendor: vendors.name })
      .from(expenses)
      .leftJoin(vendors, eq(vendors.id, expenses.vendorId))
      .where(and(eq(expenses.tenantId, tenantId), ne(expenses.status, "void"), showFilter(expenses.projectId), f.from ? gte(expenses.expenseDate, f.from) : undefined, f.to ? lte(expenses.expenseDate, f.to) : undefined, like ? or(ilike(expenses.expenseNumber, like), ilike(expenses.description, like), ilike(vendors.name, like)) : undefined))
      .orderBy(desc(expenses.expenseDate), desc(expenses.expenseNumber))
      .limit(LIMIT + 1);
    const splitIds = rows.length ? new Set((await db.select({ id: projectSplits.sourceId }).from(projectSplits).where(and(eq(projectSplits.tenantId, tenantId), eq(projectSplits.sourceType, "expense"), inArray(projectSplits.sourceId, rows.map((r) => r.e.id))))).map((s) => s.id)) : new Set<string>();
    for (const r of rows) out.push({ kind: "expense", id: r.e.id, number: r.e.expenseNumber, date: r.e.expenseDate, party: r.vendor ?? r.e.payeeName ?? "", text: r.e.description ?? "", amount: Number(r.e.subtotal), projectId: r.e.projectId, projectName: r.e.projectId ? (names.get(r.e.projectId) ?? null) : null, split: splitIds.has(r.e.id) });
  }
  if (f.kind === "all" || f.kind === "purchase_bill") {
    const rows = await db
      .select({ b: purchaseBills, vendor: vendors.name })
      .from(purchaseBills)
      .leftJoin(vendors, eq(vendors.id, purchaseBills.vendorId))
      .where(and(eq(purchaseBills.tenantId, tenantId), notInArray(purchaseBills.status, ["void", "draft"]), ne(purchaseBills.purchaseType, "asset"), showFilter(purchaseBills.projectId), f.from ? gte(purchaseBills.billDate, f.from) : undefined, f.to ? lte(purchaseBills.billDate, f.to) : undefined, like ? or(ilike(purchaseBills.billNumber, like), ilike(purchaseBills.description, like), ilike(vendors.name, like)) : undefined))
      .orderBy(desc(purchaseBills.billDate), desc(purchaseBills.billNumber))
      .limit(LIMIT + 1);
    for (const r of rows) out.push({ kind: "purchase_bill", id: r.b.id, number: r.b.billNumber, date: r.b.billDate, party: r.vendor ?? "", text: r.b.description ?? "", amount: Number(r.b.subtotal), projectId: r.b.projectId, projectName: r.b.projectId ? (names.get(r.b.projectId) ?? null) : null, split: linesHaveProjects(r.b.lineItems) });
  }
  if (f.kind === "all" || f.kind === "sales_invoice") {
    const rows = await db
      .select({ i: salesInvoices, customer: customers.name })
      .from(salesInvoices)
      .innerJoin(customers, eq(customers.id, salesInvoices.customerId))
      .where(and(eq(salesInvoices.tenantId, tenantId), notInArray(salesInvoices.status, ["void", "draft"]), showFilter(salesInvoices.projectId), f.from ? gte(salesInvoices.invoiceDate, f.from) : undefined, f.to ? lte(salesInvoices.invoiceDate, f.to) : undefined, like ? or(ilike(salesInvoices.invoiceNumber, like), ilike(customers.name, like)) : undefined))
      .orderBy(desc(salesInvoices.invoiceDate), desc(salesInvoices.invoiceNumber))
      .limit(LIMIT + 1);
    for (const r of rows) out.push({ kind: "sales_invoice", id: r.i.id, number: r.i.invoiceNumber, date: r.i.invoiceDate, party: r.customer, text: "", amount: Number(r.i.subtotal), projectId: r.i.projectId, projectName: r.i.projectId ? (names.get(r.i.projectId) ?? null) : null, split: linesHaveProjects(r.i.lineItems) });
  }
  out.sort((a, b) => b.date.localeCompare(a.date) || b.number.localeCompare(a.number));
  return { rows: out.slice(0, LIMIT), more: out.length > LIMIT };
}

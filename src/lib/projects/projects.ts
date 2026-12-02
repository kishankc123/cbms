import { and, asc, eq, inArray, isNotNull, ne, notInArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { accounts, customers, expenses, journalEntries, journalLines, projectBudgets, projectSplits, projects, purchaseBills, salesInvoices } from "@/db/schema";
import { logAuditEvent } from "@/lib/audit";
import { projectInputProblem, type ProjectInput, type ProjectStatus } from "./rules";
import { shareByProject } from "./line-projects";

const round2 = (n: number) => Math.round(n * 100) / 100;

function isUniqueViolation(e: unknown) {
  const err = e as { code?: string; cause?: { code?: string; constraint_name?: string } };
  return err?.code === "23505" || err?.cause?.code === "23505";
}

/** The expense accounts a budget can be set on: active, and with nothing below them (a line is always posted to the lowest level). */
export async function budgetAccountOptions(tenantId: string) {
  const parents = db.select({ id: accounts.parentAccountId }).from(accounts).where(and(eq(accounts.tenantId, tenantId), isNotNull(accounts.parentAccountId)));
  return db
    .select({ id: accounts.id, code: accounts.code, name: accounts.name })
    .from(accounts)
    .where(and(eq(accounts.tenantId, tenantId), eq(accounts.category, "expense"), eq(accounts.isActive, true), notInArray(accounts.id, parents)))
    .orderBy(asc(accounts.code));
}

async function checkReferences(tenantId: string, input: ProjectInput) {
  if (input.customerId) {
    const [c] = await db.select({ id: customers.id }).from(customers).where(and(eq(customers.id, input.customerId), eq(customers.tenantId, tenantId))).limit(1);
    if (!c) throw new Error("That customer wasn't found.");
  }
  const ids = input.budgets.map((b) => b.accountId);
  if (ids.length > 0) {
    const usable = new Set((await budgetAccountOptions(tenantId)).map((a) => a.id));
    if (ids.some((id) => !usable.has(id))) throw new Error("A budget line uses an account that isn't an active expense account.");
  }
}

const values = (input: ProjectInput) => ({
  name: input.name.trim(),
  code: input.code?.trim() || null,
  customerId: input.customerId || null,
  description: input.description?.trim() || null,
  startDate: input.startDate,
  endDate: input.endDate || null,
  contractValue: input.contractValue === null || input.contractValue === undefined ? null : round2(input.contractValue).toFixed(2),
});

function duplicateMessage(e: unknown): never {
  if (isUniqueViolation(e)) {
    const text = JSON.stringify(e instanceof Error ? { m: e.message, c: (e as { cause?: unknown }).cause } : e);
    throw new Error(/projects_tenant_code/.test(text) ? "Another project already uses that code." : "A project with that name already exists.");
  }
  throw e;
}

export async function createProject(tenantId: string, userId: string, input: ProjectInput): Promise<{ id: string }> {
  const problem = projectInputProblem(input);
  if (problem) throw new Error(problem);
  await checkReferences(tenantId, input);
  try {
    const id = await db.transaction(async (tx) => {
      const [row] = await tx.insert(projects).values({ tenantId, createdBy: userId, ...values(input) }).returning({ id: projects.id });
      if (input.budgets.length > 0) await tx.insert(projectBudgets).values(input.budgets.map((b) => ({ tenantId, projectId: row.id, accountId: b.accountId, amount: round2(b.amount).toFixed(2) })));
      return row.id;
    });
    await logAuditEvent({ tenantId, userId, action: "project_created", entityType: "project", entityId: id, after: { name: input.name.trim() } });
    return { id };
  } catch (e) {
    return duplicateMessage(e);
  }
}

export async function updateProject(tenantId: string, userId: string, projectId: string, input: ProjectInput): Promise<void> {
  const problem = projectInputProblem(input);
  if (problem) throw new Error(problem);
  const [existing] = await db.select().from(projects).where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId))).limit(1);
  if (!existing) throw new Error("Project not found.");
  await checkReferences(tenantId, input);
  try {
    await db.transaction(async (tx) => {
      await tx.update(projects).set(values(input)).where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId)));
      await tx.delete(projectBudgets).where(and(eq(projectBudgets.projectId, projectId), eq(projectBudgets.tenantId, tenantId)));
      if (input.budgets.length > 0) await tx.insert(projectBudgets).values(input.budgets.map((b) => ({ tenantId, projectId, accountId: b.accountId, amount: round2(b.amount).toFixed(2) })));
    });
  } catch (e) {
    return duplicateMessage(e);
  }
  await logAuditEvent({ tenantId, userId, action: "project_changed", entityType: "project", entityId: projectId, before: { name: existing.name }, after: { name: input.name.trim() } });
}

/** Closes a project (it takes no new entries; what is assigned stays) or opens it again. */
export async function setProjectStatus(tenantId: string, userId: string, projectId: string, status: ProjectStatus): Promise<void> {
  const [existing] = await db.select({ name: projects.name, status: projects.status }).from(projects).where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId))).limit(1);
  if (!existing) throw new Error("Project not found.");
  if (existing.status === status) return;
  await db
    .update(projects)
    .set(status === "closed" ? { status, closedAt: new Date() } : { status, closedAt: null, archived: false })
    .where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId)));
  await logAuditEvent({ tenantId, userId, action: status === "closed" ? "project_closed" : "project_opened_again", entityType: "project", entityId: projectId, after: { name: existing.name } });
}

/** Hides a closed project from the default lists, or brings it back. */
export async function setProjectArchived(tenantId: string, userId: string, projectId: string, archived: boolean): Promise<void> {
  const [existing] = await db.select({ name: projects.name, status: projects.status }).from(projects).where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId))).limit(1);
  if (!existing) throw new Error("Project not found.");
  if (archived && existing.status !== "closed") throw new Error("Close the project before archiving it.");
  await db.update(projects).set({ archived }).where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId)));
  await logAuditEvent({ tenantId, userId, action: archived ? "project_archived" : "project_unarchived", entityType: "project", entityId: projectId, after: { name: existing.name } });
}

// ---------------------------------------------------------------------------------------------------------------------- reading

export type ProjectRow = {
  id: string;
  name: string;
  code: string | null;
  customerId: string | null;
  customerName: string | null;
  description: string | null;
  startDate: string;
  endDate: string | null;
  contractValue: number | null;
  status: ProjectStatus;
  archived: boolean;
};

export type ProjectFigures = {
  revenue: number;
  costs: number;
  /** Cost budget in all, and costs as a share of it (1 = all of it); null when no budget was set. */
  budgetTotal: number;
  budgetUsed: number | null;
  /** What customers still owe on this project's invoices, and what is still owed on its bills and expenses. */
  receivable: number;
  payable: number;
};

const toRow = (r: { p: typeof projects.$inferSelect; customerName: string | null }): ProjectRow => ({
  id: r.p.id,
  name: r.p.name,
  code: r.p.code,
  customerId: r.p.customerId,
  customerName: r.customerName,
  description: r.p.description,
  startDate: r.p.startDate,
  endDate: r.p.endDate,
  contractValue: r.p.contractValue === null ? null : Number(r.p.contractValue),
  status: r.p.status,
  archived: r.p.archived,
});

export async function listProjects(tenantId: string): Promise<ProjectRow[]> {
  const rows = await db
    .select({ p: projects, customerName: customers.name })
    .from(projects)
    .leftJoin(customers, eq(customers.id, projects.customerId))
    .where(eq(projects.tenantId, tenantId))
    .orderBy(asc(projects.startDate), asc(projects.name));
  return rows.map(toRow);
}

export async function getProject(tenantId: string, projectId: string): Promise<(ProjectRow & { budgets: { accountId: string; amount: number }[] }) | null> {
  const [row] = await db
    .select({ p: projects, customerName: customers.name })
    .from(projects)
    .leftJoin(customers, eq(customers.id, projects.customerId))
    .where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId)))
    .limit(1);
  if (!row) return null;
  const budgets = await db.select({ accountId: projectBudgets.accountId, amount: projectBudgets.amount }).from(projectBudgets).where(and(eq(projectBudgets.projectId, projectId), eq(projectBudgets.tenantId, tenantId)));
  return { ...toRow(row), budgets: budgets.map((b) => ({ accountId: b.accountId, amount: Number(b.amount) })) };
}

/** Revenue, costs, budget and what is unpaid for each project, worked out from the entries assigned to it. Only income lines count as revenue and expense lines as cost. */
export async function projectFigures(tenantId: string, projectIds: string[]): Promise<Map<string, ProjectFigures>> {
  const out = new Map<string, ProjectFigures>(projectIds.map((id) => [id, { revenue: 0, costs: 0, budgetTotal: 0, budgetUsed: null, receivable: 0, payable: 0 }]));
  if (projectIds.length === 0) return out;

  // A bill or invoice is the project's when it, or one of its lines, is assigned to it.
  const lineOn = (column: typeof salesInvoices.lineItems | typeof purchaseBills.lineItems) => sql`exists (select 1 from jsonb_array_elements(${column}) e where e->>'projectId' in (${sql.join(projectIds.map((id) => sql`${id}`), sql`, `)}))`;
  const [lines, budgets, invoiceRows, billRows, expenseRows, splitRows] = await Promise.all([
    db
      .select({ projectId: journalLines.projectId, category: accounts.category, net: sql<string>`coalesce(sum(${journalLines.creditAmount} - ${journalLines.debitAmount}), 0)` })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
      .where(and(eq(journalEntries.tenantId, tenantId), inArray(journalLines.projectId, projectIds)))
      .groupBy(journalLines.projectId, accounts.category),
    db.select({ projectId: projectBudgets.projectId, total: sql<string>`sum(${projectBudgets.amount})` }).from(projectBudgets).where(and(eq(projectBudgets.tenantId, tenantId), inArray(projectBudgets.projectId, projectIds))).groupBy(projectBudgets.projectId),
    db
      .select({ projectId: salesInvoices.projectId, total: salesInvoices.total, paid: salesInvoices.amountPaid, lines: salesInvoices.lineItems })
      .from(salesInvoices)
      .where(and(eq(salesInvoices.tenantId, tenantId), notInArray(salesInvoices.status, ["void", "draft"]), or(inArray(salesInvoices.projectId, projectIds), lineOn(salesInvoices.lineItems)))),
    db
      .select({ projectId: purchaseBills.projectId, total: purchaseBills.total, paid: purchaseBills.amountPaid, lines: purchaseBills.lineItems })
      .from(purchaseBills)
      .where(and(eq(purchaseBills.tenantId, tenantId), notInArray(purchaseBills.status, ["void", "draft"]), or(inArray(purchaseBills.projectId, projectIds), lineOn(purchaseBills.lineItems)))),
    db
      .select({ id: expenses.id, projectId: expenses.projectId, owed: sql<string>`${expenses.amountPayable} - ${expenses.amountPaid}` })
      .from(expenses)
      .where(and(eq(expenses.tenantId, tenantId), ne(expenses.status, "void"), or(inArray(expenses.projectId, projectIds), sql`exists (select 1 from project_splits s where s.source_type = 'expense' and s.source_id = ${expenses.id} and s.project_id in (${sql.join(projectIds.map((id) => sql`${id}`), sql`, `)}))`))),
    db.select({ sourceId: projectSplits.sourceId, projectId: projectSplits.projectId, amount: projectSplits.amount }).from(projectSplits).where(and(eq(projectSplits.tenantId, tenantId), eq(projectSplits.sourceType, "expense"))),
  ]);

  for (const l of lines) {
    const f = out.get(l.projectId!);
    if (!f) continue;
    if (l.category === "income") f.revenue = round2(f.revenue + Number(l.net));
    else if (l.category === "expense") f.costs = round2(f.costs - Number(l.net));
  }
  for (const b of budgets) out.get(b.projectId)!.budgetTotal = Number(b.total);
  const give = (owed: number, shares: Map<string | null, number>, field: "receivable" | "payable") => {
    for (const [projectId, share] of shares) {
      const f = projectId ? out.get(projectId) : undefined;
      if (f) f[field] = round2(f[field] + owed * share);
    }
  };
  for (const r of invoiceRows) give(Number(r.total) - Number(r.paid), shareByProject(((r.lines ?? []) as { unitPrice: number; quantity: number; discount?: number; projectId?: string | null }[]).map((l) => ({ ...l, rate: l.unitPrice })), r.projectId), "receivable");
  for (const r of billRows) give(Number(r.total) - Number(r.paid), shareByProject((r.lines ?? []) as { rate: number; quantity: number; discount?: number; projectId?: string | null }[], r.projectId), "payable");
  for (const r of expenseRows) {
    const parts = splitRows.filter((s) => s.sourceId === r.id);
    const total = parts.reduce((s, p) => s + Number(p.amount), 0);
    give(Number(r.owed), parts.length > 0 && total > 0 ? new Map(parts.map((p) => [p.projectId, Number(p.amount) / total])) : new Map([[r.projectId, 1]]), "payable");
  }
  for (const f of out.values()) f.budgetUsed = f.budgetTotal > 0 ? f.costs / f.budgetTotal : null;
  return out;
}

export type BudgetLine = { accountId: string; code: string; name: string; budget: number | null; actual: number };

/** Costs by expense account beside the budget for it. An account spent on but not budgeted still has its row, so the actuals add up to the project's costs. */
export async function projectBudgetLines(tenantId: string, projectId: string): Promise<BudgetLine[]> {
  const [spent, budgets] = await Promise.all([
    db
      .select({ accountId: accounts.id, code: accounts.code, name: accounts.name, net: sql<string>`coalesce(sum(${journalLines.debitAmount} - ${journalLines.creditAmount}), 0)` })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
      .where(and(eq(journalEntries.tenantId, tenantId), eq(journalLines.projectId, projectId), eq(accounts.category, "expense")))
      .groupBy(accounts.id, accounts.code, accounts.name),
    db
      .select({ accountId: projectBudgets.accountId, code: accounts.code, name: accounts.name, amount: projectBudgets.amount })
      .from(projectBudgets)
      .innerJoin(accounts, eq(accounts.id, projectBudgets.accountId))
      .where(and(eq(projectBudgets.projectId, projectId), eq(projectBudgets.tenantId, tenantId))),
  ]);
  const lines = new Map<string, BudgetLine>();
  for (const b of budgets) lines.set(b.accountId, { accountId: b.accountId, code: b.code, name: b.name, budget: Number(b.amount), actual: 0 });
  for (const s of spent) {
    const have = lines.get(s.accountId);
    if (have) have.actual = round2(Number(s.net));
    else if (Math.abs(Number(s.net)) > 0.004) lines.set(s.accountId, { accountId: s.accountId, code: s.code, name: s.name, budget: null, actual: round2(Number(s.net)) });
  }
  return [...lines.values()].sort((a, b) => a.code.localeCompare(b.code));
}

export type ActivityRow = { entryId: string; date: string; sourceType: string; reference: string | null; account: string; text: string | null; revenue: number; cost: number };

/** The entries assigned to a project, newest first. An entry that was undone or edited, and its undo, are left out. */
export async function projectActivity(tenantId: string, projectId: string, limit = 400): Promise<{ rows: ActivityRow[]; more: boolean }> {
  const found = await db
    .select({
      entryId: journalEntries.id,
      date: journalEntries.entryDate,
      sourceType: journalEntries.sourceType,
      reference: journalEntries.referenceNumber,
      memo: journalEntries.memo,
      account: accounts.name,
      category: accounts.category,
      description: journalLines.description,
      debit: journalLines.debitAmount,
      credit: journalLines.creditAmount,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(journalEntries.tenantId, tenantId), eq(journalLines.projectId, projectId), eq(journalEntries.isReversed, false), sql`${journalEntries.reversalOfId} is null`))
    .orderBy(sql`${journalEntries.entryDate} desc`, sql`${journalEntries.createdAt} desc`)
    .limit(limit + 1);
  const rows = found.slice(0, limit).map((r) => {
    const net = Number(r.credit) - Number(r.debit);
    return {
      entryId: r.entryId,
      date: r.date,
      sourceType: r.sourceType,
      reference: r.reference,
      account: r.account,
      text: r.description ?? r.memo,
      revenue: r.category === "income" ? round2(net) : 0,
      cost: r.category === "expense" ? round2(-net) : 0,
    };
  });
  return { rows, more: found.length > limit };
}

export type ProjectCheck = { thisProject: number; otherProjects: number; notAssigned: number; total: number; matches: boolean };

/** Costs and revenue of this project, of the other projects, and of everything not assigned to a project, against the same totals taken from all entries. */
export async function projectCheck(tenantId: string, projectId: string): Promise<{ costs: ProjectCheck; revenue: ProjectCheck }> {
  const [split, all] = await Promise.all([
    db
      .select({
        bucket: sql<string>`case when ${journalLines.projectId} = ${projectId} then 'this' when ${journalLines.projectId} is not null then 'other' else 'none' end`,
        category: accounts.category,
        net: sql<string>`coalesce(sum(${journalLines.creditAmount} - ${journalLines.debitAmount}), 0)`,
      })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
      .where(and(eq(journalEntries.tenantId, tenantId), inArray(accounts.category, ["income", "expense"])))
      .groupBy(sql`1`, accounts.category),
    db
      .select({ category: accounts.category, net: sql<string>`coalesce(sum(${journalLines.creditAmount} - ${journalLines.debitAmount}), 0)` })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
      .where(and(eq(journalEntries.tenantId, tenantId), inArray(accounts.category, ["income", "expense"])))
      .groupBy(accounts.category),
  ]);
  const part = (category: "income" | "expense", bucket: string) => {
    const v = Number(split.find((s) => s.category === category && s.bucket === bucket)?.net ?? 0);
    return round2(category === "expense" ? -v : v);
  };
  const build = (category: "income" | "expense"): ProjectCheck => {
    const total = round2((category === "expense" ? -1 : 1) * Number(all.find((a) => a.category === category)?.net ?? 0));
    const thisProject = part(category, "this");
    const otherProjects = part(category, "other");
    const notAssigned = part(category, "none");
    return { thisProject, otherProjects, notAssigned, total, matches: Math.abs(round2(thisProject + otherProjects + notAssigned) - total) < 0.01 };
  };
  return { costs: build("expense"), revenue: build("income") };
}

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, isNull, ne } from "drizzle-orm";
import { db } from "@/db";
import { accounts, customers, expenses, journalEntries, journalLines, projectSettings, projects, purchaseBills, recurringExpenses, salesInvoices } from "@/db/schema";
import { createTempOrg } from "@/test/temp-org";
import { getPurchaseCategories } from "@/lib/ledger/purchases-accounts";
import { createProject, listProjects, projectActivity, projectBudgetLines, projectCheck, projectFigures, setProjectArchived, setProjectStatus, updateProject } from "./projects";
import { projectsEnabled, resolveProjectTag } from "./tags";
import { projectsSwitchSummary } from "./switch";
import { createRecurringExpense } from "@/lib/recurring-expenses";
import { recognizeDueOccurrences, expandRecurringExpenseSchedule } from "@/lib/recurring-expenses/generate";

let org: Awaited<ReturnType<typeof createTempOrg>>;
let other: Awaited<ReturnType<typeof createTempOrg>>;

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/session", () => ({
  requireTenantSession: async () => ({ userId: org.userId, tenantId: org.tenantId, role: "owner", permissions: {}, calendar: "AD" }),
  can: () => true,
}));

const { createExpense, updateExpense, getExpenseForEdit, voidExpense } = await import("@/app/(app)/expenses/actions");
const { createSingleInvoice } = await import("@/app/(app)/sales/actions");
const { createSalesReturn } = await import("@/app/(app)/return/sales/actions");
const { createCashPurchase } = await import("@/app/(app)/purchases/actions");
const { createManualJournalEntry, reverseEntry } = await import("@/app/(app)/journal/actions");

const acct = async (code: string) => (await db.select().from(accounts).where(and(eq(accounts.tenantId, org.tenantId), eq(accounts.code, code))))[0];
let rentId = "";
let utilitiesId = "";
let cashId = "";
let purchaseCategoryId = "";
let customerId = "";

const expense = (over: Partial<Parameters<typeof createExpense>[0]> = {}) => ({
  expenseDate: "2026-09-01",
  categoryAccountId: rentId,
  vendorId: null,
  description: "Site rent",
  invoiceNumber: "",
  invoiceDate: "",
  dueDate: "",
  billType: "no_bill" as const,
  taxTreatment: "taxable" as const,
  taxableAmount: 1000,
  vatAmount: 0,
  tdsAmount: 0,
  otherTaxAmount: 0,
  payments: [{ accountId: cashId, amount: 1000 }],
  ...over,
});
const lastExpense = async () => (await db.select().from(expenses).where(eq(expenses.tenantId, org.tenantId)).orderBy(expenses.createdAt)).at(-1)!;
/** The lines of what is still in force for a document, with the project each carries. */
async function activeLines(sourceId: string) {
  const rows = await db
    .select({ code: accounts.code, debit: journalLines.debitAmount, credit: journalLines.creditAmount, projectId: journalLines.projectId })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(journalEntries.tenantId, org.tenantId), eq(journalEntries.sourceId, sourceId), eq(journalEntries.isReversed, false), isNull(journalEntries.reversalOfId)));
  return rows.map((r) => ({ code: r.code, debit: Number(r.debit), credit: Number(r.credit), projectId: r.projectId }));
}
/** An expense still in force that is assigned to the project. */
const taggedExpense = async (projectId: string) => (await db.select().from(expenses).where(and(eq(expenses.tenantId, org.tenantId), eq(expenses.projectId, projectId), ne(expenses.status, "void"))))[0];
const figures = async (id: string) => (await projectFigures(org.tenantId, [id])).get(id)!;
const input = (name: string, over = {}) => ({ name, startDate: "2026-09-01", endDate: null, budgets: [], ...over });

beforeAll(async () => {
  org = await createTempOrg("ZZ Projects Test");
  other = await createTempOrg("ZZ Projects Other");
  rentId = (await acct("5100")).id;
  utilitiesId = (await db.select().from(accounts).where(and(eq(accounts.tenantId, org.tenantId), eq(accounts.category, "expense"), eq(accounts.isActive, true))).orderBy(accounts.code)).find((a) => a.id !== rentId && !a.code.startsWith("5000") && a.code !== "5050" && a.code.length === 4)!.id;
  cashId = (await acct("1000")).id;
  // A new organization has no Purchases account until it is first needed.
  const categories = await getPurchaseCategories(org.tenantId);
  purchaseCategoryId = categories.length > 0 ? categories[0].id : (await db.insert(accounts).values({ tenantId: org.tenantId, code: "5050", name: "Purchases", category: "expense", subCategory: "Direct expenses" }).returning())[0].id;
  customerId = (await db.insert(customers).values({ tenantId: org.tenantId, name: "Himal Test" }).returning())[0].id;
});
afterAll(async () => {
  await org.remove();
  await other.remove();
});

describe("project accounting is off until it is turned on", () => {
  it("is off by default, and refuses an assignment while off", async () => {
    expect(await projectsEnabled(org.tenantId)).toBe(false);
    await expect(resolveProjectTag(org.tenantId, "00000000-0000-4000-8000-000000000001")).rejects.toThrow(/turned off/);
    expect(await resolveProjectTag(org.tenantId, null)).toBeNull();
    expect(await resolveProjectTag(org.tenantId, undefined, "keep-me")).toBe("keep-me");
    await expect(createExpense(expense({ projectId: "00000000-0000-4000-8000-000000000001" }))).rejects.toThrow(/turned off/);
  });
});

let a = "";
let b = "";

describe("costs and revenue assigned to a project", () => {
  beforeAll(async () => {
    await db.insert(projectSettings).values({ tenantId: org.tenantId, enabled: true });
    a = (await createProject(org.tenantId, org.userId, input("Kapan Road", { code: "KRR-01", customerId, contractValue: 12000, budgets: [{ accountId: rentId, amount: 3000 }] }))).id;
    b = (await createProject(org.tenantId, org.userId, input("Pokhara Showroom"))).id;
  });

  it("refuses a duplicate name or code, and a customer or account that is not this organization's", async () => {
    await expect(createProject(org.tenantId, org.userId, input("kapan road"))).rejects.toThrow(/already exists/);
    await expect(createProject(org.tenantId, org.userId, input("Another", { code: "krr-01" }))).rejects.toThrow(/code/);
    await expect(createProject(org.tenantId, org.userId, input("Third", { customerId: "00000000-0000-4000-8000-000000000009" }))).rejects.toThrow(/customer/i);
    const cashAccount = await acct("1000");
    await expect(createProject(org.tenantId, org.userId, input("Fourth", { budgets: [{ accountId: cashAccount.id, amount: 5 }] }))).rejects.toThrow(/expense account/);
  });

  it("an expense assigned to a project tags its cost line, not the money or what is owed, and shows in the project's costs", async () => {
    await createExpense(expense({ projectId: a }));
    const e = await lastExpense();
    expect(e.projectId).toBe(a);
    const lines = await activeLines(e.id);
    expect(lines.find((l) => l.code === "5100")?.projectId).toBe(a);
    expect(lines.filter((l) => l.code !== "5100").every((l) => l.projectId === null)).toBe(true);
    expect((await figures(a)).costs).toBe(1000);
    expect((await figures(b)).costs).toBe(0);
    const budget = await projectBudgetLines(org.tenantId, a);
    expect(budget).toEqual([expect.objectContaining({ code: "5100", budget: 3000, actual: 1000 })]);
  });

  it("an expense with no project stays out of every project", async () => {
    await createExpense(expense({ taxableAmount: 400, payments: [{ accountId: cashId, amount: 400 }] }));
    expect((await lastExpense()).projectId).toBeNull();
    expect((await figures(a)).costs).toBe(1000);
  });

  it("editing keeps the project, moves it, or clears it, and the totals follow", async () => {
    const e = await taggedExpense(a);
    const form = await getExpenseForEdit(e.id);
    expect(form.projectId).toBe(a);
    // The form says nothing about the project: it keeps it.
    const { projectId: _ignored, ...rest } = form;
    void _ignored;
    await updateExpense({ ...rest, taxableAmount: 1200, payments: [{ accountId: cashId, amount: 1200 }], expenseId: e.id });
    expect((await figures(a)).costs).toBe(1200);
    expect((await db.select().from(expenses).where(eq(expenses.id, e.id)))[0].projectId).toBe(a);
    // Moved to another project.
    await updateExpense({ ...rest, taxableAmount: 1200, payments: [{ accountId: cashId, amount: 1200 }], expenseId: e.id, projectId: b });
    expect((await figures(a)).costs).toBe(0);
    expect((await figures(b)).costs).toBe(1200);
    // Cleared.
    await updateExpense({ ...rest, taxableAmount: 1200, payments: [{ accountId: cashId, amount: 1200 }], expenseId: e.id, projectId: null });
    expect((await figures(b)).costs).toBe(0);
    // Put back for the next tests.
    await updateExpense({ ...rest, taxableAmount: 1000, payments: [{ accountId: cashId, amount: 1000 }], expenseId: e.id, projectId: a });
    expect((await figures(a)).costs).toBe(1000);
  });

  it("voiding an expense takes it off the project, and the activity leaves out what was undone", async () => {
    await createExpense(expense({ projectId: a, taxableAmount: 250, payments: [{ accountId: cashId, amount: 250 }] }));
    const e = await lastExpense();
    expect((await figures(a)).costs).toBe(1250);
    const form = new FormData();
    form.set("expenseId", e.id);
    await voidExpense(form);
    expect((await figures(a)).costs).toBe(1000);
    const activity = await projectActivity(org.tenantId, a);
    expect(activity.rows.map((r) => r.cost)).toEqual([1000]);
  });

  it("a sale assigned to a project is its revenue; a return takes revenue off the same project", async () => {
    await createSingleInvoice({ invoiceNumber: "PRJ-1", invoiceDate: "2026-09-05", customerId, billType: "zero_rated", projectId: a, lines: [{ itemId: null, description: "Works", rate: 5000, quantity: 1, discount: 0 }], payments: [] });
    const invoice = (await db.select().from(salesInvoices).where(and(eq(salesInvoices.tenantId, org.tenantId), eq(salesInvoices.invoiceNumber, "PRJ-1"))))[0];
    expect(invoice.projectId).toBe(a);
    let f = await figures(a);
    expect(f.revenue).toBe(5000);
    expect(f.receivable).toBe(5000);
    expect((await activeLines(invoice.id)).find((l) => l.code === "4000")?.projectId).toBe(a);

    await createSalesReturn({ noteNumber: "PRJ-R1", noteDate: "2026-09-06", customerId, projectId: a, lines: [{ itemId: null, description: "Back", rate: 500, quantity: 1, discount: 0 }] });
    f = await figures(a);
    expect(f.revenue).toBe(4500);
  });

  it("a consumable purchase assigned to a project is a cost of it", async () => {
    await createCashPurchase({ billNumber: "PB-PRJ", billDate: "2026-09-07", vendorId: "", billType: "no_bill", projectId: b, lines: [{ description: "Cement", categoryId: purchaseCategoryId, rate: 700, quantity: 2, discount: 0 }], payments: [{ accountId: cashId, amount: 1400 }] });
    const bill = (await db.select().from(purchaseBills).where(and(eq(purchaseBills.tenantId, org.tenantId), eq(purchaseBills.billNumber, "PB-PRJ"))))[0];
    expect(bill.projectId).toBe(b);
    expect((await figures(b)).costs).toBe(1400);
  });

  it("a manual journal line can carry a project only if it is an income or expense line", async () => {
    const ok = await createManualJournalEntry({ entryDate: "2026-09-08", description: "Accrual", lines: [{ accountId: utilitiesId, debitAmount: 300, creditAmount: 0, projectId: b }, { accountId: cashId, debitAmount: 0, creditAmount: 300 }] });
    expect(ok.ok).toBe(true);
    expect((await figures(b)).costs).toBe(1700);
    const bad = await createManualJournalEntry({ entryDate: "2026-09-08", description: "Wrong line", lines: [{ accountId: utilitiesId, debitAmount: 300, creditAmount: 0 }, { accountId: cashId, debitAmount: 0, creditAmount: 300, projectId: b }] });
    expect(bad).toMatchObject({ ok: false, error: expect.stringMatching(/income or expense/) });
    // Reversing it takes the cost off the project again.
    if (ok.ok) {
      const form = new FormData();
      form.set("journalEntryId", ok.entryId);
      await reverseEntry(form);
    }
    expect((await figures(b)).costs).toBe(1400);
  });

  it("the parts add up to the books: this project, the others and what is not assigned", async () => {
    const check = await projectCheck(org.tenantId, a);
    expect(check.costs.matches).toBe(true);
    expect(check.revenue.matches).toBe(true);
    expect(check.costs.thisProject).toBe(1000);
    expect(check.costs.otherProjects).toBe(1400);
    expect(check.costs.notAssigned).toBe(400);
    expect(check.costs.total).toBe(2800);
    expect(check.revenue.thisProject).toBe(4500);
  });

  it("another organization's project can't be used", async () => {
    await db.insert(projectSettings).values({ tenantId: other.tenantId, enabled: true });
    const foreign = (await createProject(other.tenantId, other.userId, input("Foreign"))).id;
    await expect(createExpense(expense({ projectId: foreign }))).rejects.toThrow(/wasn't found/);
    expect((await projectFigures(org.tenantId, [foreign])).get(foreign)?.costs).toBe(0);
  });
});

describe("closing a project, and turning project accounting off", () => {
  it("a closed project takes no new entries, but an entry already assigned to it can still be edited", async () => {
    await setProjectStatus(org.tenantId, org.userId, b, "closed");
    await expect(createExpense(expense({ projectId: b }))).rejects.toThrow(/is closed/);
    const e = await taggedExpense(a);
    await setProjectStatus(org.tenantId, org.userId, a, "closed");
    const form = await getExpenseForEdit(e.id);
    await updateExpense({ ...form, expenseId: e.id, description: "Edited while closed" });
    expect((await db.select().from(expenses).where(eq(expenses.id, e.id)))[0].projectId).toBe(a);
    // Only a closed project can be archived.
    await setProjectArchived(org.tenantId, org.userId, a, true);
    expect((await listProjects(org.tenantId)).find((p) => p.id === a)?.archived).toBe(true);
    await setProjectStatus(org.tenantId, org.userId, a, "active");
    await expect(setProjectArchived(org.tenantId, org.userId, a, true)).rejects.toThrow(/Close the project/);
    expect((await listProjects(org.tenantId)).find((p) => p.id === a)?.archived).toBe(false);
  });

  it("an edit changes a project's budget lines", async () => {
    await updateProject(org.tenantId, org.userId, a, { name: "Kapan Road", code: "KRR-01", customerId, startDate: "2026-09-01", endDate: "2026-12-30", contractValue: 15000, budgets: [{ accountId: rentId, amount: 2000 }, { accountId: utilitiesId, amount: 500 }] });
    const lines = await projectBudgetLines(org.tenantId, a);
    expect(lines.map((l) => [l.code, l.budget])).toEqual(expect.arrayContaining([["5100", 2000]]));
    expect(lines).toHaveLength(2);
    expect((await figures(a)).budgetTotal).toBe(2500);
    expect((await figures(a)).budgetUsed).toBeCloseTo(1000 / 2500, 6);
  });

  it("with project accounting off, nothing new can be assigned, but an assigned entry keeps its project when edited", async () => {
    const summary = await projectsSwitchSummary(org.tenantId);
    expect(summary.active + summary.closed).toBe(2);
    expect(summary.taggedEntries).toBeGreaterThan(0);

    await db.update(projectSettings).set({ enabled: false }).where(eq(projectSettings.tenantId, org.tenantId));
    await expect(createExpense(expense({ projectId: a }))).rejects.toThrow(/turned off/);
    await createExpense(expense({ taxableAmount: 77, payments: [{ accountId: cashId, amount: 77 }] }));
    expect((await lastExpense()).projectId).toBeNull();

    const e = await taggedExpense(a);
    const form = await getExpenseForEdit(e.id);
    // The form is not showing a project (it is off) and sends none, or sends the old one: either way it is kept.
    await updateExpense({ ...form, expenseId: e.id, projectId: null, description: "Edited while off" });
    expect((await db.select().from(expenses).where(eq(expenses.id, e.id)))[0].projectId).toBe(a);
    expect((await figures(a)).costs).toBe(1000);
    await db.update(projectSettings).set({ enabled: true }).where(eq(projectSettings.tenantId, org.tenantId));
  });
});

describe("a recurring expense assigns each occurrence to its project", () => {
  it("saves the project on the recurring expense and on every expense it books", async () => {
    await setProjectStatus(org.tenantId, org.userId, b, "active");
    const template = await createRecurringExpense(org.tenantId, org.userId, {
      expenseName: "Site rent",
      expenseAccountId: rentId,
      vendorId: null,
      payeeName: "Landlord",
      amount: 800,
      frequency: "monthly",
      customIntervalMonths: null,
      recognitionRule: "first_day",
      recognitionDay: null,
      dueRule: "same_day",
      dueRuleValue: null,
      startDate: "2026-10-01",
      endDate: "2026-10-31",
      priority: "normal",
      expectedPaymentAccountId: null,
      notes: null,
      projectId: b,
    });
    expect((await db.select().from(recurringExpenses).where(eq(recurringExpenses.id, template.id)))[0].projectId).toBe(b);
    await expandRecurringExpenseSchedule(org.tenantId, "AD", "2026-10-15", template.id);
    const result = await recognizeDueOccurrences(org.tenantId, org.userId, "2026-10-15", template.id);
    expect(result.recognized).toBe(1);
    const booked = (await db.select().from(expenses).where(and(eq(expenses.tenantId, org.tenantId), eq(expenses.expenseDate, "2026-10-01"))))[0];
    expect(booked.projectId).toBe(b);
    expect((await activeLines(booked.id)).find((l) => l.code === "5100")?.projectId).toBe(b);
  });
});

describe("the tables of other organizations are untouched", () => {
  it("the other organization has its own projects only", async () => {
    expect((await db.select().from(projects).where(eq(projects.tenantId, other.tenantId))).map((p) => p.name)).toEqual(["Foreign"]);
    expect(await projectsEnabled(other.tenantId)).toBe(true);
  });
});

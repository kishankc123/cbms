import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, isNull, ne } from "drizzle-orm";
import { db } from "@/db";
import { accounts, customers, expenses, items, journalEntries, journalLines, projectSettings, projectSplits, projects, purchaseBills, salesInvoices, vendors } from "@/db/schema";
import { getPurchaseCategories } from "@/lib/ledger/purchases-accounts";
import { moveStock } from "@/lib/inventory/stock";
import { profitAndLoss } from "@/lib/ledger/reports";
import { pnlByProject } from "./pnl-by-project";
import { budgetWarnings } from "./budget-warnings";
import { loadNotifications } from "@/lib/notifications/notifications";
import { useCountryWithoutSlabs } from "@/test/no-slabs-country";
import { employees, payrollLines, payrollRuns } from "@/db/schema";
import { listEmployeeAllocations, saveEmployeeAllocation, setInForce, sharesForEmployees, sharesProblem, splitLine } from "./allocations";
import { createTempOrg } from "@/test/temp-org";
import { createProject, projectCheck, projectFigures, setProjectStatus } from "./projects";
import { listAssignable, moveDocumentToProject, moveLines } from "./move";

let org: Awaited<ReturnType<typeof createTempOrg>>;

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/session", () => ({
  requireTenantSession: async () => ({ userId: org.userId, tenantId: org.tenantId, role: "owner", permissions: {}, calendar: "AD" }),
  can: () => true,
}));

const { createExpense, updateExpense, getExpenseForEdit, voidExpense } = await import("@/app/(app)/expenses/actions");
const { createSingleInvoice } = await import("@/app/(app)/sales/actions");
const { assignEntriesToProject } = await import("@/app/(app)/projects/actions");
const { createCashPurchase, updateCashPurchase, getCashPurchaseForEdit } = await import("@/app/(app)/purchases/actions");
const { createEmployee } = await import("@/app/(app)/payroll/employees/actions");
const { generatePayrollRun, advanceRunStatus, reverseFinalizedRun } = await import("@/app/(app)/payroll/salary-sheet/actions");
const { saveProjectAllocation } = await import("@/app/(app)/payroll/project-allocation/actions");

const acct = async (code: string) => (await db.select().from(accounts).where(and(eq(accounts.tenantId, org.tenantId), eq(accounts.code, code))))[0];
let rentId = "";
let cashId = "";
let customerId = "";
let a = "";
let b = "";
let purchaseCategoryId = "";
let vendorId = "";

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
/** An expense still in force that is assigned to the project. */
const taggedExpenseFor = async (projectId: string) => (await db.select().from(expenses).where(and(eq(expenses.tenantId, org.tenantId), eq(expenses.projectId, projectId), ne(expenses.status, "void"))))[0];
const figures = async (id: string) => (await projectFigures(org.tenantId, [id])).get(id)!;
const input = (name: string, over = {}) => ({ name, startDate: "2026-09-01", endDate: null, budgets: [], ...over });
/** The lines of what is still in force for a document, with the project each carries. */
async function activeLines(sourceId: string) {
  const rows = await db
    .select({ code: accounts.code, debit: journalLines.debitAmount, credit: journalLines.creditAmount, projectId: journalLines.projectId, memo: journalEntries.memo })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(journalEntries.tenantId, org.tenantId), eq(journalEntries.sourceId, sourceId), eq(journalEntries.isReversed, false), isNull(journalEntries.reversalOfId)));
  return rows.map((r) => ({ code: r.code, debit: Number(r.debit), credit: Number(r.credit), projectId: r.projectId, memo: r.memo }));
}

beforeAll(async () => {
  org = await createTempOrg("ZZ Projects Phase 2");
  rentId = (await acct("5100")).id;
  cashId = (await acct("1000")).id;
  customerId = (await db.insert(customers).values({ tenantId: org.tenantId, name: "Himal Test" }).returning())[0].id;
  const categories = await getPurchaseCategories(org.tenantId);
  purchaseCategoryId = categories.length > 0 ? categories[0].id : (await db.insert(accounts).values({ tenantId: org.tenantId, code: "5050", name: "Purchases", category: "expense", subCategory: "Direct expenses" }).returning())[0].id;
  vendorId = (await db.insert(vendors).values({ tenantId: org.tenantId, name: "Supplier Test" }).returning())[0].id;
  await db.insert(projectSettings).values({ tenantId: org.tenantId, enabled: true });
  a = (await createProject(org.tenantId, org.userId, input("Kapan Road"))).id;
  b = (await createProject(org.tenantId, org.userId, input("Pokhara Showroom"))).id;
});
afterAll(async () => {
  await org.remove();
});

describe("step 1: moving and assigning entries", () => {
  it("builds the voucher lines that take an amount off one project and put it on another", () => {
    expect(moveLines([{ accountId: "x", projectId: null, net: 100 }], "p")).toEqual([
      { accountId: "x", creditAmount: 100, projectId: null },
      { accountId: "x", debitAmount: 100, projectId: "p" },
    ]);
    expect(moveLines([{ accountId: "r", projectId: "q", net: -250 }], null)).toEqual([
      { accountId: "r", debitAmount: 250, projectId: "q" },
      { accountId: "r", creditAmount: 250, projectId: null },
    ]);
    expect(moveLines([{ accountId: "x", projectId: "p", net: 100 }, { accountId: "y", projectId: null, net: 0 }], "p")).toEqual([]);
  });

  it("assigns an expense that has no project, moves it, and takes it off again, without changing the books", async () => {
    await createExpense(expense());
    const e = await lastExpense();
    expect(e.projectId).toBeNull();

    expect((await moveDocumentToProject(org.tenantId, org.userId, "expense", e.id, a, "Recorded before projects")).moved).toBe(true);
    expect((await figures(a)).costs).toBe(1000);
    expect((await db.select().from(expenses).where(eq(expenses.id, e.id)))[0].projectId).toBe(a);
    const lines = await activeLines(e.id);
    expect(lines.filter((l) => l.code === "5100").reduce((s, l) => s + l.debit - l.credit, 0)).toBe(1000);
    expect(lines.some((l) => l.memo?.includes("project changed"))).toBe(true);

    await moveDocumentToProject(org.tenantId, org.userId, "expense", e.id, b);
    expect((await figures(a)).costs).toBe(0);
    expect((await figures(b)).costs).toBe(1000);

    await moveDocumentToProject(org.tenantId, org.userId, "expense", e.id, null);
    expect((await figures(b)).costs).toBe(0);
    // Moving to where it already is changes nothing.
    expect((await moveDocumentToProject(org.tenantId, org.userId, "expense", e.id, null)).moved).toBe(false);
    const check = await projectCheck(org.tenantId, a);
    expect(check.costs.matches).toBe(true);
  });

  it("a move is taken back with the document: editing keeps the project, voiding removes it", async () => {
    await createExpense(expense({ taxableAmount: 400, payments: [{ accountId: cashId, amount: 400 }] }));
    const e = await lastExpense();
    await moveDocumentToProject(org.tenantId, org.userId, "expense", e.id, a);
    expect((await figures(a)).costs).toBe(400);

    const form = await getExpenseForEdit(e.id);
    expect(form.projectId).toBe(a);
    const { projectId: _kept, ...rest } = form;
    void _kept;
    await updateExpense({ ...rest, taxableAmount: 500, payments: [{ accountId: cashId, amount: 500 }], expenseId: e.id });
    expect((await figures(a)).costs).toBe(500);

    const v = new FormData();
    v.set("expenseId", e.id);
    await voidExpense(v);
    expect((await figures(a)).costs).toBe(0);
    await expect(moveDocumentToProject(org.tenantId, org.userId, "expense", e.id, b)).rejects.toThrow(/void/);
  });

  it("moves a sale's revenue, and refuses a closed project", async () => {
    await createSingleInvoice({ invoiceNumber: "MV-1", invoiceDate: "2026-09-05", customerId, billType: "zero_rated", lines: [{ itemId: null, description: "Works", rate: 3000, quantity: 1, discount: 0 }], payments: [] });
    const invoice = (await db.select().from(salesInvoices).where(and(eq(salesInvoices.tenantId, org.tenantId), eq(salesInvoices.invoiceNumber, "MV-1"))))[0];
    await moveDocumentToProject(org.tenantId, org.userId, "sales_invoice", invoice.id, a);
    const f = await figures(a);
    expect(f.revenue).toBe(3000);
    expect(f.receivable).toBe(3000);
    await setProjectStatus(org.tenantId, org.userId, b, "closed");
    await expect(moveDocumentToProject(org.tenantId, org.userId, "sales_invoice", invoice.id, b)).rejects.toThrow(/is closed/);
    await setProjectStatus(org.tenantId, org.userId, b, "active");
  });

  it("lists what can be assigned, and a bulk assign moves what it can and lists the rest", async () => {
    await createExpense(expense({ description: "Bulk one", taxableAmount: 100, payments: [{ accountId: cashId, amount: 100 }] }));
    const one = await lastExpense();
    await createExpense(expense({ description: "Bulk two", taxableAmount: 200, payments: [{ accountId: cashId, amount: 200 }] }));
    const two = await lastExpense();
    const gone = (await db.select().from(expenses).where(and(eq(expenses.tenantId, org.tenantId), eq(expenses.status, "void"))))[0];

    const listed = await listAssignable(org.tenantId, { kind: "expense", show: "none", search: "Bulk", from: null, to: null });
    expect(listed.rows.map((r) => r.number).sort()).toEqual([one.expenseNumber, two.expenseNumber].sort());
    expect((await listAssignable(org.tenantId, { kind: "all", show: "none", search: "", from: null, to: null })).rows.every((r) => r.projectId === null)).toBe(true);

    const res = await assignEntriesToProject({ items: [{ kind: "expense", id: one.id, label: one.expenseNumber }, { kind: "expense", id: gone.id, label: gone.expenseNumber }, { kind: "expense", id: two.id, label: two.expenseNumber }], projectId: b, reason: "Earlier entries" });
    expect(res.moved).toBe(2);
    expect(res.failed).toEqual([{ number: gone.expenseNumber, reason: expect.stringMatching(/void/) }]);
    expect((await figures(b)).costs).toBe(300);
    expect((await listAssignable(org.tenantId, { kind: "expense", show: b, search: "", from: null, to: null })).rows).toHaveLength(2);
    await expect(assignEntriesToProject({ items: [], projectId: b })).rejects.toThrow(/at least one/);
  });
});

describe("step 2: splitting costs and giving lines their own project", () => {
  let c = "";
  let d = "";
  beforeAll(async () => {
    c = (await createProject(org.tenantId, org.userId, input("Split One"))).id;
    d = (await createProject(org.tenantId, org.userId, input("Split Two"))).id;
  });

  it("splits an expense, keeps the split when it is edited, and sums to the books", async () => {
    await createExpense(expense({ projectSplits: [{ projectId: c, amount: 600 }, { projectId: d, amount: 300 }, { projectId: null, amount: 100 }] }));
    const e = await lastExpense();
    expect(e.projectId).toBeNull();
    const cost = (await activeLines(e.id)).filter((l) => l.code === "5100").map((l) => [l.projectId, l.debit]);
    expect(cost).toEqual(expect.arrayContaining([[c, 600], [d, 300], [null, 100]]));
    expect(cost).toHaveLength(3);
    expect((await figures(c)).costs).toBe(600);
    expect((await figures(d)).costs).toBe(300);
    expect((await projectCheck(org.tenantId, c)).costs.matches).toBe(true);

    const form = await getExpenseForEdit(e.id);
    expect(form.projectSplits).toHaveLength(3);
    const { projectSplits: _s, projectId: _p, ...rest } = form;
    void _s;
    void _p;
    // The form says nothing about the split: it stays, in the same proportions on the new amount.
    await updateExpense({ ...rest, taxableAmount: 2000, payments: [{ accountId: cashId, amount: 2000 }], expenseId: e.id });
    expect((await figures(c)).costs).toBe(1200);
    expect((await figures(d)).costs).toBe(600);
    // A new split.
    await updateExpense({ ...rest, taxableAmount: 2000, payments: [{ accountId: cashId, amount: 2000 }], expenseId: e.id, projectSplits: [{ projectId: c, amount: 1500 }, { projectId: d, amount: 500 }] });
    expect((await figures(c)).costs).toBe(1500);
    expect((await figures(d)).costs).toBe(500);
    // A split document can't be moved whole.
    await expect(moveDocumentToProject(org.tenantId, org.userId, "expense", e.id, c)).rejects.toThrow(/split across projects/);
    // Back to one project.
    await updateExpense({ ...rest, taxableAmount: 2000, payments: [{ accountId: cashId, amount: 2000 }], expenseId: e.id, projectSplits: null, projectId: d });
    expect((await figures(c)).costs).toBe(0);
    expect((await figures(d)).costs).toBe(2000);
    expect(await db.select().from(projectSplits).where(eq(projectSplits.sourceId, e.id))).toHaveLength(0);
    const v = new FormData();
    v.set("expenseId", e.id);
    await voidExpense(v);
    expect((await figures(d)).costs).toBe(0);
  });

  it("refuses a split that does not add up, and shares what is still owed by the split", async () => {
    await expect(createExpense(expense({ projectSplits: [{ projectId: c, amount: 500 }, { projectId: d, amount: 400 }] }))).rejects.toThrow(/add up to 900.00 but the expense is 1000.00/);
    await createExpense(expense({ vendorId, payments: [], projectSplits: [{ projectId: c, amount: 600 }, { projectId: d, amount: 400 }] }));
    const f = await figures(c);
    expect(f.costs).toBe(600);
    expect(f.payable).toBe(600);
    expect((await figures(d)).payable).toBe(400);
  });

  it("gives the lines of a purchase bill their own project, and takes them back with an edit", async () => {
    await createCashPurchase({
      billNumber: "PB-SPLIT",
      billDate: "2026-09-07",
      vendorId: "",
      billType: "no_bill",
      projectId: c,
      lines: [{ description: "Cement", categoryId: purchaseCategoryId, rate: 500, quantity: 1, discount: 0 }, { description: "Sand", categoryId: purchaseCategoryId, rate: 300, quantity: 1, discount: 0, projectId: d }],
      payments: [{ accountId: cashId, amount: 800 }],
    });
    const bill = (await db.select().from(purchaseBills).where(and(eq(purchaseBills.tenantId, org.tenantId), eq(purchaseBills.billNumber, "PB-SPLIT"))))[0];
    expect(bill.projectId).toBe(c);
    const purchaseLines = (await activeLines(bill.id)).filter((l) => l.debit > 0 && l.code === "5050").map((l) => [l.projectId, l.debit]);
    expect(purchaseLines).toEqual(expect.arrayContaining([[c, 500], [d, 300]]));
    await expect(moveDocumentToProject(org.tenantId, org.userId, "purchase_bill", bill.id, null)).rejects.toThrow(/split across projects/);

    const form = await getCashPurchaseForEdit(bill.id);
    expect(form.lines.map((l) => l.projectId ?? null)).toEqual([null, d]);
    await updateCashPurchase({ ...form, vendorId: form.vendorId ?? "", billAvailable: form.billAvailable ?? undefined, billId: bill.id, lines: form.lines.map((l) => ({ ...l, projectId: c })), payments: form.payments });
    const after = (await activeLines(bill.id)).filter((l) => l.debit > 0 && l.code === "5050");
    expect(after.every((l) => l.projectId === c)).toBe(true);
  });

  it("gives the lines of an invoice their own project: revenue, what is owed, and the cost of the goods", async () => {
    const e1 = (await createProject(org.tenantId, org.userId, input("Goods One"))).id;
    const e2 = (await createProject(org.tenantId, org.userId, input("Goods Two"))).id;
    const [widget] = await db.insert(items).values({ tenantId: org.tenantId, name: "Widget P2", purchasePrice: "60", sellingPrice: "100", itemType: "product", inventoryTracking: true }).returning();
    const [gadget] = await db.insert(items).values({ tenantId: org.tenantId, name: "Gadget P2", purchasePrice: "100", sellingPrice: "300", itemType: "product", inventoryTracking: true }).returning();
    // Stock comes in as an opening movement, as it would from the opening stock screen.
    for (const [item, cost] of [[widget, 3000], [gadget, 5000]] as const) await moveStock(org.tenantId, { type: "opening", date: "2026-08-01", sourceType: "opening", sourceId: item.id, userId: org.userId }, [{ itemId: item.id, quantity: 50, value: cost }]);
    await createSingleInvoice({
      invoiceNumber: "SPL-1",
      invoiceDate: "2026-09-09",
      customerId,
      billType: "zero_rated",
      lines: [{ itemId: widget.id, description: "Widget", rate: 100, quantity: 2, discount: 0, projectId: e1 }, { itemId: gadget.id, description: "Gadget", rate: 300, quantity: 1, discount: 0, projectId: e2 }],
      payments: [],
    });
    const f1 = await figures(e1);
    const f2 = await figures(e2);
    expect([f1.revenue, f2.revenue]).toEqual([200, 300]);
    expect([f1.receivable, f2.receivable]).toEqual([200, 300]);
    // Each project carries the cost of its own goods: 2 x 60 and 1 x 100.
    expect([f1.costs, f2.costs]).toEqual([120, 100]);
    const invoice = (await db.select().from(salesInvoices).where(and(eq(salesInvoices.tenantId, org.tenantId), eq(salesInvoices.invoiceNumber, "SPL-1"))))[0];
    await expect(moveDocumentToProject(org.tenantId, org.userId, "sales_invoice", invoice.id, e1)).rejects.toThrow(/split across projects/);
    expect((await projectCheck(org.tenantId, e1)).revenue.matches).toBe(true);
  });
});

describe("step 3: Profit & Loss by project, budget warnings and the bell", () => {
  let g = "";
  const range = { from: new Date("2026-01-01T00:00:00Z"), to: new Date("2026-12-31T00:00:00Z") };
  const net = (p: { income: { amount: number }[]; expenses: { amount: number }[] }) => Math.round((p.income.reduce((s, r) => s + r.amount, 0) - p.expenses.reduce((s, r) => s + r.amount, 0)) * 100) / 100;

  beforeAll(async () => {
    const utilities = await acct("5900");
    g = (await createProject(org.tenantId, org.userId, input("Budgeted", { budgets: [{ accountId: rentId, amount: 1000 }, { accountId: utilities.id, amount: 500 }] }))).id;
    await createExpense(expense({ projectId: g, taxableAmount: 800, payments: [{ accountId: cashId, amount: 800 }] }));
  });

  it("filters the Profit & Loss to one project or to what is not assigned, and the by-project view adds up to the ordinary one", async () => {
    const all = await profitAndLoss(org.tenantId, range.from, range.to);
    const one = await profitAndLoss(org.tenantId, range.from, range.to, { project: g });
    const none = await profitAndLoss(org.tenantId, range.from, range.to, { project: "none" });
    expect(one.expenses.reduce((s, r) => s + r.amount, 0)).toBe(800);
    expect(one.income).toHaveLength(0);
    expect(net(one)).toBe(-800);
    // Every line is either on a project or not, so the parts add up to the whole.
    const others = await Promise.all((await db.select().from(projects).where(eq(projects.tenantId, org.tenantId))).map((p) => profitAndLoss(org.tenantId, range.from, range.to, { project: p.id })));
    expect(Math.round((net(none) + others.reduce((s, p) => s + net(p), 0)) * 100) / 100).toBe(net(all));

    const table = await pnlByProject(org.tenantId, "2026-01-01", "2026-12-31");
    expect(table.grand.net).toBe(net(all));
    expect(table.columns.some((c) => c.label === "Budgeted")).toBe(true);
    expect(table.totals[g]).toMatchObject({ income: 0, expenses: 800, net: -800 });
    const sumOfColumns = Math.round(Object.values(table.totals).reduce((s, c) => s + c.net, 0) * 100) / 100;
    expect(sumOfColumns).toBe(table.grand.net);
  });

  it("warns when a cost would take a project past a budget line or its total budget, and never counts an edited entry twice", async () => {
    expect(await budgetWarnings(org.tenantId, [{ projectId: g, accountId: rentId, amount: 100 }])).toEqual([]);
    const small = await budgetWarnings(org.tenantId, [{ projectId: g, accountId: rentId, amount: 300 }]);
    expect(small).toHaveLength(1);
    expect(small[0]).toMatch(/Budgeted to 110% of its Rent budget \(1,100.00 of 1,000.00\)/);
    const big = await budgetWarnings(org.tenantId, [{ projectId: g, accountId: rentId, amount: 800 }]);
    expect(big).toHaveLength(2);
    expect(big[1]).toMatch(/107% of its total cost budget \(1,600.00 of 1,500.00\)/);
    // Editing the 800 expense to 900 does not add to itself.
    const e = await taggedExpenseFor(g);
    expect(await budgetWarnings(org.tenantId, [{ projectId: g, accountId: rentId, amount: 900 }], e.id)).toEqual([]);
    expect(await budgetWarnings(org.tenantId, [{ projectId: g, accountId: rentId, amount: 1100 }], e.id)).toHaveLength(1);
    expect(await budgetWarnings(org.tenantId, [])).toEqual([]);
  });

  it("the bell lists projects over budget and projects past their end date", async () => {
    const late = (await createProject(org.tenantId, org.userId, input("Late One", { endDate: "2026-10-01" }))).id;
    void late;
    let list = await loadNotifications(org.tenantId, "2026-12-02", () => true);
    expect(list.find((n) => n.key === "projects_past_end")).toMatchObject({ count: expect.any(Number) });
    expect(list.find((n) => n.key === "projects_over_budget")).toBeUndefined();
    await createExpense(expense({ projectId: g, taxableAmount: 800, payments: [{ accountId: cashId, amount: 800 }] }));
    list = await loadNotifications(org.tenantId, "2026-12-02", () => true);
    expect(list.find((n) => n.key === "projects_over_budget")).toMatchObject({ count: 1, detail: expect.stringContaining("Budgeted") });
    // A person who may not see projects is shown neither.
    const hidden = await loadNotifications(org.tenantId, "2026-12-02", (key) => !key.startsWith("projects_"));
    expect(hidden.some((n) => n.key.startsWith("projects_"))).toBe(false);
  });
});

describe("step 4: staff time on payroll", () => {
  let p1 = "";
  let p2 = "";
  let dropCountry: () => Promise<void>;
  const hire = async (code: string, name: string) => {
    await createEmployee({
      employeeCode: code, fullName: name, address: "", contactNumber: "", email: "", panNumber: "", joiningDate: "2026-01-01", leavingDate: "",
      department: "", designation: "", employmentType: "full_time", employmentStatus: "active", bankName: "", bankAccountNumber: "", initialSalary: 30000,
    });
    return (await db.select().from(employees).where(and(eq(employees.tenantId, org.tenantId), eq(employees.employeeCode, code))))[0].id;
  };
  const finalize = async (runId: string) => {
    await advanceRunStatus({ runId });
    await advanceRunStatus({ runId });
  };
  const costLines = async (runId: string) => (await activeLines(runId)).filter((l) => l.debit > 0 && l.code.startsWith("5"));

  beforeAll(async () => {
    dropCountry = await useCountryWithoutSlabs(org.tenantId, "ZQ");
    p1 = (await createProject(org.tenantId, org.userId, input("Labour One"))).id;
    p2 = (await createProject(org.tenantId, org.userId, input("Labour Two"))).id;
  });
  afterAll(async () => {
    await dropCountry();
  });

  it("checks shares, finds the set in force on a day, and splits a line with the rest left unassigned", () => {
    expect(sharesProblem([{ projectId: "a", percent: 60 }, { projectId: "b", percent: 40 }])).toBeNull();
    expect(sharesProblem([{ projectId: "a", percent: 60 }, { projectId: "b", percent: 50 }])).toMatch(/more than 100/);
    expect(sharesProblem([{ projectId: "a", percent: 0 }])).toMatch(/above 0/);
    expect(sharesProblem([{ projectId: "a", percent: 10 }, { projectId: "a", percent: 20 }])).toMatch(/only appear once/);
    const sets = [{ effectiveFrom: "2026-06-01", projectId: "a", percent: 100 }, { effectiveFrom: "2026-08-01", projectId: "b", percent: 50 }, { effectiveFrom: "2026-09-01", projectId: "a", percent: 0 }];
    expect(setInForce(sets, "2026-05-31")).toEqual([]);
    expect(setInForce(sets, "2026-07-15")).toEqual([{ projectId: "a", percent: 100 }]);
    expect(setInForce(sets, "2026-08-20")).toEqual([{ projectId: "b", percent: 50 }]);
    expect(setInForce(sets, "2026-09-02")).toEqual([]);
    const parts = splitLine({ accountId: "x", debitAmount: 1000, description: "Pay" }, [{ projectId: "a", percent: 60 }, { projectId: "b", percent: 30 }]);
    expect(parts.map((l) => [l.projectId, l.debitAmount])).toEqual([["a", 600], ["b", 300], [null, 100]]);
    expect(splitLine({ accountId: "x", debitAmount: 1000 }, [])).toEqual([{ accountId: "x", debitAmount: 1000 }]);
  });

  it("splits an employee's pay by their shares when the sheet is finalised, and leaves other employees alone", async () => {
    const sita = await hire("S-1", "Sita");
    const ram = await hire("R-1", "Ram");
    // The action takes any date and starts the shares at the first of its month.
    await saveProjectAllocation({ employeeId: sita, effectiveFrom: "2026-06-17", shares: [{ projectId: p1, percent: 60 }, { projectId: p2, percent: 30 }] });
    const rows = await listEmployeeAllocations(org.tenantId, "2026-06-30");
    expect(rows.find((r) => r.employeeId === sita)?.current).toEqual({ effectiveFrom: "2026-06-01", shares: [{ projectId: p1, percent: 60 }, { projectId: p2, percent: 30 }] });
    expect(rows.find((r) => r.employeeId === ram)?.current).toBeNull();

    const run = await generatePayrollRun({ month: 6, year: 2026, calendar: "AD", employeeIds: [sita, ram] });
    await finalize(run);
    const gross = Object.fromEntries((await db.select().from(payrollLines).where(eq(payrollLines.payrollRunId, run))).map((l) => [l.employeeId, Number(l.grossPay)]));
    const lines = await costLines(run);
    const on = (project: string | null) => Math.round(lines.filter((l) => l.projectId === project).reduce((t, l) => t + l.debit, 0) * 100) / 100;
    // Sita's pay: 60% and 30% on the projects, 10% unassigned. Ram's is all unassigned.
    expect(on(p1)).toBe(Math.round(gross[sita] * 0.6 * 100) / 100);
    expect(on(p2)).toBe(Math.round(gross[sita] * 0.3 * 100) / 100);
    expect(on(null)).toBeCloseTo(gross[sita] * 0.1 + gross[ram], 1);
    expect((await figures(p1)).costs).toBe(on(p1));
    expect((await projectCheck(org.tenantId, p1)).costs.matches).toBe(true);

    // A later set does not change the sheet already posted, and applies to the next one.
    await saveEmployeeAllocation(org.tenantId, org.userId, sita, "2026-07-01", [{ projectId: p2, percent: 100 }]);
    expect((await sharesForEmployees(org.tenantId, [sita], "2026-06-30")).get(sita)).toEqual([{ projectId: p1, percent: 60 }, { projectId: p2, percent: 30 }]);
    expect((await sharesForEmployees(org.tenantId, [sita], "2026-07-31")).get(sita)).toEqual([{ projectId: p2, percent: 100 }]);
    expect((await figures(p1)).costs).toBe(on(p1));
    // Nothing allocated from August.
    await saveEmployeeAllocation(org.tenantId, org.userId, sita, "2026-08-01", []);
    expect((await sharesForEmployees(org.tenantId, [sita], "2026-08-31")).has(sita)).toBe(false);

    // Reversing the finalised run takes the cost off the projects again.
    await reverseFinalizedRun({ runId: run, reason: "test" });
    expect((await figures(p1)).costs).toBe(0);
    expect((await figures(p2)).costs).toBe(0);
    expect((await db.select().from(payrollRuns).where(eq(payrollRuns.id, run)))[0]).toBeTruthy();
  });

  it("refuses shares that are wrong, and one for a project of another organization", async () => {
    const sita = (await db.select().from(employees).where(and(eq(employees.tenantId, org.tenantId), eq(employees.employeeCode, "S-1"))))[0].id;
    await expect(saveEmployeeAllocation(org.tenantId, org.userId, sita, "2026-09-01", [{ projectId: p1, percent: 70 }, { projectId: p2, percent: 40 }])).rejects.toThrow(/more than 100/);
    await expect(saveEmployeeAllocation(org.tenantId, org.userId, sita, "2026-09-01", [{ projectId: "00000000-0000-4000-8000-000000000009", percent: 10 }])).rejects.toThrow(/isn't in this organization/);
  });
});

void ne;

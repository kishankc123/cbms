import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { and, eq, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { accounts, expenses, journalEntries, journalLines, projectSettings, projects, purchaseBills, salesInvoices, tenantTaxRegistrations } from "@/db/schema";
import { createTempOrg } from "@/test/temp-org";
import { createSubAccount } from "@/lib/ledger/control-accounts";
import { buildSalesTemplate, reviewSalesFile, runSalesImport } from "@/lib/sales/import/service";
import { buildExpenseTemplate, finishExpenseImport, importExpenseChunk, prepareExpenseImport, reviewExpenseFile } from "@/lib/expenses/import/service";
import { buildPurchaseTemplate, finishPurchaseImport, importPurchaseChunk, preparePurchaseImport, reviewPurchaseFile } from "@/lib/purchases/import/service";

// The Project column of the sales, expense and purchase imports: a named project is saved on the document and on its income or expense line.

let org: Awaited<ReturnType<typeof createTempOrg>>;
let projectId: string;
let rentName: string;

const b64 = (t: string) => Buffer.from(t, "utf8").toString("base64");
const ctx = () => ({ tenantId: org.tenantId, userId: org.userId });
const headings = (base64: string, sheet: string) => (XLSX.utils.sheet_to_json(XLSX.read(base64, { type: "base64" }).Sheets[sheet], { header: 1 })[0] as string[]) ?? [];
const sheetNames = (base64: string) => XLSX.read(base64, { type: "base64" }).SheetNames;
const taggedLines = (entryIds: string[]) =>
  db
    .select({ entryId: journalLines.journalEntryId, projectId: journalLines.projectId })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
    .where(and(eq(journalEntries.tenantId, org.tenantId), isNotNull(journalLines.projectId)))
    .then((rows) => rows.filter((r) => entryIds.length === 0 || entryIds.includes(r.entryId)));

beforeAll(async () => {
  org = await createTempOrg("ZZ Project Import");
  await db.insert(tenantTaxRegistrations).values({ tenantId: org.tenantId, taxTypeKey: "vat", status: "active" });
  [{ id: projectId }] = await db.insert(projects).values({ tenantId: org.tenantId, name: "Kapan Road Renovation", code: "KRR-01", startDate: "2026-01-01" }).returning({ id: projects.id });
  await db.insert(projects).values({ tenantId: org.tenantId, name: "Old Office Fitout", startDate: "2026-01-01", status: "closed" });
  rentName = (await db.select().from(accounts).where(and(eq(accounts.tenantId, org.tenantId), eq(accounts.code, "5100"))))[0].name;
  const [cogs] = await db.select().from(accounts).where(and(eq(accounts.tenantId, org.tenantId), eq(accounts.code, "5000")));
  await createSubAccount(org.tenantId, cogs, "Site materials");
});
afterAll(async () => {
  await org.remove();
});

describe("while project accounting is off", () => {
  it("the templates have no Project column, and a row that names a project is held back", async () => {
    expect(headings(await buildSalesTemplate(org.tenantId), "Sales")).not.toContain("Project");
    expect(sheetNames(await buildExpenseTemplate(org.tenantId))).not.toContain("Projects");
    const r = await reviewSalesFile(org.tenantId, { fileName: "s.csv", base64: b64("Date,Amount,Paid amount,Received into,Project\n2026-09-10,1130,1130,Cash,Kapan Road Renovation"), settings: { defaultBillType: "taxable", paidMode: "file", defaultAccountId: null } });
    expect(r.rows[0]).toMatchObject({ status: "attention", issues: ["project"] });
    expect(r.rows[0].messages[0]).toMatch(/turned off/);
  });
});

describe("while project accounting is on", () => {
  beforeAll(async () => {
    await db.insert(projectSettings).values({ tenantId: org.tenantId, enabled: true });
  });

  it("the templates have a Project column and a sheet of open projects", async () => {
    for (const [t, sheet] of [[await buildSalesTemplate(org.tenantId), "Sales"], [await buildExpenseTemplate(org.tenantId), "Expenses"], [await buildPurchaseTemplate(org.tenantId), "Purchases"]] as const) {
      expect(headings(t, sheetNames(t).includes(sheet) ? sheet : sheetNames(t)[0])).toContain("Project");
      const wb = XLSX.read(t, { type: "base64" });
      expect(XLSX.utils.sheet_to_json(wb.Sheets["Projects"], { header: 1 })).toEqual([["Open projects (copy names from here)"], ["Kapan Road Renovation"]]);
    }
  });

  it("sales: the project is saved on the invoice and its revenue line; an unknown or closed project holds the row back", { timeout: 300000 }, async () => {
    const settings = { defaultBillType: "taxable" as const, paidMode: "file" as const, defaultAccountId: null };
    const csv = ["Date,Amount,Paid amount,Received into,Project", "2026-09-10,1130,1130,Cash,krr-01", "2026-09-11,565,565,Cash,", "2026-09-12,226,226,Cash,Moon Base", "2026-09-13,113,113,Cash,Old Office Fitout"].join("\n");
    const review = await reviewSalesFile(org.tenantId, { fileName: "s.csv", base64: b64(csv), settings });
    expect(review.rows.map((r) => r.status)).toEqual(["ready", "ready", "attention", "attention"]);
    expect(review.rows[2].messages[0]).toMatch(/"Moon Base" isn't one of your projects/);
    expect(review.rows[3].messages[0]).toMatch(/Old Office Fitout is closed/);

    const run = await runSalesImport(ctx(), { fileName: "s.csv", base64: b64(csv), settings, decisions: {}, skipRows: [], includeDuplicates: false });
    expect(run).toMatchObject({ ok: true, imported: 2 });
    const rows = await db.select({ total: salesInvoices.total, projectId: salesInvoices.projectId }).from(salesInvoices).where(eq(salesInvoices.tenantId, org.tenantId));
    expect(rows.find((r) => Number(r.total) === 1130)?.projectId).toBe(projectId);
    expect(rows.find((r) => Number(r.total) === 565)?.projectId).toBeNull();
    const tagged = await taggedLines([]);
    expect(tagged.length).toBeGreaterThan(0);
    expect(tagged.every((l) => l.projectId === projectId)).toBe(true);
  });

  it("expenses: the project is saved on the expense", { timeout: 300000 }, async () => {
    const csv = ["Date,Category,Description,Amount,Paid amount,Paid from,Project", `2026-09-10,${rentName},Site rent,1000,1000,Cash,Kapan Road Renovation`, `2026-09-11,${rentName},Office rent,500,500,Cash,`].join("\n");
    const input = { fileName: "e.csv", base64: b64(csv), settings: { defaultBillType: "no_bill" as const, paidMode: "file" as const, defaultAccountId: null, defaultCategoryId: null }, supplierDecisions: {}, categoryDecisions: {}, skipRows: [], includeDuplicates: false };
    expect((await reviewExpenseFile(org.tenantId, input)).rows.map((r) => r.status)).toEqual(["ready", "ready"]);
    const prep = await prepareExpenseImport(ctx(), input);
    if (!prep.ok) throw new Error(prep.error);
    expect(await importExpenseChunk(ctx(), { ...input, supplierDecisions: prep.supplierDecisions, importId: prep.importId, rowNumbers: prep.rowNumbers })).toMatchObject({ ok: true, stopped: null });
    await finishExpenseImport(ctx(), { importId: prep.importId, stopped: false });
    const rows = await db.select({ total: expenses.total, projectId: expenses.projectId }).from(expenses).where(eq(expenses.importId, prep.importId));
    expect(rows.find((r) => Number(r.total) === 1000)?.projectId).toBe(projectId);
    expect(rows.find((r) => Number(r.total) === 500)?.projectId).toBeNull();
  });

  it("purchases: the project is saved on the bill", { timeout: 300000 }, async () => {
    const csv = ["Date,Category,Description,Amount,Bill type,Paid amount,Paid from,Project", "2026-09-10,Site materials,Cement,2000,No bill,2000,Cash,Kapan Road Renovation", "2026-09-11,Site materials,Tea,300,No bill,300,Cash,Moon Base"].join("\n");
    const input = { fileName: "p.csv", base64: b64(csv), settings: { defaultBillType: "vat" as const, paidMode: "file" as const, defaultAccountId: null, defaultCategoryId: null }, supplierDecisions: {}, categoryDecisions: {}, skipRows: [], includeDuplicates: false };
    const review = await reviewPurchaseFile(org.tenantId, input);
    expect(review.rows.map((r) => r.status)).toEqual(["ready", "attention"]);
    const prep = await preparePurchaseImport(ctx(), input);
    if (!prep.ok) throw new Error(prep.error);
    expect(prep.rowNumbers).toEqual([2]);
    expect(await importPurchaseChunk(ctx(), { ...input, supplierDecisions: prep.supplierDecisions, importId: prep.importId, rowNumbers: prep.rowNumbers })).toMatchObject({ ok: true, stopped: null });
    await finishPurchaseImport(ctx(), { importId: prep.importId, stopped: false });
    const [bill] = await db.select({ projectId: purchaseBills.projectId }).from(purchaseBills).where(eq(purchaseBills.importId, prep.importId));
    expect(bill.projectId).toBe(projectId);
  });
});

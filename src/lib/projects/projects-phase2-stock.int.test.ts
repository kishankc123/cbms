import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { accounts, assetCategories, assets, inventorySettings, items, journalEntries, journalLines, projectSettings, vendors } from "@/db/schema";
import { getPurchaseCategories } from "@/lib/ledger/purchases-accounts";
import { moveStock } from "@/lib/inventory/stock";
import { createTempOrg } from "@/test/temp-org";
import { createProject, projectFigures } from "./projects";
import { postStockIssue, voidStockIssue, netIssuedByItem } from "./stock-issues";
import { postDepreciationRun } from "@/lib/assets/run";
import { recordOpeningAsset } from "@/lib/assets/opening";
import { ensureAssetSetup } from "@/lib/assets/setup";
import { updateAssetDetails } from "@/lib/assets/register";

let org: Awaited<ReturnType<typeof createTempOrg>>;

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/session", () => ({
  requireTenantSession: async () => ({ userId: org.userId, tenantId: org.tenantId, role: "owner", permissions: {}, calendar: "AD" }),
  can: () => true,
}));

const { createPurchaseInvoice } = await import("@/app/(app)/purchases/actions");
const { createPurchaseReturn, voidPurchaseReturn } = await import("@/app/(app)/return/purchase/actions");

let a = "";
let b = "";
let widgetId = "";
let vendorId = "";
let categoryId = "";

const figures = async (id: string) => (await projectFigures(org.tenantId, [id])).get(id)!;
const input = (name: string) => ({ name, startDate: "2026-09-01", endDate: null, budgets: [] });
async function activeLines(sourceId: string) {
  const rows = await db
    .select({ code: accounts.code, debit: journalLines.debitAmount, credit: journalLines.creditAmount, projectId: journalLines.projectId })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(journalEntries.tenantId, org.tenantId), eq(journalEntries.sourceId, sourceId), eq(journalEntries.isReversed, false), isNull(journalEntries.reversalOfId)));
  return rows.map((r) => ({ code: r.code, debit: Number(r.debit), credit: Number(r.credit), projectId: r.projectId }));
}

beforeAll(async () => {
  org = await createTempOrg("ZZ Projects Phase 2 Stock");
  await db.insert(projectSettings).values({ tenantId: org.tenantId, enabled: true });
  a = (await createProject(org.tenantId, org.userId, input("Kapan Road"))).id;
  b = (await createProject(org.tenantId, org.userId, input("Pokhara Showroom"))).id;
  vendorId = (await db.insert(vendors).values({ tenantId: org.tenantId, name: "Supplier Stock" }).returning())[0].id;
  const [widget] = await db.insert(items).values({ tenantId: org.tenantId, name: "Widget S", purchasePrice: "60", sellingPrice: "100", itemType: "product", inventoryTracking: true }).returning();
  widgetId = widget.id;
  await moveStock(org.tenantId, { type: "opening", date: "2026-08-01", sourceType: "opening", sourceId: widget.id, userId: org.userId }, [{ itemId: widget.id, quantity: 50, value: 3000 }]);
  const categories = await getPurchaseCategories(org.tenantId);
  categoryId = categories.length > 0 ? categories[0].id : (await db.insert(accounts).values({ tenantId: org.tenantId, code: "5050", name: "Purchases", category: "expense", subCategory: "Direct expenses" }).returning())[0].id;
});
afterAll(async () => {
  await org.remove();
});

describe("step 5: stock for projects (Track COGS on)", () => {
  it("issues stock to a project at average cost, takes it off the store, and puts unused stock back", async () => {
    const issued = await postStockIssue(org.tenantId, org.userId, { projectId: a, date: "2026-09-05", direction: "issue", lines: [{ itemId: widgetId, quantity: 10 }] });
    // 10 units at the average of 60 each.
    expect((await figures(a)).costs).toBe(600);
    const lines = await activeLines(issued.id);
    expect(lines.find((l) => l.code === "5000")).toMatchObject({ debit: 600, projectId: a });
    expect(lines.find((l) => l.code === "1200")).toMatchObject({ credit: 600 });
    const [item] = await db.select().from(items).where(eq(items.id, widgetId));
    expect(Number(item.stockQuantity)).toBe(40);
    expect((await netIssuedByItem(org.tenantId, a)).get(widgetId)).toBe(10);

    await postStockIssue(org.tenantId, org.userId, { projectId: a, date: "2026-09-08", direction: "return", lines: [{ itemId: widgetId, quantity: 4 }] });
    expect((await figures(a)).costs).toBe(360);
    expect((await netIssuedByItem(org.tenantId, a)).get(widgetId)).toBe(6);
  });

  it("refuses to return more than is out on that project, and more than is on hand to issue", async () => {
    await expect(postStockIssue(org.tenantId, org.userId, { projectId: a, date: "2026-09-09", direction: "return", lines: [{ itemId: widgetId, quantity: 7 }] })).rejects.toThrow(/Only 6/);
    await expect(postStockIssue(org.tenantId, org.userId, { projectId: b, date: "2026-09-09", direction: "return", lines: [{ itemId: widgetId, quantity: 1 }] })).rejects.toThrow(/Only 0/);
    await expect(postStockIssue(org.tenantId, org.userId, { projectId: b, date: "2026-09-09", direction: "issue", lines: [{ itemId: widgetId, quantity: 500 }] })).rejects.toThrow();
  });

  it("cancels an issue: the stock and the cost go back, unless part of it was already returned", async () => {
    const second = await postStockIssue(org.tenantId, org.userId, { projectId: b, date: "2026-09-10", direction: "issue", lines: [{ itemId: widgetId, quantity: 5 }] });
    expect((await figures(b)).costs).toBe(300);
    await voidStockIssue(org.tenantId, org.userId, second.id, "Mistake");
    expect((await figures(b)).costs).toBe(0);
    const [item] = await db.select().from(items).where(eq(items.id, widgetId));
    expect(Number(item.stockQuantity)).toBe(44);

    // Project A has returned 4 of the 10: cancelling the issue would leave more returned than issued.
    const docs = await import("./stock-issues").then((m) => m.listStockIssues(org.tenantId, { projectId: a }));
    const issue = docs.find((d) => d.direction === "issue" && d.status === "posted")!;
    await expect(voidStockIssue(org.tenantId, org.userId, issue.id, "x")).rejects.toThrow(/already been returned/);
  });
});

describe("step 5: purchases with Track COGS off", () => {
  it("posts a typed purchase line to its project, one debit for each project", async () => {
    await db.insert(inventorySettings).values({ tenantId: org.tenantId, trackInventory: false }).onConflictDoUpdate({ target: inventorySettings.tenantId, set: { trackInventory: false } });
    const r = await createPurchaseInvoice({
      invoiceNumber: "PB-1",
      invoiceDate: "2026-09-12",
      vendorId,
      billType: "no_bill",
      payments: [],
      lines: [
        { itemId: null, categoryId, description: "Cement", rate: 100, quantity: 5, discount: 0, projectId: a },
        { itemId: null, categoryId, description: "Sand", rate: 100, quantity: 3, discount: 0, projectId: b },
        { itemId: null, categoryId, description: "Office", rate: 100, quantity: 2, discount: 0 },
      ],
    });
    expect(r.billNumber).toBe("PB-1");
    expect((await figures(a)).costs).toBe(360 + 500);
    expect((await figures(b)).costs).toBe(300);
  });

  it("a typed purchase return comes off the project it names", async () => {
    await createPurchaseReturn({ noteNumber: "PDN-S1", noteDate: "2026-09-14", vendorId, withVat: false, lines: [{ itemId: null, description: "Cement back", rate: 100, quantity: 1, discount: 0, projectId: a }] });
    expect((await figures(a)).costs).toBe(360 + 500 - 100);
    void voidPurchaseReturn;
  });
});

describe("step 6: depreciation by project", () => {
  it("posts each asset's depreciation to the project it belongs to", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-06T12:00:00Z"));
    try {
      await ensureAssetSetup(org.tenantId);
      const category = (await db.select().from(assetCategories).where(eq(assetCategories.tenantId, org.tenantId)))[0];
      for (const [name, cost] of [["Mixer", 120000], ["Cutter", 60000]] as const) {
        const r = await recordOpeningAsset(org.tenantId, org.userId, { name, categoryId: category.id, originalPurchaseDate: "2020-01-15", cost, accumulatedDepreciation: 0, method: "straight_line", originalUsefulLifeMonths: 12, remainingUsefulLifeMonths: 12, residualValue: 0, depreciationStartDate: "2026-08-05" });
        if (!r.ok) throw new Error(r.error);
      }
      const mixer = (await db.select().from(assets).where(and(eq(assets.tenantId, org.tenantId), eq(assets.name, "Mixer"))))[0];
      const cat = await updateAssetDetails(org.tenantId, org.userId, mixer.id, { name: "Mixer", description: "", categoryId: category.id, locationId: null, projectId: a });
      expect(cat).toEqual({ ok: true });
      const before = (await figures(a)).costs;
      const run = await postDepreciationRun(org.tenantId, org.userId, "AD", "2026-09-01");
      expect(run.ok).toBe(true);
      // Mixer: 120,000 over 12 months = 10,000 a month, two months (August and September) caught up; the Cutter (5,000) has no project.
      expect((await figures(a)).costs).toBe(before + 20000);
      expect((await figures(b)).costs).toBe(300);
    } finally {
      vi.useRealTimers();
    }
  });
});

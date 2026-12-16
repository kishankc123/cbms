"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { inventorySettings, projectSettings, tenants } from "@/db/schema";
import { requireTenantSession, can } from "@/lib/session";
import { isOrgAdmin } from "@/lib/roles";
import { projectsSwitchSummary } from "@/lib/projects/switch";
import { INVOICE_NUMBER_FORMATS } from "@/lib/invoice-number";
import { logAuditEvent } from "@/lib/audit";
import { saveCompanyProfile } from "@/lib/company-profile";
import { getCogsSwitchSummary, moveStockToCost } from "@/lib/inventory/cogs-switch";
import { assertPurchaseGroup, listWaitingPurchases, movePendingToGroups, type MoveResult } from "@/lib/purchases/pending-to-groups";

export async function updateCompanyDetails(formData: FormData) {
  const session = await requireTenantSession();
  if (!can(session, "settings", "edit")) throw new Error("Not permitted");

  // One shared writer, so Settings and Compliance > Company Details can never disagree.
  await saveCompanyProfile(session.tenantId, session.userId, {
    companyName: String(formData.get("companyName") ?? ""),
    industry: String(formData.get("industry") ?? ""),
    baseCurrency: String(formData.get("baseCurrency") ?? "").trim() || "NPR",
    companyRegistrationNumber: String(formData.get("companyRegistrationNumber") ?? ""),
    panVatNumber: String(formData.get("panVatNumber") ?? ""),
  });

  revalidatePath("/settings", "layout");
  revalidatePath("/dashboard");
  revalidatePath("/compliance");
}

/** What project accounting leaves behind, shown before it is turned off. Owner or Administrator only, like the switch itself. */
export async function getProjectsSwitchSummary() {
  const session = await requireTenantSession();
  if (!isOrgAdmin(session.role)) throw new Error("Only an Owner or Administrator can change this.");
  return projectsSwitchSummary(session.tenantId);
}

// Project accounting: off for everyone until an Owner or Administrator turns it on. Turning it off hides projects and the Project fields but deletes nothing:
// entries already assigned keep their project.
export async function updateProjectAccounting(input: { enabled: boolean }) {
  const session = await requireTenantSession();
  if (!isOrgAdmin(session.role)) throw new Error("Only an Owner or Administrator can change this.");
  const enabled = Boolean(input.enabled);
  await db.insert(projectSettings).values({ tenantId: session.tenantId, enabled }).onConflictDoUpdate({ target: projectSettings.tenantId, set: { enabled, updatedAt: new Date() } });
  await logAuditEvent({ tenantId: session.tenantId, userId: session.userId, action: "project_accounting_changed", entityType: "project_settings", entityId: session.tenantId, after: { enabled } });
  revalidatePath("/", "layout");
}

/** What is already in the books that was entered with stock, shown before Track COGS is turned off. */
export async function getTrackCogsSummary() {
  const session = await requireTenantSession();
  if (!can(session, "settings", "view")) throw new Error("Not permitted");
  return getCogsSwitchSummary(session.tenantId);
}

// "Track COGS": whether lines are linked to stock items and cost of goods sold is worked out. Changing it only changes how NEW records are entered;
// saved ones keep their method. Turning it off can also move the Inventory balance to cost, in one voucher, on a chosen date, and
// record the purchases still waiting for item details in a purchase group.
export async function updateTrackInventory(input: { track: boolean; moveStockToCostOn?: string; /** The group for purchases still waiting for item details: they are recorded as ordinary purchases. Left out, they keep waiting. */ recordPendingIn?: string }): Promise<{ left: MoveResult["left"] }> {
  const session = await requireTenantSession();
  if (!can(session, "settings", "edit")) throw new Error("Not permitted");
  const track = Boolean(input.track);
  // Checked before anything moves.
  if (!track && input.recordPendingIn) await assertPurchaseGroup(session.tenantId, [input.recordPendingIn]);
  const moved = !track && input.moveStockToCostOn ? await moveStockToCost(session.tenantId, session.userId, input.moveStockToCostOn) : null;
  const categoryId = !track ? input.recordPendingIn : undefined;
  const recorded = categoryId ? await movePendingToGroups({ tenantId: session.tenantId, userId: session.userId }, (await listWaitingPurchases(session.tenantId)).map((w) => ({ billId: w.id, categoryId }))) : null;
  await db.insert(inventorySettings).values({ tenantId: session.tenantId, trackInventory: track }).onConflictDoUpdate({ target: inventorySettings.tenantId, set: { trackInventory: track } });
  await logAuditEvent({ tenantId: session.tenantId, userId: session.userId, action: "track_inventory_changed", entityType: "inventory_settings", entityId: session.tenantId, after: { trackInventory: track, ...(moved ? { stockMovedToCost: moved } : {}), ...(recorded ? { pendingRecorded: recorded } : {}) } });
  revalidatePath("/", "layout");
  return { left: recorded?.left ?? [] };
}

// Overview only: whether stock written off counts as cost of goods sold there. Nothing posted changes.
export async function updateOverviewStockLosses(input: { value: boolean }) {
  const session = await requireTenantSession();
  if (!can(session, "settings", "edit")) throw new Error("Not permitted");
  const value = Boolean(input.value);
  await db.insert(inventorySettings).values({ tenantId: session.tenantId, overviewStockLossesInCogs: value }).onConflictDoUpdate({ target: inventorySettings.tenantId, set: { overviewStockLossesInCogs: value } });
  await logAuditEvent({ tenantId: session.tenantId, userId: session.userId, action: "overview_stock_losses_changed", entityType: "inventory_settings", entityId: session.tenantId, after: { overviewStockLossesInCogs: value } });
  revalidatePath("/dashboard");
  revalidatePath("/settings", "layout");
}

export async function updateOtherSettings(formData: FormData) {
  const session = await requireTenantSession();
  if (!can(session, "settings", "edit")) throw new Error("Not permitted");

  const invoicePrefix = String(formData.get("invoicePrefix") ?? "").trim();
  const invoiceSuffix = String(formData.get("invoiceSuffix") ?? "").trim();
  const invoiceNumberFormat = String(formData.get("invoiceNumberFormat") ?? "prefix-number-suffix").trim();
  if (!INVOICE_NUMBER_FORMATS.some((f) => f.value === invoiceNumberFormat)) {
    throw new Error("Invalid invoice number format");
  }

  await db
    .update(tenants)
    .set({
      invoicePrefix: invoicePrefix || null,
      invoiceSuffix: invoiceSuffix || null,
      invoiceNumberFormat,
    })
    .where(eq(tenants.id, session.tenantId));

  revalidatePath("/settings", "layout");
  revalidatePath("/sales");
}

export async function updatePaymentNumbering(formData: FormData) {
  const session = await requireTenantSession();
  if (!can(session, "settings", "edit")) throw new Error("Not permitted");

  const paymentNumberMode = String(formData.get("paymentNumberMode") ?? "single").trim();
  if (paymentNumberMode !== "single" && paymentNumberMode !== "split") {
    throw new Error("Invalid payment numbering mode");
  }
  const paymentNumberFormat = String(formData.get("paymentNumberFormat") ?? "prefix-number-suffix").trim();
  if (!INVOICE_NUMBER_FORMATS.some((f) => f.value === paymentNumberFormat)) {
    throw new Error("Invalid payment number format");
  }

  await db
    .update(tenants)
    .set({
      paymentNumberMode,
      paymentNumberFormat,
      paymentPrefix: String(formData.get("paymentPrefix") ?? "").trim() || null,
      paymentSuffix: String(formData.get("paymentSuffix") ?? "").trim() || null,
      receiptPrefix: String(formData.get("receiptPrefix") ?? "").trim() || null,
      receiptSuffix: String(formData.get("receiptSuffix") ?? "").trim() || null,
    })
    .where(eq(tenants.id, session.tenantId));

  revalidatePath("/settings", "layout");
  revalidatePath("/payments");
}

export async function updateCalendarSystem(formData: FormData) {
  const session = await requireTenantSession();
  if (!can(session, "settings", "edit")) throw new Error("Not permitted");

  const calendarSystem = String(formData.get("calendarSystem") ?? "AD");
  if (calendarSystem !== "AD" && calendarSystem !== "BS") throw new Error("Invalid calendar");
  if (calendarSystem === session.calendar) return;

  await db.update(tenants).set({ calendarSystem }).where(eq(tenants.id, session.tenantId));
  await logAuditEvent({
    tenantId: session.tenantId,
    userId: session.userId,
    action: "calendar_changed",
    entityType: "organization",
    entityId: session.tenantId,
    before: { calendarSystem: session.calendar },
    after: { calendarSystem },
  });

  // Every page shows dates through the organization's calendar.
  revalidatePath("/", "layout");
}

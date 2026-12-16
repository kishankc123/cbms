"use server";

import { revalidatePath } from "next/cache";
import { and, eq, asc, ne, gte, lte } from "drizzle-orm";
import { db } from "@/db";
import {
  purchaseBills,
  complianceObligations,
  complianceExceptions,
  complianceCountries,
  complianceEntityTypes,
  tenants,
  auditLog,
} from "@/db/schema";
import { requireTenantSession, can } from "@/lib/session";
import { getTrackInventory } from "@/lib/inventory/stock";
import { isOrgAdmin } from "@/lib/roles";
import { listOrgUsers } from "@/lib/org-users";
import { generateObligations } from "@/lib/compliance/engine/generate";
import { migrateLegacyCalendarItems } from "@/lib/compliance/engine/legacy-migration";
import { DUE_SOON_DAYS, effectiveStatus, summarize, type ObligationStatus } from "@/lib/compliance/engine/status";
import { ensureTaxPayableStructure } from "@/lib/compliance/tax-accounts";
import {
  getSalesRegister,
  getPurchaseRegister,
  getVatReturn,
  getTdsReport,
  getTdsPayableBalance,
  getVatPayableBalance,
  getTaxPaymentReport,
  getMonthlyComplianceReport,
  type ComplianceReportType,
} from "@/lib/compliance/reports";

import { todayIso, addMonths, addDays } from "@/lib/calendar";
import { fiscalYearOfDate } from "@/lib/compliance/fiscal-year-of";
import { exceptionDates } from "@/lib/compliance/exception-dates";
import { validateADDate } from "@/lib/calendar";
async function logAudit(input: {
  tenantId: string;
  userId: string;
  action: string;
  entityType: string;
  entityId?: string;
  before?: unknown;
  after?: unknown;
}) {
  await db.insert(auditLog).values({
    tenantId: input.tenantId,
    userId: input.userId,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    beforeValue: input.before ?? null,
    afterValue: input.after ?? null,
  });
}

// ---------- Compliance framework upkeep ----------

// Brings an organization's compliance data up to date. Every step is idempotent
// and non-destructive (see each function), so it is safe on every visit:
//  1. adopt the existing tax payable accounts into the Taxes Payable group,
//  2. carry over items from the old calendar table,
//  3. generate the obligations the requirement templates say are owed.
// A failure here must never stop the page from loading.
async function ensureCompliance(tenantId: string) {
  try {
    await ensureTaxPayableStructure(tenantId);
    await migrateLegacyCalendarItems(tenantId);
    await generateObligations(tenantId);
  } catch (e) {
    console.error("compliance upkeep failed", e);
  }
}

// ---------- Dashboard ----------

// fiscalYearKey is the start date (AD) of the fiscal year picked in the filter; blank or unknown = the current year. The counts and
// category cards follow it; the pending / upcoming list does not.
export async function getComplianceDashboard(fiscalYearKey?: string | null) {
  const session = await requireTenantSession();
  if (!can(session, "compliance", "view")) throw new Error("Not permitted");
  const today = todayIso();
  await ensureCompliance(session.tenantId);

  const obligations = await db
    .select()
    .from(complianceObligations)
    .where(eq(complianceObligations.tenantId, session.tenantId))
    .orderBy(asc(complianceObligations.dueDate));

  const openExceptionRows = await db
    .select({ id: complianceExceptions.id, transactionType: complianceExceptions.transactionType, transactionId: complianceExceptions.transactionId, detectedDate: complianceExceptions.detectedDate })
    .from(complianceExceptions)
    .where(and(eq(complianceExceptions.tenantId, session.tenantId), ne(complianceExceptions.status, "closed")));

  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, session.tenantId)).limit(1);
  const [country] = await db.select({ name: complianceCountries.name }).from(complianceCountries).where(eq(complianceCountries.code, tenant.countryCode)).limit(1);
  const [entityType] = tenant.entityType
    ? await db
        .select({ name: complianceEntityTypes.name })
        .from(complianceEntityTypes)
        .where(and(eq(complianceEntityTypes.countryCode, tenant.countryCode), eq(complianceEntityTypes.key, tenant.entityType)))
        .limit(1)
    : [];

  const userList = await listOrgUsers(session.tenantId);
  const nameById = Object.fromEntries(userList.map((u) => [u.id, u.name]));
  // The fiscal years that have compliance items (an item belongs to the year its period starts in, else the year it falls due in).
  const yearOf = (i: (typeof obligations)[number]) => fiscalYearOfDate(i.periodStart ?? i.dueDate);
  const years = Array.from(new Map(obligations.filter((i) => i.status !== "not_applicable").map((i) => [yearOf(i).key, yearOf(i)])).values()).sort((a, b) => (a.key < b.key ? -1 : 1));
  const currentKey = fiscalYearOfDate(today).key;
  const selectedYear = years.find((y) => y.key === fiscalYearKey) ?? years.find((y) => y.key === currentKey) ?? years[years.length - 1] ?? null;
  const inYear = obligations.filter((i) => selectedYear && yearOf(i).key === selectedYear.key);
  // Open exceptions are counted for the year they are about (see exception-dates.ts), like everything else on this screen except the list.
  const exceptionDay = await exceptionDates(session.tenantId, openExceptionRows);
  const openExceptions = openExceptionRows.filter((e) => {
    const day = exceptionDay.get(e.id)!;
    return !selectedYear || (day >= selectedYear.from && day <= selectedYear.to);
  });
  const counts = summarize(inYear, today);

  const isOpen = (i: (typeof obligations)[number]) => i.status !== "not_applicable" && i.status !== "filed" && i.status !== "paid";
  // Per-category "what needs attention" (for the selected year): open items, and how many of those are overdue.
  const open = inYear.filter(isOpen);
  const byCategory = (keys: string[]) => {
    const items = open.filter((i) => keys.includes(i.categoryKey));
    return { pending: items.length, overdue: items.filter((i) => i.dueDate < today).length };
  };

  // Everything already past its due date, plus what falls due within the next month — not the whole year ahead.
  const horizon = addMonths(session.calendar, today, 1);
  const pendingOrSoon = obligations.filter((i) => isOpen(i) && i.dueDate <= horizon); // every year: this list is not filtered
  // The "Upcoming" card counts the same thing the list shows: not yet due, but falling due within the next month.
  const upcomingWithinMonth = open.filter((i) => i.dueDate > addDays(today, DUE_SOON_DAYS) && i.dueDate <= horizon).length;

  return {
    company: { name: tenant.companyName, country: country?.name ?? tenant.countryCode, entityType: entityType?.name ?? null },
    fiscalYears: years.map((y) => ({ key: y.key, label: y.label })),
    selectedFiscalYear: selectedYear?.key ?? null,
    summary: { due: counts.dueSoon, upcoming: upcomingWithinMonth, completed: counts.completed, overdue: counts.overdue, exceptions: openExceptions.length },
    categories: [
      { key: "tax", name: "Tax Compliance", href: "/compliance/tax", ...byCategory(["tax"]) },
      { key: "statutory", name: "Statutory Compliance", href: "/compliance/statutory", ...byCategory(["statutory", "ownership", "company"]) },
    ],
    upcoming: pendingOrSoon.map((i) => ({
      id: i.id,
      name: i.name,
      period: i.periodLabel,
      dueDate: i.dueDate,
      status: effectiveStatus(i, today),
      href: i.categoryKey === "tax" ? "/compliance/tax" : "/compliance/statutory",
      responsibleUserName: i.responsibleUserId ? nameById[i.responsibleUserId] ?? "—" : "—",
    })),
  };
}

// ---------- Compliance Calendar (obligations) ----------

export async function listAssignableUsers() {
  const session = await requireTenantSession();
  if (!can(session, "compliance", "view")) throw new Error("Not permitted");
  return listOrgUsers(session.tenantId);
}

export async function listCalendarItems() {
  const session = await requireTenantSession();
  if (!can(session, "compliance", "view")) throw new Error("Not permitted");
  const today = todayIso();
  await ensureCompliance(session.tenantId);

  const rows = await db
    .select()
    .from(complianceObligations)
    .where(eq(complianceObligations.tenantId, session.tenantId))
    .orderBy(asc(complianceObligations.dueDate));

  const userList = await listOrgUsers(session.tenantId);
  const nameById = Object.fromEntries(userList.map((u) => [u.id, u.name]));

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    categoryKey: r.categoryKey,
    period: r.periodLabel,
    dueDate: r.dueDate,
    status: r.status as ObligationStatus,
    isOverdue: effectiveStatus(r, today) === "overdue",
    source: r.source,
    amount: r.amountDue,
    notApplicableReason: r.notApplicableReason,
    responsibleUserName: r.responsibleUserId ? nameById[r.responsibleUserId] ?? "—" : "—",
  }));
}

export type CalendarItemInput = {
  name: string;
  categoryKey: string;
  period: string;
  dueDate: string;
  responsibleUserId: string | null;
  amount: number | null;
  notes: string;
};

export async function createCalendarItem(input: CalendarItemInput) {
  const session = await requireTenantSession();
  if (!can(session, "compliance", "create")) throw new Error("Not permitted");
  if (!input.name.trim()) throw new Error("Name is required");
  if (!validateADDate(input.dueDate)) throw new Error("Due date is required");

  const [created] = await db
    .insert(complianceObligations)
    .values({
      tenantId: session.tenantId,
      source: "manual",
      name: input.name.trim(),
      categoryKey: input.categoryKey || "statutory",
      periodLabel: input.period.trim() || "—",
      dueDate: input.dueDate,
      responsibleUserId: input.responsibleUserId,
      amountDue: input.amount !== null ? input.amount.toFixed(2) : null,
      notes: input.notes.trim() || null,
    })
    .returning({ id: complianceObligations.id });

  await logAudit({ tenantId: session.tenantId, userId: session.userId, action: "compliance_item_created", entityType: "compliance_obligation", entityId: created.id, after: { name: input.name, dueDate: input.dueDate } });
  revalidatePath("/compliance/calendar");
  revalidatePath("/compliance");
}

export async function updateCalendarItemStatus(input: { itemId: string; status: ObligationStatus; reason?: string }) {
  const session = await requireTenantSession();
  if (!can(session, "compliance", "edit")) throw new Error("Not permitted");

  const [item] = await db
    .select()
    .from(complianceObligations)
    .where(and(eq(complianceObligations.id, input.itemId), eq(complianceObligations.tenantId, session.tenantId)))
    .limit(1);
  if (!item) throw new Error("Compliance item not found");

  // A filed VAT return is final: its sales and purchases are locked. Taking the filing back reopens them, so only an administrator may, and says why.
  const wasFiled = item.status === "filed" || item.status === "paid" || item.status === "partially_paid";
  if (item.taxTypeKey === "vat" && !item.filedBeforeSystem && wasFiled && (input.status === "pending" || input.status === "in_progress")) {
    if (!isOrgAdmin(session.role)) throw new Error("This VAT return has been filed, so its figures are locked. Only an administrator can reopen the filing.");
    if (!input.reason?.trim()) throw new Error("Say why the filing is being reopened.");
  }

  // A requirement is never deleted to make it go away: it is marked not applicable, with a reason.
  if (input.status === "not_applicable" && !input.reason?.trim()) throw new Error("A reason is required to mark an item not applicable");

  const today = todayIso();
  await db
    .update(complianceObligations)
    .set({
      status: input.status,
      notApplicableReason: input.status === "not_applicable" ? input.reason!.trim() : null,
      // Record when it was filed/paid the first time it reaches that state.
      filingDate: input.status === "filed" || input.status === "paid" ? item.filingDate ?? today : item.filingDate,
      paymentDate: input.status === "paid" ? item.paymentDate ?? today : item.paymentDate,
      updatedAt: new Date(),
    })
    .where(eq(complianceObligations.id, item.id));

  await logAudit({
    tenantId: session.tenantId,
    userId: session.userId,
    action: "compliance_status_changed",
    entityType: "compliance_obligation",
    entityId: item.id,
    before: { status: item.status },
    after: { status: input.status, reason: input.reason ?? null },
  });
  revalidatePath("/compliance/calendar");
  revalidatePath("/compliance");
}

export type VatFilingNotice = { label: string; filed: boolean; pendingBills: number; pendingAmount: number };

/** For a VAT return: whether it is filed, and how many purchase bills in its period still wait for their item details (their VAT becomes final once it is filed). null for anything else. */
export async function getVatFilingNotice(itemId: string): Promise<VatFilingNotice | null> {
  const session = await requireTenantSession();
  if (!can(session, "compliance", "view")) throw new Error("Not permitted");
  const [item] = await db.select().from(complianceObligations).where(and(eq(complianceObligations.id, itemId), eq(complianceObligations.tenantId, session.tenantId))).limit(1);
  if (!item || item.taxTypeKey !== "vat" || item.filedBeforeSystem || !item.periodStart || !item.periodEnd) return null;
  // Without Track COGS no items will be added, so nothing about these bills can still change.
  const bills = !(await getTrackInventory(session.tenantId)) ? [] : await db
    .select({ total: purchaseBills.total })
    .from(purchaseBills)
    .where(and(eq(purchaseBills.tenantId, session.tenantId), eq(purchaseBills.detailsPending, true), ne(purchaseBills.status, "void"), gte(purchaseBills.billDate, item.periodStart), lte(purchaseBills.billDate, item.periodEnd)));
  return { label: item.periodLabel, filed: item.status === "filed" || item.status === "paid" || item.status === "partially_paid", pendingBills: bills.length, pendingAmount: Math.round(bills.reduce((s, b) => s + Number(b.total), 0) * 100) / 100 };
}

export async function deleteCalendarItem(itemId: string) {
  const session = await requireTenantSession();
  if (!can(session, "compliance", "delete")) throw new Error("Not permitted");

  const [item] = await db
    .select()
    .from(complianceObligations)
    .where(and(eq(complianceObligations.id, itemId), eq(complianceObligations.tenantId, session.tenantId)))
    .limit(1);
  if (!item) throw new Error("Compliance item not found");
  if (item.source !== "manual" || item.status !== "pending") {
    throw new Error("Only an untouched manual item can be deleted. Mark this one Not applicable instead.");
  }

  await db.delete(complianceObligations).where(eq(complianceObligations.id, item.id));
  await logAudit({ tenantId: session.tenantId, userId: session.userId, action: "compliance_item_deleted", entityType: "compliance_obligation", entityId: item.id, before: { name: item.name, dueDate: item.dueDate } });
  revalidatePath("/compliance/calendar");
  revalidatePath("/compliance");
}

// Runs the requirement engine on demand and reports how many new items it created.
export async function generateComplianceItems() {
  const session = await requireTenantSession();
  if (!can(session, "compliance", "create")) throw new Error("Not permitted");
  const created = await generateObligations(session.tenantId);
  revalidatePath("/compliance/calendar");
  revalidatePath("/compliance");
  return created;
}

// ---------- Reports ----------

export async function generateReport(input: { type: ComplianceReportType; from: string; to: string }) {
  const session = await requireTenantSession();
  if (!can(session, "compliance", "view")) throw new Error("Not permitted");
  switch (input.type) {
    case "sales_register":
      return getSalesRegister(session.tenantId, input.from, input.to);
    case "purchase_register":
      return getPurchaseRegister(session.tenantId, input.from, input.to);
    case "vat_return":
      return getVatReturn(session.tenantId, input.from, input.to);
    case "tds_report":
      return getTdsReport(session.tenantId, input.from, input.to);
    case "tds_payable":
      return { balance: await getTdsPayableBalance(session.tenantId) };
    case "tax_payment_report":
      return getTaxPaymentReport(session.tenantId, input.from, input.to);
    case "monthly_compliance_report":
      return getMonthlyComplianceReport(session.tenantId, input.from, input.to);
    default:
      throw new Error("Unknown report type");
  }
}


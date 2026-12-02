import { sql } from "drizzle-orm";
import { pgTable, uuid, text, boolean, date, numeric, timestamp, uniqueIndex, index } from "drizzle-orm/pg-core";
import { tenants, users } from "./tenancy";
import { accounts } from "./accounts";
import { customers } from "./sales";

// Project accounting: an optional tag on cost and revenue lines, never a second set of books. The ledger, VAT and the statutory reports are
// unchanged; a project's page is a filtered view of the same entries. Everything here sits behind the organization's own switch.

/** One row per organization that has ever looked at the switch. Missing = off. */
export const projectSettings = pgTable("project_settings", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().unique().references(() => tenants.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** A short reference people may use ("KRR-01"); optional. */
    code: text("code"),
    customerId: uuid("customer_id").references(() => customers.id),
    description: text("description"),
    startDate: date("start_date").notNull(),
    /** Open-ended when blank. */
    endDate: date("end_date"),
    /** What the customer is expected to pay in all, with VAT left out. Blank when not known. */
    contractValue: numeric("contract_value", { precision: 18, scale: 2 }),
    /** active: takes new entries. closed: no new entries are assigned to it; what is there stays. */
    status: text("status").$type<"active" | "closed">().notNull().default("active"),
    /** A closed project hidden from the default lists. */
    archived: boolean("archived").notNull().default(false),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("projects_tenant_name").on(t.tenantId, sql`lower(${t.name})`),
    uniqueIndex("projects_tenant_code").on(t.tenantId, sql`lower(${t.code})`).where(sql`${t.code} is not null`),
    index("projects_tenant_status").on(t.tenantId, t.status),
  ]
);

/** What a project is expected to cost, by expense account: shown beside what has actually been spent on that account. */
export const projectBudgets = pgTable(
  "project_budgets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    accountId: uuid("account_id").notNull().references(() => accounts.id),
    amount: numeric("amount", { precision: 18, scale: 2 }).notNull(),
  },
  (t) => [uniqueIndex("project_budgets_project_account").on(t.projectId, t.accountId)]
);

import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { requireTenantSession, requireUserSession, TenantScopeError } from "@/lib/session";
import { visibleNav } from "@/lib/navigation";
import { AccessProvider } from "@/components/access";
import { listActiveMemberships } from "@/lib/memberships";
import { AppNav } from "./nav";
import { OrgSwitcher } from "./org-switcher";
import { FiscalYearSwitcher } from "./fiscal-year-switcher";
import { FiscalYearsProvider } from "@/components/fiscal-years-provider";
import { getActiveFiscalYear, listFiscalYears } from "@/lib/fiscal";
import { AddNoticeBanner } from "@/components/add-notice-banner";
import { listAddNotices } from "@/lib/org-members";
import { CalendarProvider } from "@/components/calendar/calendar-provider";
import { InventoryProvider } from "@/components/inventory/opening-date";
import { getOpeningDate, getTrackInventory } from "@/lib/inventory/stock";
import { projectsEnabled } from "@/lib/projects/tags";
import { ThemeToggle } from "@/components/theme-toggle";
import { AppShell } from "@/components/shell/app-shell";
import { UserMenu } from "./user-menu";
import { NotificationBell } from "./notification-bell";
import { Logo } from "@/components/brand/logo";
import { sidebarCookieName } from "@/lib/sidebar";
import { themeCookieName, parseTheme } from "@/lib/theme";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // Resolve the session first; redirect() must not run inside a try/catch.
  let session: Awaited<ReturnType<typeof requireTenantSession>> | null = null;
  let failure: "no-org" | "invalid" | null = null;
  try {
    session = await requireTenantSession();
  } catch (e) {
    failure = e instanceof TenantScopeError ? "no-org" : "invalid";
  }
  if (failure === "no-org") redirect("/select-organization");
  if (!session) redirect("/signed-out");

  const user = await requireUserSession();
  // Independent reads, so run them together. (getActiveFiscalYear never writes — fiscal years are
  // only created explicitly in Settings — so listFiscalYears can't race an auto-create.)
  const [orgs, notices, inventoryOpeningDate, trackInventory, projectsOn, activeFiscalYear, fiscalYearsList, cookieStore] = await Promise.all([
    listActiveMemberships(user.id),
    listAddNotices(user.id),
    getOpeningDate(session.tenantId),
    getTrackInventory(session.tenantId),
    projectsEnabled(session.tenantId),
    getActiveFiscalYear(session.tenantId),
    listFiscalYears(session.tenantId),
    cookies(),
  ]);
  const activeTheme = parseTheme(cookieStore.get(themeCookieName)?.value);
  const sidebarCollapsed = cookieStore.get(sidebarCookieName)?.value === "collapsed";

  return (
    <AccessProvider role={session.role} permissions={session.permissions}>
    <CalendarProvider calendar={session.calendar}>
    <InventoryProvider openingDate={inventoryOpeningDate}>
    <FiscalYearsProvider years={fiscalYearsList.map((y) => ({ startDate: y.startDate, endDate: y.endDate }))}>
    <AppShell
      initialCollapsed={sidebarCollapsed}
      brand={<Logo tone="dark" className="text-[var(--sidebar-text-active)]" />}
      nav={<AppNav items={visibleNav(session, { trackInventory, projectsOn })} />}
      topLeft={
        <>
          <OrgSwitcher
            orgs={orgs.map((o) => ({ tenantId: o.tenantId, companyName: o.companyName, roleLabel: o.roleName }))}
            activeId={session.tenantId}
          />
          <FiscalYearSwitcher
            years={fiscalYearsList}
            activeId={"id" in activeFiscalYear ? activeFiscalYear.id : null}
            isAllTime={"allTime" in activeFiscalYear}
            suggestedCode={"suggested" in activeFiscalYear ? activeFiscalYear.code : null}
          />
        </>
      }
      topRight={
        <>
          <NotificationBell />
          <div className="hidden sm:block">
            <ThemeToggle initial={activeTheme} />
          </div>
          <UserMenu name={user.name} email={user.email} detail={session.roleName ?? undefined} extra={<ThemeToggle initial={activeTheme} />} />
        </>
      }
    >
      <AddNoticeBanner notices={notices} activeTenantId={session.tenantId} />
      {children}
    </AppShell>
    </FiscalYearsProvider>
    </InventoryProvider>
    </CalendarProvider>
    </AccessProvider>
  );
}

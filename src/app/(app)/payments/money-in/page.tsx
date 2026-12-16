import { guardView } from "@/components/page-guard";
import { requireTenantSession } from "@/lib/session";
import { getPaymentFormOptions, listPayments, getPaymentSummary } from "../actions";
import { PaymentsWorkspace } from "../payments-workspace";

import { presetRange, todayIso } from "@/lib/calendar";
import { getActiveFiscalYear, getFiscalRange } from "@/lib/fiscal";
import { yearInsteadOfMonth, yearViewOf } from "@/lib/fiscal-view";

export default async function MoneyInPage() {
  const denied = await guardView("payments");
  if (denied) return denied;
  const session = await requireTenantSession();

  // The current month in the organization's calendar (BS month for BS orgs), or the whole fiscal year picked in the top bar when today is not in it.
  const fiscal = await getFiscalRange(session.tenantId);
  const otherYear = yearInsteadOfMonth(yearViewOf(await getActiveFiscalYear(session.tenantId)), todayIso());
  const { from, to } = otherYear ?? presetRange("this_month", session.calendar, todayIso(), fiscal);

  const [formOptions, initialPayments, summary] = await Promise.all([
    getPaymentFormOptions(),
    listPayments({ from, to, direction: "money_in" }),
    getPaymentSummary({ from, to, direction: "money_in" }),
  ]);

  return (
    <div>
      <PaymentsWorkspace
        // Picking another fiscal year starts the list again on that year.
        key={`${from}:${to}`}
        openOnRange={otherYear !== null}
        title="Money in"
        description="Record and manage money received by the business."
        formOptions={formOptions}
        initialPayments={initialPayments}
        initialSummary={summary}
        initialFrom={from}
        initialTo={to}
        fiscal={fiscal}
        fixedDirection="money_in"
      />
    </div>
  );
}

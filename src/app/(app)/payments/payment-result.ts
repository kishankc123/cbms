/** The two sides of a payment in plain words, shown on the form before it is posted. */
export function paymentResult({
  paymentType,
  direction,
  party,
  account,
  viaLedger,
  category,
  transferTo,
}: {
  paymentType: string;
  direction: "money_in" | "money_out";
  /** The customer, supplier or employee chosen ("" when none is). */
  party: string;
  /** The cash, bank, wallet or ledger account it is settled through ("" when none is chosen). */
  account: string;
  viaLedger: boolean;
  /** The classification or other ledger account, when the kind of payment has one. */
  category: string;
  transferTo: string;
}): { otherSide: string; accountSide: string } {
  const accountSide = !account
    ? viaLedger
      ? "Choose the ledger account"
      : "Choose the account the money moves through"
    : viaLedger
      ? `Recorded against ${account}`
      : `${account} goes ${direction === "money_in" ? "up" : "down"}`;
  return { otherSide: otherSide(), accountSide };

  function otherSide(): string {
    switch (paymentType) {
      case "customer_payment":
      case "customer_advance":
        return `${party || "The customer"} owes you less`;
      case "customer_refund":
        return `You owe ${party || "the customer"} less`;
      case "supplier_payment":
      case "supplier_advance":
        return `You owe ${party || "the supplier"} less`;
      case "salary_payment":
        return `You owe ${party || "the employee"} less`;
      case "staff_advance":
        return `${party || "The employee"} owes you more`;
      case "expense_payment":
        return "Your unpaid expenses go down";
      case "tax_payment":
        return "The tax you owe goes down";
      case "loan_received":
        return "The loans you owe go up";
      case "loan_repayment":
        return "The loans you owe go down";
      case "capital_introduced":
        return "The owner's capital goes up";
      case "owner_withdrawal":
        return "Recorded as taken out by the owner";
      case "refund_received":
        return party ? `The refund goes on ${party}'s account` : "Recorded as a refund received";
      case "cash_withdrawal":
      case "bank_transfer":
        return transferTo ? `${transferTo} goes up` : "Choose the account it goes to";
      case "ledger_receipt":
      case "ledger_payment":
        return category ? `Recorded against ${category}` : "Choose the ledger account";
      default:
        return `Recorded under ${category || (direction === "money_in" ? "other income" : "miscellaneous expense")}`;
    }
  }
}

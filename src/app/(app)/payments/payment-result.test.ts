import { describe, expect, it } from "vitest";
import { MONEY_IN_TYPE_OPTIONS, MONEY_OUT_TYPE_OPTIONS } from "./payment-types";
import { paymentResult } from "./payment-result";

const base = { paymentType: "supplier_payment", direction: "money_out" as const, party: "Himal Traders", account: "1000 — Cash", viaLedger: false, category: "", transferTo: "" };

describe("paymentResult", () => {
  it("says which account goes down when money is paid, and up when it is received", () => {
    expect(paymentResult(base)).toEqual({ otherSide: "You owe Himal Traders less", accountSide: "1000 — Cash goes down" });
    expect(paymentResult({ ...base, direction: "money_in", paymentType: "customer_payment", party: "Asha" })).toEqual({ otherSide: "Asha owes you less", accountSide: "1000 — Cash goes up" });
  });

  it("never says a ledger account goes up or down", () => {
    expect(paymentResult({ ...base, account: "2500 — Director's loan", viaLedger: true }).accountSide).toBe("Recorded against 2500 — Director's loan");
  });

  it("asks for the account that is missing", () => {
    expect(paymentResult({ ...base, account: "" }).accountSide).toBe("Choose the account the money moves through");
    expect(paymentResult({ ...base, account: "", viaLedger: true }).accountSide).toBe("Choose the ledger account");
  });

  it("has its own words for every kind of payment except the two that use a classification", () => {
    const worded = [...MONEY_IN_TYPE_OPTIONS.map((t) => ["money_in", t.value] as const), ...MONEY_OUT_TYPE_OPTIONS.map((t) => ["money_out", t.value] as const)]
      .filter(([direction, paymentType]) => paymentResult({ ...base, direction, paymentType, party: "" }).otherSide.startsWith("Recorded under "))
      .map(([, t]) => t);
    expect(worded.sort()).toEqual(["other_payment", "other_receipt"]);
  });
});

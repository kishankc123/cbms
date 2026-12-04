// What a sales line comes to, rounded to paisa at each step. The screens and the server both work from this, so the total shown is the total saved.

export const roundMoney = (n: number) => Math.round(n * 100) / 100;

export function salesLineAmounts(grossIn: number, discountIn: number, vatRate: number) {
  const gross = roundMoney(grossIn);
  const discount = roundMoney(Math.min(Math.max(discountIn, 0), gross));
  const taxable = roundMoney(gross - discount);
  const vat = roundMoney(taxable * (vatRate / 100));
  const total = roundMoney(taxable + vat);
  return { gross, discount, taxable, vat, total };
}

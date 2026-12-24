import { open } from "node:fs/promises";

import { z } from "zod";

const Order = z.object({
  date: z.iso.date(),
  currency: z.enum(["EUR", "USD"]),
  amountCents: z.int().nonnegative(),
});

export const SalesQuery = z.strictObject({
  year: z.int().min(1000).max(9999),
  currency: Order.shape.currency.optional(),
});
export type SalesQuery = z.infer<typeof SalesQuery>;

export const BestMonth = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  currency: Order.shape.currency,
  totalCents: z.int().nonnegative(),
  orders: z.int().positive(),
});
export type BestMonth = z.infer<typeof BestMonth>;

/** Keep at most twelve totals per currency. The earliest month wins a tie. */
export async function readBestMonths(query: SalesQuery): Promise<BestMonth[]> {
  const totals = new Map<string, BestMonth>();
  await using ledger = await open("data/orders.ndjson");

  for await (const line of ledger.readLines()) {
    const { date, currency, amountCents } = Order.parse(JSON.parse(line));
    if (!date.startsWith(`${query.year}-`) || (query.currency && currency !== query.currency))
      continue;

    const month = date.slice(0, 7);
    const key = `${currency}:${month}`;
    const total = totals.get(key) ?? { month, currency, totalCents: 0, orders: 0 };
    total.totalCents += amountCents;
    total.orders++;
    totals.set(key, total);
  }

  const best = new Map<string, BestMonth>();
  for (const total of totals.values()) {
    const current = best.get(total.currency);
    if (
      !current ||
      total.totalCents > current.totalCents ||
      (total.totalCents === current.totalCents && total.month < current.month)
    ) {
      best.set(total.currency, BestMonth.parse(total));
    }
  }

  return [...best.values()];
}

// Remnant gems on the trade site: the search and the price to show. Pure: no Angular.
import type { AppConfig } from '../background/models';

type Listing = AppConfig['price']['listing'];

interface Offer {
  listing?: { account?: { name?: string }; price?: { amount: number; currency: string } | null } | null;
}

const SELLERS = 5;

export function gemSearch(name: string, level: number | null, listing: Listing): unknown {
  return {
    query: {
      status: { option: listing },
      type: name,
      stats: [{ type: 'and', filters: [] }],
      filters: {
        ...(level ? { misc_filters: { filters: { gem_level: { min: level, max: level } } } } : {}),
        trade_filters: { filters: { collapse: { option: 'true' } } },
      },
    },
    sort: { price: 'asc' },
  };
}

// Middle price of the 5 cheapest sellers, in Divine: the very first one is often a bait. values = Divine per unit of each currency id.
export function gemPrice(offers: readonly unknown[], values: ReadonlyMap<string, number>): number | null {
  const seen = new Set<string>();
  const prices: number[] = [];
  for (const o of offers as readonly (Offer | null)[]) {
    const price = o?.listing?.price;
    const unit = price ? values.get(price.currency) : undefined;
    const seller = o?.listing?.account?.name ?? '';
    if (!price || !unit || !(price.amount > 0) || (seller && seen.has(seller))) continue;
    seen.add(seller);
    prices.push(unit * price.amount);
  }
  const low = prices.sort((a, b) => a - b).slice(0, SELLERS);
  return low.length ? low[Math.floor((low.length - 1) / 2)] : null;
}

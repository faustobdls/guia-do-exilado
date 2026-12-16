import type { ListingRow } from './price.models';

export interface PriceEstimate {
  low: number;
  mid: number;
  high: number;
  n: number;
  level: 'high' | 'mid' | 'low';
}

// Middle of the 10 cheapest listings; null with fewer than 2 prices.
export function estimateOf(listings: readonly ListingRow[], total: number): PriceEstimate | null {
  const divs = listings
    .slice(0, 10)
    .map((r) => r.div)
    .filter((d): d is number => d !== null)
    .sort((a, b) => a - b);
  if (divs.length < 2) return null;
  return { low: divs[0], mid: divs[Math.floor(divs.length / 2)], high: divs[divs.length - 1], n: divs.length, level: total >= 20 && divs.length >= 8 ? 'high' : total >= 5 ? 'mid' : 'low' };
}

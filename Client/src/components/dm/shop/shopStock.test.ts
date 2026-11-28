import { describe, expect, it } from 'vitest';
import { SHOP_TIERS, SHOP_TYPES, drawShopStock, itemFitsShop, suggestedPriceGp, type ShopTier } from './shopStock';
import type { MagicItemRarity } from '../../../types/magicItem';

const shop = (id: string) => SHOP_TYPES.find((s) => s.id === id)!;

/** Deterministic rng cycling through a fixed sequence. */
function seq(values: number[]) {
  let i = 0;
  return () => values[i++ % values.length];
}

describe('itemFitsShop', () => {
  it('keeps mundane gear and treasure out of every shop', () => {
    expect(itemFitsShop('G', shop('emporium'))).toBe(false);
    expect(itemFitsShop('$A', shop('emporium'))).toBe(false);
    expect(itemFitsShop('MNT', shop('emporium'))).toBe(false);
  });
  it('matches codes and free-text types case-insensitively', () => {
    expect(itemFitsShop('P', shop('alchemist'))).toBe(true);
    expect(itemFitsShop('Poison', shop('alchemist'))).toBe(true);
    expect(itemFitsShop('Wondrous item', shop('curios'))).toBe(true);
    expect(itemFitsShop('Weapon (longsword)', shop('arms'))).toBe(true);
    expect(itemFitsShop('SC', shop('arms'))).toBe(false);
  });
  it('lets the emporium sell any magic item', () => {
    expect(itemFitsShop('RG', shop('emporium'))).toBe(true);
    expect(itemFitsShop(null, shop('emporium'))).toBe(true);
  });
});

describe('suggestedPriceGp', () => {
  it('stays inside the rarity band', () => {
    for (const r of [0, 0.5, 0.999]) {
      const price = suggestedPriceGp('rare', () => r)!;
      expect(price).toBeGreaterThanOrEqual(501);
      expect(price).toBeLessThanOrEqual(5000);
    }
  });
  it('has no price for an artifact', () => {
    expect(suggestedPriceGp('artifact')).toBeNull();
  });
});

describe('drawShopStock', () => {
  const pool = (rarity: MagicItemRarity, n: number, itemType = 'Wondrous Item') =>
    Array.from({ length: n }, (_, i) => ({ id: `${rarity}-${i}`, rarity, itemType }));

  it('draws the tier count of distinct items from the weighted rarities', () => {
    const tier = SHOP_TIERS.find((t) => t.id === 'town')!;
    const drawn = drawShopStock({ common: pool('common', 10), uncommon: pool('uncommon', 10), rare: pool('rare', 10) }, tier, Math.random);
    expect(drawn).toHaveLength(tier.count);
    expect(new Set(drawn.map((d) => d.item.id)).size).toBe(tier.count);
    drawn.forEach((d) => expect(Object.keys(tier.weights)).toContain(d.item.rarity));
  });

  it('stops when the pools run dry instead of looping', () => {
    const tier: ShopTier = { id: 'x', label: 'X', count: 10, weights: { common: 50, rare: 50 } };
    expect(drawShopStock({ common: pool('common', 2) }, tier, Math.random)).toHaveLength(2);
    expect(drawShopStock({}, tier, Math.random)).toEqual([]);
  });

  it('stacks consumables and keeps everything else single', () => {
    const tier: ShopTier = { id: 'x', label: 'X', count: 2, weights: { common: 1 } };
    const drawn = drawShopStock({ common: [{ id: 'p', rarity: 'common', itemType: 'P' }, { id: 'w', rarity: 'common', itemType: 'Wondrous Item' }] }, tier, seq([0.99]));
    const byId = Object.fromEntries(drawn.map((d) => [d.item.id, d.quantity]));
    expect(byId.p).toBe(3);
    expect(byId.w).toBe(1);
  });
});

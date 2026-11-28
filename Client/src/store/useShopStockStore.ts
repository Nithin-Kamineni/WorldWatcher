import { create } from 'zustand';
import * as articlesApi from '../api/resources/articles';
import { apiStockItemToEntry } from '../api/adapters';
import type { ShopStockEntry } from '../types/shop';

/** Shop stock per Places article (`article_stock_items`). Read lazily - only a shop that is
 * opened asks for its shelf - and written whole, the way the server's PUT takes it. */
interface ShopStockState {
  byArticleId: Record<string, ShopStockEntry[]>;
  fetchStock: (articleId: string) => Promise<void>;
  /** Replaces the article's whole shelf. Resolves false when the server refused it. */
  replaceStock: (articleId: string, entries: Array<{ itemId: string; quantity: number; priceGp: number | null }>) => Promise<boolean>;
}

export const EMPTY_SHOP_STOCK: ShopStockEntry[] = [];

export const useShopStockStore = create<ShopStockState>((set) => ({
  byArticleId: {},

  fetchStock: async (articleId) => {
    try {
      const rows = await articlesApi.getArticleStock(articleId);
      set((state) => ({ byArticleId: { ...state.byArticleId, [articleId]: rows.map(apiStockItemToEntry) } }));
    } catch (err) {
      console.error(`Failed to load stock for article ${articleId}`, err);
    }
  },

  replaceStock: async (articleId, entries) => {
    try {
      const rows = await articlesApi.replaceArticleStock(
        articleId,
        entries.map((entry) => ({ item_id: entry.itemId, quantity: entry.quantity, price_gp: entry.priceGp })),
      );
      set((state) => ({ byArticleId: { ...state.byArticleId, [articleId]: rows.map(apiStockItemToEntry) } }));
      return true;
    } catch (err) {
      console.error(`Failed to save stock for article ${articleId}`, err);
      return false;
    }
  },
}));

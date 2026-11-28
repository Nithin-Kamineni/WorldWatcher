import { useCallback, useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Divider from '@mui/material/Divider';
import LinearProgress from '@mui/material/LinearProgress';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import CasinoIcon from '@mui/icons-material/Casino';
import StorefrontIcon from '@mui/icons-material/Storefront';
import { QuickRollPreviewDialog } from '../randomTables/QuickRollPreviewDialog';
import { loadGeneratorComponents } from '../randomTables/generatorSlots';
import type { QuickRollSlot } from '../randomTables/quickRoll';
import { buildPlaceArticle, placeSlotLabel } from '../../world/placeArticle';
import { ShopStockRows } from './ShopStockList';
import { SHOP_TIERS, SHOP_TYPES, drawShopStock, itemFitsShop, type DrawnStock, type ShopTier, type ShopType } from './shopStock';
import * as itemsApi from '../../../api/resources/items';
import { useArticleStore } from '../../../store/useArticleStore';
import { useShopStockStore } from '../../../store/useShopStockStore';
import type { Article } from '../../../types/article';
import type { MagicItemRarity } from '../../../types/magicItem';
import { su } from '../../../theme/uiScale';

/** The building-builder slots a shop keeps: who runs it and what it is like inside. */
const SHOP_SLOTS = ['name', 'owner', 'atmosphere', 'notableFeatures', 'secret'];

interface PoolItem {
  id: string;
  name: string;
  rarity: MagicItemRarity;
  itemType: string | null;
}

/** Compendium items by campaign + rarity, kept for the session - a restock or a shop-type
 * switch must not refetch hundreds of rows. */
const poolCache = new Map<string, Promise<PoolItem[]>>();

function loadRarityPool(campaignId: string, rarity: MagicItemRarity): Promise<PoolItem[]> {
  const key = `${campaignId}:${rarity}`;
  let cached = poolCache.get(key);
  if (!cached) {
    cached = (async () => {
      const out: PoolItem[] = [];
      // Paged at the API's 500-row cap; "common" alone is ~900 rows.
      for (let offset = 0; offset < 5000; offset += 500) {
        const page = await itemsApi.listItems({ rarity, campaign_id: campaignId, scope: 'own_or_global', limit: 500, offset });
        out.push(...page.items.map((item) => ({ id: item.id, name: item.name, rarity, itemType: item.item_type })));
        if (out.length >= page.meta.total || page.items.length === 0) break;
      }
      return out;
    })().catch((err) => {
      poolCache.delete(key);
      throw err;
    });
    poolCache.set(key, cached);
  }
  return cached;
}

interface ShopBuilderDialogProps {
  open: boolean;
  worldId: string;
  campaignId: string;
  onClose: () => void;
  onCreated: (article: Article) => void;
}

/** Shop builder: a shop is a Places article (a Building whose type is the shop type) plus a
 * shelf of compendium items stored as references (`article_stock_items`) - the item's text is
 * never copied into the shop. Opens already rolled: name/owner/feel from the building tables,
 * stock drawn from the magic-item compendium by the market tier's rarity weights. */
export function ShopBuilderDialog({ open, worldId, campaignId, onClose, onCreated }: ShopBuilderDialogProps) {
  const addArticleAndWait = useArticleStore((s) => s.addArticleAndWait);
  const replaceStock = useShopStockStore((s) => s.replaceStock);
  const [shopType, setShopType] = useState<ShopType>(SHOP_TYPES[0]);
  const [tier, setTier] = useState<ShopTier>(SHOP_TIERS[1]);
  const [stock, setStock] = useState<Array<DrawnStock<PoolItem>> | null>(null);
  const [stockError, setStockError] = useState(false);
  const [restockKey, setRestockKey] = useState(0);
  const [saveError, setSaveError] = useState(false);
  // Set once the article row exists, so a retry after a failed stock write does not create a
  // second shop.
  const createdArticle = useRef<Article | null>(null);

  useEffect(() => {
    if (open) { setSaveError(false); createdArticle.current = null; setRestockKey((n) => n + 1); }
  }, [open]);

  useEffect(() => {
    if (!open || restockKey === 0) return;
    let active = true;
    setStock(null);
    setStockError(false);
    const rarities = Object.keys(tier.weights) as MagicItemRarity[];
    Promise.all(rarities.map((rarity) => loadRarityPool(campaignId, rarity)))
      .then((lists) => {
        if (!active) return;
        const pools = Object.fromEntries(rarities.map((rarity, i) => [rarity, lists[i].filter((item) => itemFitsShop(item.itemType, shopType))]));
        setStock(drawShopStock(pools, tier));
      })
      .catch(() => { if (active) setStockError(true); });
    return () => { active = false; };
  }, [open, campaignId, shopType, tier, restockKey]);

  const loadSlots = useCallback(async (): Promise<QuickRollSlot[] | null> => {
    const components = await loadGeneratorComponents(['building-builder'], 'Builder', campaignId);
    if (!components) return null;
    return SHOP_SLOTS
      .map((slot) => components.find((component) => component.outputSlot === slot))
      .filter((component): component is NonNullable<typeof component> => !!component)
      .map((component) => ({ key: component.outputSlot, label: placeSlotLabel(component.outputSlot), tableId: component.tableId }));
  }, [campaignId]);

  const save = async (values: Record<string, string>, slots: QuickRollSlot[]) => {
    setSaveError(false);
    const article = createdArticle.current ?? buildPlaceArticle({
      worldId,
      placeType: 'building',
      results: { ...values, buildingType: shopType.label, purpose: `Sells ${tier.label.toLowerCase()}-grade magic items` },
      slotOrder: ['buildingType', ...slots.map((slot) => slot.key), 'purpose'],
      tags: ['shop'],
    });
    const created = !!createdArticle.current || await addArticleAndWait(article);
    if (created) createdArticle.current = article;
    const stored = created && await replaceStock(article.id, (stock ?? []).map((entry) => ({ itemId: entry.item.id, quantity: entry.quantity, priceGp: entry.priceGp })));
    if (!stored) { setSaveError(true); return false; }
    onCreated(article);
  };

  const chipRow = <T extends { id: string; label: string }>(label: string, options: T[], value: T, onPick: (next: T) => void) => (
    <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
      <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 700, width: su(56) }}>{label}</Typography>
      {options.map((option) => (
        <Chip key={option.id} size="small" clickable label={option.label} color={value.id === option.id ? 'primary' : 'default'} variant={value.id === option.id ? 'filled' : 'outlined'} onClick={() => onPick(option)} />
      ))}
    </Stack>
  );

  return (
    <QuickRollPreviewDialog
      open={open}
      onClose={onClose}
      title="Random shop"
      subtitle="Name, keeper and stock are rolled - edit anything, then create."
      icon={<StorefrontIcon />}
      loadKey="shop"
      loadSlots={loadSlots}
      unavailableMessage="The Building Builder tables are not installed. Run the place-builder seed script, then reopen this dialog."
      header={
        <Stack spacing={0.75} sx={{ mb: 1.5 }}>
          {chipRow('Sells', SHOP_TYPES, shopType, setShopType)}
          {chipRow('Market', SHOP_TIERS, tier, setTier)}
        </Stack>
      }
      footer={
        <Box sx={{ mt: 2 }}>
          <Divider sx={{ mb: 1 }} />
          <Stack direction="row" sx={{ alignItems: 'center', mb: 0.5 }}>
            <Typography variant="overline" color="text.secondary" sx={{ flexGrow: 1 }}>
              Stock{stock ? ` · ${stock.length} item${stock.length === 1 ? '' : 's'}` : ''}
            </Typography>
            <Button size="small" startIcon={<CasinoIcon />} disabled={!stock} onClick={() => setRestockKey((n) => n + 1)}>Restock</Button>
          </Stack>
          {stockError && <Typography variant="caption" color="error">Could not load the item compendium.</Typography>}
          {!stock && !stockError && <LinearProgress />}
          {stock && (
            <ShopStockRows
              rows={stock.map((entry) => ({ key: entry.item.id, itemId: entry.item.id, name: entry.item.name, rarity: entry.item.rarity, quantity: entry.quantity, priceGp: entry.priceGp }))}
              onRemove={(key) => setStock((current) => (current ?? []).filter((entry) => entry.item.id !== key))}
            />
          )}
          {stock && stock.length === 0 && (
            <Typography variant="caption" color="text.secondary">The compendium has no {shopType.label.toLowerCase()} items at this market tier.</Typography>
          )}
          {saveError && <Typography variant="caption" color="error" sx={{ display: 'block', mt: 1 }}>The shop could not be saved - check the server and try again.</Typography>}
        </Box>
      }
      saveLabel="Create shop"
      saveIcon={<StorefrontIcon />}
      canSave={(values) => !!values.name?.trim() && !!stock}
      onSave={save}
    />
  );
}

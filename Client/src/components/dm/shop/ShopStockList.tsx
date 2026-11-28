import { useEffect } from 'react';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import Stack from '@mui/material/Stack';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import CloseIcon from '@mui/icons-material/Close';
import { getMagicItemRarityOption, type MagicItemRarity } from '../../../types/magicItem';
import { EMPTY_SHOP_STOCK, useShopStockStore } from '../../../store/useShopStockStore';
import { su } from '../../../theme/uiScale';

export interface ShopStockRow {
  key: string;
  itemId: string;
  name: string;
  rarity: MagicItemRarity;
  quantity: number;
  priceGp: number | null;
}

/** A shop's shelf as compact rows: name, rarity chip, quantity and asking price. Pure display -
 * the builder passes rows it has drawn but not saved yet, `SavedShopStock` passes the stored
 * ones. `onOpenItem` opens the referenced compendium item (Stats sub-window in Play). */
export function ShopStockRows({ rows, onRemove, onOpenItem }: { rows: ShopStockRow[]; onRemove?: (key: string) => void; onOpenItem?: (itemId: string) => void }) {
  if (rows.length === 0) {
    return <Typography variant="caption" color="text.secondary">Nothing on the shelves.</Typography>;
  }
  return (
    <Stack spacing={0.25}>
      {rows.map((row) => {
        const rarity = getMagicItemRarityOption(row.rarity);
        return (
          <Stack key={row.key} direction="row" spacing={0.75} sx={{ alignItems: 'center', minHeight: su(28) }}>
            <Typography
              variant="body2"
              noWrap
              onClick={onOpenItem ? () => onOpenItem(row.itemId) : undefined}
              sx={{ flexGrow: 1, minWidth: 0, cursor: onOpenItem ? 'pointer' : undefined, '&:hover': onOpenItem ? { textDecoration: 'underline' } : undefined }}
            >
              {row.quantity > 1 ? `${row.quantity}× ` : ''}{row.name}
            </Typography>
            <Chip size="small" color={rarity.color} variant="outlined" label={rarity.label} sx={{ height: su(18), fontSize: su(10.5), flexShrink: 0 }} />
            <Typography variant="caption" color="text.secondary" sx={{ width: su(64), textAlign: 'right', flexShrink: 0 }}>
              {row.priceGp != null ? `${row.priceGp.toLocaleString()} gp` : '—'}
            </Typography>
            {onRemove && (
              <Tooltip title="Take off the shelf">
                <IconButton size="small" aria-label={`Remove ${row.name}`} onClick={() => onRemove(row.key)}>
                  <CloseIcon sx={{ fontSize: su(15) }} />
                </IconButton>
              </Tooltip>
            )}
          </Stack>
        );
      })}
    </Stack>
  );
}

/** A saved shop's stock, fetched when it is first shown. */
export function SavedShopStock({ articleId, onOpenItem }: { articleId: string; onOpenItem?: (itemId: string) => void }) {
  const stock = useShopStockStore((s) => s.byArticleId[articleId]);
  const fetchStock = useShopStockStore((s) => s.fetchStock);
  useEffect(() => {
    void fetchStock(articleId);
  }, [articleId, fetchStock]);
  if (!stock) return <LinearProgress />;
  return (
    <Box>
      <Typography variant="overline" color="text.secondary">Stock</Typography>
      <ShopStockRows
        rows={(stock ?? EMPTY_SHOP_STOCK).map((entry) => ({ key: entry.id, itemId: entry.itemId, name: entry.itemName, rarity: entry.itemRarity, quantity: entry.quantity, priceGp: entry.priceGp }))}
        onOpenItem={onOpenItem}
      />
    </Box>
  );
}

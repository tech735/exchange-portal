import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Boxes } from 'lucide-react';
import { useProducts } from '@/hooks/useProducts';
import { useStockReminders } from '@/hooks/useStock';
import { buildStockRows } from '@/lib/stock';

/** Dashboard reminder for admins: variants that need restocking and reminders due today. */
export function StockAlert() {
  const { data: products = [] } = useProducts();
  const { data: rem } = useStockReminders();
  const { restock, due } = useMemo(() => {
    const rows = buildStockRows(products, rem?.reminders ?? []);
    return { restock: rows.filter((r) => r.needsRestock).length, due: rows.filter((r) => r.due).length };
  }, [products, rem]);
  if (!restock && !due) return null;
  return (
    <Link to="/stock" className="flex items-center gap-3 rounded-xl border border-destructive/25 bg-destructive/[0.06] px-4 py-3 transition-colors duration-150 hover:bg-destructive/10">
      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-destructive/10 text-destructive"><Boxes className="size-4" /></span>
      <p className="min-w-0 flex-1 text-sm">
        <span className="font-semibold text-destructive">{restock} variant{restock === 1 ? '' : 's'} need restocking</span>
        {due > 0 && <span className="text-muted-foreground"> · {due} reminder{due === 1 ? '' : 's'} due</span>}
      </p>
      <span className="hidden items-center gap-1 text-sm font-medium text-primary sm:inline-flex">Open stock <ArrowRight className="size-4" /></span>
    </Link>
  );
}

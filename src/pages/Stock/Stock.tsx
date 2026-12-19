import { useEffect, useMemo, useState } from 'react';
import { format, formatDistanceToNowStrict, parseISO } from 'date-fns';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowRightLeft, ArrowUp, BellRing, CheckCircle2, ChevronRight, Download, Eye, EyeOff, Info, PackageSearch, RefreshCw, Store } from 'lucide-react';
import Layout from '@/components/Layout';
import { PageHeader, ViewTabs, SearchField, ToneBadge, EmptyState, KpiCard, RowSkeleton } from '@/components/app';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useProducts } from '@/hooks/useProducts';
import { useLocationStock, useMarkForRestock, useMarkRestocked, useStockReminders } from '@/hooks/useStock';
import { DEFAULT_SETTINGS, useAppSettings, useSaveSetting } from '@/hooks/useAppData';
import { useToast } from '@/hooks/use-toast';
import { shopifyService, type LocationStock, type ShopifyLocation } from '@/services/shopify';
import { buildStockRows, groupStockRows, storeLayout, LOW_STOCK_LIMIT, type StockRow, type StoreLayout } from '@/lib/stock';
import type { StockLocationSettings } from '@/types/database';
import { cn } from '@/lib/utils';
import { exportOutOfStockToExcel } from '@/utils/exportUtils';

// transfer/reorder/everywhere need every store's stock; restock is the fallback without it.
type Tab = 'transfer' | 'reorder' | 'everywhere' | 'restock' | 'due' | 'all';
/** Articles rendered at a time. */
const PAGE = 60;

function StateBadge({ row }: { row: StockRow }) {
  if (row.state === 'out') return <ToneBadge tone="danger">Out of stock</ToneBadge>;
  if (row.state === 'low') return <ToneBadge tone="danger">Low stock</ToneBadge>;
  if (row.state === 'marked') return <ToneBadge tone="danger">Marked for restock</ToneBadge>;
  return <ToneBadge tone="success">In stock</ToneBadge>;
}

function ReminderInfo({ row }: { row: StockRow }) {
  const r = row.reminder;
  if (!r) return null;
  return (
    <div className="mt-1 min-w-0 text-xs text-muted-foreground">
      <p className="flex items-center gap-1.5">
        <BellRing className={cn('size-3.5 shrink-0', row.due ? 'text-destructive' : 'text-faint')} />
        {r.remind_on ? <span className={cn(row.due && 'font-medium text-destructive')}>{row.due ? 'Due ' : ''}{format(parseISO(r.remind_on), 'd MMM')}</span> : <span>Marked</span>}
        {r.created_by_name && <span className="truncate">· {r.created_by_name}</span>}
      </p>
      {r.note && <p className="mt-0.5 line-clamp-2 whitespace-pre-line">{r.note}</p>}
    </div>
  );
}

/** Where to restock from, plus every other store's stock (nearest first). */
function PlanCell({ row }: { row: StockRow }) {
  return (
    <div className="min-w-0 space-y-1">
      {row.plan === 'transfer' && row.source && (
        <p className="flex items-center gap-1.5 text-sm font-medium text-success">
          <ArrowRightLeft className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate">Get from {row.source.name}</span>
          <span className="tabular">· {row.source.stock}</span>
        </p>
      )}
      {row.plan === 'reorder' && <p className="text-sm font-medium text-warning">Not in other stores · reorder from vendor</p>}
      {row.plan === 'everywhere' && <p className="text-sm font-medium text-destructive">Out of stock in every store</p>}
      {row.stores.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {row.stores.map((s) => (
            <span key={s.id} title={s.name}
              className={cn('inline-flex max-w-[160px] items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px]',
                row.source?.id === s.id ? 'bg-success/10 text-success ring-1 ring-success/30' : s.stock > 0 ? 'bg-muted text-foreground' : 'bg-muted/50 text-faint')}>
              <span className="truncate">{s.name}</span>
              <span className="font-semibold tabular">{s.stock}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function MarkDialog({ row, onOpenChange }: { row: StockRow | null; onOpenChange: (o: boolean) => void }) {
  const mark = useMarkForRestock();
  const { toast } = useToast();
  const [note, setNote] = useState('');
  const [remindOn, setRemindOn] = useState('');
  useEffect(() => {
    if (row) {
      setNote(row.reminder?.note ?? (row.plan === 'transfer' && row.source ? `Transfer from ${row.source.name}` : ''));
      setRemindOn(row.reminder?.remind_on ?? '');
    }
  }, [row]);
  const save = async () => {
    if (!row) return;
    try {
      await mark.mutateAsync({ id: row.reminder?.id, variant_sku: row.sku, product_name: row.productName, variant: row.variant, note, remind_on: remindOn || null });
      toast({ title: row.reminder ? 'Reminder updated' : 'Marked for restock' });
      onOpenChange(false);
    } catch (e) { toast({ title: 'Couldn’t save', description: (e as Error).message, variant: 'destructive' }); }
  };
  return (
    <Dialog open={!!row} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{row?.reminder ? 'Edit restock reminder' : 'Mark for restock'}</DialogTitle>
          <DialogDescription>{row?.productName}{row?.variant ? ` · ${row.variant}` : ''} · {row?.stock ?? 0} left</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="space-y-1.5"><Label htmlFor="s-note">Note <span className="font-normal text-muted-foreground">(optional)</span></Label><Textarea id="s-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Order 200 from vendor" /></div>
          <div className="space-y-1.5"><Label htmlFor="s-date">Remind me on <span className="font-normal text-muted-foreground">(optional)</span></Label><Input id="s-date" type="date" value={remindOn} onChange={(e) => setRemindOn(e.target.value)} className="w-[180px]" /></div>
        </div>
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={save} disabled={mark.isPending}>{mark.isPending ? 'Saving…' : 'Save'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Home store, and the order to restock from (nearest first), saved for everyone. */
function StoresDialog({ open, onOpenChange, data, layout, settings }: {
  open: boolean; onOpenChange: (o: boolean) => void; data: LocationStock; layout: StoreLayout; settings: StockLocationSettings;
}) {
  const save = useSaveSetting();
  const { toast } = useToast();
  const [home, setHome] = useState('');
  const [order, setOrder] = useState<ShopifyLocation[]>([]);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!open) return;
    setHome(layout.home?.id ?? '');
    setOrder(layout.allOthers);
    setHidden(new Set(settings.hidden));
  }, [open, layout, settings]);
  const pickHome = (id: string) => {
    setHome(id);
    // The old home joins the list (at the top); the new home leaves it.
    const old = data.locations.find((l) => l.id === home);
    setOrder((o) => [...(old ? [old] : []), ...o.filter((l) => l.id !== id && l.id !== old?.id)]);
  };
  const move = (i: number, d: -1 | 1) => setOrder((o) => { const n = [...o]; [n[i], n[i + d]] = [n[i + d], n[i]]; return n; });
  const submit = async () => {
    try {
      await save.mutateAsync({ key: 'stock_locations', value: { home_id: home || null, order: order.map((l) => l.id), hidden: [...hidden].filter((id) => id !== home) } });
      toast({ title: 'Stores saved' });
      onOpenChange(false);
    } catch (e) { toast({ title: 'Couldn’t save', description: (e as Error).message, variant: 'destructive' }); }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Stores</DialogTitle>
          <DialogDescription>Red marks use the home store’s stock. Suggestions pick the first store in the list that has stock, so keep the nearest at the top.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>Home store</Label>
            <Select value={home} onValueChange={pickHome}>
              <SelectTrigger><SelectValue placeholder="Pick the home store" /></SelectTrigger>
              <SelectContent>{data.locations.map((l) => <SelectItem key={l.id} value={l.id}>{l.name}{l.city ? ` · ${l.city}` : ''}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>Restock from, nearest first</Label>
            <ol className="divide-y divide-border rounded-lg border border-border">
              {order.map((l, i) => {
                const off = hidden.has(l.id);
                return (
                  <li key={l.id} className={cn('flex items-center gap-2 px-3 py-2', off && 'opacity-50')}>
                    <span className="w-5 text-xs text-faint tabular">{i + 1}</span>
                    <span className="min-w-0 flex-1 truncate text-sm">{l.name}{l.city ? <span className="text-muted-foreground"> · {l.city}</span> : null}</span>
                    <Button size="icon-sm" variant="ghost" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp /></Button>
                    <Button size="icon-sm" variant="ghost" aria-label="Move down" disabled={i === order.length - 1} onClick={() => move(i, 1)}><ArrowDown /></Button>
                    <Button size="icon-sm" variant="ghost" aria-label={off ? 'Show this store' : 'Hide this store'}
                      onClick={() => setHidden((h) => { const n = new Set(h); if (n.has(l.id)) n.delete(l.id); else n.add(l.id); return n; })}>
                      {off ? <EyeOff /> : <Eye />}
                    </Button>
                  </li>
                );
              })}
            </ol>
            <p className="text-xs text-muted-foreground">Hidden stores aren’t suggested or shown, but still count for “out of stock everywhere”.</p>
          </div>
        </div>
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={submit} disabled={!home || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function Stock() {
  const { data: products = [], isLoading, isError } = useProducts();
  const { data: rem, isLoading: remLoading } = useStockReminders();
  const { data: loc, isLoading: locLoading } = useLocationStock();
  const { data: appSettings } = useAppSettings();
  const restocked = useMarkRestocked();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [tab, setTab] = useState<Tab>('transfer');
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [marking, setMarking] = useState<StockRow | null>(null);
  const [storesOpen, setStoresOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const ready = rem?.ready ?? true;

  const settings = appSettings?.stock_locations ?? DEFAULT_SETTINGS.stock_locations;
  const layout = useMemo(() => storeLayout(loc?.data ?? null, settings), [loc, settings]);
  const live = loc?.data && layout.home ? { data: loc.data, layout } : null;
  const rows = useMemo(() => buildStockRows(products, rem?.reminders ?? [], live), [products, rem, live?.data, layout]); // eslint-disable-line react-hooks/exhaustive-deps

  // Without every store's stock the transfer/reorder/everywhere tabs can't be worked out.
  const view: Tab = live
    ? (tab === 'restock' ? 'transfer' : tab)
    : (tab === 'transfer' || tab === 'reorder' || tab === 'everywhere' ? 'restock' : tab);
  const inView = (r: StockRow, v: Tab) =>
    v === 'transfer' ? r.plan === 'transfer'
      : v === 'reorder' ? r.plan === 'reorder'
        : v === 'everywhere' ? r.plan === 'everywhere'
          : v === 'restock' ? r.needsRestock
            : v === 'due' ? r.due : true;
  const count = (v: Tab) => rows.filter((r) => inView(r, v)).length;
  const counts = useMemo(() => ({
    transfer: count('transfer'), reorder: count('reorder'), everywhere: count('everywhere'),
    restock: count('restock'), due: count('due'), out: rows.filter((r) => r.state === 'out').length, low: rows.filter((r) => r.state === 'low').length,
  }), [rows]); // eslint-disable-line react-hooks/exhaustive-deps
  const lastSynced = useMemo(() => products.reduce<string | null>((m, p) => (p.last_synced_at && (!m || p.last_synced_at > m) ? p.last_synced_at : m), null), [products]);
  const stockAsOf = loc?.data?.fetched_at ?? lastSynced;

  // Sizes matching the tab and search; their articles are grouped with all
  // their sizes (so totals are right), and only matching sizes are listed.
  const { groups, visible, articleCount } = useMemo(() => {
    const s = q.trim().toLowerCase();
    const match = rows
      .filter((r) => inView(r, view))
      .filter((r) => !s || [r.category, r.productName, r.variant, r.sku, r.source?.name ?? ''].some((v) => v.toLowerCase().includes(s)));
    const ids = new Set(match.map((r) => r.productId));
    const groups = groupStockRows(rows.filter((r) => ids.has(r.productId)), view !== 'all');
    return { groups, visible: new Set(match.map((r) => r.sku)), articleCount: ids.size };
  }, [rows, view, q]);
  useEffect(() => setLimit(PAGE), [view, q]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [allSizes, setAllSizes] = useState<Set<string>>(new Set());
  const toggle = (set: Set<string>, key: string) => { const n = new Set(set); if (n.has(key)) n.delete(key); else n.add(key); return n; };

  const refresh = async () => {
    setSyncing(true);
    try {
      await shopifyService.syncProducts(true);
      await qc.invalidateQueries({ queryKey: ['products'] });
      try { qc.setQueryData(['location-stock'], { data: await shopifyService.getStockByLocation(true), error: null }); }
      catch (e) { qc.setQueryData(['location-stock'], { data: null, error: (e as Error).message }); }
      toast({ title: 'Stock refreshed from Shopify' });
    } catch (e) { toast({ title: 'Couldn’t refresh stock', description: (e as Error).message, variant: 'destructive' }); }
    finally { setSyncing(false); }
  };
  const [exporting, setExporting] = useState(false);
  // Every size out of stock at the ecom store (ignores the tab and search).
  const exportOut = async () => {
    setExporting(true);
    try {
      await exportOutOfStockToExcel({ rows: rows.filter((r) => r.state === 'out'), stores: layout.others });
      if (!live) toast({ title: 'Exported without other outlets', description: 'Other stores’ stock isn’t available yet, so only the ecom stock is in the file.' });
    } catch (e) { toast({ title: 'Couldn’t export', description: (e as Error).message, variant: 'destructive' }); }
    finally { setExporting(false); }
  };
  const done = async (row: StockRow) => {
    try { await restocked.mutateAsync(row.reminder!.id); toast({ title: `${row.productName}${row.variant ? ` · ${row.variant}` : ''} restocked` }); }
    catch (e) { toast({ title: 'Couldn’t save', description: (e as Error).message, variant: 'destructive' }); }
  };

  const actions = (row: StockRow) => (
    <div className="flex items-center justify-end gap-1.5">
      {ready && (row.reminder
        ? <>
            <Button size="sm" variant="ghost" onClick={() => setMarking(row)}>Edit</Button>
            <Button size="sm" variant="secondary" onClick={() => done(row)} disabled={restocked.isPending}><CheckCircle2 /> Restocked</Button>
          </>
        : <Button size="sm" variant="secondary" onClick={() => setMarking(row)}><BellRing /> Mark for restock</Button>)}
    </div>
  );
  const loading = isLoading || remLoading || locLoading;
  const homeName = layout.home?.name ?? 'In stock';
  // Show the first `limit` articles across categories.
  let budget = limit;
  const shown = groups
    .map((g) => { const articles = g.articles.slice(0, Math.max(budget, 0)); budget -= g.articles.length; return { ...g, articles }; })
    .filter((g) => g.articles.length > 0);

  const views: { id: Tab; label: string; count?: number }[] = live
    ? [
        { id: 'transfer', label: 'Restock from a store', count: counts.transfer },
        { id: 'reorder', label: 'Reorder from vendor', count: counts.reorder },
        { id: 'everywhere', label: 'Out of stock everywhere', count: counts.everywhere },
        { id: 'due', label: 'Reminders due', count: counts.due },
        { id: 'all', label: 'All stock', count: rows.length },
      ]
    : [
        { id: 'restock', label: 'Needs restock', count: counts.restock },
        { id: 'due', label: 'Reminders due', count: counts.due },
        { id: 'all', label: 'All stock', count: rows.length },
      ];
  const emptyTitle = q ? 'Nothing matches your search'
    : { transfer: 'Nothing to move between stores', reorder: 'Nothing to reorder', everywhere: 'Nothing is out of stock everywhere', restock: 'Nothing needs restocking', due: 'No reminders due', all: 'No products yet' }[view];

  return (
    <Layout>
      <div className="space-y-5">
        <PageHeader
          title="Stock"
          description={live
            ? `${homeName} stock by category, article and size. Red means ${LOW_STOCK_LIMIT} or fewer left; suggestions check ${layout.others.length} other store${layout.others.length === 1 ? '' : 's'}, nearest first.`
            : `Shopify Online store stock by category, article and size. Red means ${LOW_STOCK_LIMIT} or fewer left, or marked for restock.`}
          actions={
            <div className="flex flex-col items-start gap-1 sm:items-end">
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" onClick={exportOut} disabled={loading || exporting || counts.out === 0}>
                  <Download /> {exporting ? 'Exporting…' : `Export out of stock${loading ? '' : ` (${counts.out})`}`}
                </Button>
                {loc?.data && <Button variant="secondary" onClick={() => setStoresOpen(true)}><Store /> Stores</Button>}
                <Button variant="secondary" onClick={refresh} disabled={syncing}><RefreshCw className={syncing ? 'animate-spin' : undefined} /> {syncing ? 'Refreshing…' : 'Refresh from Shopify'}</Button>
              </div>
              {stockAsOf && <p className="text-xs text-muted-foreground">Stock as of {formatDistanceToNowStrict(new Date(stockAsOf), { addSuffix: true })}</p>}
            </div>
          }
        />

        {!ready && (
          <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm">
            <Info className="mt-0.5 size-4 shrink-0 text-warning" />
            <p>Stock levels are live, but <span className="font-medium">Mark for restock</span> and reminders need a one-time database update before they work.</p>
          </div>
        )}
        {!locLoading && loc?.error && (
          <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm">
            <Info className="mt-0.5 size-4 shrink-0 text-warning" />
            <p>
              Other stores’ stock isn’t available, so there are no store-to-store suggestions yet.{' '}
              {/invalid action/i.test(loc.error) ? 'The updated Shopify function needs to be deployed to Supabase.' : <span className="text-muted-foreground">({loc.error})</span>}
            </p>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {live ? (
            <>
              <KpiCard label="Restock from a store" value={counts.transfer} tone={counts.transfer ? 'success' : undefined} loading={loading} onClick={() => setTab('transfer')} active={view === 'transfer'} />
              <KpiCard label="Reorder from vendor" value={counts.reorder} tone={counts.reorder ? 'warning' : undefined} loading={loading} onClick={() => setTab('reorder')} active={view === 'reorder'} />
              <KpiCard label="Out of stock everywhere" value={counts.everywhere} tone={counts.everywhere ? 'danger' : undefined} loading={loading} onClick={() => setTab('everywhere')} active={view === 'everywhere'} />
              <KpiCard label="Reminders due" value={counts.due} tone={counts.due ? 'danger' : undefined} loading={loading} onClick={() => setTab('due')} active={view === 'due'} />
            </>
          ) : (
            <>
              <KpiCard label="Out of stock" value={counts.out} tone={counts.out ? 'danger' : undefined} loading={loading} onClick={() => setTab('restock')} />
              <KpiCard label={`Low stock (1–${LOW_STOCK_LIMIT})`} value={counts.low} tone={counts.low ? 'danger' : undefined} loading={loading} onClick={() => setTab('restock')} />
              <KpiCard label="Needs restock" value={counts.restock} loading={loading} onClick={() => setTab('restock')} active={view === 'restock'} />
              <KpiCard label="Reminders due" value={counts.due} tone={counts.due ? 'danger' : undefined} loading={loading} onClick={() => setTab('due')} active={view === 'due'} />
            </>
          )}
        </div>

        <ViewTabs<Tab> views={views} value={view} onChange={setTab} />

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <SearchField value={q} onChange={setQ} placeholder="Search category, article, size, SKU or store…" className="w-full sm:max-w-sm" />
          {groups.length > 1 && (
            <Button variant="ghost" size="sm" className="self-start sm:self-auto"
              onClick={() => setCollapsed(collapsed.size ? new Set() : new Set(groups.map((g) => g.name)))}>
              {collapsed.size ? 'Expand all' : 'Collapse all'}
            </Button>
          )}
        </div>

        {loading ? (
          <div className="overflow-hidden rounded-xl border border-border bg-card"><RowSkeleton /></div>
        ) : isError ? (
          <div className="rounded-xl border border-border bg-card"><EmptyState icon={PackageSearch} title="Couldn’t load stock" description="Try Refresh from Shopify, or reload the page." /></div>
        ) : groups.length === 0 ? (
          <div className="rounded-xl border border-border bg-card">
            <EmptyState icon={PackageSearch} title={emptyTitle}
              description={!q && view === 'all' ? 'Click Refresh from Shopify to load your products.' : undefined} />
          </div>
        ) : (
          <div className="space-y-4">
            {shown.map((g) => {
              const open = !collapsed.has(g.name);
              return (
                <section key={g.name} className="overflow-hidden rounded-xl border border-border bg-card">
                  {/* Category */}
                  <button type="button" onClick={() => setCollapsed(toggle(collapsed, g.name))} aria-expanded={open}
                    className="flex w-full items-center gap-2 bg-muted/50 px-4 py-3 text-left transition-colors duration-150 hover:bg-muted">
                    <ChevronRight className={cn('size-4 shrink-0 text-muted-foreground transition-transform duration-150', open && 'rotate-90')} />
                    <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold">{g.name}</h2>
                    <span className="text-xs text-muted-foreground whitespace-nowrap">{g.articles.length} article{g.articles.length === 1 ? '' : 's'}</span>
                    {g.flagged > 0 && <ToneBadge tone="danger">{g.flagged} to restock</ToneBadge>}
                  </button>

                  {open && (
                    <div className="divide-y divide-border">
                      {g.articles.map((a) => {
                        const all = allSizes.has(a.id);
                        const sizes = all ? a.rows : a.rows.filter((r) => visible.has(r.sku));
                        const hidden = a.rows.length - a.rows.filter((r) => visible.has(r.sku)).length;
                        return (
                          <div key={a.id} className="px-4 py-3">
                            {/* Article */}
                            <div className="flex items-center gap-3">
                              {a.image ? <img src={a.image} alt="" loading="lazy" className="size-10 shrink-0 rounded-md border border-border object-cover" /> : <div className="size-10 shrink-0 rounded-md bg-muted" />}
                              <div className="min-w-0 flex-1">
                                <p className="text-sm font-semibold">{a.name}</p>
                                <p className="text-xs text-muted-foreground">{a.rows.length} size{a.rows.length === 1 ? '' : 's'} · <span className="tabular">{a.total}</span> in {live ? homeName : 'stock'}</p>
                              </div>
                              {a.flagged > 0 && <ToneBadge tone="danger" className="hidden sm:inline-flex">{a.flagged} need restock</ToneBadge>}
                            </div>

                            {/* Sizes: table from md up */}
                            <table className="mt-2 hidden w-full table-fixed text-sm md:table">
                              <colgroup>
                                <col className="w-[34px]" /><col className="w-[12%]" /><col className="hidden xl:table-column w-[13%]" />
                                <col className="w-[96px]" /><col /><col className="w-[170px]" /><col className="w-[220px]" />
                              </colgroup>
                              <thead>
                                <tr className="text-left text-[11px] font-medium uppercase tracking-wider text-faint">
                                  <th /><th className="py-1.5 pr-3">Size</th><th className="hidden xl:table-cell py-1.5 pr-3">SKU</th>
                                  <th className="truncate py-1.5 pr-3 text-right" title={homeName}>{live ? homeName : 'In stock'}</th>
                                  <th className="py-1.5 pr-3">{live ? 'Restock from · other stores' : ''}</th>
                                  <th className="py-1.5 pr-3">Status</th><th><span className="sr-only">Actions</span></th>
                                </tr>
                              </thead>
                              <tbody>
                                {sizes.map((r) => (
                                  <tr key={r.sku} className={cn('border-t border-border/60 align-top', r.needsRestock && 'bg-destructive/[0.04]')}>
                                    <td className="py-2.5 pl-1"><span className={cn('mt-1.5 block size-2 rounded-full', r.needsRestock ? 'bg-destructive' : 'bg-transparent')} aria-hidden /></td>
                                    <td className="py-2 pr-3 font-medium">{r.variant || '—'}</td>
                                    <td className="hidden xl:table-cell truncate py-2 pr-3 font-mono text-xs text-muted-foreground">{r.sku}</td>
                                    <td className={cn('py-2 pr-3 text-right text-base font-semibold tabular', r.stock <= LOW_STOCK_LIMIT && 'text-destructive')}>{r.stock}</td>
                                    <td className="py-2 pr-3"><PlanCell row={r} /></td>
                                    <td className="py-2 pr-3"><StateBadge row={r} /><ReminderInfo row={r} /></td>
                                    <td className="py-2">{actions(r)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>

                            {/* Sizes: list on phones */}
                            <ul className="mt-2 divide-y divide-border/60 rounded-lg border border-border/60 md:hidden">
                              {sizes.map((r) => (
                                <li key={r.sku} className={cn('space-y-2 px-3 py-2.5', r.needsRestock && 'bg-destructive/[0.04]')}>
                                  <div className="flex items-center gap-2">
                                    <span className={cn('size-2 shrink-0 rounded-full', r.needsRestock ? 'bg-destructive' : 'bg-transparent')} aria-hidden />
                                    <p className="min-w-0 flex-1 text-sm font-medium">{r.variant || '—'} <span className="font-mono text-xs font-normal text-muted-foreground">{r.sku}</span></p>
                                    <p className={cn('text-base font-semibold tabular', r.stock <= LOW_STOCK_LIMIT && 'text-destructive')}>{r.stock}</p>
                                  </div>
                                  <PlanCell row={r} />
                                  <div className="flex items-center justify-between gap-2"><StateBadge row={r} />{actions(r)}</div>
                                  <ReminderInfo row={r} />
                                </li>
                              ))}
                            </ul>

                            {hidden > 0 && (
                              <button type="button" onClick={() => setAllSizes(toggle(allSizes, a.id))} className="mt-1.5 text-xs font-medium text-primary hover:underline">
                                {all ? 'Show only the matching sizes' : `Show all ${a.rows.length} sizes (${hidden} more)`}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              );
            })}
            {articleCount > limit && (
              <div className="text-center">
                <Button variant="ghost" size="sm" onClick={() => setLimit((l) => l + PAGE)}>Show more articles ({articleCount - limit} left)</Button>
              </div>
            )}
          </div>
        )}
      </div>
      <MarkDialog row={marking} onOpenChange={(o) => !o && setMarking(null)} />
      {loc?.data && <StoresDialog open={storesOpen} onOpenChange={setStoresOpen} data={loc.data} layout={layout} settings={settings} />}
    </Layout>
  );
}

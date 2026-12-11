import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { shopifyService, type LocationStock } from '@/services/shopify';
import type { StockReminder } from '@/types/database';

/**
 * Live stock at every Shopify location. `available: false` when the updated
 * shopify function isn't deployed yet (or fails), so the page falls back to
 * the synced home-store stock.
 */
export function useLocationStock() {
  return useQuery({
    queryKey: ['location-stock'],
    staleTime: 10 * 60 * 1000,
    retry: false,
    queryFn: async (): Promise<{ data: LocationStock | null; error: string | null }> => {
      try { return { data: await shopifyService.getStockByLocation(), error: null }; }
      catch (e) { return { data: null, error: (e as Error).message }; }
    },
  });
}

// stock_reminders is not in the generated Supabase types yet.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as unknown as { from: (t: string) => any };

/**
 * Open restock marks (admins only, enforced by RLS). `ready` is false until the
 * stock_reminders migration has been applied, so the page can still show stock.
 */
export function useStockReminders(enabled = true) {
  return useQuery({
    queryKey: ['stock-reminders'],
    enabled,
    queryFn: async (): Promise<{ reminders: StockReminder[]; ready: boolean }> => {
      const { data, error } = await db.from('stock_reminders').select('*').is('done_at', null);
      if (error) return { reminders: [], ready: false };
      return { reminders: (data ?? []) as StockReminder[], ready: true };
    },
  });
}

export function useMarkForRestock() {
  const qc = useQueryClient();
  const { user, profile } = useAuth();
  return useMutation({
    mutationFn: async (v: { id?: string; variant_sku: string; product_name: string; variant: string; note: string; remind_on: string | null }) => {
      const values = { note: v.note.trim() || null, remind_on: v.remind_on || null };
      const { error } = v.id
        ? await db.from('stock_reminders').update(values).eq('id', v.id)
        : await db.from('stock_reminders').insert({
            ...values,
            variant_sku: v.variant_sku,
            product_name: v.product_name,
            variant: v.variant || null,
            created_by: user?.id ?? null,
            created_by_name: profile?.full_name ?? profile?.email ?? null,
          });
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['stock-reminders'] }),
  });
}

export function useMarkRestocked() {
  const qc = useQueryClient();
  const { profile } = useAuth();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await db.from('stock_reminders')
        .update({ done_at: new Date().toISOString(), done_by_name: profile?.full_name ?? profile?.email ?? null })
        .eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['stock-reminders'] }),
  });
}

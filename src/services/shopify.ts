import { supabase } from '@/integrations/supabase/client';
import { functionErrorMessage } from '@/lib/utils';

export interface ShopifyOrderLineItem {
    id: number;
    product_id: number;
    variant_id: number;
    title: string;
    quantity: number;
    price: string;
    sku: string;
    variant_title: string;
    name: string;
    fulfillable_quantity: number;
    tax_lines: Array<{
        title: string;
        price: string;
        rate: number;
    }>;
}

export interface ShopifyOrder {
    id: number;
    name: string;
    email: string;
    phone: string | null;
    customer: {
        first_name: string;
        last_name: string;
        email: string;
        phone: string | null;
    };
    shipping_address?: {
        first_name: string;
        last_name: string;
        address1: string;
        address2?: string;
        city: string;
        province: string;
        zip: string;
        country: string;
        phone?: string;
    };
    billing_address?: {
        first_name: string;
        last_name: string;
        address1: string;
        address2?: string;
        city: string;
        province: string;
        zip: string;
        country: string;
        phone?: string;
    };
    line_items: ShopifyOrderLineItem[];
    total_price: string;
    subtotal_price: string;
    total_tax: string;
    currency: string;
    financial_status: string;
    fulfillment_status: string | null;
    created_at: string;
    fulfillments?: Array<{
        tracking_company: string;
        tracking_number: string;
        tracking_url: string;
        status: string;
        location_id: number;
        name?: string;
        created_at?: string;
        line_items?: Array<{
            id: number;
            quantity: number;
        }>;
    }>;
}

export interface ShopifyLocation {
    id: string;
    name: string;
    city: string | null;
}

export interface LocationStock {
    locations: ShopifyLocation[];
    /** The location the product sync reads (name contains "Online store"). */
    default_home_id: string | null;
    /** variant SKU -> location id -> available */
    stock: Record<string, Record<string, number>>;
    fetched_at: string;
}

export interface SyncResult {
    success: boolean;
    synced: number;
    deactivated: number;
    errors: number;
    totalShopifyProducts: number;
}

export interface ShipmentSyncResult {
    success: boolean;
    ordersScanned: number;
    created: number;
    updated: number;
    cancelled: number;
    syncedAt: string;
    returns?: { ordersWithReturns: number; returns: number; created: number; updated: number } | { error: string };
}

export const shopifyService = {
    /**
     * Fetch a Shopify order by its name/ID (e.g., KO-1256)
     */
    async getOrder(orderId: string): Promise<ShopifyOrder> {
        const { data, error } = await supabase.functions.invoke('shopify', {
            body: { action: 'getOrder', orderId },
        });

        if (error) {
            console.error('Error invoking shopify function:', error);
            throw new Error(error.message || 'Failed to fetch order');
        }

        if (data?.error) {
            throw new Error(data.error);
        }

        return data.order as ShopifyOrder;
    },

    /**
     * Fetch a list of the 50 most recent orders
     */
    async getRecentOrders(): Promise<ShopifyOrder[]> {
        const { data, error } = await supabase.functions.invoke('shopify', {
            body: { action: 'getRecentOrders' },
        });

        if (error) {
            console.error('Error invoking shopify function:', error);
            throw new Error(error.message || 'Failed to fetch recent orders');
        }

        if (data?.error) {
            throw new Error(data.error);
        }

        return (data.orders || []) as ShopifyOrder[];
    },

    /**
     * Stock per variant SKU at every active Shopify location (admins only).
     * Throws 'Invalid action' until the updated shopify function is deployed.
     */
    async getStockByLocation(forceRefresh = false): Promise<LocationStock> {
        const { data, error } = await supabase.functions.invoke('shopify', {
            body: { action: 'getStockByLocation', forceRefresh },
        });
        if (error) throw new Error(error.message || 'Failed to load stock by location');
        if (data?.error) throw new Error(data.error);
        return data as LocationStock;
    },

    /**
     * Sync the entire Shopify product catalogue into the product_catalog table.
     * Returns a summary of how many products were synced/deactivated.
     */
    async syncProducts(forceRefresh = false): Promise<SyncResult> {
        const { data, error } = await supabase.functions.invoke('shopify', {
            body: { action: 'syncProducts', forceRefresh },
        });

        if (error) {
            console.error('Error invoking shopify sync:', error);
            throw new Error(error.message || 'Failed to sync products');
        }

        if (data?.error) {
            throw new Error(data.error);
        }

        return data as SyncResult;
    },

    /**
     * Pull orders and fulfillments from the last `lookbackDays` days into the
     * shipments table (the delivery tracker).
     */
    async syncShipments(lookbackDays?: number): Promise<ShipmentSyncResult> {
        const { data, error } = await supabase.functions.invoke('shopify', {
            body: { action: 'syncShipments', lookbackDays },
        });

        if (error) {
            console.error('Error invoking shipment sync:', error);
            throw new Error(await functionErrorMessage(error, 'Failed to sync shipments'));
        }

        if (data?.error) {
            throw new Error(data.error);
        }

        return data as ShipmentSyncResult;
    },
};

/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck
// Staff actions on Razorpay payment links for an exchange.
//
//   { action: 'send-link', ticketId, amount, deliveryCharge? }
//       Creates a payment link and Razorpay sends it to the customer by SMS and
//       email (same as the helpdesk did). Resends the existing link instead when
//       one for the same amount is still open; cancels it when the amount changed.
//   { action: 'check-link', ticketId }
//       Reads the link from Razorpay and settles the exchange if it has been paid
//       (fallback for when the webhook is missed).
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3';
import { requireCaller } from '../_shared/auth.ts';
import { razorpay, toContact, applyLinkState, inr } from '../_shared/razorpay.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const denied = await requireCaller(req, 'staff', corsHeaders);
  if (denied) return denied;

  try {
    const admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SERVICE_ROLE_KEY'))!,
      { auth: { autoRefreshToken: false, persistSession: false } },
    );
    const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const { data: who } = await admin.auth.getUser(token);
    const userId = who?.user?.id ?? null;

    // Collecting payment is a Support step. Mirror the app's rule server-side:
    // ADMIN and SUPPORT may, as may any role granted "Act on any stage"
    // (exchanges.act_any) under Users & roles. Service-role callers have no user.
    if (userId) {
      const { data: profile } = await admin.from('profiles').select('role').eq('id', userId).maybeSingle();
      const role = String(profile?.role || '').toUpperCase();
      let allowed = role === 'ADMIN' || role === 'SUPPORT';
      if (!allowed && role) {
        const { data: setting } = await admin.from('app_settings').select('value').eq('key', 'role_permissions').maybeSingle();
        allowed = Array.isArray(setting?.value?.[role]) && setting.value[role].includes('exchanges.act_any');
      }
      if (!allowed) return json({ error: 'Your role can’t send or check payment links' }, 403);
    }

    const { action, ticketId, amount, deliveryCharge } = await req.json();
    if (!ticketId) return json({ error: 'ticketId is required' }, 400);

    const { data: t, error } = await admin.from('tickets').select('*').eq('id', ticketId).maybeSingle();
    if (error) throw error;
    if (!t) return json({ error: 'Exchange not found' }, 404);

    if (action === 'check-link') {
      if (!t.payment_link_id) return json({ error: 'No payment link has been sent for this exchange' }, 400);
      const link = await razorpay(`/payment_links/${t.payment_link_id}`);
      const { settled } = await applyLinkState(admin, link);
      return json({ status: link.status, settled, paid: link.status === 'paid' || t.is_paid });
    }

    if (action !== 'send-link') return json({ error: `Unknown action ${action}` }, 400);

    if (t.is_paid) return json({ error: 'This exchange is already paid' }, 400);
    const rupees = Math.round(Number(amount) * 100) / 100;
    if (!Number.isFinite(rupees) || rupees < 1) return json({ error: 'Nothing to collect: the amount must be at least ₹1' }, 400);
    const contact = toContact(t.customer_phone);
    const email = (t.customer_email || '').trim() || undefined;
    if (!contact && !email) return json({ error: 'Add the customer’s phone or email first' }, 400);

    const channels = [contact && 'SMS', email && 'email'].filter(Boolean).join(' and ');
    const logEvent = (note: string, fields: string[]) =>
      admin.from('ticket_events').insert({
        ticket_id: t.id,
        event_type: 'UPDATED',
        event_by_user_id: userId,
        event_payload: { note, author: 'Razorpay', updated_fields: fields },
      });

    // Same amount and the link is still open → just send it again.
    if (t.payment_link_id && t.payment_link_status === 'created' && Number(t.payment_link_amount) === rupees) {
      if (contact) await razorpay(`/payment_links/${t.payment_link_id}/notify_by/sms`, { method: 'POST' });
      if (email) await razorpay(`/payment_links/${t.payment_link_id}/notify_by/email`, { method: 'POST' });
      await admin.from('tickets').update({ payment_link_sent_at: new Date().toISOString(), status: 'IN_PROCESS' }).eq('id', t.id);
      await logEvent(`Payment link for ${inr(rupees)} resent to the customer by ${channels}.`, ['payment_link_sent_at']);
      return json({ id: t.payment_link_id, short_url: t.payment_link_url, amount: rupees, resent: true });
    }

    // An older open link for a different amount must not stay payable.
    if (t.payment_link_id && ['created', 'partially_paid'].includes(t.payment_link_status)) {
      await razorpay(`/payment_links/${t.payment_link_id}/cancel`, { method: 'POST' }).catch((e) => console.warn('cancel old link:', e.message));
    }

    const orderNo = String(t.order_id).replace(/^#/, '');
    const link = await razorpay('/payment_links', {
      method: 'POST',
      body: {
        amount: Math.round(rupees * 100),
        currency: 'INR',
        accept_partial: false,
        description: `Exchange for order ${orderNo}`.slice(0, 2048),
        // Must be unique per link; a resend for a new amount gets a new one.
        reference_id: `EX-${orderNo}-${Date.now().toString(36)}`.slice(0, 40),
        customer: { name: t.customer_name || undefined, contact, email },
        notify: { sms: !!contact, email: !!email },
        reminder_enable: true,
        notes: { ticket_id: t.id, order_id: orderNo },
      },
    });

    const now = new Date().toISOString();
    const updates = {
      payment_link_id: link.id,
      payment_link_url: link.short_url,
      payment_link_status: link.status,
      payment_link_amount: rupees,
      payment_link_sent_at: now,
      status: 'IN_PROCESS',
      ...(deliveryCharge !== undefined && deliveryCharge !== null ? { delivery_charge: Number(deliveryCharge) } : {}),
    };
    const { error: upErr } = await admin.from('tickets').update(updates).eq('id', t.id);
    if (upErr) throw upErr;
    await logEvent(`Payment link for ${inr(rupees)} sent to the customer by ${channels}.`, Object.keys(updates));

    return json({ id: link.id, short_url: link.short_url, amount: rupees, resent: false });
  } catch (e) {
    console.error('razorpay function error:', e);
    return json({ error: (e as Error).message || 'Razorpay request failed' }, 500);
  }
});

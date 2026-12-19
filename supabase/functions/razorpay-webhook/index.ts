/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck
// Razorpay webhook → settles the exchange when its payment link is paid.
//
// Deploy WITHOUT JWT verification (Razorpay can't send a Supabase token); every
// request is checked against RAZORPAY_WEBHOOK_SECRET instead:
//   supabase functions deploy razorpay-webhook --no-verify-jwt
//
// Razorpay Dashboard → Account & Settings → Webhooks → Add new webhook
//   URL:    https://exchange.kotu.co.in/api/razorpay-webhook
//           (vercel.json forwards it to https://<project-ref>.supabase.co/functions/v1/razorpay-webhook,
//           which also works directly)
//   Secret: same value as RAZORPAY_WEBHOOK_SECRET
//   Events: payment_link.paid, payment_link.partially_paid, payment_link.cancelled, payment_link.expired
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3';
import { applyLinkState, validWebhookSignature } from '../_shared/razorpay.ts';

serve(async (req: Request) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });

  const raw = await req.text();
  if (!(await validWebhookSignature(raw, req.headers.get('x-razorpay-signature')))) {
    console.warn('razorpay-webhook: bad or missing signature');
    return new Response('Invalid signature', { status: 401 });
  }

  try {
    const evt = JSON.parse(raw);
    const link = evt?.payload?.payment_link?.entity;
    if (!String(evt?.event || '').startsWith('payment_link.') || !link?.id) {
      return new Response(JSON.stringify({ ignored: evt?.event ?? 'unknown' }), { status: 200 });
    }

    const admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SERVICE_ROLE_KEY'))!,
      { auth: { autoRefreshToken: false, persistSession: false } },
    );
    const paymentId = evt?.payload?.payment?.entity?.id ?? null;
    const { ticket, settled } = await applyLinkState(admin, link, paymentId);
    return new Response(JSON.stringify({ ok: true, ticket: ticket?.id ?? null, settled }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  } catch (e) {
    console.error('razorpay-webhook error:', e);
    // 5xx → Razorpay retries, which is what we want for a transient DB error.
    return new Response('Error', { status: 500 });
  }
});

// @ts-nocheck
// Razorpay Payment Links: shared by the `razorpay` (staff) and `razorpay-webhook` functions.
//
// Secrets (supabase secrets set …):
//   RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET   — Razorpay Dashboard → Account & Settings → API Keys
//   RAZORPAY_WEBHOOK_SECRET                — the secret typed when adding the webhook

const API = 'https://api.razorpay.com/v1';

function authHeader(): string {
  const id = Deno.env.get('RAZORPAY_KEY_ID');
  const secret = Deno.env.get('RAZORPAY_KEY_SECRET');
  if (!id || !secret) throw new Error('Razorpay keys are not configured (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET)');
  return 'Basic ' + btoa(`${id}:${secret}`);
}

export async function razorpay(path: string, init: { method?: string; body?: unknown } = {}) {
  const res = await fetch(`${API}${path}`, {
    method: init.method ?? 'GET',
    headers: { Authorization: authHeader(), 'Content-Type': 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.description || data?.error?.reason || `Razorpay error ${res.status}`;
    throw new Error(msg);
  }
  return data;
}

/** "98765 43210", "+91 98765-43210", "919876543210" → "+919876543210". */
export function toContact(phone?: string | null): string | undefined {
  const d = (phone || '').replace(/\D/g, '');
  if (d.length === 10) return `+91${d}`;
  if (d.length === 12 && d.startsWith('91')) return `+${d}`;
  if (d.length === 11 && d.startsWith('0')) return `+91${d.slice(1)}`;
  return d.length >= 10 ? `+${d}` : undefined;
}

const inr = (n: number) => `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/**
 * Bring a ticket in line with the state of its Razorpay payment link. When the
 * link is paid, the exchange is settled exactly as "Record payment" does in the
 * app (stage LODGED, status COMPLETED, is_paid) so it moves to the warehouse.
 * Safe to call repeatedly (webhook retries, "Check payment" button).
 */
export async function applyLinkState(admin, link, paymentId?: string | null) {
  const { data: ticket, error } = await admin
    .from('tickets')
    .select('id, order_id, stage, is_paid, payment_link_id, payment_link_status')
    .eq('payment_link_id', link.id)
    .maybeSingle();
  if (error) throw error;
  if (!ticket) return { ticket: null, settled: false };

  const paid = link.status === 'paid';
  const payId = paymentId || link.payments?.find?.((p) => p.status === 'captured')?.payment_id || link.payments?.[0]?.payment_id || null;

  if (!paid || ticket.is_paid) {
    if (ticket.payment_link_status !== link.status) {
      await admin.from('tickets').update({ payment_link_status: link.status, ...(payId ? { razorpay_payment_id: payId } : {}) }).eq('id', ticket.id);
    }
    return { ticket, settled: false };
  }

  const amount = Number(link.amount_paid ?? link.amount ?? 0) / 100;
  const now = new Date().toISOString();
  const updates = {
    payment_link_status: 'paid',
    razorpay_payment_id: payId,
    is_paid: true,
    amount_collected: amount,
    refund_amount: 0,
    exchange_completed_at: now,
    // Only move an exchange that is still waiting on payment; never pull one back.
    ...(ticket.stage === 'LODGED' ? { stage: 'LODGED', status: 'COMPLETED' } : {}),
  };
  const { error: upErr } = await admin.from('tickets').update(updates).eq('id', ticket.id).eq('is_paid', false);
  if (upErr) throw upErr;

  await admin.from('ticket_events').insert({
    ticket_id: ticket.id,
    event_type: 'UPDATED',
    event_by_user_id: null,
    event_payload: {
      note: `Payment of ${inr(amount)} received via Razorpay${payId ? ` (${payId})` : ''}. Sent to the warehouse.`,
      author: 'Razorpay',
      stage: updates.stage,
      updated_fields: Object.keys(updates),
    },
  });
  return { ticket, settled: true };
}

/** Constant-time compare of Razorpay's X-Razorpay-Signature (hex HMAC-SHA256 of the raw body). */
export async function validWebhookSignature(rawBody: string, signature: string | null): Promise<boolean> {
  const secret = Deno.env.get('RAZORPAY_WEBHOOK_SECRET');
  if (!secret || !signature) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody)));
  const expected = [...mac].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (expected.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}

export { inr };

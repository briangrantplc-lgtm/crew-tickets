// Stripe tells the app when a subscription starts, renews, fails or is cancelled.
// Deploy with JWT verification OFF (Stripe doesn't sign in). Secrets: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET.
// In Stripe > Developers > Webhooks, send these events here:
//   checkout.session.completed, customer.subscription.created, customer.subscription.updated, customer.subscription.deleted
import Stripe from "npm:stripe@17";
import { createClient } from "npm:@supabase/supabase-js@2";

const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY")!, { httpClient: Stripe.createFetchHttpClient() });
const crypto = Stripe.createSubtleCryptoProvider();
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

async function saveSub(sub: Stripe.Subscription) {
  // Newer Stripe API versions keep the period end on the subscription item.
  // deno-lint-ignore no-explicit-any
  const end = (sub as any).current_period_end ?? (sub.items?.data?.[0] as any)?.current_period_end;
  const fields = {
    status: sub.status,
    stripe_subscription_id: sub.id,
    stripe_customer_id: typeof sub.customer === "string" ? sub.customer : sub.customer.id,
    current_period_end: end ? new Date(end * 1000).toISOString() : null,
  };
  const companyId = sub.metadata?.company_id;
  const q = admin.from("companies").update(fields);
  const { error } = companyId ? await q.eq("id", companyId) : await q.eq("stripe_customer_id", fields.stripe_customer_id);
  if (error) throw error;
}

Deno.serve(async (req) => {
  const sig = req.headers.get("Stripe-Signature");
  const body = await req.text();
  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(body, sig!, Deno.env.get("STRIPE_WEBHOOK_SECRET")!, undefined, crypto);
  } catch (e) {
    return new Response("Bad signature: " + (e as Error).message, { status: 400 });
  }
  try {
    if (event.type === "checkout.session.completed") {
      const s = event.data.object as Stripe.Checkout.Session;
      if (s.subscription) await saveSub(await stripe.subscriptions.retrieve(s.subscription as string));
    } else if (event.type.startsWith("customer.subscription.")) {
      await saveSub(event.data.object as Stripe.Subscription);
    }
  } catch (e) {
    return new Response("Error: " + (e as Error).message, { status: 500 });
  }
  return new Response(JSON.stringify({ received: true }), { headers: { "Content-Type": "application/json" } });
});

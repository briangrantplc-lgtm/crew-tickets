// Starts a Stripe Checkout page so the office can subscribe their company.
// Secrets needed (Supabase > Edge Functions > Secrets): STRIPE_SECRET_KEY, STRIPE_PRICE_ID.
import Stripe from "npm:stripe@23";
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY")!, { httpClient: Stripe.createFetchHttpClient() });
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const jwt = (req.headers.get("Authorization") || "").replace("Bearer ", "");
    const { data: { user } } = await admin.auth.getUser(jwt);
    if (!user) return reply({ error: "Sign in first" }, 401);
    const { data: me } = await admin.from("profiles").select("role, approved, company_id").eq("id", user.id).single();
    if (!me || me.role !== "office" || !me.approved) return reply({ error: "Only the office account can manage the subscription" }, 403);
    const { data: co } = await admin.from("companies").select("*").eq("id", me.company_id).single();
    const { returnUrl, sync } = await req.json().catch(() => ({}));

    // sync: ask Stripe for this company's latest subscription and store its status
    // (a backup for when the webhook hasn't arrived).
    if (sync) {
      const rank = (x: Stripe.Subscription) => ["active", "trialing", "past_due"].includes(x.status) ? 1 : 0;
      let subs: Stripe.Subscription[] = [];
      if (co.stripe_customer_id) subs = (await stripe.subscriptions.list({ customer: co.stripe_customer_id, status: "all", limit: 10 })).data;
      if (!subs.length) {
        try { subs = (await stripe.subscriptions.search({ query: `metadata['company_id']:'${co.id}'`, limit: 10 })).data; } catch (_) { /* search not available */ }
      }
      const sub = subs.sort((a, b) => rank(b) - rank(a) || b.created - a.created)[0];
      if (!sub) {
        const sessions = co.stripe_customer_id ? (await stripe.checkout.sessions.list({ customer: co.stripe_customer_id, limit: 5 })).data : [];
        return reply({ status: co.status, note: co.stripe_customer_id
          ? `Stripe has no subscription for this company yet (${sessions.length} checkout page(s) opened, latest ${sessions[0]?.status || "none"} / ${sessions[0]?.payment_status || "-"}).`
          : "This company hasn't opened the Stripe payment page yet." });
      }
      // deno-lint-ignore no-explicit-any
      const end = (sub as any).current_period_end ?? (sub.items?.data?.[0] as any)?.current_period_end;
      const fields = { status: sub.status, stripe_subscription_id: sub.id, stripe_customer_id: typeof sub.customer === "string" ? sub.customer : sub.customer.id, current_period_end: end ? new Date(end * 1000).toISOString() : null };
      const { error } = await admin.from("companies").update(fields).eq("id", co.id);
      if (error) return reply({ error: error.message }, 500);
      return reply(fields);
    }
    const back = typeof returnUrl === "string" && returnUrl.startsWith("https://") ? returnUrl : req.headers.get("origin") || "";

    let customer = co.stripe_customer_id;
    if (!customer) {
      const c = await stripe.customers.create({ email: user.email, name: co.name, metadata: { company_id: co.id } });
      customer = c.id;
      await admin.from("companies").update({ stripe_customer_id: customer }).eq("id", co.id);
    }
    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      customer,
      client_reference_id: co.id,
      line_items: [{ price: Deno.env.get("STRIPE_PRICE_ID")!, quantity: 1 }],
      subscription_data: { metadata: { company_id: co.id } },
      allow_promotion_codes: true,
      success_url: back + "?paid=1#setup",
      cancel_url: back + "#setup",
    });
    return reply({ url: session.url });
  } catch (e) {
    return reply({ error: String((e as Error).message || e) }, 500);
  }
});

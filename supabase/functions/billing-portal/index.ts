// Opens Stripe's billing page (change card, cancel, invoices) for the office.
// Secret needed: STRIPE_SECRET_KEY.
import Stripe from "npm:stripe@17";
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
    const { data: co } = await admin.from("companies").select("stripe_customer_id").eq("id", me.company_id).single();
    if (!co?.stripe_customer_id) return reply({ error: "No subscription yet. Use Subscribe first." }, 400);
    const { returnUrl } = await req.json().catch(() => ({}));
    const back = typeof returnUrl === "string" && returnUrl.startsWith("https://") ? returnUrl : req.headers.get("origin") || "";
    const s = await stripe.billingPortal.sessions.create({ customer: co.stripe_customer_id, return_url: back + "#setup" });
    return reply({ url: s.url });
  } catch (e) {
    return reply({ error: String((e as Error).message || e) }, 500);
  }
});

// Starts a Stripe Checkout page so the office can subscribe their company.
// Secrets needed (Supabase > Edge Functions > Secrets): STRIPE_SECRET_KEY, STRIPE_PRICE_ID.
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
    const { data: co } = await admin.from("companies").select("*").eq("id", me.company_id).single();
    const { returnUrl } = await req.json().catch(() => ({}));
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

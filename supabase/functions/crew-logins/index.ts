// Makes logins and sets passwords for the office (Setup > People with access).
// These need the project's secret key, which Supabase gives this function and which never reaches the app.
// Each request is first checked in the database as the person who sent it (supabase/009_prints.sql).
// Deploy in Supabase: Edge Functions > Deploy a new function > Via editor, named crew-logins. Keep "Verify JWT" on.
import { createClient } from "npm:@supabase/supabase-js@2";

const url = Deno.env.get("SUPABASE_URL")!;
const secretKeys = Deno.env.get("SUPABASE_SECRET_KEYS");
const secret = (secretKeys && JSON.parse(secretKeys).default) || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const auth = { persistSession: false, autoRefreshToken: false };
const admin = createClient(url, secret, { auth });

/** A message to show the office. */
class Refused extends Error {}
const MIN_PASSWORD = 8;

Deno.serve(async (req) => {
  const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  const reply = (body: unknown, status = 200) => Response.json(body, { status, headers });
  try {
    const caller = createClient(url, req.headers.get("apikey") ?? "", { auth, global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
    const b = await req.json();
    const password = String(b.password ?? "");
    if (password.length < MIN_PASSWORD) throw new Refused(`The password needs at least ${MIN_PASSWORD} characters`);

    if (b.action === "set_password") {
      const { data: ok, error } = await caller.rpc("can_set_password", { member: b.member });
      if (error) throw new Refused(error.message);
      if (ok !== true) throw new Refused("You can't set this person's password. They have to change it themselves");
      const res = await admin.auth.admin.updateUserById(String(b.member), { password, email_confirm: true });
      if (res.error) throw new Refused(res.error.message);
      return reply({ ok: true });
    }

    if (b.action === "add_person") {
      const name = String(b.name ?? "").trim(), email = String(b.email ?? "").trim().toLowerCase();
      if (!name || !email) throw new Refused("Enter a name and a login");
      // A one-person invite puts the new login in the caller's company. Only the office can make one.
      const inv = await caller.from("invites").insert({ role: b.role === "office" ? "office" : "crew", max_uses: 1, expires_at: new Date(Date.now() + 60_000).toISOString() }).select("code").single();
      if (inv.error) throw new Refused("Only the office can add people");
      const made = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { name, invite: inv.data.code } });
      if (made.error) {
        await caller.from("invites").update({ revoked: true }).eq("code", inv.data.code);
        throw new Refused(made.error.code === "email_exists" ? "That login is already taken. Pick another one" : made.error.message);
      }
      return reply({ ok: true, id: made.data.user.id });
    }
    return reply({ error: "Unknown request" }, 400);
  } catch (e) {
    if (e instanceof Refused) return reply({ error: e.message }, 400);
    console.error(e);
    return reply({ error: "Something went wrong. Try again" }, 500);
  }
});

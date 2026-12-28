// LineworX: daily tickets for crews, weekly billing and crew pay for the office.
// Plain JavaScript, no build step. Data lives in Supabase (see supabase/schema.sql).
{
const CFG = window.APP_CONFIG || {};
const $ = id => document.getElementById(id);
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const money = n => (n < 0 ? "-" : "") + "$" + Math.abs(n).toLocaleString("en-US", {minimumFractionDigits:2, maximumFractionDigits:2});
const num = n => Number(n).toLocaleString("en-US", {maximumFractionDigits:2});
const r2 = n => Math.round((n + Number.EPSILON) * 100) / 100;
const pad = n => String(n).padStart(2, "0");
const ymd = d => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
const parse = s => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const fmtDay = s => parse(s).toLocaleDateString("en-US", {weekday:"short", month:"short", day:"numeric"});
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }  // false: this device is out of storage
};

// ---------- state ----------
let sb = null, user = null, profile = null, company = null;
let ref = store.get("ct-ref", {settings:null, members:[], prices:[], books:[], projects:[]}); // cached so the form works offline
ref.books ||= []; ref.projects ||= [];
let outbox = store.get("ct-outbox", {});   // tickets saved on this device, not yet sent
let outboxBy = store.get("ct-outbox-by", {}); // which signed-in person saved each waiting ticket
const saveOutbox = () => store.set("ct-outbox", outbox) && store.set("ct-outbox-by", outboxBy);
const mine = id => !outboxBy[id] || !user || outboxBy[id] === user.id;
const waitingCount = () => Object.keys(outbox).filter(mine).length;
let T = null;                               // ticket being edited
let weekStart = null;
let weekTickets = [];
const S = () => ref.settings || {crew_pct:30, retainer_pct:6.5, day_deduct:350, week_start:0, split_mode:"rescale"};
const books = () => ref.books.filter(b => b.active).sort((a, b) => a.sort - b.sort);
const bookOf = id => ref.books.find(b => b.id === id) || books()[0] || {id:null, name:"", form:"underground"};
// Prices for one project type. Before update 2 is run, prices have no type and all apply.
const P = bookId => Object.fromEntries(ref.prices.filter(p => !p.book_id || !bookId || p.book_id === bookId).map(p => [p.code, p]));
const numOr = (v, d) => v === null || v === undefined || v === "" ? d : +v;
// Money rules: a project's own value, else its project type's, else the main setting.
const byNumber = (list, t) => list.find(p => String(p.number).toLowerCase() === String(t.job || "").trim().toLowerCase());
const projOf = t => byNumber(ref.projects, t);
// A finished week is worked out by the rules it had when it ended (database update 10), whatever Setup says today.
let weekRules = null, frozen = null;   // the shown week's own rules; frozen = weekRules only while that week is being drawn
const byRules = fn => (...a) => { frozen = weekRules; try { return fn(...a); } finally { frozen = null; } };
const MS = () => (frozen && frozen.settings) || S();
const payMembers = () => frozen ? ref.members.map(m => ({...m, ...frozen.members.find(x => x.id === m.id)})) : ref.members;
const blankish = v => v === null || v === undefined || v === "";
const rule = (t, k) => { const p = (frozen ? byNumber(frozen.projects, t) : projOf(t)) || {}, b = (frozen && frozen.books.find(x => x.id === t.book_id)) || bookOf(t.book_id); for (const v of [p[k], b[k]]) if (!blankish(v)) return k === "split_mode" || k === "pay_mode" ? v : +v; return MS()[k]; };
const crewPctOf = t => rule(t, "crew_pct");
const retPctOf = t => rule(t, "retainer_pct");
const rulesReady = () => ref.books.length > 0 && "day_deduct" in ref.books[0];
const MODES = [["rescale","By % among who worked"],["even","Evenly per ticket"],["company","By %, extras paid by company"],["fillin","By %, extras fill in for someone out"]];
let projFilter = "";
const activeMembers = () => ref.members.filter(m => m.active).sort((a, b) => a.sort - b.sort);
const isOffice = () => profile && profile.role === "office" && profile.approved;
// Hourly pay: a project (or its type) can pay crews by the hour instead of a % of production.
const hourly = t => rule(t, "pay_mode") === "hourly";
const rateOf = id => +((frozen ? frozen.rates : ref.rates || {})[id]) || 0;
const mhOf = t => (t.detail ? t.detail.mh : t.mh) || {};
const hrsOf = (t, id) => +mhOf(t)[id] || 0;
const CODES = {rem:[["V317","≤900 pair"],["V318",">900 pair"],["V319","Add'l simult."]], pla:[["V301","Open conduit"],["V303","Simultaneous"],["V302","Occupied"],["V304","Pull tape"]]};
const HR = ["V705B","V706B","V701B","V704B","V751","V752"];

// ---------- views ----------
function show(v) {
  document.querySelectorAll(".view").forEach(s => s.classList.toggle("on", s.id === "v-" + v));
  document.querySelectorAll("#nav a").forEach(a => a.classList.toggle("on", a.getAttribute("href") === "#" + v));
}
let recovering = false;  // opened from a "reset your password" email
function route() {
  if (!sb) return show("setupneeded");
  if (!user) return show("login");
  if (recovering) return show("newpass");
  if (!profile || !profile.approved) return show("pending");
  if (needHours()) { show("ticket"); return renderTicket(); }
  let v = (location.hash || "#ticket").slice(1);
  const officeOnly = ["billing", "pay", "setup", "import"];
  if (!["ticket", "mine", ...officeOnly].includes(v) || (officeOnly.includes(v) && !isOffice())) v = "ticket";
  show(v);
  if (v === "ticket") renderTicket();
  if (v === "mine") loadMine();
  if (v === "billing" || v === "pay") loadWeek();
  if (v === "setup") renderSetup();
  if (v === "import") renderImport();
}
addEventListener("hashchange", route);
document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState !== "visible" || !user || !profile?.approved || isOffice() || hoursFor) return;
  await Hours.refresh(sb, user.id);
  if (!hoursFor && Hours.overdue(user.id).length) route();
});
function setNet() { const n = waitingCount(); $("net").textContent = (navigator.onLine ? "Online" : "Offline") + (n ? " · " + n + " waiting to send" : ""); }
addEventListener("online", () => { setNet(); flush(); });
addEventListener("offline", setNet);

function ask(text, yes) {
  return new Promise(res => { $("dlgTxt").textContent = text; $("dlgYes").textContent = yes || "OK"; $("dlg").showModal();
    $("dlgYes").onclick = () => { $("dlg").close(); res(true); }; $("dlgNo").onclick = () => { $("dlg").close(); res(false); }; });
}

// ---------- sign in ----------
// The office can hand out plain usernames. The database only knows emails, so a username is stored with this
// ending, which can never be a real address.
const USERNAME_END = "@crew.invalid";
const loginToEmail = v => { v = String(v).toLowerCase().replace(/\s+/g, ""); return v.includes("@") ? v : v + USERNAME_END; };
const emailToLogin = v => String(v || "").endsWith(USERNAME_END) ? v.slice(0, -USERNAME_END.length) : v || "";
const WORDS = "amber anchor apple arrow badger barrel beacon birch bison bridge brook canyon cedar cider clover cobalt comet copper coral eagle ember falcon fern forest garnet ginger granite harbor hazel hickory ivory jasper juniper lantern laurel lemon maple marble meadow nickel ocean olive orbit otter pebble pepper pine planet prairie quartz raven river rocket saddle silver spruce summit timber tulip velvet walnut willow".split(" ");
const suggestPassword = () => { const [a, b, n] = crypto.getRandomValues(new Uint32Array(3)); return WORDS[a % WORDS.length] + "-" + WORDS[b % WORDS.length] + "-" + (1000 + n % 9000); };
let signup = false;
// An invite link looks like https://…/crew-tickets/?invite=abc123 and joins that company.
const qs = new URLSearchParams(location.search);
if (qs.get("invite")) { sessionStorage.setItem("ct-invite", qs.get("invite")); history.replaceState(null, "", location.pathname + location.hash); }
let invite = sessionStorage.getItem("ct-invite") || "", inviteOk = null;
function authFields() { $("nameWrap").hidden = !signup; $("coWrap").hidden = $("coNote").hidden = !signup || !!invite; }
async function checkInvite() {
  if (!invite || !sb) return;
  const {data, error} = await sb.rpc("invite_info", {invite_code:invite});
  if (error) { inviteOk = null; return; }  // database not updated yet: sign-up works the old way
  const i = data && data[0];
  inviteOk = !!i;
  $("inviteNote").hidden = false;
  if (i) { $("inviteNote").className = "ok"; $("inviteNote").textContent = "You're joining " + i.company + " as " + (i.role === "office" ? "office" : "crew") + ". Create your account below.";
    if (!signup) $("authSwap").click(); }
  else { $("inviteNote").className = "warn"; $("inviteNote").textContent = "That invite link has expired or was turned off. Ask the office for a new one."; invite = ""; sessionStorage.removeItem("ct-invite"); }
  authFields();
}
$("authSwap").onclick = () => { signup = !signup; authFields(); $("authTitle").textContent = signup ? "Create account" : "Sign in";
  $("authBtn").textContent = signup ? "Create account" : "Sign in"; $("authSwap").textContent = signup ? "Have an account? Sign in" : "New here? Create an account"; $("authMsg").textContent = ""; };
$("authForm").onsubmit = async e => {
  e.preventDefault(); $("authMsg").textContent = "Working…";
  const typed = $("aEmail").value.trim(), password = $("aPass").value, email = loginToEmail(typed);
  if (signup && !typed.includes("@")) { $("authMsg").textContent = "Use your email address to create an account."; return; }
  const meta = {name:$("aName").value.trim()};
  if (invite) meta.invite = invite; else if ($("aCo").value.trim()) meta.company_name = $("aCo").value.trim();
  const r = signup ? await sb.auth.signUp({email, password, options:{data:meta}})
                   : await sb.auth.signInWithPassword({email, password});
  if (r.error) { $("authMsg").textContent = /database error/i.test(r.error.message) && invite ? "That invite link is no longer valid. Ask the office for a new one." : r.error.message; return; }
  if (signup && invite) { invite = ""; sessionStorage.removeItem("ct-invite"); }
  if (signup && !r.data.session) { $("authMsg").textContent = "Check your email to confirm your account, then sign in."; return; }
  $("authMsg").textContent = "";
};
$("menuBtn").onclick = async () => { const printWork = Object.keys(localStorage).some(k => k.startsWith("sync-queue:") && localStorage.getItem(k) !== "[]");
  if ((waitingCount() || printWork) && !(await ask((printWork ? "Some work on prints" : "Some tickets") + " hasn't been sent yet. It stays on this device. Sign out anyway?", "Sign out"))) return; await sb.auth.signOut();
  // Don't leave one company's crew list and prices on a shared tablet.
  for (const k of ["ct-ref", "ct-profile", "ct-draft", "ct-draft-held", "ct-company"]) localStorage.removeItem(k);
  try { indexedDB.deleteDatabase("lineworx-prints"); caches.delete("prints"); } catch (e) {}
  ref = {settings:null, members:[], prices:[], books:[], projects:[]}; T = null; company = null; hoursFor = null; };
$("recheck").onclick = () => loadProfile();
$("forgotBtn").onclick = async () => {
  const email = $("aEmail").value.trim();
  if (email && !email.includes("@")) { $("authMsg").textContent = "Usernames have no email to send a link to. Ask your office for a new password."; return; }
  if (!email) { $("authMsg").textContent = "Type your email address above first, then tap Forgot password again."; $("aEmail").focus(); return; }
  $("authMsg").textContent = "Sending…";
  const {error} = await sb.auth.resetPasswordForEmail(email, {redirectTo:location.origin + location.pathname});
  $("authMsg").textContent = error ? "Couldn't send the email: " + error.message : "If that email has an account, a reset link is on its way. Open it on this device. Check your junk folder too.";
};
$("npForm").onsubmit = async e => {
  e.preventDefault();
  const a = $("npPass").value, b = $("npPass2").value;
  if (a !== b) { $("npMsg").textContent = "The two passwords don't match."; return; }
  $("npMsg").textContent = "Saving…";
  const {error} = await sb.auth.updateUser({password:a});
  if (error) { $("npMsg").textContent = error.message; return; }
  recovering = false; $("npMsg").textContent = ""; $("npForm").reset(); history.replaceState(null, "", location.pathname + "#ticket"); route();
};
$("npCancel").onclick = () => { recovering = false; $("npForm").reset(); $("npMsg").textContent = ""; route(); };

async function loadProfile() {
  const {data, error} = await sb.from("profiles").select("*").eq("id", user.id).maybeSingle();
  if (!error) { profile = data; store.set("ct-profile", data); } else profile = store.get("ct-profile", null);
  if (profile && profile.id !== user.id) profile = null;
  if (profile && profile.company_id) {
    if (ref.company_id && ref.company_id !== profile.company_id) { ref = {settings:null, members:[], prices:[], books:[], projects:[]}; T = null; localStorage.removeItem("ct-draft"); }
    const c = await sb.from("companies").select("*").eq("id", profile.company_id).maybeSingle();
    company = c.error ? store.get("ct-company", null) : c.data; if (!c.error) store.set("ct-company", company);
  } else company = null;
  companyBanner();
  document.body.classList.toggle("is-office", isOffice());
  $("nav").hidden = !(profile && profile.approved); 
  $("mineTitle").textContent = isOffice() ? "All tickets" : "My tickets";
  if (profile && profile.approved) { await loadRef(); if (!isOffice()) await Hours.refresh(sb, user.id); flush(); }
  route();
}
async function loadRef() {
  // Crews get their lists from the database without the money in them (update 8). Before that update, everyone reads the tables.
  if (!isOffice()) {
    const {data, error} = await sb.rpc("crew_ref");
    if (!error && data) {
      const u = await sb.from("week_unlocks").select("week,closes_at");
      ref = {...data, typesReady:true, company_id:profile?.company_id || null, merged:!u.error, unlocks:u.data || []};
      store.set("ct-ref", ref); $("printsLink").hidden = !ref.merged; return;
    }
    if (error && !/crew_ref/.test(error.message)) return;  // no signal: keep what this device has
  }
  const [s, m, p, b, j, rt, mo, u] = await Promise.all([
    sb.from("settings").select("*").limit(1).maybeSingle(),
    sb.from("members").select("*").order("sort"),
    sb.from("prices").select("*").order("sort"),
    sb.from("price_books").select("*").order("sort"),
    sb.from("projects").select("*").order("number"),
    isOffice() ? sb.from("member_rates").select("*") : Promise.resolve({error:true}),
    isOffice() ? sb.from("ticket_money").select("ticket_id").limit(1) : Promise.resolve({error:true}),
    sb.from("week_unlocks").select("week,closes_at")
  ]);
  ref.typesReady = !b.error;
  if (!s.error && !m.error && !p.error) { ref = {settings:s.data, members:m.data, prices:p.data, books:b.error ? [] : b.data, projects:j.error ? [] : j.data, typesReady:!b.error, company_id:profile?.company_id || null,
    ratesReady:!rt.error, rates:rt.error ? {} : Object.fromEntries(rt.data.map(x => [x.member_id, +x.hourly_rate])), moneyReady:!mo.error, merged:!u.error, unlocks:u.data || []}; if (rt.error) delete ref.rates; store.set("ct-ref", ref); }
  $("printsLink").hidden = !ref.merged;
}

// ---------- week lock ----------
const eastern = new Intl.DateTimeFormat("en-CA", {timeZone:"America/New_York", year:"numeric", month:"2-digit", day:"2-digit"});
const weekOf = d => ymd(startOfWeek(parse(d)));
const weekOver = d => ymd(addDays(startOfWeek(parse(d)), 7)) <= eastern.format(new Date());
const unlockOf = d => (ref.unlocks || []).find(u => u.week === weekOf(d) && new Date(u.closes_at) > new Date());
const weekLocked = d => !!(ref.merged && d && weekOver(d) && !unlockOf(d));

// ---------- tickets with their money (office) ----------
// Prices sit in their own table that crews can't read. Work from the prints is added to the ticket's own lines.
const TCOLS = () => ref.moneyReady ? "*, ticket_money(prices,total)" : "*";
function withMoney(r) {
  if (!ref.moneyReady) return {...r, own:r.lines || [], print_lines:r.print_lines || []};
  const m = r.ticket_money || {prices:{}, total:0}, pr = P(r.book_id), price = l => +m.prices[l.code] || 0;
  const own = (r.lines || []).map(l => ({...l, price:price(l)}));
  const print = (r.print_lines || []).map(l => ({...l, price:price(l), description:pr[l.code]?.description || "", unit:pr[l.code]?.unit || "", print:true}));
  return {...r, total:m.total, own, lines:[...own, ...print]};
}
// Work entered on prints goes onto tickets here, before the office looks at them (see prints-src/src/office.ts).
let printNotes = [], officeKit = null;
async function officePart() { officeKit ||= await import(new URL("prints/office.js", document.baseURI).href); officeKit.connect(sb, S().week_start); return officeKit; }
async function syncPrints() {
  if (!ref.merged || !isOffice()) return;
  try {
    const kit = await officePart();
    const {data:people} = await sb.from("profiles").select("id,name");
    printNotes = await kit.syncPrintWork(ref.projects, new Map((people || []).map(x => [x.id, x.name])));
  } catch (e) { console.error(e); printNotes = ["Work from the prints couldn't be added just now, so these numbers may be missing some of it: " + e.message]; }
}

// ---------- hours for hourly projects ----------
// Footage on a print of an hourly project needs that day's hours too. Once the day is over, or when the crew says on
// the print that they are done, the hours are all this screen offers until they are saved (see hours.js).
let hoursFor = null;  // {project_id, number, date, crew, must}: the day being asked for. must = the day is over
function needHours() {
  if (!user || isOffice() || !canSave()) { hoursFor = null; document.body.classList.remove("hours", "hours-only"); return false; }
  const over = Hours.overdue(user.id)[0], [, project, date] = location.hash.match(/^#hours=([^:]+):(.+)$/) || [];
  const day = over || Hours.owed(user.id).find(d => d.project_id === project && d.date === date);
  const same = day && hoursFor && day.project_id === hoursFor.project_id && day.date === hoursFor.date;
  hoursFor = day ? {...day, must:!!over} : null;
  document.body.classList.toggle("hours", !!day);
  if (!same) startHours();
  document.body.classList.toggle("hours-only", !!(day && T.forHours));
  return !!day;
}
// Opens the ticket for the day in hoursFor, or goes back to the ticket that was being filled in before.
function startHours() {
  T ||= store.get("ct-draft", null);
  const isFor = (t, d) => t && t.date === d.date && t.job.trim().toLowerCase() === d.number.toLowerCase();
  if (T?.forHours && !(hoursFor && isFor(T, hoursFor))) { T = store.get("ct-draft-held", null); localStorage.removeItem("ct-draft-held"); if (T) saveDraft(); else localStorage.removeItem("ct-draft"); }
  if (!hoursFor || isFor(T, hoursFor)) return;  // a ticket already started for that day is the one to finish
  if (T) store.set("ct-draft-held", T);
  const p = ref.projects.find(x => x.id === hoursFor.project_id), last = store.get("ct-lastroster", []);
  const fresh = T = {...blank(), date:hoursFor.date, job:p.number, city:p.city || "", book_id:p.book_id, crew:hoursFor.crew || profile.name || "", rem:[], roster:activeMembers().filter(m => last.includes(m.id)).map(m => m.id), forHours:true};
  saveDraft();
  // A ticket already sent for that day without hours gets them, rather than a second ticket.
  const before = JSON.stringify(fresh);
  sb.from("tickets").select("*").eq("created_by", user.id).eq("date", fresh.date).then(({data}) => {
    const r = (data || []).find(x => isFor(x, {date:fresh.date, number:fresh.job}));
    if (r && T === fresh && JSON.stringify(T) === before) { T = {...fromRow(r), forHours:true}; renderTicket(); }
  });
}
function hoursNote() {
  $("hoursCard").hidden = !hoursFor; $("t-save").textContent = hoursFor ? "Save hours" : "Save ticket";
  for (const k of ["date", "job"]) $("t-" + k).disabled ||= !!hoursFor;
  if (!hoursFor) return;
  $("h-title").textContent = "Enter hours for " + fmtDay(hoursFor.date) + ", project " + hoursFor.number;
  $("h-text").textContent = "This project is paid by the hour, and footage was entered that day. Check everyone who worked and put in their hours." + (hoursFor.must ? " You can go on once they're saved." : "");
  $("h-later").hidden = hoursFor.must;
}
$("h-later").onclick = () => { history.replaceState(null, "", "#ticket"); needHours(); location.href = "prints/"; };

// ---------- ticket form ----------
const run = () => ({street:"", print:"", smh:"", emh:"", c:{}, ft:""});
const today = () => ymd(new Date());
function blank() { const b = books()[0]; return {id:uid(), date:today(), job:"", city:"", crew:store.get("ct-lastcrew", ""), book_id:b ? b.id : null, roster:activeMembers().filter(m => !m.extra).map(m => m.id), rem:[run()], pla:[], reels:[""], v330:"", v399:"", hrs:[], work:[], notes:"", mh:{}, prices:{}, print:[]}; }
const cab = r => Object.values(r.c).reduce((s, v) => s + (+v || 0), 0);
function lines(t) {
  const q = {}; const add = (c, n) => { if (n > 0) q[c] = (q[c] || 0) + n; };
  for (const r of [...t.rem, ...t.pla]) for (const [c, v] of Object.entries(r.c)) add(c, (+v || 0) * (+r.ft || 0));
  add("V330", +t.v330 || 0); add("V399", +t.v399 || 0);
  for (const h of t.hrs) add(h.code, +h.hrs || 0);
  for (const w of t.work || []) add(w.code, +w.qty || 0);
  const pr = P(t.book_id);
  return Object.entries(q).map(([code, qty]) => { const p = pr[code] || {}; const keep = t.prices && t.prices[code];
    const price = keep ? keep.price : +p.price || 0;
    return {code, qty, price, description: keep ? keep.description : p.description || "", unit: keep ? keep.unit : p.unit || ""}; });
}
function fromRow(r) {
  const d = r.detail || {};
  return {id:r.id, date:r.date, job:r.job, city:r.city || "", crew:r.crew || "", roster:r.roster || [], rem:d.rem || [], pla:d.pla || [], reels:d.reels?.length ? d.reels : [""],
    v330:d.v330 || "", v399:d.v399 || "", hrs:d.hrs || [], work:d.work || [], notes:d.notes || "", mh:d.mh || {}, book_id:r.book_id || null, prices:Object.fromEntries((r.lines || []).map(l => [l.code, l])),
    print:r.print_lines || [], source:r.source || "ticket", date0:r.date, noRoster:!(r.roster || []).length, existing:true};
}
// The ticket's own lines plus what the crew entered on the prints.
function allLines(t) {
  const L = lines(t), pr = P(t.book_id);
  for (const x of t.print || []) { const have = L.find(l => l.code === x.code); if (have) { have.qty = r2(have.qty + +x.qty); continue; }
    const p = (t.prices || {})[x.code] || pr[x.code] || {}; L.push({code:x.code, qty:+x.qty, price:+p.price || 0, description:p.description || "", unit:p.unit || ""}); }
  return L;
}
function toRow(t) {
  const L = lines(t);
  const row = {id:t.id, date:t.date, job:t.job.trim(), city:t.city.trim(), crew:t.crew.trim(), roster:t.roster,
    detail:{rem:t.rem, pla:t.pla, reels:t.reels.filter(Boolean), v330:t.v330, v399:t.v399, hrs:t.hrs, work:(t.work || []).filter(w => w.code && +w.qty), notes:(t.notes || "").trim(), mh:Object.fromEntries(Object.entries(t.mh || {}).filter(([id, h]) => t.roster.includes(id) && +h > 0).map(([id, h]) => [id, +h]))},
    lines:L, total:r2(L.reduce((s, l) => s + l.qty * l.price, 0)), updated_at:new Date().toISOString()};
  if (ref.typesReady && t.book_id) row.book_id = t.book_id;
  return row;
}
// Codes this ticket's project type has, for the run boxes and hour lines.
const runCodes = (t, k) => { const pr = P(t.book_id); return CODES[k].filter(([c]) => pr[c]); };
const hrCodes = t => { const pr = P(t.book_id); const h = Object.values(pr).filter(p => String(p.unit).toUpperCase() === "HR").map(p => p.code); return h.length ? h : HR; };
const saveDraft = () => store.set("ct-draft", T);

function runHTML(k, r, i) {
  return `<div class="run" data-k="${k}" data-i="${i}"><div class="runhd">Run ${i + 1}<button type="button" class="x" data-del="${k}" data-i="${i}">Remove</button></div>
  <div class="g2"><label>Street<input data-f="street" value="${esc(r.street)}"></label><label>Print #<input data-f="print" value="${esc(r.print)}"></label>
  <label>Start MH<input data-f="smh" value="${esc(r.smh)}"></label><label>End MH<input data-f="emh" value="${esc(r.emh)}"></label></div>
  <label>Footage (MH to MH)<input data-f="ft" type="number" inputmode="numeric" min="0" value="${esc(r.ft)}"></label>
  <p class="note">Number of cables under each code that applies.</p>
  <div class="g4">${runCodes(T, k).map(([c, l]) => `<label>${c} <small>${l}</small><input data-code="${c}" type="number" inputmode="numeric" min="0" placeholder="0" value="${esc(r.c[c])}"></label>`).join("")}</div>
  <div class="note">Billed footage <b data-tot>${num(cab(r) * (+r.ft || 0))}</b> ft</div></div>`;
}
function renderTicket() {
  if (!T) T = store.get("ct-draft", null) || blank();
  $("tTitle").textContent = T.existing ? "Edit ticket" : "Daily ticket";
  $("t-del").hidden = !T.existing || !isOffice();
  T.notes ??= "";
  for (const k of ["crew", "date", "city", "job", "v330", "v399", "notes"]) $("t-" + k).value = T[k] ?? "";
  const fromPrint = T.source === "print", shut = lockedNow(T);
  for (const k of ["crew", "date", "job", "city"]) $("t-" + k).disabled = fromPrint;
  $("lockNote").hidden = !shut; $("lockNote").textContent = !shut ? "" : isOffice() ? (canFillRoster(T) ? "This week is locked. You can still fill in who worked. To change anything else, unlock the week under Billing." : "This week is locked. To change this ticket, unlock the week under Billing.") : "This week is locked. Ask the office to unlock it if something needs fixing.";
  $("printCard").hidden = !(T.print || []).length;
  $("t-printed").innerHTML = (T.print || []).map(x => `<tr><td><b>${esc(x.code)}</b><br><small>${esc(P(T.book_id)[x.code]?.description || "")}</small></td><td>${esc(x.note)}</td><td class="n">${num(x.qty)} ${esc(P(T.book_id)[x.code]?.unit || "")}</td></tr>`).join("");
  const bk = bookOf(T.book_id), pr = P(T.book_id), ug = bk.form !== "simple";
  $("bookWrap").hidden = books().length < 2;
  $("t-book").innerHTML = books().map(b => `<option value="${esc(b.id)}"${b.id === bk.id ? " selected" : ""}>${esc(b.name)}</option>`).join("");
  $("projList").innerHTML = ref.projects.filter(p => p.active).map(p => `<option value="${esc(p.number)}">${esc([p.name, p.city, bookOf(p.book_id).name].filter(Boolean).join(" · "))}</option>`).join("");
  document.querySelectorAll(".ug").forEach(x => x.hidden = !ug);
  $("remCard").hidden = !ug || !runCodes(T, "rem").length; $("plaCard").hidden = !ug || !runCodes(T, "pla").length;
  $("workTitle").textContent = ug ? "Other work" : "Work done";
  const codeOpts = sel => Object.values(pr).sort((a, b) => a.sort - b.sort).map(p => `<option value="${esc(p.code)}"${p.code === sel ? " selected" : ""}>${esc(p.code)} · ${esc(p.description)}</option>`).join("");
  $("t-work").innerHTML = (T.work || []).map((w, i) => `<div class="line" data-wl="${i}"><label>Code<select data-f="code"><option value="">Pick code</option>${codeOpts(w.code)}</select><input data-f="note" placeholder="Street or note" value="${esc(w.note)}"></label><label>Qty${pr[w.code] ? " (" + esc(pr[w.code].unit) + ")" : ""}<input data-f="qty" type="number" inputmode="decimal" min="0" step="any" value="${esc(w.qty)}"></label><button type="button" class="x" data-delwl="${i}" aria-label="Remove line">✕</button></div>`).join("");
  const ms = activeMembers(); const extraIds = T.roster.filter(id => !ms.some(m => m.id === id));
  T.mh ||= {}; const hr = hourly(T);
  const hrBox = id => hr && T.roster.includes(id) ? `<input class="mh" data-mh="${esc(id)}" type="number" inputmode="decimal" min="0" step="0.25" placeholder="Hrs" aria-label="Hours" value="${esc(T.mh[id] ?? "")}">` : "";
  $("t-whoNote").hidden = !hr;
  $("t-who").innerHTML = ms.map(m => `<label><input type="checkbox" data-m="${esc(m.id)}"${T.roster.includes(m.id) ? " checked" : ""}>${esc(m.name)}${hrBox(m.id)}</label>`).join("")
    + extraIds.map(id => { const m = ref.members.find(x => x.id === id); return `<label><input type="checkbox" data-m="${esc(id)}" checked>${esc(m ? m.name : "Former member")}${hrBox(id)}</label>`; }).join("")
    || `<p class="note">No crew list yet. The office adds names under Setup.</p>`;
  $("t-rem").innerHTML = T.rem.map((r, i) => runHTML("rem", r, i)).join("");
  $("t-pla").innerHTML = T.pla.map((r, i) => runHTML("pla", r, i)).join("");
  $("t-reels").innerHTML = T.reels.map((r, i) => `<div class="reel"><input data-reel="${i}" placeholder="Reel #" value="${esc(r)}" aria-label="Reel ${i + 1}"><button type="button" class="x" data-delreel="${i}" aria-label="Remove reel">✕</button></div>`).join("");
  $("t-hrs").innerHTML = T.hrs.map((h, i) => `<div class="line" data-hr="${i}"><label>Who / what<select data-f="code">${hrCodes(T).map(c => `<option value="${esc(c)}"${h.code === c ? " selected" : ""}>${esc(c)} ${esc(pr[c]?.description || "")}</option>`).join("")}</select><input data-f="who" placeholder="Name or truck #" value="${esc(h.who)}"></label><label>Hours<input data-f="hrs" type="number" inputmode="decimal" min="0" step="0.25" value="${esc(h.hrs)}"></label><button type="button" class="x" data-delhr="${i}" aria-label="Remove line">✕</button></div>`).join("");
  hoursNote();
  totals();
}
// Can this ticket be saved as it stands? The database has the last word (update 10).
const lockedNow = t => weekLocked(t.date) || weekLocked(t.date0);
const canFillRoster = t => isOffice() && t.existing && t.noRoster;
function totals() {
  const L = allLines(T), tot = L.reduce((s, l) => s + l.qty * l.price, 0);
  $("t-sum").innerHTML = L.map(l => `<tr><td><b>${esc(l.code)}</b><br><small>${esc(l.description)}</small></td><td class="n">${num(l.qty)} ${esc(l.unit)}</td><td class="n">${l.price}</td><td class="n">${money(l.qty * l.price)}</td></tr>`).join("") || `<tr><td colspan="4" class="note">Nothing entered yet.</td></tr>`;
  $("t-total").textContent = money(tot);
  saveDraft();
}
const tf = $("tf");
tf.addEventListener("input", e => {
  const el = e.target; const id = el.id && el.id.startsWith("t-") ? el.id.slice(2) : null;
  if (id && id in T) { T[id] = el.value; return totals(); }
  if (el.dataset.mh) { T.mh[el.dataset.mh] = el.value; return saveDraft(); }
  if (el.dataset.m) { T.roster = el.checked ? [...new Set([...T.roster, el.dataset.m])] : T.roster.filter(x => x !== el.dataset.m); return hourly(T) ? renderTicket() : saveDraft(); }
  if (el.dataset.reel != null) { T.reels[+el.dataset.reel] = el.value; return saveDraft(); }
  const rw = el.closest(".run");
  if (rw) { const r = T[rw.dataset.k][+rw.dataset.i]; if (el.dataset.code) r.c[el.dataset.code] = el.value; else r[el.dataset.f] = el.value;
    rw.querySelector("[data-tot]").textContent = num(cab(r) * (+r.ft || 0)); return totals(); }
  const hl = el.closest("[data-hr]"); if (hl) { T.hrs[+hl.dataset.hr][el.dataset.f] = el.value; return totals(); }
  const wl = el.closest("[data-wl]"); if (wl) { T.work[+wl.dataset.wl][el.dataset.f] = el.value; return totals(); }
});
// Picking a listed project fills in its city and project type.
$("t-job").addEventListener("change", () => { const p = ref.projects.find(x => x.number.toLowerCase() === T.job.trim().toLowerCase());
  if (!p) return; T.job = p.number; $("t-job").value = p.number;
  if (p.city && T.city !== p.city) { T.city = p.city; $("t-city").value = p.city; }
  const wasHr = hourly(T) === $("t-whoNote").hidden;  // pay method changed, so the hours boxes need to show or hide
  if (p.book_id && p.book_id !== T.book_id) { T.book_id = p.book_id; renderTicket(); } else if (wasHr) renderTicket(); else saveDraft(); });
$("t-book").addEventListener("change", e => { T.book_id = e.target.value; renderTicket(); });
tf.addEventListener("change", e => { if (e.target.tagName !== "SELECT") return; const hl = e.target.closest("[data-hr]"); if (hl) { T.hrs[+hl.dataset.hr].code = e.target.value; totals(); }
  const wl = e.target.closest("[data-wl]"); if (wl) { T.work[+wl.dataset.wl].code = e.target.value; renderTicket(); } });
tf.addEventListener("click", e => {
  const b = e.target.closest("button"); if (!b || b.type === "submit") return;
  if (b.dataset.add) { T[b.dataset.add].push(run()); renderTicket(); $("t-" + b.dataset.add).lastElementChild.querySelector("input").focus(); return; }
  if (b.dataset.del) { T[b.dataset.del].splice(+b.dataset.i, 1); return renderTicket(); }
  if (b.dataset.delreel != null) { T.reels.splice(+b.dataset.delreel, 1); if (!T.reels.length) T.reels.push(""); return renderTicket(); }
  if (b.dataset.delhr != null) { T.hrs.splice(+b.dataset.delhr, 1); return renderTicket(); }
  if (b.id === "addReel") { T.reels.push(""); renderTicket(); $("t-reels").lastElementChild.querySelector("input").focus(); return; }
  if (b.id === "addHr") { T.hrs.push({code:hrCodes(T)[0], who:"", hrs:""}); return renderTicket(); }
  if (b.id === "addWork") { (T.work ||= []).push({code:"", qty:"", note:""}); return renderTicket(); }
  if (b.dataset.delwl != null) { T.work.splice(+b.dataset.delwl, 1); return renderTicket(); }
});
const flash = (s, ms) => { $("t-msg").textContent = s; clearTimeout(flash.t); flash.t = setTimeout(() => $("t-msg").textContent = "", ms || 5000); };
$("t-new").onclick = async () => { if (await ask("Clear this ticket and start a blank one? Anything not saved will be lost.", "Clear")) { T = blank(); renderTicket(); scrollTo({top:0}); } };
$("t-del").onclick = async () => {
  if (!(await ask("Delete this ticket for good? It will come out of billing and pay.", "Delete"))) return;
  const {error} = await sb.from("tickets").delete().eq("id", T.id);
  if (error) return flash("Couldn't delete: " + error.message);
  delete outbox[T.id]; delete outboxBy[T.id]; saveOutbox(); T = blank(); renderTicket(); flash("Ticket deleted");
};
tf.addEventListener("submit", async e => {
  e.preventDefault();
  if (!T.date || !T.job.trim()) return flash("Fill in the date and project # first");
  if (!isOffice() && !T.existing && ref.projects.some(p => p.active) && !projOf(T)) return flash("Pick your project # from the list. Ask the office if yours isn't there.", 7000);
  if (lockedNow(T) && !canFillRoster(T)) return flash(isOffice() ? "That week is locked. Unlock it under Billing first." : "That week is locked. Ask the office to unlock it.", 7000);
  if (activeMembers().length && !T.roster.length) return flash("Check who worked");
  if (hourly(T) && T.roster.some(id => !(+(T.mh || {})[id] > 0))) return flash("This project is paid hourly. Enter hours for everyone who worked.", 7000);
  const day = !isOffice() && !T.existing && hourly(T) && projOf(T) && Hours.days(user.id).find(d => d.done && d.date === T.date && d.project_id === projOf(T).id);
  if (day && !(await ask("Hours for this project and day are already in. To add to them, open that ticket from List. Send a second ticket anyway? Its hours will be paid on top.", "Send anyway"))) return;
  if (!hoursFor && !allLines(T).length && !(await ask("This ticket has no footage, manholes or hours." + (ref.merged ? " Footage you entered on the prints is added by itself." : "") + " Save it?", "Save"))) return;
  store.set("ct-lastcrew", T.crew);
  if (!canSave()) return flash("Tickets can't be saved: the company subscription has ended. The office can renew it under Setup.", 8000);
  const id = T.id; outbox[id] = toRow(T); outboxBy[id] = user.id;
  const kept = saveOutbox();
  if (!kept && !(await flush(id))) { delete outbox[id]; delete outboxBy[id]; return flash("NOT saved: this device is out of storage and there's no signal. Leave this ticket open and tap Save again once you have signal.", 15000); }
  store.set("ct-lastroster", T.roster);
  if (!isOffice() && hourly(T) && projOf(T)) Hours.saved(user.id, projOf(T).id, T.date);
  const forHours = !!hoursFor;
  if (forHours) {
    if (!T.forHours) { T = null; localStorage.removeItem("ct-draft"); }
    history.replaceState(null, "", "#mine");  // not a blank ticket: that invites entering the same day twice
    route();
  } else { T = blank(); renderTicket(); }
  scrollTo({top:0});
  const sent = await flush(id);
  flash(sent ? "Saved and sent to the office" : sendErrors[id] ? "Saved on this device, but not sent: " + sendErrors[id] : "Saved on this device. It will send when there's signal.", 8000);
  if (forHours && !hoursFor) { loadMine(); $("mineMsg").textContent = sent ? "Hours saved and sent to the office." : "Hours saved on this device."; setTimeout(() => $("mineMsg").textContent = "", 8000); }
});

// Send any tickets waiting on this device. Returns true if everything (or the ticket asked about) went.
let flushing = false;
const sendErrors = {};  // why a ticket was turned away, such as a locked week
async function flush(one) {
  setNet();
  const gone = () => typeof one === "string" ? !outbox[one] : waitingCount() === 0;
  if (!sb || !user || flushing || !navigator.onLine) return gone();
  flushing = true;
  try {
    for (const [id, row] of Object.entries(outbox)) {
      if (!mine(id)) continue;  // saved by someone else on this device: waits for them to sign in
      const {error} = await sb.from("tickets").upsert(row);
      if (!error) { delete outbox[id]; delete outboxBy[id]; delete sendErrors[id]; }
      else { if (error.code) sendErrors[id] = error.message; console.warn("send failed", id, error); $("net").title = error.message; }
    }
  } finally { flushing = false; saveOutbox(); setNet(); }
  return gone();
}
setInterval(() => flush(), 60000);


// ---------- print (no prices) ----------
function printHTML(t) {
  const names = Object.fromEntries(ref.members.map(m => [m.id, m.name]));
  const runs = (rs, codes, title) => rs.length ? `<h3>${title}</h3><table><thead><tr><th>Street</th><th>Print #</th><th>Start MH</th><th>End MH</th>${codes.map(c => `<th>${c}</th>`).join("")}<th>Footage</th><th>Total ft</th></tr></thead><tbody>
    ${rs.map(r => `<tr><td>${esc(r.street)}</td><td>${esc(r.print)}</td><td>${esc(r.smh)}</td><td>${esc(r.emh)}</td>${codes.map(c => `<td>${esc(r.c[c] || "")}</td>`).join("")}<td>${esc(r.ft)}</td><td>${num(cab(r) * (+r.ft || 0))}</td></tr>`).join("")}</tbody></table>` : "";
  const L = allLines(t);
  return `<div class="pt"><h2>Daily ticket</h2>
  <table class="hdr"><tr><td><b>Date:</b> ${esc(t.date ? fmtDay(t.date) + ", " + t.date.slice(0, 4) : "")}</td><td><b>Project #:</b> ${esc(t.job)}</td></tr>
  <tr><td><b>Crew:</b> ${esc(t.crew)}</td><td><b>City / town:</b> ${esc(t.city)}</td></tr>
  <tr><td colspan="2"><b>Who worked:</b> ${esc(t.roster.map(id => (names[id] || "Former member") + (hrsOf(t, id) ? " (" + num(hrsOf(t, id)) + " h)" : "")).join(", "))}</td></tr></table>
  ${t.book_id && ref.books.length > 1 ? `<p><b>Project type:</b> ${esc(bookOf(t.book_id).name)}</p>` : ""}
  ${runs(t.rem, runCodes(t, "rem").map(x => x[0]), "Removal")}
  ${t.reels.filter(Boolean).length ? `<h3>Reel numbers</h3><p>${esc(t.reels.filter(Boolean).join(", "))}</p>` : ""}
  ${runs(t.pla, runCodes(t, "pla").map(x => x[0]), "Placing")}
  ${(t.work || []).filter(w => w.code).length ? `<h3>${bookOf(t.book_id).form === "simple" ? "Work done" : "Other work"}</h3><table><thead><tr><th>Code</th><th>Quantity</th><th>Street / note</th></tr></thead><tbody>${t.work.filter(w => w.code).map(w => `<tr><td>${esc(w.code)}</td><td>${esc(w.qty)}</td><td>${esc(w.note)}</td></tr>`).join("")}</tbody></table>` : ""}
  ${(t.print || []).length ? `<h3>From the prints</h3><table><thead><tr><th>Code</th><th>Work</th><th>Quantity</th></tr></thead><tbody>${t.print.map(x => `<tr><td>${esc(x.code)}</td><td>${esc(x.note)}</td><td>${num(x.qty)}</td></tr>`).join("")}</tbody></table>` : ""}
  ${(t.notes || "").trim() ? `<h3>Notes</h3><p style="white-space:pre-wrap">${esc(t.notes.trim())}</p>` : ""}
  ${+t.v330 || +t.v399 ? `<h3>Manholes</h3><p>Pumped over 250 cu ft (V330): <b>${esc(t.v330 || 0)}</b> &nbsp; Manhole setups (V399): <b>${esc(t.v399 || 0)}</b></p>` : ""}
  ${t.hrs.length ? `<h3>Hours</h3><table><thead><tr><th>Code</th><th>Who / what</th><th>Hours</th></tr></thead><tbody>${t.hrs.map(h => `<tr><td>${esc(h.code)}</td><td>${esc(h.who)}</td><td>${esc(h.hrs)}</td></tr>`).join("")}</tbody></table>` : ""}
  <h3>Quantities by code</h3><table><thead><tr><th>Code</th><th>Description</th><th>Quantity</th></tr></thead><tbody>
  ${L.map(l => `<tr><td>${esc(l.code)}</td><td>${esc(l.description)}</td><td>${num(l.qty)} ${esc(l.unit)}</td></tr>`).join("") || `<tr><td colspan="3">Nothing entered</td></tr>`}</tbody></table>
  <div class="sig"><div>Foreman signature</div><div>Date</div></div></div>`;
}
function printTickets(ts) { $("print").innerHTML = ts.map(printHTML).join(""); setTimeout(() => window.print(), 50); }
$("t-print").onclick = () => printTickets([T]);

// ---------- ticket list ----------
async function loadMine() {
  const waiting = Object.keys(outbox).filter(mine);
  $("outbox").innerHTML = waiting.length ? `<p class="warn">${waiting.length} ticket${waiting.length > 1 ? "s" : ""} waiting to send from this device.</p>${waiting.filter(id => sendErrors[id]).map(id => `<p class="warn">${esc(fmtDay(outbox[id].date))} · #${esc(outbox[id].job)}: ${esc(sendErrors[id])}</p>`).join("")}<button class="pri" id="sendNow">Send now</button>` : "";
  $("sendNow")?.addEventListener("click", async () => { await flush(); loadMine(); });
  $("mineList").innerHTML = `<p class="note">Loading…</p>`;
  await syncPrints();
  let q = sb.from("tickets").select(TCOLS()).order("date", {ascending:false}).order("updated_at", {ascending:false}).limit(150);
  if (!isOffice()) q = q.eq("created_by", user.id);
  const res = await q, error = res.error, data = (res.data || []).map(r => isOffice() ? withMoney(r) : r);
  if (error) { $("mineList").innerHTML = `<p class="warn">Couldn't load tickets (${esc(error.message)}).</p>`; return; }
  const names = Object.fromEntries(ref.members.map(m => [m.id, m.name]));
  $("mineList").innerHTML = data.map(t => `<button data-open="${esc(t.id)}">${esc(fmtDay(t.date))} · #${esc(t.job)}${isOffice() ? " · " + money(+t.total) : ""}${t.source === "print" ? ` <span class="tag">from prints</span>` : ""}<small>${esc(t.city || "")}${t.crew ? " · " + esc(t.crew) : ""} · ${esc((t.roster || []).map(id => (names[id] || "?").split(" ")[0]).join(", "))}</small></button>`).join("") || `<p class="note">No tickets yet.</p>`;
  $("mineList").insertAdjacentHTML("afterbegin", data.length ? `<p class="row"><button id="printAll" class="ghost" style="width:auto;display:inline-block">Print these tickets</button></p>` : "");
  $("printAll")?.addEventListener("click", e => { e.stopPropagation(); printTickets(data.map(fromRow)); });
  $("mineList").onclick = e => { const b = e.target.closest("[data-open]"); if (!b) return; const r = data.find(x => x.id === b.dataset.open); T = fromRow(r); location.hash = "#ticket"; renderTicket(); };
  $("myLogin").textContent = emailToLogin(profile?.email || user.email);
}
$("changePw").onclick = () => { recovering = true; $("npCancel").hidden = false; route(); };

// ---------- weekly money ----------
function startOfWeek(d) { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); return addDays(x, -((x.getDay() - S().week_start + 7) % 7)); }
const weekDays = () => [...Array(7)].map((_, i) => ymd(addDays(weekStart, i)));
document.querySelectorAll(".projFilter").forEach(sel => sel.onchange = () => { projFilter = sel.value; document.querySelectorAll(".projFilter").forEach(x => x.value = projFilter); renderBilling(); renderPay(); });
document.querySelectorAll("[data-wk]").forEach(b => b.onclick = () => { const n = +b.dataset.wk; weekStart = n ? addDays(weekStart, 7 * n) : startOfWeek(new Date()); loadWeek(); });
async function loadWeek() {
  if (!weekStart) weekStart = startOfWeek(new Date());
  const d = weekDays(); document.querySelectorAll(".wklabel").forEach(x => x.textContent = fmtDay(d[0]) + " – " + fmtDay(d[6]));
  await syncPrints();
  const [res, un, wr] = await Promise.all([sb.from("tickets").select(TCOLS()).gte("date", d[0]).lte("date", d[6]).order("date").order("id"),
    ref.merged ? sb.from("week_unlocks").select("week,closes_at") : {data:[]}, ref.merged ? sb.from("week_rules").select("rules").eq("week", d[0]).maybeSingle() : {data:null}]);
  if (d[0] !== weekDays()[0]) return;  // moved on to another week meanwhile
  const error = res.error || un.error || wr.error, data = (res.data || []).map(withMoney);
  if (error) { $("billingOut").innerHTML = $("payOut").innerHTML = `<div class="card warn">Couldn't load tickets (${esc(error.message)}).</div>`; return; }
  weekTickets = data; ref.unlocks = un.data; weekRules = wr.data?.rules || null; lockBar(d[0]);
  const jobs = [...new Set(data.map(t => t.job))].sort(); if (projFilter && !jobs.includes(projFilter)) projFilter = "";
  document.querySelectorAll(".projFilter").forEach(sel => { sel.innerHTML = `<option value="">All projects</option>` + jobs.map(j => { const p = ref.projects.find(x => x.number === j);
    return `<option value="${esc(j)}"${j === projFilter ? " selected" : ""}>${esc(j)}${p?.name ? " · " + esc(p.name) : ""}</option>`; }).join(""); });
  renderBilling(); renderPay();
}
const tTotal = t => (t.lines || []).reduce((s, l) => s + (+l.qty || 0) * (+l.price || 0), 0);
// The $ off per day is the project's own amount, taken once a day for each project. Crews working the same project
// share it by what each billed, and a crew that works two projects in a day is charged a part of each, not both in full.
const onlyFixes = t => !(t.own || []).length && (t.print_lines || []).length > 0 && t.print_lines.every(l => l.change);  // corrections to locked weeks, not a day worked
const crewKey = t => String(t.crew || "").trim().toLowerCase() || t.created_by || t.id;
function dayCut(t) {
  if (hourly(t) || onlyFixes(t)) return 0;  // only production-% pay has a deduction
  const day = weekTickets.filter(x => x.date === t.date && !hourly(x) && !onlyFixes(x)), w = x => Math.max(0, tTotal(x));
  const sum = a => a.reduce((s, x) => s + w(x), 0);
  const job = day.filter(x => x.job === t.job), crew = day.filter(x => crewKey(x) === crewKey(t)), here = crew.filter(x => x.job === t.job);
  const inJob = sum(job) ? w(t) / sum(job) : 1 / job.length;
  const ofCrew = sum(crew) ? sum(here) / sum(crew) : 1 / new Set(crew.map(x => x.job)).size;
  return inJob * ofCrew * rule(t, "day_deduct");
}
const tPool = t => hourly(t) ? (t.roster || []).reduce((a, id) => a + hrsOf(t, id) * rateOf(id), 0) : tTotal(t) * crewPctOf(t) / 100 - dayCut(t);
function split(t) {
  const pool = tPool(t), mode = rule(t, "split_mode"), out = {}, warn = []; let fromCompany = 0;
  const present = payMembers().filter(m => (t.roster || []).includes(m.id));
  const regs = present.filter(m => !m.extra), extras = present.filter(m => m.extra), sumPct = a => a.reduce((s, m) => s + (+m.pct || 0), 0);
  if (!present.length) return {pool, out, fromCompany, warn:["nobody checked as working"]};
  if (hourly(t)) { present.forEach(m => { out[m.id] = hrsOf(t, m.id) * rateOf(m.id);
      if (!hrsOf(t, m.id)) warn.push(m.name + " has no hours entered");
      else if (!rateOf(m.id)) warn.push(m.name + " has no hourly rate (Setup → Crew list)"); });
    return {pool, out, fromCompany, warn}; }
  if (mode === "even") present.forEach(m => out[m.id] = pool / present.length);
  else if (mode === "rescale") { const w = sumPct(present) || 1; present.forEach(m => out[m.id] = pool * m.pct / w); }
  else if (mode === "company") { const w = sumPct(regs); if (w) regs.forEach(m => out[m.id] = pool * m.pct / w); extras.forEach(m => { out[m.id] = pool * m.pct / 100; fromCompany += out[m.id]; }); }
  else { const absent = payMembers().filter(m => !m.extra && m.active && !(t.roster || []).includes(m.id)); regs.forEach(m => out[m.id] = pool * m.pct / 100);
    const open = sumPct(absent), ew = sumPct(extras); if (extras.length) { if (!open) warn.push("extra person worked but nobody was out"); else extras.forEach(m => out[m.id] = pool * open / 100 * (ew ? m.pct / ew : 1 / extras.length)); } }
  return {pool, out, fromCompany, warn};
}
function rollup() {
  const s = MS(), ts = projFilter ? weekTickets.filter(t => t.job === projFilter) : weekTickets, jobs = {};
  ts.forEach(t => { const j = jobs[t.job] ??= {job:t.job, city:t.city, tickets:[], codes:{}, total:0};
    j.tickets.push(t); (t.lines || []).forEach(l => { const c = j.codes[l.code] ??= {code:l.code, description:l.description, unit:l.unit, qty:0, amt:0, prices:new Set()};
      c.qty += +l.qty || 0; c.amt += (+l.qty || 0) * (+l.price || 0); c.prices.add(+l.price); }); j.total += tTotal(t); });
  const total = ts.reduce((a, t) => a + tTotal(t), 0), nDays = new Set(ts.map(t => t.date)).size;
  const pay = {}, even = {}; payMembers().forEach(m => { pay[m.id] = {byJob:{}, byDay:{}, gross:0}; even[m.id] = {amt:0, days:new Set()}; });
  let fromCompany = 0; const warns = [];
  ts.forEach(t => { const r = split(t); fromCompany += r.fromCompany; r.warn.forEach(w => warns.push(fmtDay(t.date) + ", #" + t.job + ": " + w));
    for (const [id, v] of Object.entries(r.out)) { const p = pay[id]; if (!p) continue; p.gross += v; p.byJob[t.job] = (p.byJob[t.job] || 0) + v; p.byDay[t.date] = (p.byDay[t.date] || 0) + v; }
    const who = payMembers().filter(m => (t.roster || []).includes(m.id)); who.forEach(m => { even[m.id].amt += hourly(t) ? (r.out[m.id] || 0) : tPool(t) / who.length; even[m.id].days.add(t.date); });
    if (hourly(t)) who.forEach(m => { pay[m.id].hours = (pay[m.id].hours || 0) + hrsOf(t, m.id); }); });
  const retainer = ts.reduce((a, t) => a + tTotal(t) * retPctOf(t) / 100, 0), deduct = ts.reduce((a, t) => a + dayCut(t), 0), crew = ts.reduce((a, t) => a + tPool(t), 0);
  const seen = new Set(), once = m => { if (!seen.has(m)) { seen.add(m); checks.push(m); } }, checks = [];
  ts.forEach(t => (t.lines || []).forEach(l => {
    if (!+l.price) once(`Project ${t.job}: ${l.code} has no price in "${bookOf(t.book_id).name}", so it's billed at $0. Add the price under Setup, then open that ticket and save it.`);
    if (l.print && !l.change && ts.some(x => x.date === t.date && x.job === t.job && (x.own || []).some(o => o.code === l.code)))
      once(`${fmtDay(t.date)}, project ${t.job}: ${l.code} is on the print and also typed on a daily ticket. If it's the same work, take it off the ticket so it isn't billed twice.`); }));
  if (crew < 0) warns.push("Crew pool is below zero: day deductions are more than the crew's share of billed");
  const mixed = ts.some(t => hourly(t) || crewPctOf(t) != s.crew_pct || retPctOf(t) != s.retainer_pct || rule(t, "day_deduct") != s.day_deduct);
  const modes = [...new Set(ts.map(t => hourly(t) ? "hourly" : rule(t, "split_mode")))];
  return {mixed, modes, deduct, ts, jobs:Object.values(jobs).sort((a, b) => String(a.job).localeCompare(String(b.job))), total, retainer, crew, nDays, company:total - retainer - crew - fromCompany, fromCompany, pay, even, warns, checks};
}
function download(name, rows) {
  const csv = rows.map(r => r.map(v => { const s = String(v ?? ""); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(",")).join("\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], {type:"text/csv"})); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function figs(R) {
  const s = MS();
  const ev = ref.members.filter(m => R.even[m.id]?.days.size).map(m => `<li>${esc(m.name)} <span class="note">${R.even[m.id].days.size}d</span> <b>${money(R.even[m.id].amt)}</b></li>`).join("");
  return `<div class="figs"><div class="hot"><small>Billed</small><strong>${money(R.total)}</strong></div>
  <div><small>Retainer${R.mixed ? "" : " (" + s.retainer_pct + "% of billed)"}</small><strong>${money(R.retainer)}</strong></div>
  <div><small>${R.modes.includes("hourly") ? "Crew pay (hourly and %" + (R.deduct ? ", less " + money(R.deduct) + " day deductions" : "") + ")" : `Crew pool (${R.mixed ? "" : s.crew_pct + "% of billed, "}less ${money(R.deduct)} for ${R.nDays} day${R.nDays === 1 ? "" : "s"})`}</small><strong>${money(R.crew)}</strong></div>
  <div class="wide2"><small>Crew pool split evenly per ticket</small>${ev ? `<ul>${ev}</ul>` : "–"}</div>
  <div><small>Company</small><strong>${money(R.company)}</strong></div></div>`;
}
const renderBilling = byRules(function () {
  const R = rollup();
  if (!R.ts.length) { $("billingOut").innerHTML = figs(R) + `<div class="card note">No tickets this week.</div>`; return; }
  const all = {}; R.jobs.forEach(j => Object.values(j.codes).forEach(c => { const a = all[c.code] ??= {code:c.code, description:c.description, unit:c.unit, qty:0, amt:0}; a.qty += c.qty; a.amt += c.amt; }));
  const jobRow = j => { const ret = j.tickets.reduce((a, t) => a + tTotal(t) * retPctOf(t) / 100, 0), cr = j.tickets.reduce((a, t) => a + tPool(t), 0); return {ret, cr, co:j.total - ret - cr}; };
  const look = [...printNotes, ...R.checks];
  $("billingOut").innerHTML = figs(R) + (look.length ? `<div class="card"><h2>Check these</h2>${look.map(x => `<p class="warn">${esc(x)}</p>`).join("")}</div>` : "") + `<div class="card"><h2>All jobs</h2><div class="scroll"><table><thead><tr><th>Job</th><th>City</th><th class="n">Billed</th><th class="n">Retainer</th><th class="n">Crew pool</th><th class="n">Company</th></tr></thead><tbody>
  ${R.jobs.map(j => { const x = jobRow(j); return `<tr><td>${esc(j.job)}</td><td>${esc(j.city || "")}</td><td class="n">${money(j.total)}</td><td class="n">${money(x.ret)}</td><td class="n">${money(x.cr)}</td><td class="n">${money(x.co)}</td></tr>`; }).join("")}
  <tr class="tot"><td>Total</td><td></td><td class="n">${money(R.total)}</td><td class="n">${money(R.retainer)}</td><td class="n">${money(R.crew)}</td><td class="n">${money(R.company)}</td></tr></tbody></table></div>
  ${R.fromCompany ? `<p class="warn">Extra-person pay taken from company: ${money(R.fromCompany)}</p>` : ""}
  <h3>Units by code, all jobs</h3><div class="scroll"><table><thead><tr><th>Code</th><th>Description</th><th class="n">Units</th><th class="n">Amount</th></tr></thead><tbody>
  ${Object.values(all).sort((a, b) => a.code.localeCompare(b.code)).map(c => `<tr><td>${esc(c.code)}</td><td>${esc(c.description)}</td><td class="n">${num(c.qty)} ${esc(c.unit)}</td><td class="n">${money(c.amt)}</td></tr>`).join("")}</tbody></table></div>
  <p class="row">${ref.merged ? `<button class="pri" id="xlBill">Download your billing template, filled in</button>` : ""}<button id="csvBill">Download billing (Excel CSV)</button><button id="printWeek">Print this week's tickets (no prices)</button></p>${ref.merged ? `<p class="note"><span id="tplName"></span> <label class="link" style="display:inline;color:var(--acc);cursor:pointer">Upload a template<input type="file" id="tplFile" accept=".xlsx" hidden></label></p><p class="msg" id="xlMsg"></p>` : ""}</div>`
  + R.jobs.map(j => { const x = jobRow(j); return `<div class="card"><h2>Job ${esc(j.job)} <small>${esc([j.city, ref.books.length > 1 ? bookOf(j.tickets[0].book_id).name : ""].filter(Boolean).join(" · "))} · ${j.tickets.length} ticket${j.tickets.length > 1 ? "s" : ""}</small></h2><div class="scroll"><table><thead><tr><th>Code</th><th>Description</th><th class="n">Units</th><th class="n">Price</th><th class="n">Amount</th></tr></thead><tbody>
    ${Object.values(j.codes).sort((a, b) => a.code.localeCompare(b.code)).map(c => `<tr><td>${esc(c.code)}</td><td>${esc(c.description)}</td><td class="n">${num(c.qty)} ${esc(c.unit)}</td><td class="n">${c.prices.size > 1 ? "mixed" : money([...c.prices][0])}</td><td class="n">${money(c.amt)}</td></tr>`).join("")}
    <tr class="tot"><td></td><td>Job total</td><td></td><td></td><td class="n">${money(j.total)}</td></tr>
    <tr class="sub"><td></td><td>Retainer</td><td></td><td></td><td class="n">-${money(x.ret)}</td></tr>
    <tr class="sub"><td></td><td>Crew pool (less day deduction)</td><td></td><td></td><td class="n">${money(x.cr)}</td></tr>
    <tr class="sub"><td></td><td>Company</td><td></td><td></td><td class="n">${money(x.co)}</td></tr></tbody></table></div></div>`; }).join("");
  $("printWeek").onclick = () => printTickets(weekTickets.map(fromRow));
  $("csvBill").onclick = () => { const rows = [["Week of", weekDays()[0]], [], ["Job", "City", "Code", "Description", "Units", "Unit", "Amount"]];
    R.jobs.forEach(j => Object.values(j.codes).forEach(c => rows.push([j.job, j.city, c.code, c.description, r2(c.qty), c.unit, r2(c.amt).toFixed(2)])));
    rows.push([], ["Billed", "", "", "", "", "", r2(R.total).toFixed(2)], ["Retainer", "", "", "", "", "", r2(R.retainer).toFixed(2)], ["Crew pool", "", "", "", "", "", r2(R.crew).toFixed(2)], ["Company", "", "", "", "", "", r2(R.company).toFixed(2)]);
    download("billing-" + weekDays()[0] + ".csv", rows); };
  wireExcel(R);
});
const renderPay = byRules(function () {
  const R = rollup();
  if (!R.ts.length) { $("payOut").innerHTML = figs(R) + `<div class="card note">No tickets this week.</div>`; return; }
  const jobs = R.jobs.map(j => j.job), days = weekDays().filter(d => R.ts.some(t => t.date === d));
  const rows = payMembers().filter(m => m.active || R.pay[m.id].gross).map(m => ({m, p:R.pay[m.id]}));
  const gross = rows.reduce((a, r) => a + r.p.gross, 0), diff = gross - R.crew;
  const modes = {rescale:"Shares are weighted by each person's % among whoever worked that ticket.", even:"Each ticket's crew pool is split evenly among the people on it.", company:"Regulars split the pool by %; extra people are paid on top from the company side.", fillin:"Regulars keep their %; an extra person takes the % of anyone who was out.", hourly:"Paid by the hour: hours on each ticket × each person's hourly rate."};
  const anyHr = R.modes.includes("hourly"), onlyHr = anyHr && R.modes.length === 1;
  $("payOut").innerHTML = figs(R) + `<div class="card"><h2>Crew pay</h2><p class="note">${R.modes.length > 1 ? "Pay rules differ by project this week: " + esc(R.modes.map(m => modes[m]).filter(Boolean).join(" ")) : esc(modes[R.modes[0]] || "")} Change this under Setup.</p>
  <div class="scroll"><table><thead><tr><th>Employee</th><th class="n">${onlyHr ? "Rate" : "Share"}</th>${anyHr ? `<th class="n">Hours</th>` : ""}${jobs.map(j => `<th class="n">#${esc(j)}${R.jobs.find(x => x.job === j)?.tickets.some(hourly) ? " (hourly)" : ""}</th>`).join("")}<th class="n">Pay</th></tr></thead><tbody>
  ${rows.map(r => `<tr><td>${esc(r.m.name)}${r.m.extra ? ' <span class="tag">extra</span>' : ""}</td><td class="n">${onlyHr ? money(rateOf(r.m.id)) + "/hr" : R.modes.length === 1 && R.modes[0] === "even" ? "even" : num(r.m.pct) + "%"}</td>${anyHr ? `<td class="n">${r.p.hours ? num(r.p.hours) : "–"}</td>` : ""}${jobs.map(j => `<td class="n">${money(r.p.byJob[j] || 0)}</td>`).join("")}<td class="n"><b>${money(r.p.gross)}</b></td></tr>`).join("")}
  <tr class="tot"><td>Total</td><td></td>${anyHr ? `<td class="n">${num(rows.reduce((a, r) => a + (r.p.hours || 0), 0))}</td>` : ""}${jobs.map(j => `<td class="n">${money(rows.reduce((a, r) => a + (r.p.byJob[j] || 0), 0))}</td>`).join("")}<td class="n">${money(gross)}</td></tr></tbody></table></div>
  <p>${Math.abs(diff) < 0.005 ? `<span class="ok">Adds up to the crew ${anyHr ? "pay" : "pool"} of ${money(R.crew)}.</span>` : `<span class="warn">Paid ${money(gross)} against a crew pool of ${money(R.crew)} (${diff > 0 ? "over" : "under"} by ${money(Math.abs(diff))}).</span>`}</p>
  ${R.warns.map(w => `<p class="warn">${esc(w)}</p>`).join("")}
  <p class="row"><button id="csvPay">Download pay (Excel CSV)</button></p></div>
  <div class="card"><h2>By day</h2><div class="scroll"><table><thead><tr><th>Employee</th>${days.map(d => `<th class="n">${esc(fmtDay(d))}</th>`).join("")}<th class="n">Pay</th></tr></thead><tbody>
  ${rows.map(r => `<tr><td>${esc(r.m.name)}</td>${days.map(d => `<td class="n">${r.p.byDay[d] ? money(r.p.byDay[d]) : "–"}</td>`).join("")}<td class="n">${money(r.p.gross)}</td></tr>`).join("")}</tbody></table></div></div>`;
  $("csvPay").onclick = () => download("pay-" + weekDays()[0] + ".csv", [["Week of", weekDays()[0]], [], ["Employee", ...days, ...(anyHr ? ["Hourly hours"] : []), "Pay"], ...rows.map(r => [r.m.name, ...days.map(d => r2(r.p.byDay[d] || 0).toFixed(2)), ...(anyHr ? [r.p.hours || 0] : []), r2(r.p.gross).toFixed(2)])]);
});

// ---------- locking and unlocking a week ----------
function lockBar(week) {
  const over = ref.merged && weekOver(week), open = over && unlockOf(week);
  document.querySelectorAll(".lockbar").forEach(el => {
    el.hidden = !over; if (!over) return;
    el.innerHTML = open ? `<b class="warn">Unlocked</b> <span class="note">Tickets and print work for this week can be fixed until ${esc(new Date(open.closes_at).toLocaleString("en-US", {weekday:"short", hour:"numeric", minute:"2-digit"}))}, then it locks by itself.</span>
      <button data-lock="1">Lock again now</button>${weekRules ? `<button data-lock="rules">Use today's pay rules for this week</button>` : ""}`
      : `<b>Locked</b> <span class="note">This week is finished, so its tickets and pay rules can't change.</span> <button data-lock="0">Unlock to fix a mistake</button>`;
    el.onclick = async e => { const k = e.target.dataset?.lock; if (!k) return;
      if (k === "0" && !(await ask("Unlock this week? Tickets and print work for it can be changed again, and its billing and pay will change with them. It locks again by itself after 24 hours.", "Unlock"))) return;
      if (k === "rules" && !(await ask("Pay this week by the crew %, retainer %, $ off per day, shares and hourly rates that are in Setup today, instead of the ones it had when it ended?", "Use today's rules"))) return;
      const {error} = await sb.rpc({0:"unlock_week", 1:"lock_week", rules:"use_current_rules"}[k], {d:week});
      if (error) return alert(error.message); loadWeek(); };
  });
}

// ---------- the weekly billing template (Excel) ----------
async function wireExcel(R) {
  if (!$("xlBill")) return;
  const say = t => { if ($("xlMsg")) $("xlMsg").textContent = t; };
  let tpl = null;
  const showName = () => { if ($("tplName")) $("tplName").textContent = tpl ? "Template: " + tpl.name + "." : "Upload your billing template once, and it comes back filled in by day."; $("xlBill") && ($("xlBill").disabled = !tpl); };
  $("xlBill").disabled = true;
  $("tplFile").onchange = async e => { const f = e.target.files[0]; if (!f) return; say("Saving " + f.name + "…");
    try { tpl = await (await officePart()).uploadTemplate(company.id, f); showName(); say("Template saved."); } catch (x) { say(x.message); } };
  $("xlBill").onclick = async () => { say("Filling it in…");
    try {
      const rows = R.ts.flatMap(t => t.lines.map(l => ({date:t.date, project:t.job, crew:t.crew || "", work:l.print ? l.note : "Daily ticket", code:l.code, name:l.description || "", qty:+l.qty, unit:l.unit || "", rate:+l.price})));
      const blob = await (await officePart()).weeklyWorkbook(tpl, rows);
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "billing-" + weekDays()[0] + (projFilter ? "-" + projFilter.replace(/[^\w-]+/g, "_") : "") + ".xlsx"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); say("");
    } catch (x) { console.error(x); say("Couldn't make the spreadsheet: " + x.message); } };
  try { tpl = await (await officePart()).findTemplate(company.id); showName(); } catch (x) { say("Couldn't look for your template: " + x.message); }
}

// ---------- company account and subscription ----------
const daysLeft = d => Math.ceil((new Date(d) - Date.now()) / 86400000);
function companyOk(c) {
  if (!c) return true;  // before update 4, or offline with nothing cached
  if (["active", "trialing", "comped", "past_due"].includes(c.status)) return true;
  return c.status === "trial" && new Date(c.trial_ends_at) > new Date();
}
const canSave = () => companyOk(company);
function companyBanner() {
  const b = $("coBanner"); $("coName").textContent = company ? company.name : "";
  let msg = "", bad = false;
  if (company && !companyOk(company)) { bad = true; msg = isOffice() ? `Your subscription has ended, so tickets can't be saved. <a href="#setup">Subscribe under Setup</a> to turn saving back on. Everything saved so far is still here.` : "Your company's subscription has ended, so tickets can't be saved. Let the office know."; }
  else if (company && company.status === "trial" && isOffice()) { const n = daysLeft(company.trial_ends_at); if (n <= 7) msg = `Free trial: ${n} day${n === 1 ? "" : "s"} left. <a href="#setup">Subscribe under Setup</a>.`; }
  else if (company && company.status === "past_due" && isOffice()) msg = `The last payment didn't go through. <a href="#setup">Update the card under Setup</a>.`;
  b.innerHTML = msg; b.hidden = !msg; b.classList.toggle("bad", bad);
}
const PLAN = {trial:"Free trial", trialing:"Trial (subscribed)", active:"Subscribed", past_due:"Payment failed, retrying", canceled:"Cancelled", unpaid:"Unpaid", incomplete:"Payment not finished", incomplete_expired:"Payment not finished", paused:"Paused", comped:"Free (no charge)"};
async function payPage(fn, msgEl) {
  msgEl.textContent = "Opening the payment page…";
  const {data, error} = await sb.functions.invoke(fn, {body:{returnUrl:location.origin + location.pathname}});
  if (error || !data?.url) {
    let why = data?.error || ""; try { if (!why && error?.context?.json) why = (await error.context.json()).error; } catch (e) {}
    msgEl.textContent = why || "Payments aren't switched on yet (the Stripe step in the README hasn't been done).";
    return;
  }
  location.href = data.url;
}
const inviteUrl = code => location.origin + location.pathname + "?invite=" + encodeURIComponent(code);
async function companyCard() {
  if (!company) return "";
  const {data:inv} = await sb.from("invites").select("*").eq("revoked", false).order("created_at", {ascending:false});
  const live = (inv || []).filter(i => (!i.expires_at || new Date(i.expires_at) > new Date()) && (i.max_uses == null || i.uses < i.max_uses));
  const st = company.status, n = daysLeft(company.trial_ends_at);
  const plan = (PLAN[st] || st) + (st === "trial" ? (n > 0 ? `, ${n} day${n === 1 ? "" : "s"} left` : ", ended") : "")
    + (company.current_period_end && ["active", "trialing", "past_due"].includes(st) ? ` · renews ${new Date(company.current_period_end).toLocaleDateString("en-US", {month:"short", day:"numeric", year:"numeric"})}` : "");
  return `<div class="card"><h2>Company</h2><div class="grid">
    <label>Company name<input id="co-name" value="${esc(company.name)}"></label>
    <label>Plan<input value="${esc(plan)}" readonly></label></div>
    <p class="row"><button id="saveCo">Save name</button>
    ${st === "comped" ? "" : company.stripe_subscription_id && !["canceled", "incomplete_expired"].includes(st) ? `<button class="pri" id="portal">Manage billing (card, invoices, cancel)</button>` : `<button class="pri" id="subscribe">Subscribe</button>`}
    <span class="msg" id="coMsg">${esc(["trial", "canceled", "incomplete", "incomplete_expired"].includes(st) ? syncPlan.note || "" : "")}</span></p>
    <h3>Invite links</h3>
    <p class="note">Send a crew link by text or email. Whoever opens it and creates an account joins ${esc(company.name)} as crew, already approved. Turn a link off when you don't need it any more.</p>
    <div id="invList">${live.map(i => `<div class="inv"><span class="tag">${i.role === "office" ? "Office" : "Crew"}</span><code>${esc(inviteUrl(i.code))}</code><small class="note">${i.uses} joined${i.max_uses ? " of " + i.max_uses : ""}${i.expires_at ? " · until " + esc(new Date(i.expires_at).toLocaleDateString("en-US", {month:"short", day:"numeric"})) : ""}</small><button data-copy="${esc(i.code)}">Copy</button><button data-revoke="${esc(i.code)}">Turn off</button></div>`).join("") || `<p class="note">No invite links yet.</p>`}</div>
    <p class="row"><button id="invCrew">New crew invite link</button><button id="invOffice">New office invite link (one person, 7 days)</button><span class="msg" id="invMsg"></span></p></div>`;
}
function wireCompany() {
  if (!company) return;
  $("saveCo").onclick = async () => { const name = $("co-name").value.trim(); if (!name) return;
    const {error} = await sb.from("companies").update({name}).eq("id", company.id); $("coMsg").textContent = error ? error.message : "Saved";
    if (!error) { company.name = name; store.set("ct-company", company); companyBanner(); } };
  $("subscribe")?.addEventListener("click", () => payPage("create-checkout", $("coMsg")));
  $("portal")?.addEventListener("click", () => payPage("billing-portal", $("coMsg")));
  const make = async row => { const {error} = await sb.from("invites").insert(row); if (error) $("invMsg").textContent = error.message; else renderSetup(); };
  $("invCrew").onclick = () => make({role:"crew"});
  $("invOffice").onclick = () => make({role:"office", max_uses:1, expires_at:new Date(Date.now() + 7 * 86400000).toISOString()});
  $("invList").onclick = async e => { const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.copy) { try { await navigator.clipboard.writeText(inviteUrl(b.dataset.copy)); b.textContent = "Copied"; } catch (x) { prompt("Copy this link:", inviteUrl(b.dataset.copy)); } }
    if (b.dataset.revoke && await ask("Turn off this invite link? Anyone who already joined keeps their account.", "Turn off")) { const {error} = await sb.from("invites").update({revoked:true}).eq("code", b.dataset.revoke); if (error) alert(error.message); else renderSetup(); } };
}
// Back from the payment page: Stripe tells the database a few seconds later, so check a few times.
async function syncPlan() {
  if (!company || !isOffice() || company.status === "comped") return;
  try { const r = await sb.functions.invoke("create-checkout", {body:{sync:true}}); syncPlan.note = r.data?.note || r.data?.error || "";
    if (r.error) { try { syncPlan.note = "Plan check: " + ((await r.error.context.json()).error || r.error.message); } catch (x) { syncPlan.note = "Plan check: " + r.error.message; } } } catch (e) {}
  const {data} = await sb.from("companies").select("*").eq("id", company.id).maybeSingle();
  if (data) { company = data; store.set("ct-company", data); companyBanner(); }
}
async function afterPaid() {
  history.replaceState(null, "", location.pathname + location.hash);
  for (let i = 0; i < 6; i++) { await syncPlan(); const {data} = await sb.from("companies").select("*").eq("id", company.id).maybeSingle();
    if (data) { company = data; store.set("ct-company", data); companyBanner(); if (["active", "trialing"].includes(data.status)) break; }
    await new Promise(r => setTimeout(r, 2500)); }
  if (location.hash === "#setup") renderSetup();
}

// ---------- setup (office) ----------
let selBook = null, showFormer = false, showDoneProj = false;
async function renderSetup() {
  await Promise.all([loadRef(), syncPlan()]);
  const s = S(), el = $("setupOut");
  const {data:people} = await sb.from("profiles").select("*").order("created_at");
  const assignReady = ref.typesReady && !(await sb.from("projects").select("crew_ids").limit(1)).error;
  const crewLogins = (people || []).filter(x => x.role === "crew");
  const crewPick = p => { const sel = p.crew_ids || [];
    const label = sel.length ? crewLogins.filter(x => sel.includes(x.id)).map(x => x.name).join(", ") || sel.length + " crew" : "All crews";
    return `<td><details class="crewpick" data-k="crew_ids"><summary>${esc(label)}</summary>${crewLogins.map(x => `<label><input type="checkbox" value="${esc(x.id)}"${sel.includes(x.id) ? " checked" : ""}> ${esc(x.name)}</label>`).join("") || `<p class="note">No crew logins yet.</p>`}<p class="note">None ticked = all crews.</p></details></td>`; };
  if (!ref.books.some(b => b.id === selBook)) selBook = ref.books[0]?.id || null;
  const bk = ref.books.find(b => b.id === selBook);
  const bookPrices = ref.prices.filter(p => !ref.typesReady || p.book_id === selBook).sort((a, b) => a.sort - b.sort);
  const modeSel = (v, inherit) => `<select data-k="split_mode" aria-label="Split"><option value="">Same as ${esc(inherit)}</option>${MODES.map(([k, l]) => `<option value="${k}"${k === v ? " selected" : ""}>${l}</option>`).join("")}</select>`;
  const projRow = p => { const b = bookOf(p.book_id), inh = k => blankish(b[k]) ? s[k] : b[k];
    const on = p.active !== false;
    return `<tr data-id="${esc(p.id || "")}" data-active="${on ? 1 : 0}"${on || showDoneProj ? "" : " hidden"}${on ? "" : ' class="former"'}><td style="width:130px"><input data-k="number" value="${esc(p.number || "")}" aria-label="Project number"></td><td><input data-k="name" value="${esc(p.name || "")}" aria-label="Name"></td><td><input data-k="city" value="${esc(p.city || "")}" aria-label="City"></td><td><select data-k="book_id" aria-label="Project type">${ref.books.map(b => `<option value="${esc(b.id)}"${b.id === p.book_id ? " selected" : ""}>${esc(b.name)}</option>`).join("")}</select></td>`
    + (rulesReady() ? `<td><input data-k="crew_pct" type="number" step="0.1" placeholder="${esc(inh("crew_pct"))}" value="${esc(p.crew_pct ?? "")}" aria-label="Crew pool %"></td><td><input data-k="retainer_pct" type="number" step="0.1" placeholder="${esc(inh("retainer_pct"))}" value="${esc(p.retainer_pct ?? "")}" aria-label="Retainer %"></td><td><input data-k="day_deduct" type="number" step="1" placeholder="${esc(inh("day_deduct"))}" value="${esc(p.day_deduct ?? "")}" aria-label="Per day deduction"></td><td>${modeSel(p.split_mode, "type")}</td>` : "")
    + (ref.ratesReady ? `<td><select data-k="pay_mode" aria-label="Pay"><option value="">Same as type${blankish(b.pay_mode) ? "" : " (" + (b.pay_mode === "hourly" ? "hourly" : "%") + ")"}</option><option value="production"${p.pay_mode === "production" ? " selected" : ""}>Production %</option><option value="hourly"${p.pay_mode === "hourly" ? " selected" : ""}>Hourly</option></select></td>` : "")
    + (assignReady ? crewPick(p) : "")
    + `<td>${!p.id ? `<button type="button" data-rmnewproj>Remove</button>` : on ? `<button type="button" data-rmproj="${esc(p.id)}">Remove</button>` : `<button type="button" data-backproj="${esc(p.id)}">Bring back</button>`}</td></tr>`; };
  const coHTML = await companyCard();
  el.innerHTML = coHTML + `<div class="card"><h2>Money rules</h2><div class="grid">
    <label>Crew pool, % of billed<input id="s-crew" type="number" step="0.1" value="${esc(s.crew_pct)}"></label>
    <label>$ off per day, for projects that don't set their own<input id="s-day" type="number" step="1" value="${esc(s.day_deduct)}"></label>
    <label>Retainer, % of billed<input id="s-ret" type="number" step="0.1" value="${esc(s.retainer_pct)}"></label>
    <label>Week starts on<select id="s-ws">${["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"].map((d, i) => `<option value="${i}"${i == s.week_start ? " selected" : ""}>${d}</option>`).join("")}</select></label>
    <label>How the crew pool is split<select id="s-mode">${MODES.map(([v, l]) => `<option value="${v}"${v === s.split_mode ? " selected" : ""}>${l}</option>`).join("")}</select></label>
  </div><p class="row"><button class="pri" id="saveSettings">Save rules</button><span class="msg" id="setMsg"></span></p></div>
  <div class="card"><h2>Crew list <small>names show on every phone's Who worked list</small></h2><div class="scroll"><table><thead><tr><th>Name</th><th class="n">Share %</th>${ref.ratesReady ? `<th class="n">Hourly rate $</th>` : ""}<th>Extra</th><th></th></tr></thead><tbody id="memRows">
    ${ref.members.map(m => `<tr data-id="${esc(m.id)}" data-active="${m.active ? 1 : 0}"${m.active || showFormer ? "" : " hidden"}${m.active ? "" : ' class="former"'}><td><input data-k="name" value="${esc(m.name)}" aria-label="Name"></td><td style="width:100px"><input data-k="pct" type="number" step="0.1" value="${esc(m.pct)}" aria-label="Share"></td>${ref.ratesReady ? `<td style="width:120px"><input data-k="rate" type="number" step="0.01" min="0" value="${esc((ref.rates || {})[m.id] ?? "")}" placeholder="0.00" aria-label="Hourly rate"></td>` : ""}<td><input type="checkbox" data-k="extra"${m.extra ? " checked" : ""} aria-label="Extra"></td><td>${m.active ? `<button type="button" data-rmmem="${esc(m.id)}">Remove</button>` : `<button type="button" data-backmem="${esc(m.id)}">Bring back</button>`}</td></tr>`).join("")}</tbody></table></div>
    ${ref.ratesReady ? `<p class="note">Hourly rate is used only on projects set to "Crew paid by: Hourly". Crews never see rates.</p>` : ""}
    <p class="note">Remove takes someone off every phone's Who worked list. Their past tickets and pay stay as they were.${ref.members.some(m => !m.active) ? ` <button type="button" class="link" id="showFormer">${showFormer ? "Hide" : "Show"} former crew (${ref.members.filter(m => !m.active).length})</button>` : ""}</p>
    <p class="row"><button id="addMem">Add person</button><button class="pri" id="saveMem">Save crew list</button><span class="msg" id="memMsg"></span></p></div>
  <div class="card" id="typesCard">${ref.typesReady ? `<h2>Project types and prices <small>each type has its own codes and prices</small></h2>
    <div class="row"><label style="flex:1">Project type<select id="bkSel">${ref.books.map(b => `<option value="${esc(b.id)}"${b.id === selBook ? " selected" : ""}>${esc(b.name)}${b.active ? "" : " (inactive)"}</option>`).join("")}</select></label><button id="newBook">New project type</button></div>
    ${bk ? `<div class="grid"><label>Name<input id="bk-name" value="${esc(bk.name)}"></label>
      <label>Ticket layout<select id="bk-form"><option value="underground"${bk.form === "underground" ? " selected" : ""}>Underground (runs, reels, manholes)</option><option value="simple"${bk.form === "simple" ? " selected" : ""}>Simple (code and quantity lines)</option></select></label>
      <label>Crew pool % <small>blank = ${esc(s.crew_pct)}</small><input id="bk-crew" type="number" step="0.1" value="${esc(bk.crew_pct ?? "")}"></label>
      <label>Retainer % <small>blank = ${esc(s.retainer_pct)}</small><input id="bk-ret" type="number" step="0.1" value="${esc(bk.retainer_pct ?? "")}"></label>
      ${rulesReady() ? `<label>$ off crew pool per day <small>blank = ${esc(s.day_deduct)}</small><input id="bk-day" type="number" step="1" value="${esc(bk.day_deduct ?? "")}"></label>
      <label>Crew pay split<select id="bk-mode"><option value="">Same as Money rules</option>${MODES.map(([k, l]) => `<option value="${k}"${k === bk.split_mode ? " selected" : ""}>${l}</option>`).join("")}</select></label>` : ""}
      ${ref.ratesReady ? `<label>Crew paid by<select id="bk-pay"><option value=""${!bk.pay_mode ? " selected" : ""}>Production %</option><option value="hourly"${bk.pay_mode === "hourly" ? " selected" : ""}>Hourly</option></select></label>` : ""}
      <label style="display:flex;gap:8px;align-items:center;padding-top:22px"><input type="checkbox" id="bk-active"${bk.active ? " checked" : ""}> Active</label></div>` : ""}
    <div class="scroll"><table><thead><tr><th>Code</th><th>Description</th><th>Unit</th><th class="n">Price</th><th></th></tr></thead><tbody id="priceRows">
    ${bookPrices.map(p => `<tr data-prid="${esc(p.id || "")}" data-code="${esc(p.code)}"><td><b>${esc(p.code)}</b></td><td><input data-k="description" value="${esc(p.description)}" aria-label="Description"></td><td style="width:80px"><input data-k="unit" value="${esc(p.unit)}" aria-label="Unit"></td><td style="width:110px"><input data-k="price" type="number" step="0.01" value="${esc(p.price)}" aria-label="Price"></td><td><button class="x" data-rmprice="${esc(p.id || "")}" aria-label="Remove code">✕</button></td></tr>`).join("")}</tbody></table></div>
    <p class="note">New tickets use these prices. Saved tickets keep the prices they were saved with.</p>
    <p class="row"><input id="newCode" placeholder="New code, e.g. V320" style="max-width:200px"><button id="addPrice">Add code</button><button class="pri" id="savePrices">Save project type and prices</button><span class="msg" id="priceMsg"></span></p>`
    : `<h2>Project types</h2><p class="warn">Run the database update <code>supabase/002_project_types.sql</code> in Supabase to turn on project types and the project list.</p>`}</div>
  ${ref.typesReady ? `<div class="card"><h2>Projects <small>crews pick these on the ticket</small></h2><div class="scroll"><table><thead><tr><th>Project #</th><th>Name</th><th>City / town</th><th>Project type</th>${rulesReady() ? "<th>Crew pool %</th><th>Retainer %</th><th>$ off per day</th><th>Crew pay split</th>" : ""}${ref.ratesReady ? "<th>Crew paid by</th>" : ""}${assignReady ? "<th>Crews who can use it</th>" : ""}<th></th></tr></thead><tbody id="projRows">
    ${ref.projects.map(p => projRow(p)).join("")}</tbody></table></div>
    <p class="note">${rulesReady() ? "Leave a money box blank to use the project type's setting (shown in grey), which falls back to Money rules at the top." : "Run the database update <code>supabase/003_project_money_rules.sql</code> to set crew %, retainer, day deduction and pay split for each project."}</p>
    <p class="note">Remove a project when the job is finished. It comes off the crews' Project # list, and its tickets, billing and pay history stay.${ref.projects.some(p => p.active === false) ? ` <button type="button" class="link" id="showDoneProj">${showDoneProj ? "Hide" : "Show"} removed projects (${ref.projects.filter(p => p.active === false).length})</button>` : ""}</p>
    <p class="row"><button id="addProj">Add project</button><button class="pri" id="saveProj">Save projects</button><span class="msg" id="projMsg"></span></p></div>` : ""}
  <div class="card"><h2>People with access</h2><div class="scroll"><table><thead><tr><th>Name</th><th>Login</th><th>Role</th><th>Access</th></tr></thead><tbody>
    ${(people || []).map(p => `<tr data-pid="${esc(p.id)}"><td>${esc(p.name)}</td><td>${esc(emailToLogin(p.email))}</td><td><select data-k="role"${p.id === user.id ? " disabled" : ""}><option value="crew"${p.role === "crew" ? " selected" : ""}>Crew</option><option value="office"${p.role === "office" ? " selected" : ""}>Office</option></select></td><td>${p.id === user.id ? "You" : p.approved ? `<button type="button" data-access="${esc(p.id)}" data-on="0">Remove access</button>${ref.merged && p.id !== company?.owner_id ? ` <button type="button" data-newpw="${esc(p.id)}">New password</button>` : ""}` : `<span class="warn">No access</span> <button type="button" data-access="${esc(p.id)}" data-on="1">Give access</button>`}</td></tr>`).join("")}</tbody></table></div>
    ${ref.merged ? `<h3 id="lgTitle">Add a person or crew</h3><form id="lgForm" autocomplete="off"><div class="grid">
      <label id="lgNameW">Name<input id="lgName" placeholder="North Crew"></label><label id="lgUserW">Username or email<input id="lgUser" placeholder="northcrew" autocapitalize="none" autocorrect="off" spellcheck="false"></label>
      <label>Password<input id="lgPass" value="${esc(suggestPassword())}" minlength="8" autocapitalize="none" autocorrect="off" spellcheck="false" required></label>
      <label id="lgRoleW">Role<select id="lgRole"><option value="crew">Crew</option><option value="office">Office</option></select></label></div>
      <p class="row"><button class="pri" id="lgGo">Make the login</button><button type="button" id="lgCancel" hidden>Cancel</button><span class="msg" id="lgMsg"></span></p></form><pre id="lgOut" hidden></pre>` : ""}
    <p class="note">${company ? "People who join with an invite link show up here already approved. Remove access when someone leaves: they're signed out of your company and can't see or send anything, and their past tickets stay." : "Crew members create their own account in the app, then show up here. Click Give access so they can send tickets."} Crew only see their own tickets and never see prices or pay.</p></div>`;
  wireCompany();
  if ($("lgForm")) {
    let member = null;  // set: a new password for this person, instead of a new login
    const mode = p => { member = p; for (const k of ["lgNameW", "lgUserW", "lgRoleW"]) $(k).hidden = !!p; $("lgCancel").hidden = !p; $("lgOut").hidden = true; $("lgMsg").textContent = "";
      $("lgTitle").textContent = p ? "New password for " + p.name : "Add a person or crew"; $("lgGo").textContent = p ? "Set the password" : "Make the login"; $("lgPass").value = suggestPassword(); };
    el.querySelectorAll("[data-newpw]").forEach(b => b.onclick = () => { mode(people.find(p => p.id === b.dataset.newpw)); $("lgPass").focus(); });
    $("lgCancel").onclick = () => mode(null);
    $("lgForm").onsubmit = async e => { e.preventDefault();
      const name = member ? member.name : $("lgName").value.trim(), typed = member ? emailToLogin(member.email) : $("lgUser").value.trim(), password = $("lgPass").value, email = loginToEmail(typed);
      if (!name || !typed) return $("lgMsg").textContent = "Fill in the name and the username.";
      if (!/^[\w.+-]+@[^\s@]+\.[^\s@]+$/.test(email)) return $("lgMsg").textContent = "Use letters and numbers for the username, or a full email address.";
      $("lgGo").disabled = true; $("lgMsg").textContent = "Working…";
      const {error} = await sb.functions.invoke("crew-logins", {body:member ? {action:"set_password", member:member.id, password} : {action:"add_person", name, email, password, role:$("lgRole").value}});
      let why = error?.message; try { if (error?.context?.json) why = (await error.context.json()).error || why; } catch (x) {}
      if (error) { $("lgGo").disabled = false; return $("lgMsg").textContent = why; }
      await renderSetup();
      $("lgOut").hidden = false; $("lgOut").textContent = `LineworX login for ${name}\n${location.origin + location.pathname}\nUsername: ${emailToLogin(email)}\nPassword: ${password}`; $("lgMsg").textContent = "Done. Hand this out; the password won't be shown again."; $("lgOut").scrollIntoView({block:"center"}); };
  }
  $("saveSettings").onclick = async () => { const v = {crew_pct:+$("s-crew").value || 0, day_deduct:+$("s-day").value || 0, retainer_pct:+$("s-ret").value || 0, week_start:+$("s-ws").value, split_mode:$("s-mode").value, updated_at:new Date().toISOString()};
    const {error} = await (company ? sb.from("settings").update(v).eq("company_id", company.id) : sb.from("settings").update(v).eq("id", 1)); $("setMsg").textContent = error ? error.message : "Saved"; if (!error) { await loadRef(); weekStart = null; } };
  $("addMem").onclick = () => $("memRows").insertAdjacentHTML("beforeend", `<tr data-id="" data-active="1"><td><input data-k="name" placeholder="Name" aria-label="Name"></td><td><input data-k="pct" type="number" step="0.1" value="0" aria-label="Share"></td>${ref.ratesReady ? `<td><input data-k="rate" type="number" step="0.01" min="0" placeholder="0.00" aria-label="Hourly rate"></td>` : ""}<td><input type="checkbox" data-k="extra" aria-label="Extra"></td><td><button type="button" data-rmnew>Remove</button></td></tr>`);
  $("saveMem").onclick = async () => { const rows = [...$("memRows").children].map((tr, i) => { const g = k => tr.querySelector(`[data-k=${k}]`);
      const r = {name:g("name").value.trim(), pct:+g("pct").value || 0, extra:g("extra").checked, active:tr.dataset.active === "1", sort:i + 1}; if (tr.dataset.id) r.id = tr.dataset.id;
      return {r, rate:g("rate") ? g("rate").value : null}; }).filter(x => x.r.name);
    const ins = rows.filter(x => !x.r.id), upd = rows.filter(x => x.r.id); let err = null;
    if (upd.length) err = (await sb.from("members").upsert(upd.map(x => x.r))).error;
    if (!err && ins.length) { const res = await sb.from("members").insert(ins.map(x => x.r)).select(); err = res.error; if (!err) ins.forEach((x, k) => x.r.id = res.data?.[k]?.id); }
    if (!err && ref.ratesReady) { const rr = rows.filter(x => x.r.id && x.rate !== null && x.rate !== "").map(x => ({member_id:x.r.id, hourly_rate:+x.rate || 0}));
      if (rr.length) err = (await sb.from("member_rates").upsert(rr)).error; }
    $("memMsg").textContent = err ? err.message : "Saved. Phones pick it up next time they open the app."; if (!err) renderSetup(); };
  if (ref.typesReady) {
  $("bkSel").onchange = e => { selBook = e.target.value; renderSetup(); };
  $("newBook").onclick = async () => { const name = prompt("Name of the new project type (for example: Aerial, Fiber splicing)"); if (!name) return;
    const copy = selBook && confirm("Start it with a copy of the codes and prices from \"" + (bk?.name || "") + "\"? (Cancel = start empty)");
    const {data, error} = await sb.from("price_books").insert({name:name.trim(), form:copy ? bk.form : "simple", sort:ref.books.length + 1}).select().single();
    if (error) return alert(error.message);
    if (copy) { const rows = bookPrices.map(p => ({book_id:data.id, code:p.code, description:p.description, unit:p.unit, price:p.price, sort:p.sort})); if (rows.length) { const r = await sb.from("prices").insert(rows); if (r.error) alert(r.error.message); } }
    selBook = data.id; renderSetup(); };
  $("addPrice").onclick = async () => { const code = $("newCode").value.trim().toUpperCase(); if (!code) return;
    const {error} = await sb.from("prices").insert({code, book_id:selBook, sort:bookPrices.length + 1}); $("priceMsg").textContent = error ? error.message : "Added"; if (!error) renderSetup(); };
  $("priceRows").onclick = async e => { const b = e.target.closest("[data-rmprice]"); if (!b) return; if (!confirm("Remove this code from this project type? Saved tickets keep it.")) return;
    const {error} = await sb.from("prices").delete().eq("id", b.dataset.rmprice); if (error) alert(error.message); else renderSetup(); };
  $("savePrices").onclick = async () => {
    const bv = {name:$("bk-name").value.trim() || bk.name, form:$("bk-form").value, crew_pct:$("bk-crew").value === "" ? null : +$("bk-crew").value, retainer_pct:$("bk-ret").value === "" ? null : +$("bk-ret").value, active:$("bk-active").checked};
    if (rulesReady()) { bv.day_deduct = $("bk-day").value === "" ? null : +$("bk-day").value; bv.split_mode = $("bk-mode").value || null; }
    if (ref.ratesReady) bv.pay_mode = $("bk-pay").value || null;
    let {error} = await sb.from("price_books").update(bv).eq("id", selBook);
    if (!error) { const rows = [...$("priceRows").children].map(tr => { const g = k => tr.querySelector(`[data-k=${k}]`).value; const old = bookPrices.find(p => p.id === tr.dataset.prid);
        return {id:tr.dataset.prid, book_id:selBook, code:tr.dataset.code, description:g("description"), unit:g("unit").trim(), price:+g("price") || 0, sort:old?.sort || 0}; });
      if (rows.length) error = (await sb.from("prices").upsert(rows)).error; }
    $("priceMsg").textContent = error ? error.message : "Saved"; if (!error) await loadRef(); };
  $("addProj").onclick = () => { $("projRows").insertAdjacentHTML("beforeend", projRow({book_id:selBook, active:true})); $("projRows").lastElementChild.querySelector("input").focus(); };
  $("projRows").addEventListener("click", async e => { const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.rmnewproj != null) return b.closest("tr").remove();
    const id = b.dataset.rmproj || b.dataset.backproj; if (!id) return; const num = ref.projects.find(x => x.id === id)?.number || "this project";
    if (b.dataset.rmproj && !(await ask(`Remove project ${num}? Crews won't be able to pick it any more. Its tickets, billing and pay history stay. You can bring it back later.`, "Remove"))) return;
    const {error} = await sb.from("projects").update({active:!!b.dataset.backproj}).eq("id", id); if (error) return alert(error.message); renderSetup(); });
  $("showDoneProj")?.addEventListener("click", () => { showDoneProj = !showDoneProj; renderSetup(); });
  $("saveProj").onclick = async () => { const rows = [...$("projRows").children].map(tr => { const g = k => tr.querySelector(`[data-k=${k}]`);
      const r = {number:g("number").value.trim(), name:g("name").value.trim(), city:g("city").value.trim(), book_id:g("book_id").value, active:tr.dataset.active !== "0"};
      if (rulesReady()) { for (const k of ["crew_pct", "retainer_pct", "day_deduct"]) r[k] = g(k).value === "" ? null : +g(k).value; r.split_mode = g("split_mode").value || null; }
      if (ref.ratesReady) r.pay_mode = g("pay_mode").value || null;
      if (assignReady) { const ids = [...g("crew_ids").querySelectorAll("input:checked")].map(x => x.value); r.crew_ids = ids.length ? ids : null; }
      if (tr.dataset.id) r.id = tr.dataset.id; return r; }).filter(r => r.number);
    const ins = rows.filter(r => !r.id), upd = rows.filter(r => r.id); let err = null;
    if (upd.length) err = (await sb.from("projects").upsert(upd)).error; if (!err && ins.length) err = (await sb.from("projects").insert(ins)).error;
    $("projMsg").textContent = err ? (/duplicate/i.test(err.message) ? "That project # is already on the list." : err.message) : "Saved"; if (!err) renderSetup(); };
  }
  $("memRows").addEventListener("click", async e => { const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.rmnew != null) return b.closest("tr").remove();
    const id = b.dataset.rmmem || b.dataset.backmem; if (!id) return; const name = ref.members.find(m => m.id === id)?.name || "this person";
    if (b.dataset.rmmem && !(await ask(`Remove ${name} from the crew list? They come off the Who worked list on every phone. Their past tickets and pay don't change.`, "Remove"))) return;
    const {error} = await sb.from("members").update({active:!!b.dataset.backmem}).eq("id", id); if (error) return alert(error.message); renderSetup(); });
  $("showFormer")?.addEventListener("click", () => { showFormer = !showFormer; renderSetup(); });
  el.querySelectorAll("[data-access]").forEach(b => b.onclick = async () => { const on = b.dataset.on === "1", name = b.closest("tr").children[0].textContent;
    if (!on && !(await ask(`Remove ${name}'s access? They won't be able to see or send tickets for your company. Their past tickets stay. You can give access back later.`, "Remove access"))) return;
    const {error} = await sb.from("profiles").update({approved:on}).eq("id", b.dataset.access); if (error) return alert(error.message); renderSetup(); });
  el.querySelectorAll("[data-pid] [data-k]").forEach(i => i.onchange = async () => { const id = i.closest("tr").dataset.pid; const v = i.type === "checkbox" ? i.checked : i.value;
    const {error} = await sb.from("profiles").update({[i.dataset.k]:v}).eq("id", id); if (error) alert(error.message); });
}

// ---------- import a rate sheet (office) ----------
// Reads Excel (.xlsx), CSV or PDF in the browser, finds code / description / unit / price on each row,
// shows them for checking, then saves them as a project type's prices.
let imp = null;  // {name, rows:[{on, code, description, unit, price}]}
const loadScript = src => new Promise((ok, no) => { const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = () => no(new Error("couldn't load " + src)); document.head.appendChild(s); });
function parseCSV(text) {
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) { const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; continue; }
    if (c === '"') q = true; else if (c === "," || c === "\t") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c; }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
async function rowsFromPDF(file) {
  const pdfjs = await import(new URL("vendor/pdfjs/pdf.min.mjs", location.href).href);
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("vendor/pdfjs/pdf.worker.min.mjs", location.href).href;
  const doc = await pdfjs.getDocument({data:new Uint8Array(await file.arrayBuffer())}).promise, out = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const items = (await (await doc.getPage(n)).getTextContent()).items.filter(it => it.str && it.str.trim());
    const lines = [];  // group text by height on the page, then left to right
    for (const it of items) { const y = it.transform[5]; let L = lines.find(l => Math.abs(l.y - y) < 3); if (!L) lines.push(L = {y, parts:[]}); L.parts.push({x:it.transform[4], w:it.width, s:it.str}); }
    lines.sort((a, b) => b.y - a.y).forEach(L => { L.parts.sort((a, b) => a.x - b.x); const cells = []; let end = -1e9;
      for (const p of L.parts) { if (cells.length && p.x - end < 6) cells[cells.length - 1] += (p.x - end > 1.5 ? " " : "") + p.s; else cells.push(p.s); end = p.x + p.w; }
      out.push(cells.map(c => c.trim()).filter(Boolean)); });
  }
  return out;
}
// The weekly billing template: week sheets start with "Date" and "Codes", and the rate list is in columns J, K, R and S of another sheet.
function templateRates(sheets) {
  const is = (v, w) => String(v ?? "").trim().toLowerCase() === w;
  if (!sheets.some(d => is(d[0]?.[0], "date") && is(d[1]?.[0], "codes"))) return null;
  const lists = sheets.map(d => d.filter(r => isCode(r[9]) && typeof r[17] === "number").map(r => [r[9], r[10], r[18], r[17]])).sort((a, b) => b.length - a.length);
  return lists[0].length ? [["Code", "Description", "Unit", "Price"], ...lists[0]] : null;
}
async function readRows(file) {
  const ext = file.name.toLowerCase().split(".").pop();
  if (ext === "csv" || ext === "txt") return parseCSV(await file.text());
  if (ext === "pdf") return rowsFromPDF(file);
  if (ext === "xlsx") { if (!window.readXlsxFile) await loadScript("vendor/read-excel-file.min.js");
    const sheets = await window.readXlsxFile(file, {worker:false}); if (!(Array.isArray(sheets) && sheets[0] && sheets[0].data)) return sheets;
    return templateRates(sheets.map(s => s.data)) || sheets.flatMap(s => s.data); }
  if (ext === "xls") throw new Error("Old .xls files can't be read. In Excel, use File → Save As → Excel Workbook (.xlsx), then pick that file.");
  throw new Error("Pick an .xlsx, .csv or .pdf file.");
}
const UNITS = {FT:"FT", LF:"FT", FOOT:"FT", FEET:"FT", EA:"EA", EACH:"EA", HR:"HR", HRS:"HR", HOUR:"HR", HOURS:"HR", DAY:"DAY", DAYS:"DAY", MI:"MI", MILE:"MI", SF:"SF", SY:"SY", CY:"CY", LS:"LS", LOT:"LS", JOB:"JOB", SET:"SET", PR:"PR", PAIR:"PR", WK:"WK", WEEK:"WK", MO:"MO", TON:"TON", GAL:"GAL", LB:"LB", POLE:"EA", SPAN:"SPAN", CT:"CT", UNIT:"EA"};
const moneyVal = v => { if (typeof v === "number") return v; const m = String(v ?? "").trim().match(/^\(?\$?\s*(-?[\d,]*\.?\d+)\)?$/); return m ? +m[1].replace(/,/g, "") : null; };
const isCode = v => { const s = String(v ?? "").trim(); return s.length <= 14 && /\d/.test(s) && /^[A-Z0-9][A-Z0-9.\-\/]*$/i.test(s) && !/^\$/.test(s) && !(/^\d+(\.\d+)?$/.test(s) && s.includes(".")); };
const HEAD = {code:/^(code|item|item ?(#|no\.?|number)|unit code|billing code|cu|cpr|task|line ?item)$/i, description:/desc|description|work|task description|item description/i, unit:/^(unit|units|uom|u\/m|unit of measure|measure)$/i, price:/price|rate|pay|amount|cost|\$/i};
function findItems(rows) {
  rows = rows.map(r => (r || []).map(c => c instanceof Date ? "" : c === null || c === undefined ? "" : typeof c === "number" ? c : String(c).trim()));
  // A header row (Code / Description / Unit / Price) tells us exactly which column is which.
  let map = null, start = 0;
  for (let i = 0; i < Math.min(rows.length, 40) && !map; i++) { const m = {};
    rows[i].forEach((c, k) => { if (typeof c !== "string" || !c) return; for (const [f, re] of Object.entries(HEAD)) if (m[f] === undefined && re.test(c)) { m[f] = k; break; } });
    if (m.code !== undefined && m.price !== undefined) { map = m; start = i + 1; } }
  const items = [];
  for (const r of rows.slice(start)) {
    const cells = r.filter(c => c !== ""); if (cells.length < 2) continue;
    let code, description = "", unit = "", price = null;
    if (map && r.length > Math.max(...Object.values(map))) {
      code = r[map.code]; price = moneyVal(r[map.price]); description = map.description !== undefined ? String(r[map.description]) : ""; unit = map.unit !== undefined ? String(r[map.unit]) : "";
      if (!isCode(code)) code = null;
    }
    if (!code) {  // no usable header: work it out from what each cell looks like
      const ci = cells.findIndex(isCode); if (ci < 0) continue; code = cells[ci];
      let pi = -1; for (let k = cells.length - 1; k > ci; k--) if (moneyVal(cells[k]) !== null) { pi = k; break; }
      price = pi >= 0 ? moneyVal(cells[pi]) : null;
      const ui = cells.findIndex((c, k) => k !== ci && k !== pi && UNITS[String(c).toUpperCase().replace(/\.$/, "")]);
      unit = ui >= 0 ? String(cells[ui]) : "";
      description = cells.filter((c, k) => k !== ci && k !== pi && k !== ui && moneyVal(c) === null).join(" ");
    }
    code = String(code).trim().toUpperCase(); unit = String(unit || "").trim().toUpperCase().replace(/\.$/, ""); unit = UNITS[unit] || unit.slice(0, 6);
    items.push({code, description:String(description || "").trim().replace(/\s+/g, " "), unit, price, on:price !== null && price >= 0});
  }
  const seen = new Map(); items.forEach(it => seen.set(it.code, it));  // the same code twice: keep the last one
  return [...seen.values()];
}
function renderImport() {
  if (!isOffice()) return;
  $("impFile").onchange = async e => { const f = e.target.files[0]; if (!f) return; $("impMsg").textContent = "Reading " + f.name + "…"; $("impOut").innerHTML = "";
    try { const rows = await readRows(f); const items = findItems(rows); imp = {name:f.name.replace(/\.[^.]+$/, ""), rows:items};
      $("impMsg").textContent = items.length ? `Found ${items.length} code${items.length === 1 ? "" : "s"} in ${f.name}. Check them below.` : "No codes with prices were found in that file. If it's a scanned PDF (a picture of a page), it has no text to read: ask for the Excel or a text PDF.";
      drawImport(); } catch (err) { console.error(err); $("impMsg").textContent = "Couldn't read that file: " + err.message; } };
  if (imp) drawImport();
}
function drawImport() {
  if (!imp || !imp.rows.length) { $("impOut").innerHTML = ""; return; }
  const on = imp.rows.filter(r => r.on).length;
  $("impOut").innerHTML = `<div class="card"><h2>Check the codes <small>${on} of ${imp.rows.length} ticked</small></h2>
    <p class="note">Fix anything that came across wrong, and untick rows you don't want. Unticked rows aren't saved.</p>
    <p class="row"><button type="button" id="impAll">Tick all</button><button type="button" id="impNone">Untick all</button></p>
    <div class="scroll"><table><thead><tr><th></th><th>Code</th><th>Description</th><th>Unit</th><th class="n">Pays ($)</th></tr></thead><tbody id="impRows">
    ${imp.rows.map((r, i) => `<tr data-i="${i}"${r.on ? "" : ' class="former"'}><td><input type="checkbox" data-f="on"${r.on ? " checked" : ""} aria-label="Import this row"></td><td style="width:120px"><input data-f="code" value="${esc(r.code)}" aria-label="Code"></td><td><input data-f="description" value="${esc(r.description)}" aria-label="Description"></td><td style="width:80px"><input data-f="unit" value="${esc(r.unit)}" aria-label="Unit"></td><td style="width:120px"><input data-f="price" type="number" step="0.0001" value="${esc(r.price ?? "")}" aria-label="Pays"></td></tr>`).join("")}</tbody></table></div></div>
  <div class="card"><h2>Save to</h2><div class="grid">
    <label>Project type<select id="impBook"><option value="">New project type…</option>${ref.books.map(b => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join("")}</select></label>
    <label id="impNameWrap">New project type name<input id="impName" value="${esc(imp.name)}"></label>
    <label id="impFormWrap">Ticket layout<select id="impForm"><option value="simple">Simple (code and quantity lines)</option><option value="underground">Underground (runs, reels, manholes)</option></select></label>
    <label id="impUpdWrap" hidden style="display:flex;gap:8px;align-items:center;padding-top:22px"><input type="checkbox" id="impUpd" checked> Update prices for codes it already has</label>
  </div><p class="row"><button class="pri" id="impGo">Save ${on} code${on === 1 ? "" : "s"}</button><span class="msg" id="impSaveMsg"></span></p></div>`;
  const tb = $("impRows");
  tb.oninput = e => { const tr = e.target.closest("tr"), r = imp.rows[+tr.dataset.i], f = e.target.dataset.f;
    if (f === "on") { r.on = e.target.checked; tr.classList.toggle("former", !r.on); $("impGo").textContent = `Save ${imp.rows.filter(x => x.on).length} codes`; }
    else r[f] = f === "price" ? (e.target.value === "" ? null : +e.target.value) : e.target.value; };
  $("impAll").onclick = () => { imp.rows.forEach(r => r.on = true); drawImport(); };
  $("impNone").onclick = () => { imp.rows.forEach(r => r.on = false); drawImport(); };
  const swap = () => { const nw = !$("impBook").value; $("impNameWrap").hidden = $("impFormWrap").hidden = !nw; $("impUpdWrap").hidden = nw; };
  $("impBook").onchange = swap; swap();
  $("impGo").onclick = async () => {
    const pick = imp.rows.filter(r => r.on).map(r => ({...r, code:String(r.code).trim().toUpperCase()})).filter(r => r.code);
    if (!pick.length) return $("impSaveMsg").textContent = "Nothing ticked.";
    if (pick.some(r => r.price === null || isNaN(r.price))) return $("impSaveMsg").textContent = "Every ticked row needs a pay amount.";
    $("impGo").disabled = true; $("impSaveMsg").textContent = "Saving…";
    try {
      let bookId = $("impBook").value;
      if (!bookId) { const name = $("impName").value.trim() || imp.name;
        const r = await sb.from("price_books").insert({name, form:$("impForm").value, sort:ref.books.length + 1}).select().single(); if (r.error) throw r.error; bookId = r.data.id; }
      await loadRef();
      const have = ref.prices.filter(p => p.book_id === bookId), byCode = Object.fromEntries(have.map(p => [p.code, p]));
      let sort = have.reduce((m, p) => Math.max(m, +p.sort || 0), 0);
      const add = pick.filter(r => !byCode[r.code]).map(r => ({book_id:bookId, code:r.code, description:r.description, unit:r.unit || "EA", price:+r.price, sort:++sort}));
      const upd = $("impBook").value && $("impUpd").checked ? pick.filter(r => byCode[r.code]).map(r => ({id:byCode[r.code].id, book_id:bookId, code:r.code, description:r.description || byCode[r.code].description, unit:r.unit || byCode[r.code].unit, price:+r.price, sort:byCode[r.code].sort})) : [];
      if (add.length) { const r = await sb.from("prices").insert(add); if (r.error) throw r.error; }
      if (upd.length) { const r = await sb.from("prices").upsert(upd); if (r.error) throw r.error; }
      await loadRef(); selBook = bookId;
      const skipped = pick.length - add.length - upd.length;
      $("impSaveMsg").innerHTML = `Saved: ${add.length} new${upd.length ? ", " + upd.length + " updated" : ""}${skipped ? ", " + skipped + " already there and left alone" : ""}. <a href="#setup">See it in Setup</a>. Then add projects of this type under Setup → Projects.`;
    } catch (err) { $("impSaveMsg").textContent = "Couldn't save: " + err.message; }
    $("impGo").disabled = false;
  };
}

// ---------- start ----------
setNet();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
if (CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY && window.supabase) {
  sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, {auth:{persistSession:true, autoRefreshToken:true}});
  sb.auth.onAuthStateChange((ev, session) => {
    if (ev === "PASSWORD_RECOVERY") { recovering = true; setTimeout(route, 0); }
    const was = user?.id; user = session?.user || null; $("menuBtn").hidden = !user;
    if (!user) { profile = null; company = null; companyBanner(); document.body.classList.remove("is-office"); $("nav").hidden = true; route(); return; }
    if (was !== user.id) setTimeout(async () => { await loadProfile(); if (qs.get("paid") && company) afterPaid(); }, 0);
  });
  checkInvite();
} else route();
}

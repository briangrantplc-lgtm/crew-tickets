// Crew Tickets: daily tickets for crews, weekly billing and crew pay for the office.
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
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
};

// ---------- state ----------
let sb = null, user = null, profile = null;
let ref = store.get("ct-ref", {settings:null, members:[], prices:[]}); // cached so the form works offline
let outbox = store.get("ct-outbox", {});   // tickets saved on this device, not yet sent
let T = null;                               // ticket being edited
let weekStart = null;
let weekTickets = [];
const S = () => ref.settings || {crew_pct:30, retainer_pct:6.5, day_deduct:350, week_start:0, split_mode:"rescale"};
const P = () => Object.fromEntries(ref.prices.map(p => [p.code, p]));
const activeMembers = () => ref.members.filter(m => m.active).sort((a, b) => a.sort - b.sort);
const isOffice = () => profile && profile.role === "office" && profile.approved;
const CODES = {rem:[["V317","≤900 pair"],["V318",">900 pair"],["V319","Add'l simult."]], pla:[["V301","Open conduit"],["V303","Simultaneous"],["V302","Occupied"],["V304","Pull tape"]]};
const HR = ["V705B","V706B","V701B","V704B","V751","V752"];

// ---------- views ----------
function show(v) {
  document.querySelectorAll(".view").forEach(s => s.classList.toggle("on", s.id === "v-" + v));
  document.querySelectorAll("#nav a").forEach(a => a.classList.toggle("on", a.getAttribute("href") === "#" + v));
}
function route() {
  if (!sb) return show("setupneeded");
  if (!user) return show("login");
  if (!profile || !profile.approved) return show("pending");
  let v = (location.hash || "#ticket").slice(1);
  const officeOnly = ["billing", "pay", "setup"];
  if (!["ticket", "mine", ...officeOnly].includes(v) || (officeOnly.includes(v) && !isOffice())) v = "ticket";
  show(v);
  if (v === "ticket") renderTicket();
  if (v === "mine") loadMine();
  if (v === "billing" || v === "pay") loadWeek();
  if (v === "setup") renderSetup();
}
addEventListener("hashchange", route);
function setNet() { const n = Object.keys(outbox).length; $("net").textContent = (navigator.onLine ? "Online" : "Offline") + (n ? " · " + n + " waiting to send" : ""); }
addEventListener("online", () => { setNet(); flush(); });
addEventListener("offline", setNet);

function ask(text, yes) {
  return new Promise(res => { $("dlgTxt").textContent = text; $("dlgYes").textContent = yes || "OK"; $("dlg").showModal();
    $("dlgYes").onclick = () => { $("dlg").close(); res(true); }; $("dlgNo").onclick = () => { $("dlg").close(); res(false); }; });
}

// ---------- sign in ----------
let signup = false;
$("authSwap").onclick = () => { signup = !signup; $("nameWrap").hidden = !signup; $("authTitle").textContent = signup ? "Create account" : "Sign in";
  $("authBtn").textContent = signup ? "Create account" : "Sign in"; $("authSwap").textContent = signup ? "Have an account? Sign in" : "New here? Create an account"; $("authMsg").textContent = ""; };
$("authForm").onsubmit = async e => {
  e.preventDefault(); $("authMsg").textContent = "Working…";
  const email = $("aEmail").value.trim(), password = $("aPass").value;
  const r = signup ? await sb.auth.signUp({email, password, options:{data:{name:$("aName").value.trim()}}})
                   : await sb.auth.signInWithPassword({email, password});
  if (r.error) { $("authMsg").textContent = r.error.message; return; }
  if (signup && !r.data.session) { $("authMsg").textContent = "Check your email to confirm your account, then sign in."; return; }
  $("authMsg").textContent = "";
};
$("menuBtn").onclick = async () => { if (Object.keys(outbox).length && !(await ask("Some tickets haven't been sent yet. They'll stay on this device. Sign out anyway?", "Sign out"))) return; await sb.auth.signOut(); };
$("recheck").onclick = () => loadProfile();

async function loadProfile() {
  const {data, error} = await sb.from("profiles").select("*").eq("id", user.id).maybeSingle();
  if (!error) { profile = data; store.set("ct-profile", data); } else profile = store.get("ct-profile", null);
  document.body.classList.toggle("is-office", isOffice());
  $("nav").hidden = !(profile && profile.approved);
  $("mineTitle").textContent = isOffice() ? "All tickets" : "My tickets";
  if (profile && profile.approved) { await loadRef(); flush(); }
  route();
}
async function loadRef() {
  const [s, m, p] = await Promise.all([
    sb.from("settings").select("*").eq("id", 1).maybeSingle(),
    sb.from("members").select("*").order("sort"),
    sb.from("prices").select("*").order("sort")
  ]);
  if (!s.error && !m.error && !p.error) { ref = {settings:s.data, members:m.data, prices:p.data}; store.set("ct-ref", ref); }
}

// ---------- ticket form ----------
const run = () => ({street:"", print:"", smh:"", emh:"", c:{}, ft:""});
const today = () => ymd(new Date());
function blank() { return {id:uid(), date:today(), job:"", city:"", crew:store.get("ct-lastcrew", ""), roster:activeMembers().filter(m => !m.extra).map(m => m.id), rem:[run()], pla:[], reels:[""], v330:"", v399:"", hrs:[], prices:{}}; }
const cab = r => Object.values(r.c).reduce((s, v) => s + (+v || 0), 0);
function lines(t) {
  const q = {}; const add = (c, n) => { if (n > 0) q[c] = (q[c] || 0) + n; };
  for (const r of [...t.rem, ...t.pla]) for (const [c, v] of Object.entries(r.c)) add(c, (+v || 0) * (+r.ft || 0));
  add("V330", +t.v330 || 0); add("V399", +t.v399 || 0);
  for (const h of t.hrs) add(h.code, +h.hrs || 0);
  const pr = P();
  return Object.entries(q).map(([code, qty]) => { const p = pr[code] || {}; const keep = t.prices && t.prices[code];
    const price = keep ? keep.price : +p.price || 0;
    return {code, qty, price, description: keep ? keep.description : p.description || "", unit: keep ? keep.unit : p.unit || ""}; });
}
function fromRow(r) {
  const d = r.detail || {};
  return {id:r.id, date:r.date, job:r.job, city:r.city || "", crew:r.crew || "", roster:r.roster || [], rem:d.rem || [], pla:d.pla || [], reels:d.reels?.length ? d.reels : [""],
    v330:d.v330 || "", v399:d.v399 || "", hrs:d.hrs || [], prices:Object.fromEntries((r.lines || []).map(l => [l.code, l])), existing:true};
}
function toRow(t) {
  const L = lines(t);
  return {id:t.id, date:t.date, job:t.job.trim(), city:t.city.trim(), crew:t.crew.trim(), roster:t.roster,
    detail:{rem:t.rem, pla:t.pla, reels:t.reels.filter(Boolean), v330:t.v330, v399:t.v399, hrs:t.hrs},
    lines:L, total:r2(L.reduce((s, l) => s + l.qty * l.price, 0)), updated_at:new Date().toISOString()};
}
const saveDraft = () => store.set("ct-draft", T);

function runHTML(k, r, i) {
  return `<div class="run" data-k="${k}" data-i="${i}"><div class="runhd">Run ${i + 1}<button type="button" class="x" data-del="${k}" data-i="${i}">Remove</button></div>
  <div class="g2"><label>Street<input data-f="street" value="${esc(r.street)}"></label><label>Print #<input data-f="print" value="${esc(r.print)}"></label>
  <label>Start MH<input data-f="smh" value="${esc(r.smh)}"></label><label>End MH<input data-f="emh" value="${esc(r.emh)}"></label></div>
  <label>Footage (MH to MH)<input data-f="ft" type="number" inputmode="numeric" min="0" value="${esc(r.ft)}"></label>
  <p class="note">Number of cables under each code that applies.</p>
  <div class="g4">${CODES[k].map(([c, l]) => `<label>${c} <small>${l}</small><input data-code="${c}" type="number" inputmode="numeric" min="0" placeholder="0" value="${esc(r.c[c])}"></label>`).join("")}</div>
  <div class="note">Billed footage <b data-tot>${num(cab(r) * (+r.ft || 0))}</b> ft</div></div>`;
}
function renderTicket() {
  if (!T) T = store.get("ct-draft", null) || blank();
  $("tTitle").textContent = T.existing ? "Edit ticket" : "Daily ticket";
  $("t-del").hidden = !T.existing || !isOffice();
  for (const k of ["crew", "date", "city", "job", "v330", "v399"]) $("t-" + k).value = T[k] ?? "";
  const ms = activeMembers(); const extraIds = T.roster.filter(id => !ms.some(m => m.id === id));
  $("t-who").innerHTML = ms.map(m => `<label><input type="checkbox" data-m="${esc(m.id)}"${T.roster.includes(m.id) ? " checked" : ""}>${esc(m.name)}</label>`).join("")
    + extraIds.map(id => { const m = ref.members.find(x => x.id === id); return `<label><input type="checkbox" data-m="${esc(id)}" checked>${esc(m ? m.name : "Former member")}</label>`; }).join("")
    || `<p class="note">No crew list yet. The office adds names under Setup.</p>`;
  $("t-rem").innerHTML = T.rem.map((r, i) => runHTML("rem", r, i)).join("");
  $("t-pla").innerHTML = T.pla.map((r, i) => runHTML("pla", r, i)).join("");
  $("t-reels").innerHTML = T.reels.map((r, i) => `<div class="reel"><input data-reel="${i}" placeholder="Reel #" value="${esc(r)}" aria-label="Reel ${i + 1}"><button type="button" class="x" data-delreel="${i}" aria-label="Remove reel">✕</button></div>`).join("");
  $("t-hrs").innerHTML = T.hrs.map((h, i) => `<div class="line" data-hr="${i}"><label>Who / what<select data-f="code">${HR.map(c => `<option value="${c}"${h.code === c ? " selected" : ""}>${c} ${esc(P()[c]?.description || "")}</option>`).join("")}</select><input data-f="who" placeholder="Name or truck #" value="${esc(h.who)}"></label><label>Hours<input data-f="hrs" type="number" inputmode="decimal" min="0" step="0.25" value="${esc(h.hrs)}"></label><button type="button" class="x" data-delhr="${i}" aria-label="Remove line">✕</button></div>`).join("");
  totals();
}
function totals() {
  const L = lines(T), tot = L.reduce((s, l) => s + l.qty * l.price, 0);
  $("t-sum").innerHTML = L.map(l => `<tr><td><b>${esc(l.code)}</b><br><small>${esc(l.description)}</small></td><td class="n">${num(l.qty)} ${esc(l.unit)}</td><td class="n">${l.price}</td><td class="n">${money(l.qty * l.price)}</td></tr>`).join("") || `<tr><td colspan="4" class="note">Nothing entered yet.</td></tr>`;
  $("t-total").textContent = money(tot);
  saveDraft();
}
const tf = $("tf");
tf.addEventListener("input", e => {
  const el = e.target; const id = el.id && el.id.startsWith("t-") ? el.id.slice(2) : null;
  if (id && id in T) { T[id] = el.value; return totals(); }
  if (el.dataset.m) { T.roster = el.checked ? [...new Set([...T.roster, el.dataset.m])] : T.roster.filter(x => x !== el.dataset.m); return saveDraft(); }
  if (el.dataset.reel != null) { T.reels[+el.dataset.reel] = el.value; return saveDraft(); }
  const rw = el.closest(".run");
  if (rw) { const r = T[rw.dataset.k][+rw.dataset.i]; if (el.dataset.code) r.c[el.dataset.code] = el.value; else r[el.dataset.f] = el.value;
    rw.querySelector("[data-tot]").textContent = num(cab(r) * (+r.ft || 0)); return totals(); }
  const hl = el.closest("[data-hr]"); if (hl) { T.hrs[+hl.dataset.hr][el.dataset.f] = el.value; return totals(); }
});
tf.addEventListener("change", e => { const hl = e.target.closest("[data-hr]"); if (hl && e.target.tagName === "SELECT") { T.hrs[+hl.dataset.hr].code = e.target.value; totals(); } });
tf.addEventListener("click", e => {
  const b = e.target.closest("button"); if (!b || b.type === "submit") return;
  if (b.dataset.add) { T[b.dataset.add].push(run()); renderTicket(); $("t-" + b.dataset.add).lastElementChild.querySelector("input").focus(); return; }
  if (b.dataset.del) { T[b.dataset.del].splice(+b.dataset.i, 1); return renderTicket(); }
  if (b.dataset.delreel != null) { T.reels.splice(+b.dataset.delreel, 1); if (!T.reels.length) T.reels.push(""); return renderTicket(); }
  if (b.dataset.delhr != null) { T.hrs.splice(+b.dataset.delhr, 1); return renderTicket(); }
  if (b.id === "addReel") { T.reels.push(""); renderTicket(); $("t-reels").lastElementChild.querySelector("input").focus(); return; }
  if (b.id === "addHr") { T.hrs.push({code:HR[0], who:"", hrs:""}); return renderTicket(); }
});
const flash = (s, ms) => { $("t-msg").textContent = s; clearTimeout(flash.t); flash.t = setTimeout(() => $("t-msg").textContent = "", ms || 5000); };
$("t-new").onclick = async () => { if (await ask("Clear this ticket and start a blank one? Anything not saved will be lost.", "Clear")) { T = blank(); renderTicket(); scrollTo({top:0}); } };
$("t-del").onclick = async () => {
  if (!(await ask("Delete this ticket for good? It will come out of billing and pay.", "Delete"))) return;
  const {error} = await sb.from("tickets").delete().eq("id", T.id);
  if (error) return flash("Couldn't delete: " + error.message);
  delete outbox[T.id]; store.set("ct-outbox", outbox); T = blank(); renderTicket(); flash("Ticket deleted");
};
tf.addEventListener("submit", async e => {
  e.preventDefault();
  if (!T.date || !T.job.trim()) return flash("Fill in the date and project # first");
  if (activeMembers().length && !T.roster.length) return flash("Check who worked");
  if (!lines(T).length && !(await ask("This ticket has no footage, manholes or hours. Save it anyway?", "Save"))) return;
  store.set("ct-lastcrew", T.crew);
  outbox[T.id] = toRow(T); store.set("ct-outbox", outbox);
  T = blank(); renderTicket(); scrollTo({top:0});
  const sent = await flush();
  flash(sent ? "Saved and sent to the office" : "Saved on this device. It will send when there's signal.", 6000);
});

// Send any tickets waiting on this device. Returns true if everything went.
let flushing = false;
async function flush() {
  setNet();
  if (!sb || !user || flushing || !navigator.onLine) return Object.keys(outbox).length === 0;
  flushing = true;
  try {
    for (const [id, row] of Object.entries(outbox)) {
      const {error} = await sb.from("tickets").upsert(row);
      if (!error) delete outbox[id];
      else { console.warn("send failed", id, error); $("net").title = error.message; }
    }
  } finally { flushing = false; store.set("ct-outbox", outbox); setNet(); }
  return Object.keys(outbox).length === 0;
}
setInterval(flush, 60000);


// ---------- print (no prices) ----------
function printHTML(t) {
  const names = Object.fromEntries(ref.members.map(m => [m.id, m.name]));
  const runs = (rs, codes, title) => rs.length ? `<h3>${title}</h3><table><thead><tr><th>Street</th><th>Print #</th><th>Start MH</th><th>End MH</th>${codes.map(c => `<th>${c}</th>`).join("")}<th>Footage</th><th>Total ft</th></tr></thead><tbody>
    ${rs.map(r => `<tr><td>${esc(r.street)}</td><td>${esc(r.print)}</td><td>${esc(r.smh)}</td><td>${esc(r.emh)}</td>${codes.map(c => `<td>${esc(r.c[c] || "")}</td>`).join("")}<td>${esc(r.ft)}</td><td>${num(cab(r) * (+r.ft || 0))}</td></tr>`).join("")}</tbody></table>` : "";
  const L = lines(t);
  return `<div class="pt"><h2>Daily ticket</h2>
  <table class="hdr"><tr><td><b>Date:</b> ${esc(t.date ? fmtDay(t.date) + ", " + t.date.slice(0, 4) : "")}</td><td><b>Project #:</b> ${esc(t.job)}</td></tr>
  <tr><td><b>Crew:</b> ${esc(t.crew)}</td><td><b>City / town:</b> ${esc(t.city)}</td></tr>
  <tr><td colspan="2"><b>Who worked:</b> ${esc(t.roster.map(id => names[id] || "Former member").join(", "))}</td></tr></table>
  ${runs(t.rem, CODES.rem.map(x => x[0]), "Removal")}
  ${t.reels.filter(Boolean).length ? `<h3>Reel numbers</h3><p>${esc(t.reels.filter(Boolean).join(", "))}</p>` : ""}
  ${runs(t.pla, CODES.pla.map(x => x[0]), "Placing")}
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
  const waiting = Object.values(outbox);
  $("outbox").innerHTML = waiting.length ? `<p class="warn">${waiting.length} ticket${waiting.length > 1 ? "s" : ""} waiting to send from this device.</p><button class="pri" id="sendNow">Send now</button>` : "";
  $("sendNow")?.addEventListener("click", async () => { await flush(); loadMine(); });
  $("mineList").innerHTML = `<p class="note">Loading…</p>`;
  let q = sb.from("tickets").select("*").order("date", {ascending:false}).order("updated_at", {ascending:false}).limit(150);
  if (!isOffice()) q = q.eq("created_by", user.id);
  const {data, error} = await q;
  if (error) { $("mineList").innerHTML = `<p class="warn">Couldn't load tickets (${esc(error.message)}).</p>`; return; }
  const names = Object.fromEntries(ref.members.map(m => [m.id, m.name]));
  $("mineList").innerHTML = data.map(t => `<button data-open="${esc(t.id)}">${esc(fmtDay(t.date))} · #${esc(t.job)}${isOffice() ? " · " + money(+t.total) : ""}<small>${esc(t.city || "")}${t.crew ? " · " + esc(t.crew) : ""} · ${esc((t.roster || []).map(id => (names[id] || "?").split(" ")[0]).join(", "))}</small></button>`).join("") || `<p class="note">No tickets yet.</p>`;
  $("mineList").insertAdjacentHTML("afterbegin", data.length ? `<p class="row"><button id="printAll" class="ghost" style="width:auto;display:inline-block">Print these tickets</button></p>` : "");
  $("printAll")?.addEventListener("click", e => { e.stopPropagation(); printTickets(data.map(fromRow)); });
  $("mineList").onclick = e => { const b = e.target.closest("[data-open]"); if (!b) return; const r = data.find(x => x.id === b.dataset.open); T = fromRow(r); location.hash = "#ticket"; renderTicket(); };
}

// ---------- weekly money ----------
function startOfWeek(d) { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); return addDays(x, -((x.getDay() - S().week_start + 7) % 7)); }
const weekDays = () => [...Array(7)].map((_, i) => ymd(addDays(weekStart, i)));
document.querySelectorAll("[data-wk]").forEach(b => b.onclick = () => { const n = +b.dataset.wk; weekStart = n ? addDays(weekStart, 7 * n) : startOfWeek(new Date()); loadWeek(); });
async function loadWeek() {
  if (!weekStart) weekStart = startOfWeek(new Date());
  const d = weekDays(); document.querySelectorAll(".wklabel").forEach(x => x.textContent = fmtDay(d[0]) + " – " + fmtDay(d[6]));
  const {data, error} = await sb.from("tickets").select("*").gte("date", d[0]).lte("date", d[6]).order("date");
  if (error) { $("billingOut").innerHTML = $("payOut").innerHTML = `<div class="card warn">Couldn't load tickets (${esc(error.message)}).</div>`; return; }
  weekTickets = data; renderBilling(); renderPay();
}
const tTotal = t => (t.lines || []).reduce((s, l) => s + (+l.qty || 0) * (+l.price || 0), 0);
function dayCut(t) { const same = weekTickets.filter(x => x.date === t.date); const tot = same.reduce((s, x) => s + tTotal(x), 0);
  return tot ? S().day_deduct * tTotal(t) / tot : S().day_deduct / same.length; }
const tPool = t => tTotal(t) * S().crew_pct / 100 - dayCut(t);
function split(t) {
  const pool = tPool(t), mode = S().split_mode, out = {}, warn = []; let fromCompany = 0;
  const present = ref.members.filter(m => (t.roster || []).includes(m.id));
  const regs = present.filter(m => !m.extra), extras = present.filter(m => m.extra), sumPct = a => a.reduce((s, m) => s + (+m.pct || 0), 0);
  if (!present.length) return {pool, out, fromCompany, warn:["nobody checked as working"]};
  if (mode === "even") present.forEach(m => out[m.id] = pool / present.length);
  else if (mode === "rescale") { const w = sumPct(present) || 1; present.forEach(m => out[m.id] = pool * m.pct / w); }
  else if (mode === "company") { const w = sumPct(regs); if (w) regs.forEach(m => out[m.id] = pool * m.pct / w); extras.forEach(m => { out[m.id] = pool * m.pct / 100; fromCompany += out[m.id]; }); }
  else { const absent = ref.members.filter(m => !m.extra && m.active && !(t.roster || []).includes(m.id)); regs.forEach(m => out[m.id] = pool * m.pct / 100);
    const open = sumPct(absent), ew = sumPct(extras); if (extras.length) { if (!open) warn.push("extra person worked but nobody was out"); else extras.forEach(m => out[m.id] = pool * open / 100 * (ew ? m.pct / ew : 1 / extras.length)); } }
  return {pool, out, fromCompany, warn};
}
function rollup() {
  const s = S(), ts = weekTickets, jobs = {};
  ts.forEach(t => { const j = jobs[t.job] ??= {job:t.job, city:t.city, tickets:[], codes:{}, total:0};
    j.tickets.push(t); (t.lines || []).forEach(l => { const c = j.codes[l.code] ??= {code:l.code, description:l.description, unit:l.unit, qty:0, amt:0, prices:new Set()};
      c.qty += +l.qty || 0; c.amt += (+l.qty || 0) * (+l.price || 0); c.prices.add(+l.price); }); j.total += tTotal(t); });
  const total = ts.reduce((a, t) => a + tTotal(t), 0), nDays = new Set(ts.map(t => t.date)).size;
  const pay = {}, even = {}; ref.members.forEach(m => { pay[m.id] = {byJob:{}, byDay:{}, gross:0}; even[m.id] = {amt:0, days:new Set()}; });
  let fromCompany = 0; const warns = [];
  ts.forEach(t => { const r = split(t); fromCompany += r.fromCompany; r.warn.forEach(w => warns.push(fmtDay(t.date) + ", #" + t.job + ": " + w));
    for (const [id, v] of Object.entries(r.out)) { const p = pay[id]; if (!p) continue; p.gross += v; p.byJob[t.job] = (p.byJob[t.job] || 0) + v; p.byDay[t.date] = (p.byDay[t.date] || 0) + v; }
    const who = ref.members.filter(m => (t.roster || []).includes(m.id)); who.forEach(m => { even[m.id].amt += tPool(t) / who.length; even[m.id].days.add(t.date); }); });
  const retainer = total * s.retainer_pct / 100, crew = total * s.crew_pct / 100 - nDays * s.day_deduct;
  if (crew < 0) warns.push("Crew pool is below zero: day deductions are more than " + s.crew_pct + "% of billed");
  return {ts, jobs:Object.values(jobs).sort((a, b) => String(a.job).localeCompare(String(b.job))), total, retainer, crew, nDays, company:total - retainer - crew - fromCompany, fromCompany, pay, even, warns};
}
function download(name, rows) {
  const csv = rows.map(r => r.map(v => { const s = String(v ?? ""); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(",")).join("\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], {type:"text/csv"})); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function figs(R) {
  const s = S();
  const ev = ref.members.filter(m => R.even[m.id]?.days.size).map(m => `<li>${esc(m.name)} <span class="note">${R.even[m.id].days.size}d</span> <b>${money(R.even[m.id].amt)}</b></li>`).join("");
  return `<div class="figs"><div class="hot"><small>Billed</small><strong>${money(R.total)}</strong></div>
  <div><small>Retainer (${s.retainer_pct}% of billed)</small><strong>${money(R.retainer)}</strong></div>
  <div><small>Crew pool (${s.crew_pct}% less ${money(s.day_deduct)} × ${R.nDays} day${R.nDays === 1 ? "" : "s"})</small><strong>${money(R.crew)}</strong></div>
  <div class="wide2"><small>Crew pool split evenly per ticket</small>${ev ? `<ul>${ev}</ul>` : "–"}</div>
  <div><small>Company</small><strong>${money(R.company)}</strong></div></div>`;
}
function renderBilling() {
  const R = rollup(), s = S();
  if (!R.ts.length) { $("billingOut").innerHTML = figs(R) + `<div class="card note">No tickets this week.</div>`; return; }
  const all = {}; R.jobs.forEach(j => Object.values(j.codes).forEach(c => { const a = all[c.code] ??= {code:c.code, description:c.description, unit:c.unit, qty:0, amt:0}; a.qty += c.qty; a.amt += c.amt; }));
  const jobRow = j => { const ret = j.total * s.retainer_pct / 100, cr = j.total * s.crew_pct / 100 - j.tickets.reduce((a, t) => a + dayCut(t), 0); return {ret, cr, co:j.total - ret - cr}; };
  $("billingOut").innerHTML = figs(R) + `<div class="card"><h2>All jobs</h2><div class="scroll"><table><thead><tr><th>Job</th><th>City</th><th class="n">Billed</th><th class="n">Retainer</th><th class="n">Crew pool</th><th class="n">Company</th></tr></thead><tbody>
  ${R.jobs.map(j => { const x = jobRow(j); return `<tr><td>${esc(j.job)}</td><td>${esc(j.city || "")}</td><td class="n">${money(j.total)}</td><td class="n">${money(x.ret)}</td><td class="n">${money(x.cr)}</td><td class="n">${money(x.co)}</td></tr>`; }).join("")}
  <tr class="tot"><td>Total</td><td></td><td class="n">${money(R.total)}</td><td class="n">${money(R.retainer)}</td><td class="n">${money(R.crew)}</td><td class="n">${money(R.company)}</td></tr></tbody></table></div>
  ${R.fromCompany ? `<p class="warn">Extra-person pay taken from company: ${money(R.fromCompany)}</p>` : ""}
  <h3>Units by code, all jobs</h3><div class="scroll"><table><thead><tr><th>Code</th><th>Description</th><th class="n">Units</th><th class="n">Amount</th></tr></thead><tbody>
  ${Object.values(all).sort((a, b) => a.code.localeCompare(b.code)).map(c => `<tr><td>${esc(c.code)}</td><td>${esc(c.description)}</td><td class="n">${num(c.qty)} ${esc(c.unit)}</td><td class="n">${money(c.amt)}</td></tr>`).join("")}</tbody></table></div>
  <p class="row"><button id="csvBill">Download billing (Excel CSV)</button><button id="printWeek">Print this week's tickets (no prices)</button></p></div>`
  + R.jobs.map(j => { const x = jobRow(j); return `<div class="card"><h2>Job ${esc(j.job)} <small>${esc(j.city || "")} · ${j.tickets.length} ticket${j.tickets.length > 1 ? "s" : ""}</small></h2><div class="scroll"><table><thead><tr><th>Code</th><th>Description</th><th class="n">Units</th><th class="n">Price</th><th class="n">Amount</th></tr></thead><tbody>
    ${Object.values(j.codes).sort((a, b) => a.code.localeCompare(b.code)).map(c => `<tr><td>${esc(c.code)}</td><td>${esc(c.description)}</td><td class="n">${num(c.qty)} ${esc(c.unit)}</td><td class="n">${c.prices.size > 1 ? "mixed" : money([...c.prices][0])}</td><td class="n">${money(c.amt)}</td></tr>`).join("")}
    <tr class="tot"><td></td><td>Job total</td><td></td><td></td><td class="n">${money(j.total)}</td></tr>
    <tr class="sub"><td></td><td>Retainer ${s.retainer_pct}%</td><td></td><td></td><td class="n">-${money(x.ret)}</td></tr>
    <tr class="sub"><td></td><td>Crew pool (${s.crew_pct}% less day deduction)</td><td></td><td></td><td class="n">${money(x.cr)}</td></tr>
    <tr class="sub"><td></td><td>Company</td><td></td><td></td><td class="n">${money(x.co)}</td></tr></tbody></table></div></div>`; }).join("");
  $("printWeek").onclick = () => printTickets(weekTickets.map(fromRow));
  $("csvBill").onclick = () => { const rows = [["Week of", weekDays()[0]], [], ["Job", "City", "Code", "Description", "Units", "Unit", "Amount"]];
    R.jobs.forEach(j => Object.values(j.codes).forEach(c => rows.push([j.job, j.city, c.code, c.description, r2(c.qty), c.unit, r2(c.amt).toFixed(2)])));
    rows.push([], ["Billed", "", "", "", "", "", r2(R.total).toFixed(2)], ["Retainer", "", "", "", "", "", r2(R.retainer).toFixed(2)], ["Crew pool", "", "", "", "", "", r2(R.crew).toFixed(2)], ["Company", "", "", "", "", "", r2(R.company).toFixed(2)]);
    download("billing-" + weekDays()[0] + ".csv", rows); };
}
function renderPay() {
  const R = rollup(), s = S();
  if (!R.ts.length) { $("payOut").innerHTML = figs(R) + `<div class="card note">No tickets this week.</div>`; return; }
  const jobs = R.jobs.map(j => j.job), days = weekDays().filter(d => R.ts.some(t => t.date === d));
  const rows = ref.members.filter(m => m.active || R.pay[m.id].gross).map(m => ({m, p:R.pay[m.id]}));
  const gross = rows.reduce((a, r) => a + r.p.gross, 0), diff = gross - R.crew;
  const modes = {rescale:"Shares are weighted by each person's % among whoever worked that ticket.", even:"Each ticket's crew pool is split evenly among the people on it.", company:"Regulars split the pool by %; extra people are paid on top from the company side.", fillin:"Regulars keep their %; an extra person takes the % of anyone who was out."};
  $("payOut").innerHTML = figs(R) + `<div class="card"><h2>Crew pay</h2><p class="note">${esc(modes[s.split_mode] || "")} Change this under Setup.</p>
  <div class="scroll"><table><thead><tr><th>Employee</th><th class="n">Share</th>${jobs.map(j => `<th class="n">#${esc(j)}</th>`).join("")}<th class="n">Pay</th></tr></thead><tbody>
  ${rows.map(r => `<tr><td>${esc(r.m.name)}${r.m.extra ? ' <span class="tag">extra</span>' : ""}</td><td class="n">${s.split_mode === "even" ? "even" : num(r.m.pct) + "%"}</td>${jobs.map(j => `<td class="n">${money(r.p.byJob[j] || 0)}</td>`).join("")}<td class="n"><b>${money(r.p.gross)}</b></td></tr>`).join("")}
  <tr class="tot"><td>Total</td><td></td>${jobs.map(j => `<td class="n">${money(rows.reduce((a, r) => a + (r.p.byJob[j] || 0), 0))}</td>`).join("")}<td class="n">${money(gross)}</td></tr></tbody></table></div>
  <p>${Math.abs(diff) < 0.005 ? `<span class="ok">Adds up to the crew pool of ${money(R.crew)}.</span>` : `<span class="warn">Paid ${money(gross)} against a crew pool of ${money(R.crew)} (${diff > 0 ? "over" : "under"} by ${money(Math.abs(diff))}).</span>`}</p>
  ${R.warns.map(w => `<p class="warn">${esc(w)}</p>`).join("")}
  <p class="row"><button id="csvPay">Download pay (Excel CSV)</button></p></div>
  <div class="card"><h2>By day</h2><div class="scroll"><table><thead><tr><th>Employee</th>${days.map(d => `<th class="n">${esc(fmtDay(d))}</th>`).join("")}<th class="n">Pay</th></tr></thead><tbody>
  ${rows.map(r => `<tr><td>${esc(r.m.name)}</td>${days.map(d => `<td class="n">${r.p.byDay[d] ? money(r.p.byDay[d]) : "–"}</td>`).join("")}<td class="n">${money(r.p.gross)}</td></tr>`).join("")}</tbody></table></div></div>`;
  $("csvPay").onclick = () => download("pay-" + weekDays()[0] + ".csv", [["Week of", weekDays()[0]], [], ["Employee", ...days, "Pay"], ...rows.map(r => [r.m.name, ...days.map(d => r2(r.p.byDay[d] || 0).toFixed(2)), r2(r.p.gross).toFixed(2)])]);
}

// ---------- setup (office) ----------
async function renderSetup() {
  await loadRef();
  const s = S(), el = $("setupOut");
  const {data:people} = await sb.from("profiles").select("*").order("created_at");
  el.innerHTML = `<div class="card"><h2>Money rules</h2><div class="grid">
    <label>Crew pool, % of billed<input id="s-crew" type="number" step="0.1" value="${esc(s.crew_pct)}"></label>
    <label>Taken off crew pool per day worked ($)<input id="s-day" type="number" step="1" value="${esc(s.day_deduct)}"></label>
    <label>Retainer, % of billed<input id="s-ret" type="number" step="0.1" value="${esc(s.retainer_pct)}"></label>
    <label>Week starts on<select id="s-ws">${["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"].map((d, i) => `<option value="${i}"${i == s.week_start ? " selected" : ""}>${d}</option>`).join("")}</select></label>
    <label>How the crew pool is split<select id="s-mode">${[["rescale","By % among who worked"],["even","Evenly per ticket"],["company","By %, extras paid by company"],["fillin","By %, extras fill in for someone out"]].map(([v, l]) => `<option value="${v}"${v === s.split_mode ? " selected" : ""}>${l}</option>`).join("")}</select></label>
  </div><p class="row"><button class="pri" id="saveSettings">Save rules</button><span class="msg" id="setMsg"></span></p></div>
  <div class="card"><h2>Crew list <small>names show on every phone's Who worked list</small></h2><div class="scroll"><table><thead><tr><th>Name</th><th class="n">Share %</th><th>Extra</th><th>Active</th></tr></thead><tbody id="memRows">
    ${ref.members.map(m => `<tr data-id="${esc(m.id)}"><td><input data-k="name" value="${esc(m.name)}" aria-label="Name"></td><td style="width:100px"><input data-k="pct" type="number" step="0.1" value="${esc(m.pct)}" aria-label="Share"></td><td><input type="checkbox" data-k="extra"${m.extra ? " checked" : ""} aria-label="Extra"></td><td><input type="checkbox" data-k="active"${m.active ? " checked" : ""} aria-label="Active"></td></tr>`).join("")}</tbody></table></div>
    <p class="note">Untick Active to take someone off the phones without losing their past tickets.</p>
    <p class="row"><button id="addMem">Add person</button><button class="pri" id="saveMem">Save crew list</button><span class="msg" id="memMsg"></span></p></div>
  <div class="card"><h2>Prices <small>new tickets use these; saved tickets keep their prices</small></h2><div class="scroll"><table><thead><tr><th>Code</th><th>Description</th><th>Unit</th><th class="n">Price</th></tr></thead><tbody id="priceRows">
    ${ref.prices.map(p => `<tr data-code="${esc(p.code)}"><td><b>${esc(p.code)}</b></td><td><input data-k="description" value="${esc(p.description)}" aria-label="Description"></td><td style="width:80px"><input data-k="unit" value="${esc(p.unit)}" aria-label="Unit"></td><td style="width:110px"><input data-k="price" type="number" step="0.01" value="${esc(p.price)}" aria-label="Price"></td></tr>`).join("")}</tbody></table></div>
    <p class="row"><input id="newCode" placeholder="New code, e.g. V320" style="max-width:200px"><button id="addPrice">Add code</button><button class="pri" id="savePrices">Save prices</button><span class="msg" id="priceMsg"></span></p></div>
  <div class="card"><h2>People with access</h2><div class="scroll"><table><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Approved</th></tr></thead><tbody>
    ${(people || []).map(p => `<tr data-pid="${esc(p.id)}"><td>${esc(p.name)}</td><td>${esc(p.email)}</td><td><select data-k="role"${p.id === user.id ? " disabled" : ""}><option value="crew"${p.role === "crew" ? " selected" : ""}>Crew</option><option value="office"${p.role === "office" ? " selected" : ""}>Office</option></select></td><td><input type="checkbox" data-k="approved"${p.approved ? " checked" : ""}${p.id === user.id ? " disabled" : ""} aria-label="Approved"></td></tr>`).join("")}</tbody></table></div>
    <p class="note">Crew members create their own account in the app, then show up here. Tick Approved so they can send tickets. Crew only see their own tickets and never see prices or pay.</p></div>`;
  $("saveSettings").onclick = async () => { const v = {crew_pct:+$("s-crew").value || 0, day_deduct:+$("s-day").value || 0, retainer_pct:+$("s-ret").value || 0, week_start:+$("s-ws").value, split_mode:$("s-mode").value, updated_at:new Date().toISOString()};
    const {error} = await sb.from("settings").update(v).eq("id", 1); $("setMsg").textContent = error ? error.message : "Saved"; if (!error) { await loadRef(); weekStart = null; } };
  $("addMem").onclick = () => $("memRows").insertAdjacentHTML("beforeend", `<tr data-id=""><td><input data-k="name" placeholder="Name" aria-label="Name"></td><td><input data-k="pct" type="number" step="0.1" value="0" aria-label="Share"></td><td><input type="checkbox" data-k="extra" aria-label="Extra"></td><td><input type="checkbox" data-k="active" checked aria-label="Active"></td></tr>`);
  $("saveMem").onclick = async () => { const rows = [...$("memRows").children].map((tr, i) => { const g = k => tr.querySelector(`[data-k=${k}]`);
      const r = {name:g("name").value.trim(), pct:+g("pct").value || 0, extra:g("extra").checked, active:g("active").checked, sort:i + 1}; if (tr.dataset.id) r.id = tr.dataset.id; return r; }).filter(r => r.name);
    const ins = rows.filter(r => !r.id), upd = rows.filter(r => r.id); let err = null;
    if (upd.length) err = (await sb.from("members").upsert(upd)).error; if (!err && ins.length) err = (await sb.from("members").insert(ins)).error;
    $("memMsg").textContent = err ? err.message : "Saved. Phones pick it up next time they open the app."; if (!err) renderSetup(); };
  $("addPrice").onclick = async () => { const code = $("newCode").value.trim().toUpperCase(); if (!code) return; const {error} = await sb.from("prices").insert({code, sort:ref.prices.length + 1}); $("priceMsg").textContent = error ? error.message : "Added"; if (!error) renderSetup(); };
  $("savePrices").onclick = async () => { const rows = [...$("priceRows").children].map(tr => { const g = k => tr.querySelector(`[data-k=${k}]`).value; const old = ref.prices.find(p => p.code === tr.dataset.code);
      return {code:tr.dataset.code, description:g("description"), unit:g("unit").trim(), price:+g("price") || 0, sort:old?.sort || 0}; });
    const {error} = await sb.from("prices").upsert(rows); $("priceMsg").textContent = error ? error.message : "Saved"; if (!error) loadRef(); };
  el.querySelectorAll("[data-pid] [data-k]").forEach(i => i.onchange = async () => { const id = i.closest("tr").dataset.pid; const v = i.type === "checkbox" ? i.checked : i.value;
    const {error} = await sb.from("profiles").update({[i.dataset.k]:v}).eq("id", id); if (error) alert(error.message); });
}

// ---------- start ----------
setNet();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
if (CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY && window.supabase) {
  sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, {auth:{persistSession:true, autoRefreshToken:true}});
  sb.auth.onAuthStateChange((ev, session) => {
    const was = user?.id; user = session?.user || null; $("menuBtn").hidden = !user;
    if (!user) { profile = null; document.body.classList.remove("is-office"); $("nav").hidden = true; route(); return; }
    if (was !== user.id) setTimeout(loadProfile, 0);
  });
} else route();
}

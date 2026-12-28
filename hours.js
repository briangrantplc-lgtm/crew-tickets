// Hourly projects: which days a crew has entered footage on a print for but not the hours yet.
// LineworX (app.js) and Prints (prints-src/src/lib/hours.ts) both use this file, so they always agree.
// It works from what is on this device, so it also holds with no signal:
//   ct-hours       the days the database last listed (print_hour_days, database update 11), plus hours saved here since
//   ct-print-jobs  which project each print opened on this device belongs to
//   sync-queue:entries:<print>   footage saved on this device and not sent yet
//   ct-outbox      tickets saved on this device and not sent yet
window.Hours = (() => {
  const get = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (e) { return d; } };
  const set = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* no room: the database still knows */ } };
  const eastern = at => new Intl.DateTimeFormat("en-CA", {timeZone:"America/New_York", year:"numeric", month:"2-digit", day:"2-digit"}).format(at);
  const norm = s => String(s ?? "").trim().toLowerCase();
  const kept = uid => { const h = get("ct-hours", null); return h && h.uid === uid ? h.days : []; };

  const weekStart = (date, startsOn) => { const d = new Date(date + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() - (d.getUTCDay() - startsOn + 7) % 7); return d; };
  function weekLocked(date, ref) {
    const first = weekStart(date, ref.settings?.week_start || 0), week = first.toISOString().slice(0, 10);
    first.setUTCDate(first.getUTCDate() + 7);
    return first.toISOString().slice(0, 10) <= eastern(new Date()) && !(ref.unlocks || []).some(u => u.week === week && new Date(u.closes_at) > new Date());
  }

  // Every day with footage on an hourly project: [{project_id, number, date, crew, done}], oldest first.
  function days(uid) {
    const ref = get("ct-ref", {}), projects = ref.projects || [], jobs = get("ct-print-jobs", {});
    const isHourly = p => (p.pay_mode || (ref.books || []).find(b => b.id === p.book_id)?.pay_mode) === "hourly";
    const found = new Map();
    const put = (project_id, date, crew, done) => { const k = project_id + "|" + date, had = found.get(k); found.set(k, {project_id, date, crew:crew || had?.crew || "", done:done || !!had?.done}); };
    for (const d of kept(uid)) put(d.project_id, d.date, d.crew, d.done);
    for (const k of Object.keys(localStorage)) {
      if (!k.startsWith("sync-queue:entries:")) continue;
      const project = jobs[k.slice("sync-queue:entries:".length)];
      if (project) for (const {op, row} of get(k, [])) if (op === "save" && row.author === uid && row.work_date <= eastern(new Date())) put(project, row.work_date, row.crew_name);
    }
    const sending = Object.values(get("ct-outbox", {}));
    const inOutbox = (p, date) => sending.some(t => t.date === date && norm(t.job) === norm(p.number) && t.roster.length && t.roster.every(id => +(t.detail?.mh || {})[id] > 0));
    return [...found.values()].flatMap(d => {
      const p = projects.find(x => x.id === d.project_id);
      return p && isHourly(p) ? [{...d, number:p.number, done:d.done || inOutbox(p, d.date)}] : [];
    }).sort((a, b) => a.date.localeCompare(b.date));
  }
  // The ones still waiting for hours. Leaves out what a crew has no way to enter: a locked week, or no crew list yet.
  function owed(uid) {
    const ref = get("ct-ref", {});
    return (ref.members || []).some(m => m.active) ? days(uid).filter(d => !d.done && !weekLocked(d.date, ref)) : [];
  }
  return {
    days, owed,
    // Days that are over. A day runs until 4 in the morning, so a night crew isn't stopped at midnight.
    overdue: uid => owed(uid).filter(d => d.date < eastern(new Date(Date.now() - 4 * 3600e3))),
    async refresh(sb, uid) {
      if (!navigator.onLine) return;
      const {data, error} = await sb.rpc("print_hour_days");
      if (!error && data) set("ct-hours", {uid, days:data});
    },
    saved(uid, project_id, date) { set("ct-hours", {uid, days:[...kept(uid).filter(d => d.project_id !== project_id || d.date !== date), {project_id, date, done:true}]}); },
    openPrint(print_id, project_id) { set("ct-print-jobs", {...get("ct-print-jobs", {}), [print_id]:project_id}); }
  };
})();

// Rappel automatique à l'entraîneur avant la fermeture des réponses, uniquement pour les compétitions où le club envisage d'aller.
const { effReg } = require("./ffck");
const { mail, full, fmtParis, makeMailer, eligibleFor, dispatch } = require("./comm");

async function runReminders(admin, mailer, opt = {}) {
  const now = opt.now || Date.now(), today = new Date(now).toISOString().slice(0, 10);
  const get = async (q) => { const r = await q; if (r.error) throw r.error; return r.data; };
  const [settingsRows, comps, clubs, profiles, contacts, resp, comp, exc] = await Promise.all([
    get(admin.from("club_settings").select("*").eq("id", 1)), get(admin.from("competitions").select("*")),
    get(admin.from("competition_club").select("*")), get(admin.from("profiles").select("*")), get(admin.from("member_contacts").select("*")),
    get(admin.from("responses").select("*")), get(admin.from("companions").select("*")), get(admin.from("exceptions").select("*")),
  ]);
  const days = ((settingsRows || [])[0] || {}).reminder_days || 3, horizon = now + days * 864e5;
  const C = Object.fromEntries(comps.map((c) => [c.id, c])), P = Object.fromEntries(profiles.map((p) => [p.id, p])), E = Object.fromEntries(contacts.map((c) => [c.member_id, c.email]));
  let targets = profiles.filter((p) => p.role === "coach" && p.active);
  if (!targets.length) targets = profiles.filter((p) => p.role === "admin" && p.active);   // sans entraîneur, l'administrateur reçoit le rappel
  // « Oui » seulement : jamais de rappel pour « Non » ni « À confirmer »
  const due = clubs.filter((c) => c.club_plan === "yes" && C[c.competition_id] && C[c.competition_id].end_date >= today && effReg(c, now) === "open"
    && c.closes_at && Date.parse(c.closes_at) > now && Date.parse(c.closes_at) <= horizon);
  const site = (process.env.SITE_URL || "").replace(/\/$/, "");
  const out = { days, due: [], sent: { email: 0, site: 0 }, failed: [], skipped: 0, targets: targets.map(full) };
  for (const club of due) {
    const x = C[club.competition_id], rs = resp.filter((r) => r.competition_id === x.id), cp = comp.filter((r) => r.competition_id === x.id);
    const yes = rs.filter((r) => r.status === "yes"), maybe = [...rs, ...cp].filter((r) => r.status === "maybe");
    const excSet = new Set(exc.filter((e) => e.competition_id === x.id).map((e) => e.member_id)), answered = new Set(rs.map((r) => r.member_id));
    const silent = profiles.filter((p) => p.active && ["member", "admin"].includes(p.role) && !answered.has(p.id) && eligibleFor(x, p, excSet));
    const nm = (r) => { const p = P[r.member_id] || { first_name: "Un membre", last_name: "" }; return full(p) + (r.boats && r.boats.length ? " – " + r.boats.join(" + ") : ""); };
    const closes = fmtParis(club.closes_at), dd = x.start_date === x.end_date ? x.start_date : `${x.start_date} → ${x.end_date}`;
    const link = site ? { label: "Ouvrir la compétition", url: `${site}/#c=${x.id}` } : null;
    const m = mail(`Rappel : les réponses pour « ${x.name} » (${dd}, ${x.place}) ferment le ${closes}. Il est temps de faire le point avec les adhérents.`, [
      { h: "Je viens", items: yes.map(nm) }, { h: "Je ne sais pas encore", items: maybe.map(nm) }, { h: "Sans réponse (éligibles)", items: silent.map(full) },
    ], site ? null : "Pour vérifier ou gérer les réponses : ouvre le site, onglet « Suivi du club ».", link);
    const items = targets.map((t) => ({ to: t.id, kind: "reminder", competitionId: x.id, subject: `Rappel avant fermeture – ${x.name}`, ...m,
      message: `Rappel : les réponses pour ${x.name} (${x.place}) ferment le ${closes}. ${yes.length} Je viens, ${maybe.length} indécis, ${silent.length} sans réponse.` }));
    const r = await dispatch(admin, mailer, items, P, E, { once: true, dryRun: !!opt.dryRun });
    out.due.push({ id: x.id, name: x.name, place: x.place, closes_at: club.closes_at, yes: yes.length, maybe: maybe.length, silent: silent.length, plan: r.plan });
    out.sent.email += r.sent.email; out.sent.site += r.sent.site; out.skipped += r.skipped; out.failed.push(...r.failed);
    if (!opt.dryRun && r.sent.email + r.sent.site > 0)
      await admin.from("recap_log").insert({ competition_id: x.id, kind: "reminder", subject: `Rappel avant fermeture – ${x.name}`, counts: { email: r.sent.email, site: r.sent.site, yes: yes.length, maybe: maybe.length } });
  }
  return out;
}
module.exports = { runReminders, makeMailer };

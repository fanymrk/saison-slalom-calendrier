// Communications : e-mail et/ou notification sur le site, selon la préférence de chaque personne.
const nodemailer = require("nodemailer");

const esc = (t) => String(t).replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
const full = (p) => `${p.first_name} ${p.last_name}`.trim();
const fmtParis = (iso) => new Date(iso).toLocaleString("fr-FR", { timeZone: "Europe/Paris", weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });

// Petit modèle : intro + blocs (titre, lignes) + conclusion + bouton -> texte brut et HTML
function mail(intro, blocks = [], outro, link) {
  const text = [intro, ...blocks.map((b) => `\n${b.h} (${b.items.length})\n` + (b.items.length ? b.items.map((i) => "- " + i).join("\n") : "- Personne")), outro ? `\n${outro}` : "", link ? `\n${link.label} : ${link.url}` : ""].join("\n");
  const html = `<div style="font-family:Arial,sans-serif;color:#07123F;line-height:1.5"><p>${esc(intro).replace(/\n/g, "<br>")}</p>`
    + blocks.map((b) => `<h3 style="margin:18px 0 6px;color:#1262D6">${esc(b.h)} (${b.items.length})</h3>` + (b.items.length ? "<ul>" + b.items.map((i) => `<li>${esc(i)}</li>`).join("") + "</ul>" : "<p>Personne</p>")).join("")
    + (outro ? `<p>${esc(outro)}</p>` : "")
    + (link ? `<p><a href="${esc(link.url)}" style="display:inline-block;background:#1262D6;color:#fff;padding:10px 18px;border-radius:99px;text-decoration:none">${esc(link.label)}</a></p>` : "")
    + `<p style="color:#4A5B8A;font-size:13px">CK Lagny</p></div>`;
  return { text, html };
}

function makeMailer() {
  if (!(process.env.SMTP_USER && process.env.SMTP_PASS)) return null;
  const port = +(process.env.SMTP_PORT || 465);
  const t = nodemailer.createTransport({ host: process.env.SMTP_HOST || "smtp.gmail.com", port, secure: port === 465, auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }, pool: true, maxConnections: 3 });
  const from = `"CK Lagny" <${process.env.SMTP_USER}>`;
  return { send: (m) => t.sendMail({ from, replyTo: from, ...m }) };
}

// Qui reçoit : un profil rattaché passe par le compte de son parent
function resolveRecipient(id, P, E) {
  const p = P[id]; if (!p) return null;
  const eff = p.guardian_id && P[p.guardian_id] ? P[p.guardian_id] : p;
  return { id: eff.id, name: full(eff), pref: eff.comm_pref || "both", email: E[eff.id] || null };
}

// Par quel canal : préférence de la personne ; sans adresse e-mail (ou sans service d'e-mail), la notification prend le relais ;
// « force » = communication importante, tous les canaux disponibles
function channelsFor(rec, { force, mailer }) {
  const wantEmail = force || rec.pref !== "site", wantSite = force || rec.pref !== "email";
  const email = !!(wantEmail && rec.email && mailer);
  return { email, site: wantSite || (wantEmail && !email), wantEmail };
}

// Éligibilité d'un profil à une compétition (même règle que la base)
const eligibleFor = (comp, p, excSet) => excSet.has(p.id) || (comp.categories || []).some((c) => ((p.boat_levels || {})[c] || []).includes(comp.level));

// Envoie ou simule : items = [{ to: id du profil, kind, competitionId, subject, text, html, message }]
async function dispatch(admin, mailer, items, P, E, opts = {}) {
  const { force = false, once = false, dryRun = false } = opts;
  const jobs = items.map((it) => { const rec = resolveRecipient(it.to, P, E); return rec && { it, rec, ch: channelsFor(rec, { force, mailer }) }; }).filter(Boolean);
  const plan = jobs.map((j) => ({ name: j.rec.name, email: j.ch.email, site: j.ch.site, kind: j.it.kind }));
  const noEmail = [...new Set(jobs.filter((j) => j.ch.wantEmail && !j.rec.email).map((j) => j.rec.name))];
  const res = { plan, noEmail, sent: { email: 0, site: 0 }, failed: [], skipped: 0 };
  if (dryRun) return res;

  const done = new Set();
  if (once && jobs.length) {
    const { data } = await admin.from("comm_deliveries").select("kind,competition_id,user_id,channel").in("kind", [...new Set(jobs.map((j) => j.it.kind))]);
    (data || []).forEach((d) => done.add([d.kind, d.competition_id, d.user_id, d.channel].join("|")));
  }
  const key = (j, ch) => [j.it.kind, j.it.competitionId || null, j.rec.id, ch].join("|");
  const deliveries = [];
  for (const j of jobs) {                                   // notifications du site
    if (!j.ch.site) continue;
    if (once && done.has(key(j, "site"))) { res.skipped++; continue; }
    if (j.it.competitionId) await admin.from("user_notifications").delete().eq("user_id", j.rec.id).eq("kind", j.it.kind).eq("competition_id", j.it.competitionId).eq("read", false);
    const { error } = await admin.from("user_notifications").insert({ user_id: j.rec.id, kind: j.it.kind, competition_id: j.it.competitionId || null, message: j.it.message });
    if (error) res.failed.push({ to: j.rec.name, channel: "site", error: error.message });
    else { res.sent.site++; deliveries.push({ kind: j.it.kind, competition_id: j.it.competitionId || null, user_id: j.rec.id, channel: "site" }); }
  }
  const mails = jobs.filter((j) => j.ch.email);              // e-mails, 3 à la fois
  for (let i = 0; i < mails.length; i += 3) {
    await Promise.all(mails.slice(i, i + 3).map(async (j) => {
      if (once && done.has(key(j, "email"))) { res.skipped++; return; }
      try { await mailer.send({ to: j.rec.email, subject: j.it.subject, text: j.it.text, html: j.it.html }); res.sent.email++; deliveries.push({ kind: j.it.kind, competition_id: j.it.competitionId || null, user_id: j.rec.id, channel: "email" }); }
      catch (e) { res.failed.push({ to: j.rec.name, channel: "email", error: e.message }); }
    }));
  }
  if (deliveries.length) await admin.from("comm_deliveries").insert(deliveries);
  return res;
}

module.exports = { esc, full, fmtParis, mail, makeMailer, resolveRecipient, channelsFor, eligibleFor, dispatch };

// Communication importante à tout le monde (e-mail ET notification, quelles que soient les préférences), avec aperçu et confirmation.
const { createClient } = require("@supabase/supabase-js");
const crypto = require("crypto");
const { mail, makeMailer, dispatch } = require("../lib/comm");

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Méthode non autorisée" });
  try {
    const key = (process.env.SUPABASE_SECRET_KEY || "").trim();
    if (!key) throw new Error("La variable SUPABASE_SECRET_KEY est introuvable dans Vercel.");
    const admin = createClient((process.env.SUPABASE_URL || "https://ahowyusieltusuvfnktw.supabase.co").trim(), key, { auth: { persistSession: false, autoRefreshToken: false } });
    const token = (req.headers.authorization || "").replace(/^Bearer /, "");
    const { data: u, error: ue } = await admin.auth.getUser(token);
    if (ue || !u || !u.user) return res.status(401).json({ error: "Non connecté" });
    const { data: me } = await admin.from("profiles").select("role, active").eq("id", u.user.id).single();
    if (!me || me.role !== "admin" || !me.active) return res.status(403).json({ error: "Réservé à l'administrateur" });

    const b = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
    const subject = String(b.subject || "").trim(), message = String(b.message || "").trim();
    if (!subject || !message) throw new Error("Objet et message obligatoires.");
    if (subject.length > 120) throw new Error("L'objet est limité à 120 caractères.");
    if (message.length > 2000) throw new Error("Le message est limité à 2000 caractères.");
    const get = async (q) => { const r = await q; if (r.error) throw r.error; return r.data; };
    let cid = null;
    if (b.competition_id) { cid = Number(b.competition_id); const c = await get(admin.from("competitions").select("id").eq("id", cid)); if (!c.length) throw new Error("Compétition introuvable."); }
    const [profiles, contacts] = await Promise.all([get(admin.from("profiles").select("*")), get(admin.from("member_contacts").select("*"))]);
    const P = Object.fromEntries(profiles.map((p) => [p.id, p])), E = Object.fromEntries(contacts.map((c) => [c.member_id, c.email]));
    const targets = profiles.filter((p) => p.active && !p.guardian_id && p.id !== u.user.id);   // adhérents, entraîneur et administrateurs ; les enfants passent par leur parent
    const dedupe = crypto.createHash("sha1").update(`${subject}\n${message}\n${cid || ""}`).digest("hex");
    const logs = await get(admin.from("recap_log").select("sent_at").eq("dedupe_key", dedupe).order("sent_at", { ascending: false }).limit(1));
    const last = logs && logs[0] ? logs[0].sent_at : null;
    const site = (process.env.SITE_URL || "").replace(/\/$/, "");
    const m = mail(message, [], null, site ? { label: cid ? "Ouvrir la compétition" : "Ouvrir le site", url: cid ? `${site}/#c=${cid}` : site } : null);
    const items = targets.map((p) => ({ to: p.id, kind: "broadcast", competitionId: cid, subject, ...m, message: `${subject} — ${message}`.slice(0, 300) }));
    const mailer = makeMailer();

    if (b.dry_run) {
      const r = await dispatch(admin, mailer, items, P, E, { force: true, dryRun: true });
      return res.status(200).json({ ok: true, total: r.plan.length, email: r.plan.filter((x) => x.email).length, site: r.plan.filter((x) => x.site).length, noEmail: r.noEmail, last_sent: last, smtp_ok: !!mailer });
    }
    if (last && !b.force) throw new Error("Cette communication a déjà été envoyée le " + new Date(last).toLocaleString("fr-FR") + ".");
    const r = await dispatch(admin, mailer, items, P, E, { force: true });
    await admin.from("recap_log").insert({ competition_id: cid, sent_by: u.user.id, kind: "broadcast", subject, dedupe_key: dedupe, counts: { email: r.sent.email, site: r.sent.site, failed: r.failed.length, total: items.length } });
    return res.status(200).json({ ok: true, sent: r.sent, failed: r.failed, noEmail: r.noEmail });
  } catch (e) {
    return res.status(400).json({ error: e.message || "Erreur" });
  }
};

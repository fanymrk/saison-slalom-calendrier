// Rappels avant fermeture : aperçu ou envoi immédiat (bouton de l'administrateur).
const { createClient } = require("@supabase/supabase-js");
const { runReminders } = require("../lib/reminders");
const { makeMailer } = require("../lib/comm");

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
    return res.status(200).json({ ok: true, smtp_ok: !!makeMailer(), ...(await runReminders(admin, makeMailer(), { dryRun: !!b.dry_run })) });
  } catch (e) {
    return res.status(400).json({ error: e.message || "Erreur" });
  }
};

// Lecture automatique du classement national (API slalom.ffck.org), réservée à l'administrateur.
// { dry_run: true } : vérifie la lecture sans rien enregistrer. La tâche quotidienne (api/cron.js) l'utilise si RANKING_CRON=1.
const { createClient } = require("@supabase/supabase-js");
const { fetchRanking, saveSnapshot } = require("../lib/ranking");

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Méthode non autorisée" });
  try {
    const key = (process.env.SUPABASE_SECRET_KEY || "").trim();
    if (!key) throw new Error("La variable SUPABASE_SECRET_KEY est introuvable dans Vercel.");
    const admin = createClient((process.env.SUPABASE_URL || "https://ahowyusieltusuvfnktw.supabase.co").trim(), key, { auth: { persistSession: false, autoRefreshToken: false } });
    const token = (req.headers.authorization || "").replace(/^Bearer /, "");
    const { data: u, error: ue } = await admin.auth.getUser(token);
    if (ue || !u || !u.user) return res.status(401).json({ error: "Non connecté" });
    const { data: p } = await admin.from("profiles").select("role, active").eq("id", u.user.id).single();
    if (!p || !p.active || p.role !== "admin") return res.status(403).json({ error: "Réservé à l'administrateur" });
    const b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    const rows = await fetchRanking();
    res.status(200).json({ ok: true, ...(await saveSnapshot(admin, rows, new Date().toISOString().slice(0, 10), !!b.dry_run)) });
  } catch (e) {
    res.status(400).json({ error: e.message || String(e) });
  }
};

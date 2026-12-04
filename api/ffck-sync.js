// Synchronisation manuelle avec le centre d'inscription FFCK (bouton de l'administrateur).
// Variables d'environnement : SUPABASE_SECRET_KEY (SUPABASE_URL facultative)
const { createClient } = require("@supabase/supabase-js");
const { runSync } = require("../lib/ffck");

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
    return res.status(200).json({ ok: true, ...(await runSync(admin)) });
  } catch (e) {
    return res.status(400).json({ error: e.message || "Erreur" });
  }
};

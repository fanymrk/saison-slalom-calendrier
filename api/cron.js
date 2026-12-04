// Tâche quotidienne (Vercel Cron) : lit le centre d'inscription FFCK et applique les ouvertures / fermetures.
// Variables d'environnement : CRON_SECRET (obligatoire), SUPABASE_SECRET_KEY (SUPABASE_URL facultative)
const { createClient } = require("@supabase/supabase-js");
const { runSync } = require("../lib/ffck");

module.exports = async (req, res) => {
  const secret = (process.env.CRON_SECRET || "").trim();
  if (!secret || (req.headers.authorization || "") !== `Bearer ${secret}`) return res.status(401).json({ error: "Non autorisé" });
  try {
    const key = (process.env.SUPABASE_SECRET_KEY || "").trim();
    if (!key) throw new Error("SUPABASE_SECRET_KEY introuvable");
    const admin = createClient((process.env.SUPABASE_URL || "https://ahowyusieltusuvfnktw.supabase.co").trim(), key, { auth: { persistSession: false, autoRefreshToken: false } });
    const sync = await runSync(admin);
    return res.status(200).json({ ok: true, sync });
  } catch (e) {
    return res.status(500).json({ error: e.message || "Erreur" });
  }
};

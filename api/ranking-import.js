// Import du classement national FFCK (CSV exporté depuis la page « Classement National »).
// Réservé à l'administrateur. Ne garde que les pagayeurs du club (+ ceux déjà reliés à un profil).
const { createClient } = require("@supabase/supabase-js");
const { parseCsv, saveSnapshot } = require("../lib/ranking");

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Méthode non autorisée" });
  try {
    const url = (process.env.SUPABASE_URL || "https://ahowyusieltusuvfnktw.supabase.co").trim();
    const key = (process.env.SUPABASE_SECRET_KEY || "").trim();
    if (!key) throw new Error("La variable SUPABASE_SECRET_KEY est introuvable dans Vercel.");
    const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const token = (req.headers.authorization || "").replace(/^Bearer /, "");
    const { data: u, error: ue } = await admin.auth.getUser(token);
    if (ue || !u || !u.user) return res.status(401).json({ error: "Non connecté" });
    const { data: p } = await admin.from("profiles").select("role, active").eq("id", u.user.id).single();
    if (!p || !p.active || p.role !== "admin") return res.status(403).json({ error: "Réservé à l'administrateur" });

    const b = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
    const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date || "") ? b.date : new Date().toISOString().slice(0, 10);
    const rows = parseCsv(b.csv);
    res.status(200).json({ ok: true, ...(await saveSnapshot(admin, rows, date, false)) });
  } catch (e) {
    res.status(400).json({ error: e.message || String(e) });
  }
};

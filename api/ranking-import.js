// Import du classement national FFCK (CSV exporté depuis la page « Classement National »).
// Réservé à l'administrateur. Ne garde que les pagayeurs du club (+ ceux déjà reliés à un profil).
const { createClient } = require("@supabase/supabase-js");

const norm = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const CLUB = "lagny";

function parseCsv(text) {
  const lines = String(text).replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) throw new Error("Le fichier est vide.");
  const head = lines[0].split(";").map((h) => norm(h));
  const col = (n) => head.findIndex((h) => h.startsWith(n));
  const ix = { rank: col("classement"), code: col("code bateau"), name: col("nom"), club: col("club"), boat: col("embarcation"),
    cat: col("categorie"), year: col("annee"), div: col("division"), races: col("nombre de courses"), nat: col("dont courses"), avg: col("moyenne") };
  if (ix.code < 0 || ix.name < 0 || ix.avg < 0 || ix.boat < 0) throw new Error("Ce fichier ne ressemble pas à l'export du classement national FFCK.");
  return lines.slice(1).map((l) => {
    const c = l.split(";");
    const avg = parseFloat(String(c[ix.avg] || "").replace(",", "."));
    return { rank: parseInt(c[ix.rank], 10) || null, code: (c[ix.code] || "").trim(), name: (c[ix.name] || "").trim(), club: (c[ix.club] || "").trim(),
      boatFull: (c[ix.boat] || "").trim(), cat: (c[ix.cat] || "").trim(), year: parseInt(c[ix.year], 10) || null, div: (c[ix.div] || "").trim(),
      races: parseInt(c[ix.races], 10) || 0, nat: parseInt(c[ix.nat], 10) || 0, avg: isNaN(avg) ? null : avg };
  }).filter((r) => r.code && r.avg !== null);
}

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
    let rows = parseCsv(b.csv);
    if (!rows.length) throw new Error("Aucune ligne exploitable dans ce fichier.");

    const bt = (r) => r.boatFull.slice(0, 2).toUpperCase();          // K1D / K1H -> K1 ; C1D / C1H -> C1
    const totals = {};
    rows = rows.filter((r) => ["K1", "C1"].includes(bt(r)));          // les C2 (équipages) ne sont pas suivis
    rows.forEach((r) => { totals[bt(r)] = (totals[bt(r)] || 0) + 1; });

    const { data: links } = await admin.from("ranking_links").select("boat_code");
    const keep = new Set((links || []).map((l) => l.boat_code));
    const mine = rows.filter((r) => norm(r.club).includes(CLUB) || keep.has(r.code));
    if (!mine.length) throw new Error("Aucun pagayeur du club trouvé dans ce fichier (club contenant « Lagny »).");

    const { data: old } = await admin.from("ranking_snapshots").select("id").eq("taken_on", date).maybeSingle();
    if (old) await admin.from("ranking_snapshots").delete().eq("id", old.id);
    const { data: snap, error: se } = await admin.from("ranking_snapshots").insert({ taken_on: date, totals }).select("id").single();
    if (se) throw se;
    const { error: ee } = await admin.from("ranking_entries").insert(mine.map((r) => ({
      snapshot_id: snap.id, boat_code: r.code, boat: bt(r), rank: r.rank, name: r.name, club: r.club, category: r.cat,
      birth_year: r.year, division: r.div, races: r.races, nat_races: r.nat, average: r.avg })));
    if (ee) { await admin.from("ranking_snapshots").delete().eq("id", snap.id); throw ee; }

    // Liaison automatique par le nom (uniquement si un seul profil correspond)
    const { data: profs } = await admin.from("profiles").select("id, first_name, last_name, active");
    const byName = {};
    (profs || []).filter((z) => z.active).forEach((z) => { const k = norm(z.first_name + " " + z.last_name); (byName[k] = byName[k] || []).push(z.id); });
    const newLinks = [];
    mine.forEach((r) => { const m = byName[norm(r.name)]; if (m && m.length === 1 && !keep.has(r.code)) newLinks.push({ profile_id: m[0], boat_code: r.code }); });
    if (newLinks.length) await admin.from("ranking_links").upsert(newLinks, { onConflict: "profile_id,boat_code", ignoreDuplicates: true });

    res.status(200).json({ ok: true, total: rows.length, club: mine.length, linked: newLinks.length, date });
  } catch (e) {
    res.status(400).json({ error: e.message || String(e) });
  }
};

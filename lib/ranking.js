// Classement national FFCK : lecture (CSV ou API slalom.ffck.org) et enregistrement d'un relevé.
// On ne garde que les pagayeurs du club (+ ceux déjà reliés à un profil) ; le rang est celui du fichier CSV.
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


const LEVEL_ORDER = { N1: 0, N2: 1, N3: 2, Reg: 3 };

// Lecture de l'API slalom.ffck.org (le rang n'y figure pas : on le recalcule comme la FFCK)
function fromJson(j) {
  const arr = (j && j.rankedBoats) || [];
  if (!arr.length) throw new Error("Réponse vide de slalom.ffck.org.");
  const rows = arr.map((b) => {
    const clubs = Array.isArray(b.clubs) ? b.clubs : [];
    const lv = String(b.level || "");
    return { rank: null, code: String(b.boatId || "").trim(), name: String(b.boatName || "").trim(), club: clubs.map((c) => c.clubName).filter(Boolean).join(" / "),
      boatFull: String(b.boatType || "").trim(), cat: String(b.category || ""), year: b.boatYear || null,
      div: /^N[123]$/.test(lv) ? lv : "Reg", races: b.raceCount || 0, nat: (b.extras && b.extras.nationalRacesCount) || 0,
      avg: typeof b.value === "number" ? b.value : parseFloat(b.value) };
  }).filter((r) => r.code && !isNaN(r.avg));
  rows.sort((a, b) => b.races - a.races || b.nat - a.nat || a.avg - b.avg);   // règle vérifiée sur l'export CSV : courses, puis courses nationales, puis moyenne
  rows.forEach((r, i) => { r.rank = i + 1; });
  return rows;
}

async function saveSnapshot(admin, allRows, date, dryRun) {
  const bt = (r) => r.boatFull.slice(0, 2).toUpperCase();          // K1D / K1H -> K1 ; C1D / C1H -> C1
  const rows = allRows.filter((r) => ["K1", "C1"].includes(bt(r)));  // les C2 (équipages) ne sont pas suivis
  if (!rows.length) throw new Error("Aucune ligne exploitable dans ce fichier.");
  const totals = { all: allRows.length };   // le rang FFCK compte tous les bateaux (K1, C1 et C2)
  rows.forEach((r) => { totals[bt(r)] = (totals[bt(r)] || 0) + 1; });
  const { data: links } = await admin.from("ranking_links").select("boat_code");
  const keep = new Set((links || []).map((l) => l.boat_code));
  const mine = rows.filter((r) => norm(r.club).includes(CLUB) || keep.has(r.code));
  if (!mine.length) throw new Error("Aucun pagayeur du club trouvé (club contenant « Lagny »).");
  if (dryRun) return { dry: true, total: allRows.length, club: mine.length, sample: mine.slice(0, 20).map((r) => ({ nom: r.name, bateau: r.boatFull, division: r.div, moyenne: r.avg, rang: r.rank })) };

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
  let results = null, resultsError = null;
  try { results = await syncResults(admin, mine.map((r) => r.code)); } catch (e) { resultsError = e.message || String(e); }
  return { total: allRows.length, club: mine.length, linked: newLinks.length, date, results, resultsError };
}

// Résultats course par course d'un bateau (API slalom.ffck.org)
const RESULTS_URL = (code) => (process.env.RESULTS_URL || "https://slalom.ffck.org/api/ffck/race/phase/results").trim() + "?boatId=" + encodeURIComponent(code);
// Course non terminée : statut autre que OK, pas de rang, pas de points, ou aucune manche chronométrée
function isDnf(x) {
  if (x.status && String(x.status).toUpperCase() !== "OK") return true;
  if (x.rank === null || x.rank === undefined || x.points === null || x.points === undefined) return true;
  if (Array.isArray(x.runs) && x.runs.length && x.runs.every((u) => !u || u.time === null || u.time === undefined || (u.status && String(u.status).toUpperCase() !== "OK"))) return true;
  return false;
}
async function syncResults(admin, codes) {
  let n = 0;
  for (const code of [...new Set(codes)]) {
    const r = await fetch(RESULTS_URL(code), { headers: { Accept: "application/json" } });
    if (!r.ok) throw new Error("Résultats " + code + " : slalom.ffck.org a répondu " + r.status);
    const arr = await r.json();
    if (!Array.isArray(arr) || !arr.length) continue;
    const num = (x) => (x === null || x === undefined || x === "" || isNaN(Number(x)) ? null : Number(x));
    const rows = arr.filter((x) => x && x.id !== undefined && x.raceDate).map((x) => ({
      result_id: String(x.id), boat_code: code, race_id: x.raceId == null ? null : String(x.raceId), race_name: x.raceName || null,
      event_name: x.eventName || null, event_place: x.eventPlace || null, event_level: num(x.eventLevel),
      race_date: String(x.raceDate).slice(0, 10), phase: x.phase == null ? null : String(x.phase),
      rank: num(x.rank), points: num(x.points), value: num(x.value), counts: !!x.countInRanking, status: x.status == null ? null : String(x.status), dnf: isDnf(x) }));
    for (let i = 0; i < rows.length; i += 200) {
      const { error } = await admin.from("ranking_results").upsert(rows.slice(i, i + 200), { onConflict: "result_id" });
      if (error) throw error;
    }
    n += rows.length;
  }
  return n;
}

const RANKING_URL = () => (process.env.RANKING_URL || "https://slalom.ffck.org/api/ffck/ranking/national2021").trim();
async function fetchRanking() {
  const r = await fetch(RANKING_URL(), { headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error("slalom.ffck.org a répondu " + r.status);
  return fromJson(await r.json());
}

module.exports = { norm, parseCsv, fromJson, saveSnapshot, fetchRanking, syncResults };

// Fonction serveur Vercel : e-mails de récap et de confirmation des inscriptions (réservée à l'administrateur).
// Variables d'environnement à créer dans Vercel : SUPABASE_SECRET_KEY, SMTP_USER, SMTP_PASS
// (facultatives : SUPABASE_URL, SMTP_HOST, SMTP_PORT)
const { createClient } = require("@supabase/supabase-js");
const { effReg } = require("../lib/ffck");
const { mail, makeMailer, dispatch, eligibleFor } = require("../lib/comm");

const LVL = { N1: "N1", N2: "N2", N3: "N3", R: "Régional", C: "Championnat", O: "Open" };
const fmt = (d) => new Date(d + "T12:00:00Z").toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const when = (c) => (c.start_date === c.end_date ? fmt(c.start_date) : `du ${fmt(c.start_date)} au ${fmt(c.end_date)}`);
const full = (p) => `${p.first_name} ${p.last_name}`.trim();

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Méthode non autorisée" });
  try {
    const key = (process.env.SUPABASE_SECRET_KEY || "").trim();
    if (!key) throw new Error("La variable SUPABASE_SECRET_KEY est introuvable dans Vercel.");
    const admin = createClient((process.env.SUPABASE_URL || "https://ahowyusieltusuvfnktw.supabase.co").trim(), key, { auth: { persistSession: false, autoRefreshToken: false } });

    // 1. Seul un administrateur actif peut envoyer
    const token = (req.headers.authorization || "").replace(/^Bearer /, "");
    const { data: u, error: ue } = await admin.auth.getUser(token);
    if (ue || !u || !u.user) return res.status(401).json({ error: "Non connecté" });
    const { data: me } = await admin.from("profiles").select("role, active").eq("id", u.user.id).single();
    if (!me || me.role !== "admin" || !me.active) return res.status(403).json({ error: "Réservé à l'administrateur" });

    const b = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
    const id = Number(b.competition_id);
    if (!id) throw new Error("Compétition manquante.");

    // 2. Données
    const get = async (q) => { const r = await q; if (r.error) throw r.error; return r.data; };
    const comp = await get(admin.from("competitions").select("*").eq("id", id).single());
    const club = await get(admin.from("competition_club").select("*").eq("competition_id", id).single());
    if (!club || effReg(club) !== "closed") throw new Error("Passe d'abord les inscriptions sur « Fermées » pour envoyer le récap.");
    const [resp, comps, judges, profiles, exc, contacts, logs] = await Promise.all([
      get(admin.from("responses").select("*").eq("competition_id", id)),
      get(admin.from("companions").select("*").eq("competition_id", id)),
      get(admin.from("judges").select("*").eq("competition_id", id)),
      get(admin.from("profiles").select("*")),
      get(admin.from("exceptions").select("*").eq("competition_id", id)),
      get(admin.from("member_contacts").select("*")),
      get(admin.from("recap_log").select("sent_at").eq("competition_id", id).eq("kind", "recap").order("sent_at", { ascending: false }).limit(1)),
    ]);
    const P = Object.fromEntries(profiles.map((p) => [p.id, p])), E = Object.fromEntries(contacts.map((c) => [c.member_id, c.email]));
        const boats = (r) => (r.boats && r.boats.length ? " – " + r.boats.join(" + ") : "");
    const label = (r) => `${full(P[r.member_id] || { first_name: "Un membre", last_name: "" })}${boats(r)}`;
    const yes = resp.filter((r) => r.status === "yes"), maybe = resp.filter((r) => r.status === "maybe"), no = resp.filter((r) => r.status === "no");
    const answered = new Set(resp.map((r) => r.member_id)), excSet = new Set(exc.map((e) => e.member_id));
    const eligible = (p) => eligibleFor(comp, p, excSet);
    const silent = profiles.filter((p) => p.active && ["member", "admin"].includes(p.role) && !answered.has(p.id) && eligible(p));
    const acc = comps.filter((c) => c.status === "yes"), coaches = profiles.filter((p) => p.role === "coach" && p.active);
    const coachName = coaches.length ? coaches[0].first_name : "l'entraîneur";
    const head = `${comp.name} – ${when(comp)} à ${comp.place}`;
    const recap = () => mail(`Récap des inscriptions pour ${head}.`, [
      { h: "Compétiteurs (Je viens)", items: yes.map(label) },
      { h: "Je ne sais pas encore", items: maybe.map(label) },
      { h: "Ne viennent pas", items: no.map(label) },
      { h: "Sans réponse (éligibles)", items: silent.map(full) },
      { h: "Accompagnateurs", items: acc.map((r) => full(P[r.member_id] || { first_name: "Un membre", last_name: "" })) },
      { h: "Juges", items: judges.map(full) },
    ]);
    const todo = () => mail(`Bonjour ${coachName}, voici les personnes à inscrire pour ${head} (niveau ${LVL[comp.level] || comp.level}).`,
      [{ h: "Personnes à inscrire", items: yes.map(label) }],
      "Merci de me confirmer, en répondant à ce mail, que cette liste est correcte et que tu t'occupes des inscriptions.");

    // 3. Qui reçoit quoi : chacun selon sa préférence (e-mail, notification ou les deux)
    const mailer = makeMailer();
    const msgRecap = `Récap des inscriptions : ${comp.name} — ${yes.length} Je viens, ${maybe.length + comps.filter((c) => c.status === "maybe").length} indécis.`;
    const recapItems = [...new Set([u.user.id, ...coaches.map((c) => c.id)])].map((to) => ({ to, kind: "recap", competitionId: id, subject: `Récap inscriptions – ${comp.name}`, ...recap(), message: msgRecap }));
    const coachItems = coaches.map((c) => ({ to: c.id, kind: "coach_list", competitionId: id, subject: `À inscrire – ${comp.name} (${yes.length} personne${yes.length > 1 ? "s" : ""})`, ...todo(), message: `À inscrire : ${comp.name} — ${yes.length} personne${yes.length > 1 ? "s" : ""}. Détail dans « Suivi du club ».` }));
    const partItems = yes.filter((r) => P[r.member_id]).map((r) => {
      const p = P[r.member_id], g = p.guardian_id ? P[p.guardian_id] : null, bt = r.boats && r.boats.length ? " en " + r.boats.join(" + ") : "";
      const intro = g ? `Bonjour ${g.first_name}, l'inscription de ${p.first_name}${bt} à ${head} a bien été prise en compte. Elle sera effectuée prochainement par ${coachName}.`
                      : `Bonjour ${p.first_name}, ton inscription${bt} à ${head} a bien été prise en compte. Elle sera effectuée prochainement par ${coachName}.`;
      return { to: r.member_id, kind: "confirmation", competitionId: id, subject: g ? `Inscription de ${p.first_name} – ${comp.name}` : `Ton inscription – ${comp.name}`,
        ...mail(intro, [], g ? "Vous n'avez rien d'autre à faire. À bientôt sur l'eau !" : "Tu n'as rien d'autre à faire. À bientôt sur l'eau !"),
        message: g ? `L'inscription de ${p.first_name} à ${comp.name} a bien été prise en compte ; elle sera effectuée prochainement par ${coachName}.` : `Ton inscription à ${comp.name} a bien été prise en compte ; elle sera effectuée prochainement par ${coachName}.` };
    });
    const last = logs && logs[0] ? logs[0].sent_at : null;

    if (b.dry_run) {
      const [a, c2, d2] = await Promise.all([recapItems, coachItems, partItems].map((it) => dispatch(admin, mailer, it, P, E, { dryRun: true })));
      return res.status(200).json({ ok: true, competition: comp.name, recap: a.plan, coach: c2.plan, participants: d2.plan, to_register: yes.length,
        noEmail: [...new Set([...a.noEmail, ...c2.noEmail, ...d2.noEmail])], last_sent: last, smtp_ok: !!mailer });
    }
    if (last && !b.force) throw new Error("Un envoi a déjà eu lieu pour cette compétition.");

    // 4. Envoi
    const r = [await dispatch(admin, mailer, recapItems, P, E), await dispatch(admin, mailer, coachItems, P, E), await dispatch(admin, mailer, partItems, P, E)];
    const sent = { email: r.reduce((n, x) => n + x.sent.email, 0), site: r.reduce((n, x) => n + x.sent.site, 0) }, failed = r.flatMap((x) => x.failed);
    if (sent.email + sent.site) await admin.from("recap_log").insert({ competition_id: id, sent_by: u.user.id, kind: "recap", subject: `Récap inscriptions – ${comp.name}`, counts: { email: sent.email, site: sent.site, participants: partItems.length, failed: failed.length } });
    return res.status(200).json({ ok: true, sent, failed, noEmail: [...new Set(r.flatMap((x) => x.noEmail))] });
  } catch (e) {
    return res.status(400).json({ error: e.message || "Erreur" });
  }
};

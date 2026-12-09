/* Boulder Lab · collegamento con Claude tramite un repository GitHub privato.
   L'app salva i dati in data/state.json e scarica gli aggiornamenti del piano da plan/plan.json.
   Claude legge i dati e propone le modifiche al piano con una pull request: si applicano solo dopo l'approvazione. */
(function () {
  "use strict";
  const KEY = "boulder_lab_sync";
  const API = "https://api.github.com";
  let cfg = {}; try { cfg = JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch (e) { cfg = {}; }
  const store = () => { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e) { } };
  const S = { busy: false, timer: 0, shas: {}, pendingReload: false };
  const on = () => !!(cfg.owner && cfg.repo && cfg.token);
  const enc = s => { const b = new TextEncoder().encode(s); let out = ""; for (let i = 0; i < b.length; i += 0x8000) out += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(out); };
  const dec = b64 => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, "")), c => c.charCodeAt(0)));
  const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36) + s.length; };

  async function call(method, url, body, keepalive) {
    const r = await fetch(API + url, { method, cache: "no-store", keepalive: !!keepalive,
      headers: { Authorization: `Bearer ${cfg.token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    if (r.status === 404) return null;
    if (!r.ok) { let m = ""; try { m = (await r.json()).message; } catch (e) { } const err = new Error(r.status === 401 ? "token non valido o scaduto" : r.status === 403 ? "permessi insufficienti (serve Contents: lettura e scrittura)" : `GitHub ${r.status}${m ? ": " + m : ""}`); err.status = r.status; throw err; }
    return r.status === 204 ? {} : r.json();
  }
  const path = p => `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${p}`;
  async function getFile(p) { const r = await call("GET", path(p)); if (!r) { delete S.shas[p]; return null; } S.shas[p] = r.sha; return { sha: r.sha, text: r.content != null && r.encoding === "base64" ? dec(r.content) : null }; }
  async function putFile(p, text, msg, opt = {}) {
    const h = hash(text); cfg.hashes = cfg.hashes || {};
    if (!opt.force && cfg.hashes[p] === h) return false; // invariato
    if (S.shas[p] === undefined) { const f = await getFile(p); if (f && opt.onlyIfMissing) return false; if (f && f.text === text) { cfg.hashes[p] = h; store(); return false; } }
    const body = { message: msg, content: enc(text), ...(S.shas[p] ? { sha: S.shas[p] } : {}) };
    let r;
    try { r = await call("PUT", path(p), body, opt.keepalive); }
    catch (e) { if (e.status === 409 || e.status === 422) { await getFile(p); r = await call("PUT", path(p), { ...body, sha: S.shas[p] }); } else throw e; }
    S.shas[p] = r.content.sha; cfg.hashes[p] = h; store(); return true;
  }

  /* ------------------------------------------------------------ contenuti */
  function statePayload() {
    let T = null; try { T = currentTest(); } catch (e) { }
    return JSON.stringify({ app: "Boulder Lab", v: SCHEMA, startDate: state.startDate, targetGrade: state.targetGrade, heightCm: state.heightCm,
      currentWeek: (() => { try { return weekInfo(todayStr()); } catch (e) { return null; } })(), currentTest: T,
      planOverride: { version: PLAN_OVR.version, active: PLAN_OVR.active, errors: PLAN_OVR.errors },
      logs: state.logs, tests: state.tests, wellness: state.wellness, pauses: state.pauses, videoAnalyses: state.videoAnalyses }, null, 1);
  }
  function basePlan() {
    return JSON.stringify({ note: "Piano base generato dall'app (senza aggiornamenti). Codici seduta: Wss-GIORNO.", weeks: buildPlan().map(W => ({ w: W.w, kind: W.kind, meso: W.meso, lvl: W.lvl, phase: W.phase, load: W.load, sub: W.sub,
      sessions: W.sessions.map(s => ({ code: s.code, day: s.day, place: s.place, title: s.title, stim: s.stim, bucket: s.bucket, duration: s.duration, rpe: s.rpe, optional: !!s.optional, desc: s.desc, items: s.items })) })) }, null, 1);
  }
  function catalog() {
    const ex = {}; for (const [k, e] of Object.entries(EX)) ex[k] = { title: e.title, cat: e.cat };
    const used = {}; buildPlan().forEach(W => W.sessions.forEach(s => s.items.forEach(it => { if (it.ex) { used[it.ex] = used[it.ex] || []; const j = JSON.stringify(it.p || {}); if (!used[it.ex].includes(j) && used[it.ex].length < 4) used[it.ex].push(j); } })));
    for (const k in used) ex[k].esempiParametri = used[k].map(j => JSON.parse(j));
    const tests = {}; for (const [k, t] of Object.entries(TESTS)) tests[k] = t.title;
    return JSON.stringify({ esercizi: ex, test: tests, giorni: Object.keys(DAYS), pendenze: BUCKETS }, null, 1);
  }
  const EMPTY_PLAN = JSON.stringify({ version: 0, date: "", note: "", weeks: {}, sessions: {} }, null, 2) + "\n";
  const README = `# Boulder Lab · dati privati

Repository **privato** collegato all'app Boulder Lab.

- \`data/state.json\`: sedute, test, sonno/benessere, settimane di fermo e risultati delle analisi video (solo metriche, niente video). Lo scrive l'app.
- \`plan/plan.json\`: aggiornamenti del piano. Li propone Claude con una pull request; l'app li applica solo dopo il merge.
- \`plan/piano_base.json\` e \`plan/catalogo.json\`: piano di partenza ed esercizi disponibili, generati dall'app.

Non rendere pubblico questo repository.
`;
  const CLAUDE_MD = `# Istruzioni per Claude

Questo repository contiene i dati di allenamento di Pietro (app Boulder Lab, obiettivo 7A boulder) e gli aggiornamenti del piano.

## Regole
1. Non modificare mai \`data/\`: lo scrive solo l'app.
2. Le modifiche al piano vanno **solo** in \`plan/plan.json\`, su un branch, con una pull request. Mai push diretto su main: il merge è l'approvazione di Pietro.
3. Nella descrizione della PR spiega ogni modifica con i dati che la motivano (test, ACWR, Hooper/sonno, sedute registrate, analisi video) e cita il criterio (Palma/DUP, RPE, CF/W′, carichi in %).
4. Aumenta \`version\` di 1 a ogni proposta, aggiorna \`date\` e scrivi una \`note\` breve (si vede nell'app).
5. Cambia solo ciò che i dati giustificano; prudenza con i carichi della trave (variazioni di pochi punti percentuali).

## Formato di plan/plan.json
\`\`\`json
{
  "version": 1,
  "date": "AAAA-MM-GG",
  "note": "Sintesi visibile nell'app",
  "weeks": { "5": { "sub": "testo", "load": "Alto", "phase": "…", "why": "motivo" } },
  "sessions": {
    "W05-GIO": { "rpe": 7.5, "duration": 90, "title": "…", "desc": "…", "place": "…", "optional": false,
                 "items": [ { "ex": "warmup", "p": { "min": 15 } }, { "ex": "hang20", "p": { "pct": 0.82, "sets": 4, "sec": 7 } } ],
                 "why": "motivo" },
    "W06-VEN": { "skip": true, "why": "motivo" }
  }
}
\`\`\`
- Codici seduta e contenuto attuale: \`plan/piano_base.json\` (settimane 0–12, giorni MAR/GIO/VEN/DOM).
- \`items\` sostituisce tutti i blocchi della seduta. Usa solo esercizi (\`ex\`) e test (\`test\`) presenti in \`plan/catalogo.json\`, con parametri come negli esempi; quelli sconosciuti vengono scartati.
- Le percentuali (\`pct\`) sono riferite al massimale totale (peso + zavorra) dell'ultimo test.
- Ogni aggiornamento sostituisce il precedente: includi anche le modifiche già approvate che vanno mantenute.
`;

  /* ------------------------------------------------------------ operazioni */
  async function connect(owner, repo, token) {
    cfg = { owner: owner.trim(), repo: repo.trim(), token: token.trim(), auto: true };
    const info = await call("GET", `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`);
    if (!info) throw new Error("repository non trovato (controlla nome e permessi del token)");
    if (!info.private) throw new Error("il repository è pubblico: per i tuoi dati serve un repository privato");
    if (info.permissions && !info.permissions.push) throw new Error("il token non può scrivere nel repository");
    store();
    await putFile("README.md", README, "Boulder Lab: README", { onlyIfMissing: true });
    await putFile("CLAUDE.md", CLAUDE_MD, "Boulder Lab: istruzioni per Claude", { onlyIfMissing: true });
    await putFile("plan/plan.json", EMPTY_PLAN, "Boulder Lab: piano senza aggiornamenti", { onlyIfMissing: true });
    await pushAll(true); await pullPlan();
  }
  async function pushAll(withRefs) {
    if (!on()) return;
    const n = new Date().toISOString().slice(0, 16).replace("T", " ");
    const a = await putFile("data/state.json", statePayload(), `Dati aggiornati ${n}`);
    if (withRefs || !cfg.refsOk) { await putFile("plan/piano_base.json", basePlan(), "Piano base dall'app"); await putFile("plan/catalogo.json", catalog(), "Catalogo esercizi dall'app"); cfg.refsOk = true; }
    cfg.lastPush = new Date().toISOString(); cfg.lastError = ""; store(); return a;
  }
  async function pullPlan() {
    if (!on()) return;
    const f = await getFile("plan/plan.json");
    cfg.lastPull = new Date().toISOString();
    if (!f || f.text == null) { store(); return; }
    if (f.sha === cfg.planSha) { store(); return; }
    let o; try { o = JSON.parse(f.text); } catch (e) { cfg.lastError = "plan.json non è un JSON valido: aggiornamento ignorato"; store(); return; }
    const test = applyPlanOverride(buildPlan(), o);
    try { if (o.version > 0 || Object.keys(o.sessions || {}).length) localStorage.setItem(PLAN_OVR_KEY, JSON.stringify(o)); else localStorage.removeItem(PLAN_OVR_KEY); } catch (e) { }
    cfg.planSha = f.sha; cfg.planSeen = test.version; store();
    if (test.version !== PLAN_OVR.version || JSON.stringify(test.changed) !== JSON.stringify(PLAN_OVR.changed)) { S.pendingReload = true; S.newPlan = test; banner(); }
  }
  async function syncNow(manual) {
    if (!on() || S.busy) return; S.busy = true; refresh();
    try { await pushAll(false); await pullPlan(); if (manual) toast("Sincronizzato"); }
    catch (e) { cfg.lastError = String(e.message || e); store(); if (manual) toast("Sincronizzazione non riuscita: " + cfg.lastError); }
    finally { S.busy = false; refresh(); }
  }
  function schedule() { if (!on() || cfg.auto === false) return; clearTimeout(S.timer); S.timer = setTimeout(() => syncNow(false), 8000); }
  function banner() {
    const old = document.getElementById("syncBanner"); if (old) old.remove();
    const p = S.newPlan || {};
    document.body.insertAdjacentHTML("beforeend", `<div id="syncBanner" class="sync-banner"><div><b>Piano aggiornato${p.version ? " (versione " + p.version + ")" : ""}</b><span>${esc(p.note || "Nuove modifiche approvate.")}</span></div><button class="btn" data-act="sync-reload">Applica</button></div>`);
  }

  /* salvataggio → sincronizzazione differita */
  if (typeof window.saveState === "function") { const orig = window.saveState; window.saveState = function () { const r = orig.apply(this, arguments); schedule(); return r; }; }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && S.timer && on()) { clearTimeout(S.timer); S.timer = 0; pushAll(false).catch(() => { }); } else if (document.visibilityState === "visible" && on()) pullPlan().catch(() => { }); });
  if (on()) setTimeout(() => syncNow(false), 1500);

  /* ------------------------------------------------------------ interfaccia (Profilo) */
  const when = iso => iso ? new Date(iso).toLocaleString("it-IT", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "mai";
  function card() {
    if (!on()) return `<section class="card form" id="syncCard"><div class="lbl up">Collegamento con Claude</div>
      <div class="sub" style="margin:6px 0 10px">Collega un repository GitHub <b>privato</b>: l'app vi salva i dati (sedute, test, sonno, metriche dei video) e Claude, quando glielo chiedi, li legge e propone modifiche al piano con una pull request. Le modifiche arrivano qui solo dopo che le approvi.</div>
      <ol class="steps"><li>Su GitHub crea un repository privato, per esempio <b>boulder-lab-data</b>.</li><li>Crea un token "fine-grained" (Impostazioni → Developer settings → Personal access tokens) con accesso solo a quel repository e permesso <b>Contents: Read and write</b>.</li><li>Inseriscilo qui sotto: resta solo in questo browser.</li></ol>
      <div class="grid2"><label class="fld"><span>Utente GitHub</span><input id="syncOwner" value="${esc(cfg.owner || "pietrofugazzola9-svg")}" autocomplete="off"></label>
      <label class="fld"><span>Repository</span><input id="syncRepo" value="${esc(cfg.repo || "boulder-lab-data")}" autocomplete="off"></label></div>
      <label class="fld"><span>Token</span><input id="syncToken" type="password" autocomplete="off" placeholder="github_pat_…"></label>
      <button class="btn" data-act="sync-connect">Collega</button>${cfg.lastError ? `<div class="warnbox">${esc(cfg.lastError)}</div>` : ""}</section>`;
    const P = PLAN_OVR;
    return `<section class="card" id="syncCard"><div class="row-between"><div class="lbl up">Collegamento con Claude</div><span class="pill">${S.busy ? "sincronizzo…" : cfg.lastError ? "errore" : "attivo"}</span></div>
      <div class="sub" style="margin:6px 0">Repository privato <b>${esc(cfg.owner)}/${esc(cfg.repo)}</b><br>Ultimo invio dati: ${esc(when(cfg.lastPush))} · ultimo controllo del piano: ${esc(when(cfg.lastPull))}</div>
      ${cfg.lastError ? `<div class="warnbox">${esc(cfg.lastError)}</div>` : ""}
      <div class="lbl up" style="margin-top:10px">Piano</div>
      ${P.active ? `<div class="sub">Aggiornamento in uso: <b>versione ${P.version}</b>${P.date ? " del " + esc(fmtDate(P.date)) : ""}</div>${P.note ? `<div class="cuebox" style="margin-top:6px">${esc(P.note)}</div>` : ""}<div class="sub" style="margin-top:6px">Modifiche: ${esc(P.changed.join(", "))}</div>${P.errors.length ? `<div class="warnbox">Ignorato: ${esc(P.errors.join("; "))}</div>` : ""}` : `<div class="sub">Piano base, nessun aggiornamento approvato.</div>`}
      ${S.pendingReload ? `<button class="btn" data-act="sync-reload" style="margin-top:8px">Applica il nuovo aggiornamento</button>` : ""}
      <div class="hint" style="margin-top:8px">Per aggiornarlo scrivi a Claude, per esempio: "aggiorna il piano con gli ultimi test e video". Riceverai una pull request da approvare su GitHub.</div>
      <label class="va-check"><input type="checkbox" id="syncAuto" ${cfg.auto !== false ? "checked" : ""}> Invia i dati automaticamente dopo ogni modifica</label>
      <div class="btnrow"><button class="btn ghost" data-act="sync-now">Sincronizza ora</button>${P.active ? `<button class="btn ghost" data-act="sync-base">Usa il piano base</button>` : ""}</div>
      <button class="link danger" data-act="sync-off" style="margin-top:10px">Scollega (il token viene cancellato da questo browser)</button></section>`;
  }
  function refresh() { const el = document.getElementById("syncCard"); if (el) el.outerHTML = card(); }
  document.addEventListener("click", async e => {
    const a = e.target.closest("[data-act^='sync-']"); if (!a) return;
    const act = a.dataset.act;
    if (act === "sync-connect") {
      const o = document.getElementById("syncOwner").value, r = document.getElementById("syncRepo").value, t = document.getElementById("syncToken").value;
      if (!o || !r || !t) return toast("Compila utente, repository e token");
      a.disabled = true; a.textContent = "Collegamento…";
      try { await connect(o, r, t); toast("Collegato: dati inviati al repository privato"); }
      catch (err) { const keep = { owner: o, repo: r, lastError: String(err.message || err) }; cfg = keep; store(); toast("Non collegato: " + keep.lastError); }
      refresh();
    }
    else if (act === "sync-now") syncNow(true);
    else if (act === "sync-reload") location.reload();
    else if (act === "sync-base") { if (!confirm("Tornare al piano base? Gli aggiornamenti approvati non verranno più applicati su questo dispositivo finché non ne arriva uno nuovo.")) return; try { localStorage.removeItem(PLAN_OVR_KEY); } catch (err) { } location.reload(); }
    else if (act === "sync-off") { if (!confirm("Scollegare? I dati restano nel repository; da questo browser viene cancellato il token.")) return; cfg = { owner: cfg.owner, repo: cfg.repo }; store(); refresh(); }
  });
  document.addEventListener("change", e => { if (e.target.id === "syncAuto") { cfg.auto = e.target.checked; store(); } });

  if (typeof ui !== "undefined" && ui.tab === "profilo" && typeof render === "function") render();
  window.SyncUI = { card, syncNow, pullPlan, _cfg: () => ({ ...cfg, token: cfg.token ? "***" : "" }), _internals: { enc, dec, statePayload, basePlan, catalog, CLAUDE_MD } };
})();

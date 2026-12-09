/* ============================================================================
   Boulder Lab · video-ui.js — interfaccia del modulo "Analisi video".
   Usa lo stato e gli helper dell'app (state, saveState, esc, openSheet, toast…)
   e il motore VideoAnalyzer. Il video non viene mai salvato.
   ============================================================================ */
(function () {
  "use strict";
  const VA = window.VideoAnalyzer;
  const V = { sel: [], job: null, cur: null, player: null, showBio: true };

  /* ---------------- IndexedDB: punti grezzi e miniature (fuori da localStorage) ---------------- */
  const IDB = {
    db: null,
    open() { if (this.db) return Promise.resolve(this.db); return new Promise((res, rej) => { const r = indexedDB.open("boulder_lab_media", 1); r.onupgradeneeded = () => r.result.createObjectStore("blobs"); r.onsuccess = () => res(this.db = r.result); r.onerror = () => rej(r.error); }); },
    async put(k, v) { const db = await this.open(); return new Promise((res, rej) => { const tx = db.transaction("blobs", "readwrite"); tx.objectStore("blobs").put(v, k); tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); },
    async get(k) { const db = await this.open(); return new Promise((res, rej) => { const q = db.transaction("blobs").objectStore("blobs").get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); },
    async del(k) { const db = await this.open(); return new Promise(res => { const tx = db.transaction("blobs", "readwrite"); tx.objectStore("blobs").delete(k); tx.oncomplete = res; tx.onerror = res; }); }
  };

  const list = () => state.videoAnalyses || (state.videoAnalyses = []);
  const f1 = x => x == null || !isFinite(x) ? "—" : String(Math.round(x * 10) / 10).replace(".", ",");
  const f2 = x => x == null || !isFinite(x) ? "—" : x.toFixed(2).replace(".", ",");
  const ARMS = { tese: "braccia tese", piegate: "braccia piegate", semi: "braccia semi-piegate", nd: "braccia non visibili" };
  const ARMCOL = { tese: "#5ED69A", piegate: "#FF5F63", semi: "#F2C14E", nd: "#8C9198" };
  const NA = `<span class="na">Dato non affidabile (inquadratura/occlusione)</span>`;

  /* ======================================================= ELENCO (Analisi → Video) */
  function view() {
    let h = `<section class="card"><div class="row-between"><div class="lbl up">Analisi video dei tentativi</div><span class="sub">${list().length} salvate</span></div>
      <div class="sub" style="margin:6px 0 4px">Tutto avviene sul telefono: il video non viene caricato né salvato, restano solo le metriche.</div>
      <button class="btn" data-act="va-new">＋ Nuova analisi</button>
      <button class="link" data-act="va-howto" style="margin-top:8px">Come riprendere il tentativo</button></section>`;
    if (V.sel.length) h += `<section class="card"><div class="row-between"><span class="sub">${V.sel.length} di 2 selezionati per il confronto</span><span>${V.sel.length === 2 ? `<button class="link" data-act="va-compare">Confronta</button>` : ""} <button class="link" data-act="va-clearsel">Annulla</button></span></div></section>`;
    const L = [...list()].sort((a, b) => (a.date + a.created).localeCompare(b.date + b.created) * (V.sortAsc ? 1 : -1));
    if (!L.length) h += `<section class="card"><div class="sub">Nessuna analisi salvata.</div></section>`;
    else {
      h += `<div class="row-between" style="margin:2px 4px 8px"><div class="lbl up">Galleria · ${L.length}</div><button class="link" data-act="va-sort">${V.sortAsc ? "Dalla più vecchia ↑" : "Dalla più recente ↓"}</button></div>`;
      let month = "";
      h += L.map(a => {
        const s = a.score && a.score.value;
        const m = parseD(a.date).toLocaleDateString("it-IT", { month: "long", year: "numeric" });
        const head = m !== month ? `<div class="va-month">${esc(m)}</div>` : ""; month = m;
        return head + `<article class="va-card"><button class="va-cover" data-act="va-play" data-id="${esc(a.id)}" data-thumb="${esc(a.id)}" aria-label="Apri ${esc(a.block.name || "analisi")}">
          ${a.clip ? `<span class="va-playic">▶</span><span class="va-dur">${f1(a.clip.end - a.clip.start)} s</span>` : `<span class="va-noclip">solo risultati</span>`}
          <span class="va-badge ${s == null ? "" : s >= 75 ? "ok" : s >= 55 ? "warn" : "bad"}">${s == null ? "—" : s}</span></button>
          <div class="va-cap"><div class="bn">${esc(a.block.name || "Blocco senza nome")}</div>
          <div class="sub">${esc(fmtDate(a.date))} · ${esc(a.block.grade || "—")}${a.block.attempt ? " · tent. " + esc(a.block.attempt) : ""} · ${esc(a.block.outcome === "top" ? "chiuso" : a.block.outcome === "caduta" ? "caduta" : "—")}</div>
          <div class="actions"><button class="link" data-act="va-sel" data-id="${esc(a.id)}">${V.sel.includes(a.id) ? "✓ Scelto" : "Confronta"}</button><button class="link danger" data-act="va-del" data-id="${esc(a.id)}">Elimina</button></div></div></article>`;
      }).join("");
      h += `<div class="sub" id="vaStorage" style="margin:6px 4px 12px"></div>`;
      setTimeout(storageInfo, 0);
    }
    if (list().length >= 2) h += trendCard();
    setTimeout(loadThumbs, 0);
    return h;
  }
  function trendCard() {
    const L = list().filter(a => a.score && a.score.value != null);
    if (L.length < 2) return "";
    return `<section class="card"><div class="lbl up">Andamento dell'indice e della fluidità</div>${CH.line([
      { name: "Indice 0–100", color: "#FF7A45", points: L.map(a => ({ x: +parseD(a.date) + (a.block.attempt || 0) * 3600e3, y: a.score.value })) },
      { name: "Fluidità (componente)", color: "#7FB8FF", points: L.filter(a => a.score.components.fluency != null).map(a => ({ x: +parseD(a.date) + (a.block.attempt || 0) * 3600e3, y: a.score.components.fluency })) }], { yMin: 0, yMax: 100 })}</section>`;
  }
  async function storageInfo() {
    const el = document.getElementById("vaStorage"); if (!el || !navigator.storage || !navigator.storage.estimate) return;
    try { const e = await navigator.storage.estimate(); el.textContent = `Spazio usato dall'app sul dispositivo: ${fmtMB(e.usage)}. I video della galleria restano solo su questo telefono: scarica quelli che vuoi conservare.`; } catch (e) { }
    try { if (navigator.storage.persist) navigator.storage.persist(); } catch (e) { }
  }
  async function loadThumbs() {
    for (const el of document.querySelectorAll("[data-thumb]")) {
      if (el.dataset.loaded) continue; el.dataset.loaded = 1;
      try { const b = await IDB.get(el.dataset.thumb + ":thumb"); if (b) { const u = URL.createObjectURL(b); el.style.backgroundImage = `url(${u})`; setTimeout(() => URL.revokeObjectURL(u), 60000); } } catch (e) { }
    }
  }

  /* ======================================================= NUOVA ANALISI */
  function newForm() {
    const logs = state.logs.filter(l => daysBetween(l.date, todayStr()) <= 21).slice(0, 20);
    openSheet(`<div class="eyebrow">Analisi video</div><h2 class="h2">Nuova analisi</h2>
      <form class="form" data-form="va-new">
        <label class="fld"><span>Video del tentativo</span><input type="file" name="file" accept="video/*" required></label>
        <div class="grid2">
          <label class="fld"><span>Blocco</span><input name="name" maxlength="60" placeholder="es. Moon benchmark 6C+"></label>
          <label class="fld"><span>Grado</span><select name="grade"><option value="">—</option>${GRADES.map(g => `<option>${g}</option>`).join("")}</select></label>
          <label class="fld"><span>Pendenza</span><select name="bucket"><option value="40">${BUCKETS["40"]}</option><option value="30-35">${BUCKETS["30-35"]}</option><option value="0-25">${BUCKETS["0-25"]}</option></select></label>
          <label class="fld"><span>Inclinazione parete (°)</span><input name="wallDeg" type="number" min="-20" max="70" step="1" inputmode="numeric" placeholder="auto: 15 / 32 / 40"></label>
          <label class="fld"><span>Tentativo n°</span><input name="attempt" type="number" min="1" max="99" inputmode="numeric" placeholder="1"></label>
          <label class="fld"><span>Esito</span><select name="outcome"><option value="top">Chiuso (top)</option><option value="caduta">Caduta</option></select></label>
          <label class="fld"><span>Punto più alto (se caduta)</span><input name="highPoint" maxlength="40" placeholder="es. presa 9"></label>
          <label class="fld"><span>Seduta collegata</span><select name="logId"><option value="">—</option>${logs.map(l => `<option value="${esc(l.id)}">${esc(fmtDate(l.date))} · ${esc(sessionInfo(l.code).title).slice(0, 40)}</option>`).join("")}</select></label>
          <label class="fld"><span>Precisione</span><select name="model"><option value="full">Precisa (consigliata)</option><option value="lite">Veloce</option></select></label>
          <label class="fld"><span>Fotogrammi analizzati</span><select name="fps"><option value="15">15 al secondo</option><option value="20" selected>20 al secondo</option><option value="25">25 al secondo</option></select></label>
        </div>
        <div class="hint">Più fotogrammi e modello preciso = più tempo. Su un telefono recente circa 1–2 minuti per 30 s di video.</div>
        <button class="btn" type="submit">Analizza</button></form>`, false);
  }
  async function startJob(f) {
    const file = f.file.files[0]; if (!file) return toast("Scegli un video");
    const meta = { name: f.name.value.trim(), grade: f.grade.value, bucket: f.bucket.value, attempt: num(f.attempt.value), outcome: f.outcome.value, highPoint: f.highPoint.value.trim(), logId: f.logId.value, wallDeg: num(f.wallDeg.value) };
    const ctrl = new AbortController(); V.job = { ctrl, file, meta };
    openSheet(`<div class="eyebrow">Analisi video</div><h2 class="h2">Analisi in corso</h2>
      <div class="sub" id="vaPhase">Caricamento del modello…</div>
      <div class="vabar"><i id="vaBar" style="width:0%"></i></div>
      <div class="row-between"><span class="num" id="vaPct">0%</span><span class="sub" id="vaEta"></span></div>
      <div class="hint">Puoi restare su questa schermata: il telefono deve restare acceso e l'app aperta.</div>
      <button class="btn ghost" data-act="va-cancel">Annulla analisi</button>`, false);
    const set = p => {
      const bar = document.getElementById("vaBar"); if (!bar) return;
      document.getElementById("vaPhase").textContent = p.phase === "model" ? "Caricamento del modello… (solo la prima volta richiede qualche secondo in più)" : `Analisi dei fotogrammi · ${p.frame} di ~${p.of}`;
      const pct = Math.round((p.pct || 0) * 100); bar.style.width = pct + "%"; document.getElementById("vaPct").textContent = pct + "%";
      document.getElementById("vaEta").textContent = p.eta != null && isFinite(p.eta) ? `circa ${p.eta > 60 ? Math.round(p.eta / 60) + " min" : Math.max(1, Math.round(p.eta)) + " s"}` : "";
    };
    try {
      const raw = await VA.extract(file, { fps: +f.fps.value, model: f.model.value }, set, ctrl.signal);
      V.job = null;
      openReview({ raw, file, meta, isNew: true });
    } catch (err) {
      V.job = null;
      const m = String(err && err.message || err);
      if (m === "ANNULLATO") { toast("Analisi annullata"); closeSheet(); return; }
      openSheet(`<div class="eyebrow">Analisi video</div><h2 class="h2">Analisi non riuscita</h2><div class="warnbox">${m === "FORMATO" ? "Il browser non riesce a leggere questo video. Sugli iPhone i video sono spesso in HEVC: prova da Safari, oppure imposta Fotocamera → Formati → \"Più compatibile\" e registra di nuovo." : "Errore: " + esc(m) + ". Controlla la connessione: la prima volta il modello (circa 9 MB) va scaricato."}</div><button class="btn ghost" data-act="va-new">Riprova</button>`, false);
    }
  }

  /* ======================================================= REVISIONE: ritaglio + risultati + video */
  function openReview(o) {
    const D = VA.prepare(o.raw);
    const trim = o.trim || VA.autoTrim(D);
    V.cur = { ...o, D, trim: { start: trim.start, end: trim.end }, autoOk: trim.ok !== false };
    V.cur.body = o.body && o.body.massKg ? o.body : bodyNow();
    V.cur.res = VA.compute(D, V.cur.trim, bioMeta());
    const dur = D.t[D.n - 1];
    openSheet(`<div class="eyebrow">${o.isNew ? "Nuova analisi" : "Rivedi"} · ${esc(o.meta.name || "blocco")}</div><h2 class="h2">Risultato</h2>
      ${o.clipBlob && !o.file ? `<div class="va-stage"><video id="vaVideo" playsinline muted controls></video></div><div class="row-between" style="margin-top:6px"><span class="sub">Video salvato · ${esc(fmtMB(o.clipMeta.bytes))}</span><a class="link" id="vaDl" download="${esc(clipName(o))}">Scarica il video</a></div>` : ""}
      ${o.file ? `<div class="va-stage"><video id="vaVideo" playsinline muted controls></video><canvas id="vaCanvas"></canvas></div>
      <div class="va-legend"><span><i style="background:#5ED69A"></i>movimento</span><span><i style="background:#F2C14E"></i>lento</span><span><i style="background:#FF5F63"></i>fermo</span><span>scheletro: colore = affidabilità del punto</span></div>
      <label class="va-check" style="margin:4px 0 0"><input type="checkbox" id="vaBio" ${V.showBio ? "checked" : ""}> Mostra appoggi, carichi stimati (kg) e velocità (m/s) sullo scheletro</label>` : ""}
      <div class="va-timeline" id="vaTimeline"></div>
      <div class="card form" style="margin-top:10px"><div class="lbl up">Inizio e fine della salita ${V.cur.autoOk ? "(rilevati in automatico)" : "(da controllare)"}</div>
        <div class="grid2"><label class="fld"><span>Inizio: <b id="vaS">${f1(V.cur.trim.start)} s</b></span><input type="range" id="vaTrimS" min="0" max="${dur.toFixed(2)}" step="0.05" value="${V.cur.trim.start.toFixed(2)}"></label>
        <label class="fld"><span>Fine: <b id="vaE">${f1(V.cur.trim.end)} s</b></span><input type="range" id="vaTrimE" min="0" max="${dur.toFixed(2)}" step="0.05" value="${V.cur.trim.end.toFixed(2)}"></label></div>
        <div class="hint">Escludi il tempo a terra: l'inizio è quando stacchi i piedi, la fine il top o la caduta.</div></div>
      <div id="vaResults"></div>
      <label class="va-check" id="vaClipOpt" ${o.file ? "" : "hidden"}><input type="checkbox" id="vaWantClip" ${o.file ? "checked" : ""}> Salva anche il video con lo scheletro nella galleria (480 px, circa 1–3 MB)</label>
      ${o.isNew ? `<button class="btn" data-act="va-save">Salva il risultato</button>` : `<button class="btn" data-act="va-update">Salva le modifiche</button>`}
      ${o.isNew ? "" : `<button class="link danger" data-act="va-del" data-id="${esc(o.id)}" style="margin-top:12px">Elimina questa analisi</button>`}`, false);
    renderResults();
    if (o.file) setupPlayer(o.file);
    else if (o.clipBlob) { setupClipPlayer(o.clipBlob, o.clipMeta); const a = document.getElementById("vaDl"); if (a) { const u = URL.createObjectURL(o.clipBlob); a.href = u; setTimeout(() => URL.revokeObjectURL(u), 10 * 60e3); } }
  }
  /* massa (ultimo peso registrato nei test) e statura (Profilo) usate per m/s e kg */
  function bodyNow() { let m = null; try { m = currentTest().bw ?? null; } catch (e) { } return { massKg: m, heightCm: state.heightCm || null }; }
  function bioMeta() { const c = V.cur; return { massKg: c.body && c.body.massKg, heightCm: c.body && c.body.heightCm, wallDeg: c.meta.wallDeg, bucket: c.meta.bucket }; }
  const fmtMB = b => b ? (b / 1048576).toFixed(1).replace(".", ",") + " MB" : "—";
  function clipName(o) { const ext = (o.clipMeta && o.clipMeta.mime || "").includes("mp4") ? "mp4" : "webm"; return `boulderlab_${(o.date || todayStr())}_${(o.meta.name || "blocco").replace(/[^\w\- ]/g, "").replace(/\s+/g, "_").slice(0, 30)}.${ext}`; }
  function renderResults() {
    const r = V.cur.res, M = r.metrics, R = r.reliability, S = r.score, cfg = VA.METRIC_CONFIG;
    const comp = [["fluency", "Fluidità"], ["trajectory", "Traiettoria"], ["rhythm", "Ritmo e pause"], ["stability", "Stabilità del bacino"]];
    const best = bestOnBlock();
    let h = `<section class="card"><div class="row-between"><div><div class="lbl up">Indice di efficienza</div><div class="sub">pesi dichiarati, non validati: usalo per confrontarti con te stesso</div></div>
      <div class="va-score big ${S.value == null ? "" : S.value >= 75 ? "ok" : S.value >= 55 ? "warn" : "bad"}">${S.value == null ? "—" : S.value}<small>/100</small></div></div>
      ${best && S.value != null ? `<div class="sub" style="margin-top:4px">Miglior tentativo salvato su questo blocco: ${best.score.value} (${S.value - best.score.value >= 0 ? "+" : ""}${S.value - best.score.value})</div>` : ""}
      ${S.value == null ? `<div class="warnbox">Indice non calcolato: affidabilità del tracciamento ${R.overall}% (minimo ${cfg.coverageMin * 100}%).</div>` : ""}
      <div class="bars">${comp.map(([k, l]) => { const v = S.components[k]; return `<div class="r"><span class="n">${l}<small>peso ${Math.round(S.weights[k] * 100)}%</small></span><div class="tr"><div class="f ${v == null ? "" : v >= 75 ? "ok" : v >= 55 ? "warn" : "bad"}" style="width:${v || 0}%"></div></div><span class="p num">${v == null ? "—" : v}</span></div>`; }).join("")}</div></section>`;
    h += `<section class="card"><div class="lbl up">Osservazioni</div><ul class="va-notes">${r.notes.map(n => `<li>${esc(n)}</li>`).join("")}</ul></section>`;
    const row = (l, v, hint) => `<tr><td>${l}${hint ? `<small>${hint}</small>` : ""}</td><td class="r">${v}</td></tr>`;
    h += `<section class="card"><div class="lbl up">Metriche</div><table class="tbl va-tbl"><tbody>
      ${row("Tempo sul blocco", f1(M.timeS) + " s")}
      ${row("Immobilità", M.immobilityPct == null ? NA : M.immobilityPct + "%", "tempo fermo / tempo totale")}
      ${row("Soste > " + String(cfg.pauseMinS).replace(".", ",") + " s", M.immobilityPct == null ? NA : M.pauses.length + (M.pausesLong ? ` (${M.pausesLong} oltre ${cfg.longPauseS} s)` : ""))}
      ${row("Fluidità SPARC", M.sparc == null ? NA : f2(M.sparc), "più vicino a 0 = più fluido")}
      ${row("Jerk log-adimensionale", M.ldlj == null ? NA : f2(M.ldlj), "confronto con gli studi")}
      ${row("Entropia della traiettoria (GIE)", M.gie == null ? NA : f2(M.gie), "più basso = percorso più diretto")}
      ${row("Efficienza della traiettoria", M.pathEff == null ? NA : Math.round(M.pathEff * 100) + "%", "spostamento netto / percorso")}
      ${row("Laterale / verticale", M.lateralRatio == null ? NA : f2(M.lateralRatio))}
      ${row("Oscillazione del bacino", M.lateralSd == null ? NA : f2(M.lateralSd) + " busti")}
      ${row("Riaggiustamenti mani", M.hands == null ? NA : M.hands.corrections + ` <small>(sperimentale)</small>`)}
      ${row("Riaggiustamenti piedi", M.feet == null ? NA : M.feet.corrections + ` <small>(sperimentale)</small>`)}
      </tbody></table></section>`;
    h += bioCard(M, r);
    h += `<section class="card"><div class="lbl up">Affidabilità del tracciamento</div><div class="va-rel">${[["overall", "Totale"], ["hips", "Anche"], ["shoulders", "Spalle"], ["wrists", "Polsi"], ["ankles", "Caviglie"], ["elbows", "Gomiti"]].map(([k, l]) => `<div class="${R[k] >= 80 ? "ok" : R[k] >= 60 ? "warn" : "bad"}"><b>${R[k]}%</b><span>${l}</span></div>`).join("")}</div>
      <div class="hint">Sotto il 60% la metrica che dipende da quei punti non viene mostrata.</div></section>`;
    h += `<section class="card"><div class="lbl up">Traiettoria del bacino</div>${trajSvg([{ traj: r.traj, color: "#FF7A45" }])}</section>`;
    const el = document.getElementById("vaResults"); if (el) el.innerHTML = h;
    renderTimeline();
  }
  function bioCard(M, r) {
    const C = M.contacts, Sp = M.speedMs, F = M.force, body = V.cur.body || {}, row = (l, v, hint) => `<tr><td>${l}${hint ? `<small>${hint}</small>` : ""}</td><td class="r">${v}</td></tr>`;
    const miss = [];
    if (!body.heightCm) miss.push("la tua altezza (Profilo → Atleta)"); if (!body.massKg) miss.push("il peso corporeo (Profilo → nuova rilevazione)");
    const NS = body.heightCm ? NA : "—", NF = body.massKg ? NA : "—";
    const wall = F ? F.wallDeg : (V.cur.meta.wallDeg ?? VA.BIO.wallByBucket[V.cur.meta.bucket] ?? 30);
    let h = `<section class="card"><div class="row-between"><div class="lbl up">Appoggi, velocità e carichi</div><span class="pill">stima</span></div>
      ${miss.length ? `<div class="warnbox">Per velocità in m/s e carichi in kg serve ${miss.join(" e ")}.</div>` : ""}
      <table class="tbl va-tbl"><tbody>
      ${row("Tempo su 4 / 3 / 2 appoggi", C ? `${C.p4}% · ${C.p3}% · ${C.p2}%` : NA, C ? `su 1 o nessuno: ${C.p01}%` : "")}
      ${row("Piedi staccati", C ? `${f1(C.feetOffS)} s (${C.feetOffPct}%)` : NA, "appeso solo alle mani")}
      ${row("Piazzamenti dei piedi", C ? C.footPlacements : NA, C ? `prese di mano: ${C.handMoves}` : "")}
      ${row("Velocità media del baricentro", Sp ? f2(Sp.meanMs) + " m/s" : NS, Sp ? `picco ${f2(Sp.peakMs)} m/s a ${f1(Sp.peakT)} s` : "")}
      ${row("Velocità di salita", Sp && Sp.ascentMs != null ? f2(Sp.ascentMs) + " m/s" : NS, Sp && Sp.gainM != null ? `dislivello del baricentro ${f2(Sp.gainM)} m` : "")}
      ${row("Peso sulle mani (media)", F && F.handPct != null ? F.handPct + "%" : NF, F ? `parete ${wall}° · ${fmt1(F.massKg)} kg${F.dynamic ? " · con accelerazioni" : ""}` : "")}
      ${row("Picco su una mano", F ? `${F.peakHandKg} kg` : NF, F && F.peakHandT != null ? `mano ${F.peakHandSide} a ${f1(F.peakHandT)} s · ${Math.round(F.peakHandKg / F.massKg * 100)}% del peso` : "")}
      ${row("Picco su un piede", F ? `${F.peakFootKg} kg` : NF)}
      </tbody></table>
      <div class="hint">Carichi stimati con un modello di equilibrio (non misurati): servono a confrontare i tuoi tentativi tra loro, non come valori assoluti. Cerchio tratteggiato = appoggio dedotto (mano o piede coperti dal corpo).</div><details class="va-info"><summary>Come sono calcolati</summary><div class="prose">
      <p><b>Appoggi.</b> Una mano (nocche) o un piede (tallone e caviglia) è in appoggio quando resta fermo per almeno 0,25 s: con la telecamera ferma, una presa non si muove. Se la mano sparisce dietro al corpo l'appoggio resta valido fino a 4 s (cerchio tratteggiato).</p>
      <p><b>Velocità.</b> È quella del baricentro, calcolato con il modello a 14 segmenti di Winter (masse e posizioni standard di testa, tronco, braccia e gambe). I pixel diventano metri con la lunghezza del busto, circa il 29% della statura. È la velocità nel piano dell'immagine: gli spostamenti verso la telecamera non si vedono.</p>
      <p><b>Carichi.</b> Il peso (più la spinta delle accelerazioni, m·(g + a)) viene ripartito tra mani e piedi con un modello di equilibrio della parete inclinata: tra le infinite soluzioni possibili si sceglie quella che richiede le forze più piccole (ottimizzazione statica), con i piedi che possono spingere solo verso il basso entro l'attrito. Il modello è tarato sulle misure con piattaforme di forza: 43% del peso sulle mani su parete verticale e 62% su uno strapiombo di 10° (Noé et al. 2001); più la parete è ripida, più carico passa alle mani (Eur J Appl Physiol 2025). Tra destra e sinistra il carico è diviso con la regola della leva, in base a dove si trova il baricentro.</p>
      <p><b>Limiti.</b> Da un video frontale non si vede quanto il bacino è lontano dalla parete (assunto 25 cm) né la forma delle prese: due arrampicatori nella stessa posizione possono distribuire il peso in modo diverso. Per questo i valori sono indicativi (errore atteso di ±15–20 punti percentuali sulla quota mani/piedi) e il loro uso migliore è il confronto tra tentativi ripresi allo stesso modo.</p>
      <p class="sub">Fonti: Noé, Quaine, Martin 2001 (Gait Posture); studio sulla distribuzione delle forze a diverse pendenze, Eur J Appl Physiol 2025; Winter, Biomechanics and Motor Control of Human Movement (2009); Quaine &amp; Martin 1999.</p></div></details></section>`;
    return h;
  }
  function bestOnBlock() {
    const name = (V.cur.meta.name || "").trim().toLowerCase(); if (!name) return null;
    return list().filter(a => a.id !== V.cur.id && (a.block.name || "").trim().toLowerCase() === name && a.score && a.score.value != null).sort((a, b) => b.score.value - a.score.value)[0] || null;
  }
  function renderTimeline() {
    const el = document.getElementById("vaTimeline"); if (!el) return;
    const D = V.cur.D, dur = D.t[D.n - 1] || 1, tr = V.cur.trim, M = V.cur.res.metrics;
    el.innerHTML = `<div class="va-tl"><div class="va-tl-trim" style="left:${tr.start / dur * 100}%;width:${(tr.end - tr.start) / dur * 100}%"></div>
      ${M.pauses.map(p => `<button class="va-mark" title="${esc(f1(p.rel))} s · ${esc(f1(p.d))} s · ${esc(ARMS[p.arms])}" data-act="va-seek" data-t="${p.t}" style="left:${p.t / dur * 100}%;width:${Math.max(1.2, p.d / dur * 100)}%;background:${ARMCOL[p.arms]}"></button>`).join("")}
      <div class="va-tl-head" id="vaHead"></div></div>
      <div class="va-pauses">${M.pauses.length ? M.pauses.map(p => `<button class="chip" data-act="va-seek" data-t="${p.t}"><i style="background:${ARMCOL[p.arms]}"></i>${f1(p.rel)} s · ${f1(p.d)} s · ${ARMS[p.arms]}</button>`).join("") : `<span class="sub">Nessuna sosta oltre ${String(VA.METRIC_CONFIG.pauseMinS).replace(".", ",")} s.</span>`}</div>`;
  }
  function trajSvg(items) {
    const all = items.flatMap(it => it.traj); if (!all.length) return `<div class="empty">Nessun dato</div>`;
    const xs = all.map(p => p[1]), ys = all.map(p => p[2]);
    let x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys); const pad = 0.3;
    x0 -= pad; x1 += pad; y0 -= pad; y1 += pad; const span = Math.max(x1 - x0, y1 - y0);
    const W = 300, H = 300, sx = x => 10 + (x - x0) / span * (W - 20), sy = y => H - 10 - (y - y0) / span * (H - 20);
    let s = `<svg viewBox="0 0 ${W} ${H}" class="chart" style="max-width:320px;margin:8px auto 0">`;
    for (let g = Math.ceil(y0); g <= y1; g++) s += `<line x1="0" x2="${W}" y1="${sy(g)}" y2="${sy(g)}" class="grid"/>`;
    items.forEach(it => {
      for (let k = 1; k < it.traj.length; k++) { const a = it.traj[k - 1], b = it.traj[k]; s += `<line x1="${sx(a[1]).toFixed(1)}" y1="${sy(a[2]).toFixed(1)}" x2="${sx(b[1]).toFixed(1)}" y2="${sy(b[2]).toFixed(1)}" stroke="${it.color || (b[3] ? "#5ED69A" : "#FF5F63")}" stroke-width="2.4" stroke-linecap="round" ${it.dash ? 'stroke-dasharray="5 4"' : ""}/>`; }
      const f = it.traj[0], l = it.traj[it.traj.length - 1];
      s += `<circle cx="${sx(f[1])}" cy="${sy(f[2])}" r="4" fill="#EEECE7"/><circle cx="${sx(l[1])}" cy="${sy(l[2])}" r="4" fill="${it.color || "#FF7A45"}"/>`;
    });
    return s + `</svg><div class="legend"><span><i style="background:#EEECE7"></i>partenza</span><span>griglia = 1 lunghezza del busto</span>${items.length > 1 ? items.map(it => `<span><i style="background:${it.color}"></i>${esc(it.label || "")}</span>`).join("") : ""}</div>`;
  }

  /* ---------------- disegno di scheletro e scia (player e video salvato) ---------------- */
  const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28]];
  function jMap(res, n) { if (res._j && res._j.length === n) return res._j; const m = new Int32Array(n).fill(-1); (res.idx || []).forEach((k, j) => { if (k < n) m[k] = j; }); return (res._j = m); }
  /* box = area del video sul canvas: ox, oy, vw, vh; s = scala dei tratti (1 = schermo) */
  function drawOverlay(ctx, cur, time, box, s = 1, labels = false) {
    const D = cur.D, res = cur.res, cfg = VA.METRIC_CONFIG, { ox, oy, vw, vh } = box, J = jMap(res, D.n);
    const i = Math.max(0, Math.min(D.n - 1, Math.round((time - D.t[0]) * D.fps)));
    const base = i * 33 * 3, P = D.P;
    const X = k => ox + P[base + k * 3] * vw, Y = k => oy + P[base + k * 3 + 1] * vh, VIS = k => P[base + k * 3 + 2];
    const inTrim = time >= cur.trim.start && time <= cur.trim.end;
    // scia del bacino negli ultimi 4 s: verde = movimento, giallo = lento, rosso = fermo
    ctx.lineWidth = 4 * s; ctx.lineCap = "round";
    for (let k = Math.max(1, i - D.fps * 4); k <= i; k++) {
      if (!isFinite(D.x[k]) || !isFinite(D.x[k - 1]) || D.t[k] < cur.trim.start) continue;
      const j = J[k]; const sp = j >= 0 ? res.speed[j] : null, st = j >= 0 ? res.state[j] : null;
      ctx.strokeStyle = st === 0 ? "#FF5F63" : sp != null && sp < cfg.vHigh * 1.5 ? "#F2C14E" : "#5ED69A";
      ctx.globalAlpha = 0.35 + 0.65 * (1 - (i - k) / (D.fps * 4));
      ctx.beginPath(); ctx.moveTo(ox + D.x[k - 1] * D.S / D.W * vw, oy - D.y[k - 1] * D.S / D.H * vh); ctx.lineTo(ox + D.x[k] * D.S / D.W * vw, oy - D.y[k] * D.S / D.H * vh); ctx.stroke();
    }
    ctx.globalAlpha = 1;
    // scheletro: colore = affidabilità del punto
    ctx.lineWidth = 3 * s;
    for (const [a, b] of BONES) { const m = Math.min(VIS(a), VIS(b)); if (m < 0.3) continue; ctx.strokeStyle = m >= 0.7 ? "#5ED69A" : m >= 0.5 ? "#F2C14E" : "#FF5F63"; ctx.beginPath(); ctx.moveTo(X(a), Y(a)); ctx.lineTo(X(b), Y(b)); ctx.stroke(); }
    ctx.fillStyle = "#EEECE7";
    for (const k of [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) { if (VIS(k) < 0.3) continue; ctx.beginPath(); ctx.arc(X(k), Y(k), 3 * s, 0, 7); ctx.fill(); }
    if (inTrim && V.showBio && res.bio) drawBio(ctx, cur, i, box, s, J);
    if (!inTrim) { ctx.fillStyle = "rgba(0,0,0,.35)"; ctx.fillRect(ox, oy, vw, vh); }
    if (labels) {
      const fs = Math.max(11, Math.round(vw / 26));
      ctx.font = `700 ${fs}px Inter, system-ui, sans-serif`; ctx.textBaseline = "top";
      const tag = (txt, x, y, bg) => { const w = ctx.measureText(txt).width + fs; ctx.fillStyle = bg; ctx.fillRect(x, y, w, fs * 1.6); ctx.fillStyle = "#fff"; ctx.fillText(txt, x + fs / 2, y + fs * 0.3); return w; };
      const title = [cur.meta.name || "Boulder Lab", cur.meta.grade].filter(Boolean).join(" · ");
      tag(title, ox + fs / 2, oy + fs / 2, "rgba(0,0,0,.6)");
      const rel = Math.max(0, time - cur.trim.start);
      tag(inTrim ? `${f1(rel)} s` : time < cur.trim.start ? "prima della partenza" : "dopo il top", ox + fs / 2, oy + fs * 2.4, "rgba(0,0,0,.6)");
      const p = res.metrics.pauses.find(q => time >= q.t && time <= q.t + q.d);
      if (p && inTrim) tag(`SOSTA · ${ARMS[p.arms]}`, ox + fs / 2, oy + vh - fs * 2.4, ARMCOL[p.arms] === "#8C9198" ? "rgba(0,0,0,.6)" : ARMCOL[p.arms]);
      if (res.score && res.score.value != null) { const t2 = `${res.score.value}/100`; const w = ctx.measureText(t2).width + fs; tag(t2, ox + vw - w - fs / 2, oy + fs / 2, "rgba(255,122,69,.9)"); }
      // barra del ritaglio in basso
      const dur = D.t[D.n - 1] || 1; ctx.fillStyle = "rgba(0,0,0,.5)"; ctx.fillRect(ox, oy + vh - 4 * s, vw, 4 * s);
      ctx.fillStyle = "#FF7A45"; ctx.fillRect(ox, oy + vh - 4 * s, vw * Math.min(1, time / dur), 4 * s);
    }
  }
  /* appoggi (cerchi), carichi stimati (frecce verso il basso, kg) e baricentro con vettore velocità (m/s) */
  const COL_H = "#FF7A45", COL_F = "#5AA9FF", COL_V = "#5ED69A";
  function drawBio(ctx, cur, i, box, s, J) {
    const D = cur.D, B = cur.res.bio, j = J[i]; if (j < 0 || !B) return;
    const { ox, oy, vw, vh } = box, kx = D.S / D.W * vw, ky = D.S / D.H * vh; // 1 busto in pixel del canvas
    const px = x => ox + x * kx, py = y => oy - y * ky;
    const fs = Math.max(10, Math.round(Math.min(vw, vh) / 30));
    ctx.font = `700 ${fs}px Inter, system-ui, sans-serif`; ctx.textBaseline = "middle";
    const label = (txt, x, y, col) => { const w = ctx.measureText(txt).width + fs * 0.7, h = fs * 1.35; ctx.fillStyle = "rgba(0,0,0,.62)"; ctx.fillRect(x, y - h / 2, w, h); ctx.fillStyle = col; ctx.fillText(txt, x + fs * 0.35, y + 1); };
    const arrow = (x0, y0, x1, y1, col, w) => { const a = Math.atan2(y1 - y0, x1 - x0), hl = Math.max(6 * s, w * 2.6);
      ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = w; ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1 - Math.cos(a) * hl * 0.6, y1 - Math.sin(a) * hl * 0.6); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x1 - hl * Math.cos(a - 0.45), y1 - hl * Math.sin(a - 0.45)); ctx.lineTo(x1 - hl * Math.cos(a + 0.45), y1 - hl * Math.sin(a + 0.45)); ctx.closePath(); ctx.fill(); };
    const mass = B.mass;
    for (let e = 0; e < 4; e++) {
      const c = B.contact[e][j]; if (!c) continue;
      const x = px(B.ex[e][j]), y = py(B.ey[e][j]); if (!isFinite(x) || !isFinite(y)) continue;
      const col = e < 2 ? COL_H : COL_F;
      ctx.lineWidth = 3 * s; ctx.strokeStyle = col; ctx.setLineDash(c === 2 ? [4 * s, 3 * s] : []);
      ctx.beginPath(); ctx.arc(x, y, 9 * s, 0, 7); ctx.stroke(); ctx.setLineDash([]);
      const kg = B.F[e][j];
      if (mass && isFinite(kg) && kg >= 1) {
        const L = Math.min(2.2, kg / mass * 1.4) * kx; // peso intero = 1,4 busti
        arrow(x, y + 9 * s, x, y + 9 * s + L, col, Math.max(2.5, 4 * s * Math.min(1.4, 0.6 + kg / mass)));
        label(`${Math.round(kg)} kg`, x + 11 * s, y + 9 * s + L * 0.55, col);
      }
    }
    const cx = px(B.cx[j]), cy = py(B.cy[j]); if (!isFinite(cx) || !isFinite(cy)) return;
    ctx.fillStyle = "#fff"; ctx.strokeStyle = "#111"; ctx.lineWidth = 2 * s; ctx.beginPath(); ctx.arc(cx, cy, 6 * s, 0, 7); ctx.fill(); ctx.stroke();
    ctx.fillStyle = "#111"; ctx.beginPath(); ctx.arc(cx, cy, 2.2 * s, 0, 7); ctx.fill();
    if (B.mPerTU && isFinite(B.vx[j])) {
      const v = B.vM[j], k = Math.min(2.5, 1.2 / B.mPerTU) * kx; // 1 m/s ≈ 1,2 m sullo schermo, al massimo 2,5 busti
      if (v >= 0.05) { const ex = cx + B.vx[j] * B.mPerTU * k, ey = cy - B.vy[j] * B.mPerTU * k; arrow(cx, cy, ex, ey, COL_V, 3.5 * s); }
      label(`${v.toFixed(2).replace(".", ",")} m/s`, cx + 10 * s, cy - 14 * s, COL_V);
    }
  }
  function setupPlayer(file) {
    const v = document.getElementById("vaVideo"), c = document.getElementById("vaCanvas"); if (!v) return;
    if (V.player) V.player.stop();
    const url = URL.createObjectURL(file); v.src = url;
    let raf = 0, alive = true;
    const draw = () => {
      if (!alive || !document.body.contains(v) || !document.getElementById("sheet").classList.contains("on")) return stop();
      const D = V.cur.D, r = v.getBoundingClientRect(); const dpr = window.devicePixelRatio || 1;
      if (c.width !== Math.round(r.width * dpr)) { c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr); }
      const ctx = c.getContext("2d"); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, r.width, r.height);
      const ar = D.W / D.H, ew = r.width, eh = r.height; let vw = ew, vh = ew / ar; if (vh > eh) { vh = eh; vw = eh * ar; }
      drawOverlay(ctx, V.cur, v.currentTime, { ox: (ew - vw) / 2, oy: (eh - vh) / 2, vw, vh });
      const head = document.getElementById("vaHead"); if (head) head.style.left = (v.currentTime / (D.t[D.n - 1] || 1) * 100) + "%";
      raf = requestAnimationFrame(draw);
    };
    const stop = () => { alive = false; cancelAnimationFrame(raf); try { v.pause(); v.removeAttribute("src"); v.load(); } catch (e) { } URL.revokeObjectURL(url); };
    v.onloadeddata = () => { v.currentTime = V.cur.trim.start; draw(); };
    V.player = { stop, video: v, offset: 0 };
  }
  /* player del video salvato (lo scheletro è già impresso nel video) */
  function setupClipPlayer(blob, clip) {
    const v = document.getElementById("vaVideo"); if (!v) return;
    if (V.player) V.player.stop();
    const url = URL.createObjectURL(blob); v.src = url;
    let raf = 0, alive = true;
    const tick = () => { if (!alive || !document.body.contains(v) || !document.getElementById("sheet").classList.contains("on")) return stop();
      const head = document.getElementById("vaHead"), dur = V.cur.D.t[V.cur.D.n - 1] || 1; if (head) head.style.left = ((v.currentTime + clip.start) / dur * 100) + "%"; raf = requestAnimationFrame(tick); };
    const stop = () => { alive = false; cancelAnimationFrame(raf); try { v.pause(); v.removeAttribute("src"); v.load(); } catch (e) { } URL.revokeObjectURL(url); };
    v.onloadeddata = tick;
    V.player = { stop, video: v, offset: clip.start };
  }

  /* ---------------- registrazione del video con lo scheletro (bassa risoluzione) ---------------- */
  function clipMime() {
    const c = ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
    return c.find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || null;
  }
  async function renderClip(file, cur, onProgress = () => { }, signal) {
    const mime = clipMime(); if (!mime || !HTMLCanvasElement.prototype.captureStream) throw new Error("REGISTRAZIONE");
    const url = URL.createObjectURL(file);
    const v = document.createElement("video"); v.muted = true; v.playsInline = true; v.src = url;
    v.style.cssText = "position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0"; document.body.appendChild(v);
    try {
      await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error("FORMATO")); });
      const maxSide = 480, k = Math.min(1, maxSide / Math.max(v.videoWidth, v.videoHeight));
      const W = Math.round(v.videoWidth * k / 2) * 2, H = Math.round(v.videoHeight * k / 2) * 2;
      const c = document.createElement("canvas"); c.width = W; c.height = H; const ctx = c.getContext("2d");
      const start = Math.max(0, cur.trim.start - 1), end = Math.min(v.duration, cur.trim.end + 1);
      const stream = c.captureStream(30);
      const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 700000 });
      const chunks = []; rec.ondataavailable = e => e.data.size && chunks.push(e.data);
      const stopped = new Promise(res => rec.onstop = res);
      await new Promise(res => { const to = setTimeout(res, 2000); v.onseeked = () => { clearTimeout(to); res(); }; v.currentTime = start; });
      const paint = () => { ctx.drawImage(v, 0, 0, W, H); drawOverlay(ctx, cur, v.currentTime, { ox: 0, oy: 0, vw: W, vh: H }, W / 360, true); };
      paint(); rec.start(500);
      await new Promise((res, rej) => {
        let done = false; const fin = () => { if (done) return; done = true; v.pause(); res(); };
        const useRVFC = "requestVideoFrameCallback" in v;
        const loop = () => {
          if (done) return;
          if (signal && signal.aborted) { done = true; v.pause(); return rej(new Error("ANNULLATO")); }
          paint(); onProgress(Math.min(1, (v.currentTime - start) / (end - start)));
          if (v.currentTime >= end || v.ended) return fin();
          useRVFC ? v.requestVideoFrameCallback(loop) : requestAnimationFrame(loop);
        };
        v.onended = fin; v.play().then(() => (useRVFC ? v.requestVideoFrameCallback(loop) : requestAnimationFrame(loop))).catch(rej);
      });
      paint(); await new Promise(r => setTimeout(r, 200)); rec.stop(); await stopped;
      const blob = new Blob(chunks, { type: mime.split(";")[0] });
      return { blob, meta: { start, end, w: W, h: H, mime: mime.split(";")[0], bytes: blob.size } };
    } finally { v.pause(); v.removeAttribute("src"); v.load(); v.remove(); URL.revokeObjectURL(url); }
  }
  async function makeClip(rec) {
    if (!V.cur.file) return null;
    const ctrl = new AbortController(); V.clipJob = ctrl;
    openSheet(`<div class="eyebrow">Galleria</div><h2 class="h2">Creo il video con lo scheletro</h2>
      <div class="sub">Il video viene ridisegnato in tempo reale a bassa risoluzione (480 px): ci vuole quanto dura la salita.</div>
      <div class="vabar"><i id="vaClipBar" style="width:0%"></i></div><div class="num" id="vaClipPct">0%</div>
      <div class="hint">Tieni lo schermo acceso e l'app in primo piano.</div>
      <button class="btn ghost" data-act="va-clipskip">Salta: salva senza video</button>`, false);
    try {
      const out = await renderClip(V.cur.file, V.cur, p => { const b = document.getElementById("vaClipBar"); if (b) { b.style.width = Math.round(p * 100) + "%"; document.getElementById("vaClipPct").textContent = Math.round(p * 100) + "%"; } }, ctrl.signal);
      await IDB.put(rec.id + ":clip", out.blob);
      return out.meta;
    } catch (e) {
      if (String(e.message) !== "ANNULLATO") toast(String(e.message) === "REGISTRAZIONE" ? "Questo browser non può registrare il video: salvo solo i risultati" : "Video non creato: " + e.message);
      return null;
    } finally { V.clipJob = null; }
  }

  /* ======================================================= SALVATAGGIO / ELIMINAZIONE */
  function record() {
    const c = V.cur, r = c.res;
    return { id: c.id || uid("va"), created: c.created || new Date().toISOString(), date: c.date || todayStr(), logId: c.meta.logId || "",
      block: { name: c.meta.name || "", grade: c.meta.grade || "", bucket: c.meta.bucket || "", wallDeg: c.meta.wallDeg ?? null, attempt: c.meta.attempt || null, outcome: c.meta.outcome || "", highPoint: c.meta.highPoint || "" },
      body: { massKg: c.body && c.body.massKg || null, heightCm: c.body && c.body.heightCm || null },
      engine: { v: VA.ENGINE_VERSION, cfg: VA.METRIC_CONFIG.v, fps: c.raw.fps, model: c.raw.model || "full", delegate: c.raw.delegate || "" },
      trim: r.trim, reliability: r.reliability, metrics: r.metrics, score: r.score, traj: r.traj, notes: r.notes, clip: c.clip || null };
  }
  async function save(isUpdate) {
    const wantClip = !!(document.getElementById("vaWantClip") && document.getElementById("vaWantClip").checked && V.cur.file);
    if (V.player) V.player.stop();
    const rec = record();
    if (wantClip) { const meta = await makeClip(rec); if (meta) { rec.clip = meta; V.cur.clip = meta; } }
    const L = list(); const i = L.findIndex(a => a.id === rec.id);
    if (i >= 0) L[i] = rec; else L.push(rec);
    saveState();
    try {
      if (!isUpdate) {
        await IDB.put(rec.id + ":raw", VA.packRaw(V.cur.raw));
        const top = (V.cur.res.traj.reduce((b, p) => (p[2] > b[2] ? p : b), V.cur.res.traj[0] || [0, 0, 0]))[0] + V.cur.trim.start;
        if (V.cur.file) { const th = await VA.thumbnail(V.cur.file, top); if (th) await IDB.put(rec.id + ":thumb", th); }
      }
    } catch (e) { console.warn("IndexedDB", e); }
    // nota nella seduta collegata (solo la prima volta)
    if (!isUpdate && rec.logId) { const l = state.logs.find(x => x.id === rec.logId); if (l) { const longP = rec.metrics.pauses.filter(p => p.d >= VA.METRIC_CONFIG.longPauseS).map(p => f1(p.rel) + " s"); l.notes = (l.notes ? l.notes + "\n" : "") + `[Video] ${rec.block.name || "blocco"}: indice ${rec.score.value ?? "—"}/100` + (longP.length ? `, sezioni critiche a ${longP.join(", ")}` : ""); saveState(); } }
    if (V.player) V.player.stop();
    closeSheet(); ui.tab = "analisi"; ui.anaSub = "video"; render(); toast(isUpdate ? "Analisi aggiornata" : "Analisi salvata");
  }
  async function del(id) {
    const a = list().find(x => x.id === id); if (!a) return;
    if (!confirm(`Eliminare l'analisi "${a.block.name || "blocco"}" del ${fmtDate(a.date)}? L'operazione non si può annullare.`)) return;
    state.videoAnalyses = list().filter(x => x.id !== id); V.sel = V.sel.filter(x => x !== id); saveState();
    await IDB.del(id + ":raw"); await IDB.del(id + ":thumb"); await IDB.del(id + ":clip");
    if (V.player) V.player.stop();
    if (document.getElementById("sheet").classList.contains("on")) closeSheet();
    render(); toast("Analisi eliminata");
  }
  async function openSaved(id) {
    const a = list().find(x => x.id === id); if (!a) return;
    let raw = null; try { const r = await IDB.get(id + ":raw"); if (r) raw = VA.unpackRaw(r); } catch (e) { }
    const meta = { ...a.block, logId: a.logId };
    if (!raw) {
      V.cur = { id, created: a.created, date: a.date, meta, res: { ...a, idx: [], speed: [], state: [] }, trim: a.trim, D: { t: [0, a.trim.end], n: 2 } };
      openSheet(`<div class="eyebrow">Analisi salvata</div><h2 class="h2">${esc(a.block.name || "Blocco")}</h2><div class="sub">I punti grezzi non sono su questo dispositivo (dati importati): puoi vedere i risultati ma non ricalcolarli.</div><div id="vaResults"></div><button class="link danger" data-act="va-del" data-id="${esc(id)}" style="margin-top:12px">Elimina questa analisi</button>`, false);
      renderResults(); return;
    }
    let clipBlob = null; if (a.clip) { try { clipBlob = await IDB.get(id + ":clip"); } catch (e) { } }
    openReview({ raw, meta, isNew: false, id, trim: a.trim, clipBlob, clipMeta: a.clip, date: a.date, body: a.body });
    V.cur.created = a.created; V.cur.date = a.date; V.cur.id = id; V.cur.clip = clipBlob ? a.clip : null;
    const el = document.getElementById("vaResults");
    el.insertAdjacentHTML("beforebegin", `<label class="btn ghost" style="margin-top:10px">${clipBlob ? "Ricollega il video originale (per cambiare il ritaglio o rifare il video)" : "▶ Rivedi con il video e crea il video con lo scheletro (scegli lo stesso file)"}<input type="file" accept="video/*" data-act="va-attach" hidden></label>`);
  }
  function compareView() {
    const [a, b] = V.sel.map(id => list().find(x => x.id === id)).sort((x, y) => (x.date + x.created).localeCompare(y.date + y.created));
    if (!a || !b) return;
    const rows = VA.compare(a, b);
    openSheet(`<div class="eyebrow">Confronto tra tentativi</div><h2 class="h2">${esc(a.block.name || "A")} → ${esc(b.block.name || "B")}</h2>
      <div class="sub">A: ${esc(fmtDate(a.date))}${a.block.attempt ? " · tent. " + a.block.attempt : ""} · B: ${esc(fmtDate(b.date))}${b.block.attempt ? " · tent. " + b.block.attempt : ""}</div>
      <table class="tbl"><thead><tr><th>Metrica</th><th class="r">A</th><th class="r">B</th><th class="r">Δ</th></tr></thead><tbody>
      ${rows.map(r => `<tr><td>${esc(r.label)}</td><td class="r">${r.a == null ? "—" : esc(String(r.a).replace(".", ","))}</td><td class="r">${r.b == null ? "—" : esc(String(r.b).replace(".", ","))}</td><td class="r ${r.improved == null ? "" : r.improved ? "ok" : "bad"}">${r.delta == null ? "—" : (r.delta > 0 ? "+" : "") + String(r.delta).replace(".", ",")}</td></tr>`).join("")}
      </tbody></table><div class="hint">Verde = migliorato, rosso = peggiorato.</div>
      ${(a.engine.fps !== b.engine.fps || a.engine.model !== b.engine.model || a.engine.cfg !== b.engine.cfg) ? `<div class="warnbox">I due tentativi sono stati analizzati con impostazioni diverse (${a.engine.fps} contro ${b.engine.fps} fotogrammi/s, modello ${a.engine.model} contro ${b.engine.model}): le differenze piccole possono dipendere da questo.</div>` : ""}
      <section class="card" style="margin-top:10px"><div class="lbl up">Traiettorie sovrapposte</div>${trajSvg([{ traj: a.traj, color: "#7FB8FF", label: "A", dash: true }, { traj: b.traj, color: "#FF7A45", label: "B" }])}</section>`, false);
  }
  function howTo() {
    openSheet(`<div class="eyebrow">Analisi video</div><h2 class="h2">Come riprendere il tentativo</h2><ol class="steps">
      <li>Telefono su cavalletto o appoggiato, fermo per tutto il tentativo: se la telecamera si muove, il baricentro "si muove" con lei.</li>
      <li>Inquadra tutto il blocco, dalla partenza al top, di fronte alla parete e alla stessa distanza ogni volta.</li>
      <li>Avvia la registrazione prima di partire: il tempo a terra viene escluso con il ritaglio.</li>
      <li>Buona luce e, se puoi, maglietta di un colore diverso dalla parete. Evita altre persone davanti alla telecamera.</li>
      <li>Orizzontale o verticale va bene; 1080p a 30 fps basta. Su iPhone, se il video non si apre, imposta Fotocamera → Formati → "Più compatibile".</li></ol>
      <div class="cuebox">Per confrontare i tentativi usa lo stesso nome del blocco: l'app ti mostra il tuo miglior risultato su quel blocco.</div>`, false);
  }

  /* ======================================================= EVENTI */
  document.addEventListener("click", e => {
    const a = e.target.closest("[data-act^='va-']"); if (!a) return;
    if (a.tagName === "INPUT") return;
    const act = a.dataset.act;
    if (act === "va-new") newForm();
    else if (act === "va-howto") howTo();
    else if (act === "va-cancel") { if (V.job) V.job.ctrl.abort(); }
    else if (act === "va-save") save(false);
    else if (act === "va-update") save(true);
    else if (act === "va-del") del(a.dataset.id);
    else if (act === "va-open") openSaved(a.dataset.id);
    else if (act === "va-sel") { const id = a.dataset.id; V.sel = V.sel.includes(id) ? V.sel.filter(x => x !== id) : V.sel.concat(id).slice(-2); render(); }
    else if (act === "va-clearsel") { V.sel = []; render(); }
    else if (act === "va-compare") compareView();
    else if (act === "va-seek") { const v = document.getElementById("vaVideo"); if (v) { v.currentTime = Math.max(0, +a.dataset.t - (V.player && V.player.offset || 0)); v.pause(); } }
    else if (act === "va-clipskip") { if (V.clipJob) V.clipJob.abort(); }
    else if (act === "va-play") openSaved(a.dataset.id);
    else if (act === "va-sort") { V.sortAsc = !V.sortAsc; render(); }
  });
  document.addEventListener("submit", e => { if (e.target.dataset.form === "va-new") { e.preventDefault(); e.stopImmediatePropagation(); startJob(e.target); } }, true);
  document.addEventListener("input", e => {
    if (e.target.id !== "vaTrimS" && e.target.id !== "vaTrimE") return;
    const s = +document.getElementById("vaTrimS").value, en = +document.getElementById("vaTrimE").value;
    if (en - s < 1) return;
    V.cur.trim = { start: s, end: en }; document.getElementById("vaS").textContent = f1(s) + " s"; document.getElementById("vaE").textContent = f1(en) + " s";
    clearTimeout(V._t); V._t = setTimeout(() => { V.cur.res = VA.compute(V.cur.D, V.cur.trim, bioMeta()); renderResults(); const v = document.getElementById("vaVideo"); if (v) v.currentTime = e.target.id === "vaTrimS" ? s : en; }, 120);
  });
  document.addEventListener("change", e => {
    if (e.target.id === "vaBio") { V.showBio = e.target.checked; return; }
    if (e.target.matches("[data-act='va-attach']")) { const f = e.target.files[0]; if (!f || !V.cur) return; V.cur.file = f;
      const old = document.querySelector("#sheetBody .va-stage"); if (old) old.remove(); const dl = document.getElementById("vaDl"); if (dl) dl.closest(".row-between").remove();
      e.target.closest("label").insertAdjacentHTML("afterend", `<div class="va-stage"><video id="vaVideo" playsinline muted controls></video><canvas id="vaCanvas"></canvas></div>`); e.target.closest("label").remove(); setupPlayer(f);
      const opt = document.getElementById("vaClipOpt"); if (opt) { opt.hidden = false; document.getElementById("vaWantClip").checked = true; } }
  });
  // chiudendo la scheda: libera il video e annulla un'analisi in corso
  const sheetClose = document.getElementById("sheetClose");
  if (sheetClose) sheetClose.addEventListener("click", () => { if (V.player) V.player.stop(); if (V.job) V.job.ctrl.abort(); }, true);

  window.VideoUI = { view, IDB, _state: V };
})();

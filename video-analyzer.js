/* ============================================================================
   Boulder Lab · video-analyzer.js
   Motore di analisi dell'efficienza di arrampicata da video, 100% nel browser.

   Due fasi separate:
   1) ESTRAZIONE (lenta, una volta sola): MediaPipe Pose Landmarker campiona il
      video a N fps e restituisce i punti del corpo fotogramma per fotogramma.
   2) METRICHE (istantanee, ricalcolabili): funzioni pure sui punti estratti.
      Cambiare una soglia NON richiede di rianalizzare il video.

   Nessun video viene salvato: solo i punti (IndexedDB) e il JSON dei risultati.
   ============================================================================ */
(function (root) {
  "use strict";

  /* ------------------------------------------------------------------ config */
  const ENGINE_VERSION = 1;
  const MP_VERSION = "1.3.0";
  const DEFAULTS = {
    mpBase: `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`,
    models: {
      full: "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task",
      lite: "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task"
    },
    fps: 20,            // campionamento (fotogrammi analizzati al secondo)
    maxSide: 640,       // lato massimo del fotogramma passato al modello (px)
    model: "full",
    numPoses: 2         // 2 = in palestra sceglie sempre lo stesso arrampicatore
  };
  /* Soglie delle metriche: versione + valori espliciti (modificabili senza rianalizzare) */
  const METRIC_CONFIG = {
    v: 1,
    visMin: 0.5,          // visibilità minima di un punto per considerarlo affidabile
    coverageMin: 0.6,     // copertura minima (60%) per mostrare una metrica
    gapMaxS: 0.6,         // buchi di tracciamento interpolati fino a 0,6 s
    oneEuro: { minCutoff: 1.2, beta: 0.4, dCutoff: 1.0 }, // filtro One-Euro (unità: busti)
    vLow: 0.18,           // busti/s: sotto = fermo (entrata in stasi)
    vHigh: 0.30,          // busti/s: sopra = in movimento (uscita dalla stasi, isteresi)
    staticMinS: 0.4,      // una stasi deve durare almeno 0,4 s
    pauseMinS: 1.5,       // pausa "significativa"
    longPauseS: 3,        // pausa lunga (evidenziata)
    elbowStraight: 145,   // gradi: braccio teso (riposo)
    elbowBent: 120,       // gradi: braccio piegato (blocco, consuma W′)
    lateralWinS: 2,       // finestra (s) per la tendenza laterale
    handMoveTU: 0.35,     // spostamento minimo di una mano/piede per contare un movimento (busti)
    readjustTU: 0.3,      // ritorno entro questa distanza = riaggiustamento
    readjustWinS: 2.0,
    segMinS: 0.8,         // tratto di movimento minimo per la SPARC
    sparcAmp: 0.05, sparcFcMax: 10, sparcPad: 4,
    trimRiseTU: 0.6,      // ritaglio automatico: salita minima per considerare iniziata la salita
    trimDropTU: 0.8,      // ritaglio automatico: discesa dopo il punto più alto = fine
    /* pesi dell'indice sintetico (dichiarati, non validati in letteratura) */
    weights: { fluency: 0.35, trajectory: 0.30, rhythm: 0.20, stability: 0.15 },
    /* trasformazioni in 0–100 (tarate sui primi video, da rivedere con più dati) */
    map: { sparcBest: -1.5, sparcWorst: -3.0, gieBest: 0.6, gieWorst: 1.8, latBest: 0.05, latWorst: 0.35 }
  };

  /* indici MediaPipe Pose */
  const LM = { nose: 0, lSh: 11, rSh: 12, lEl: 13, rEl: 14, lWr: 15, rWr: 16, lHip: 23, rHip: 24, lKn: 25, rKn: 26, lAn: 27, rAn: 28 };
  const N_LM = 33, STRIDE = 3; // x, y, visibilità

  /* ================================================================ FILTRI */
  /* One-Euro filter (Casiez et al. 2012): poco ritardo a velocità alta, molto smorzamento da fermo */
  function oneEuro(series, t, p) {
    const out = new Float64Array(series.length);
    const alpha = (cut, dt) => { const tau = 1 / (2 * Math.PI * cut); return 1 / (1 + tau / dt); };
    let xPrev = null, dxPrev = 0, tPrev = null;
    for (let i = 0; i < series.length; i++) {
      const x = series[i];
      if (!Number.isFinite(x)) { out[i] = NaN; xPrev = null; continue; }
      if (xPrev === null) { out[i] = x; xPrev = x; dxPrev = 0; tPrev = t[i]; continue; }
      const dt = Math.max(1e-3, t[i] - tPrev);
      const dx = (x - xPrev) / dt;
      const ad = alpha(p.dCutoff, dt); const dxh = ad * dx + (1 - ad) * dxPrev;
      const cut = p.minCutoff + p.beta * Math.abs(dxh);
      const a = alpha(cut, dt); const xh = a * x + (1 - a) * xPrev;
      out[i] = xh; xPrev = xh; dxPrev = dxh; tPrev = t[i];
    }
    return out;
  }
  /* Savitzky-Golay: coefficienti per finestra 2m+1, polinomio di grado k, derivata d */
  function sgCoeffs(m, k, d) {
    const n = 2 * m + 1, A = [];
    for (let i = -m; i <= m; i++) { const r = []; for (let j = 0; j <= k; j++) r.push(Math.pow(i, j)); A.push(r); }
    const AtA = Array.from({ length: k + 1 }, (_, a) => Array.from({ length: k + 1 }, (_, b) => A.reduce((s, r) => s + r[a] * r[b], 0)));
    const inv = invert(AtA); const fact = [1, 1, 2, 6][d] || 1;
    const c = new Float64Array(n);
    for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j <= k; j++) s += inv[d][j] * A[i][j]; c[i] = s * fact; }
    return c;
  }
  function invert(M) {
    const n = M.length, A = M.map((r, i) => [...r, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
    for (let i = 0; i < n; i++) {
      let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
      [A[i], A[p]] = [A[p], A[i]]; const v = A[i][i];
      for (let j = 0; j < 2 * n; j++) A[i][j] /= v;
      for (let r = 0; r < n; r++) if (r !== i) { const f = A[r][i]; for (let j = 0; j < 2 * n; j++) A[r][j] -= f * A[i][j]; }
    }
    return A.map(r => r.slice(n));
  }
  function sgApply(x, m, k, d, dt) {
    const c = sgCoeffs(m, k, d), n = x.length, out = new Float64Array(n).fill(NaN);
    for (let i = m; i < n - m; i++) { let s = 0, ok = true; for (let j = -m; j <= m; j++) { const v = x[i + j]; if (!Number.isFinite(v)) { ok = false; break; } s += c[j + m] * v; } if (ok) out[i] = s / Math.pow(dt, d); }
    return out;
  }

  /* ============================================================== UTILITÀ */
  const median = a => { const b = a.filter(Number.isFinite).sort((x, y) => x - y); if (!b.length) return NaN; const m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
  const mean = a => { let s = 0, n = 0; for (const v of a) if (Number.isFinite(v)) { s += v; n++; } return n ? s / n : NaN; };
  const sd = a => { const m = mean(a); let s = 0, n = 0; for (const v of a) if (Number.isFinite(v)) { s += (v - m) ** 2; n++; } return n > 1 ? Math.sqrt(s / (n - 1)) : NaN; };
  const clamp01 = x => Math.max(0, Math.min(1, x));
  const angle = (a, b, c) => { // angolo in b (gradi)
    const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]];
    const n = Math.hypot(...v1) * Math.hypot(...v2); if (!n) return NaN;
    return Math.acos(Math.max(-1, Math.min(1, (v1[0] * v2[0] + v1[1] * v2[1]) / n))) * 180 / Math.PI;
  };

  /* Punto i (pixel isotropi) e visibilità dal pacchetto di landmark */
  function pt(P, f, k, W, H) { const o = (f * N_LM + k) * STRIDE; return [P[o] * W, P[o + 1] * H, P[o + 2]]; }

  /* Interpola i buchi brevi (≤ gapMaxS) di una serie con NaN */
  function fillGaps(x, t, gapMax) {
    const y = Float64Array.from(x); let i = 0;
    while (i < y.length) {
      if (Number.isFinite(y[i])) { i++; continue; }
      let j = i; while (j < y.length && !Number.isFinite(y[j])) j++;
      if (i > 0 && j < y.length && t[j] - t[i - 1] <= gapMax) { for (let k = i; k < j; k++) y[k] = y[i - 1] + (y[j] - y[i - 1]) * (t[k] - t[i - 1]) / (t[j] - t[i - 1]); }
      i = j;
    }
    return y;
  }

  /* FFT radix-2 (per SPARC) */
  function fftMag(re) {
    const n = re.length, im = new Float64Array(n), r = Float64Array.from(re);
    for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [r[i], r[j]] = [r[j], r[i]]; } }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) { let cr = 1, ci = 0; for (let k = 0; k < len / 2; k++) {
        const ur = r[i + k], ui = im[i + k], vr = r[i + k + len / 2] * cr - im[i + k + len / 2] * ci, vi = r[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        r[i + k] = ur + vr; im[i + k] = ui + vi; r[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr; } }
    }
    return Array.from({ length: n }, (_, i) => Math.hypot(r[i], im[i]));
  }
  /* SPARC (Balasubramanian et al. 2015): lunghezza d'arco dello spettro normalizzato della velocità.
     Valori negativi; più vicino a 0 = più fluido. */
  function sparc(speed, fs, cfg) {
    const v = speed.filter(Number.isFinite); if (v.length < 8) return NaN;
    let n = 1; while (n < v.length) n <<= 1; n <<= cfg.sparcPad;
    const pad = new Float64Array(n); v.forEach((x, i) => pad[i] = x);
    const M = fftMag(pad); const df = fs / n; const V0 = M[0] || 1;
    const fcMax = Math.min(cfg.sparcFcMax, fs / 2); const kMax = Math.floor(fcMax / df);
    const Vh = M.slice(0, kMax + 1).map(x => x / V0);
    let kc = 0; for (let k = 0; k <= kMax; k++) if (Vh[k] >= cfg.sparcAmp) kc = k;
    const wc = kc * df || df; let L = 0;
    for (let k = 1; k <= kc; k++) L += Math.sqrt((df / wc) ** 2 + (Vh[k] - Vh[k - 1]) ** 2);
    return -L;
  }
  /* Inviluppo convesso (monotone chain) e perimetro, per l'indice geometrico di entropia */
  function hullPerimeter(pts) {
    const p = pts.filter(q => Number.isFinite(q[0]) && Number.isFinite(q[1])).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (p.length < 3) return NaN;
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [], up = [];
    for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
    for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
    const h = lo.slice(0, -1).concat(up.slice(0, -1)); let per = 0;
    for (let i = 0; i < h.length; i++) { const a = h[i], b = h[(i + 1) % h.length]; per += Math.hypot(b[0] - a[0], b[1] - a[1]); }
    return per;
  }

  /* ======================================================= PREPARAZIONE DATI */
  /* raw = { t:Float64Array(s), P:Float32Array(frames*33*3), W, H, fps } */
  /* Ricampiona su una griglia uniforme (i fotogrammi presi al volo non sono equidistanti) */
  function resample(raw) {
    const n0 = raw.t.length; if (n0 < 2) return raw;
    const dt = 1 / raw.fps, t0 = raw.t[0], n = Math.floor((raw.t[n0 - 1] - t0) / dt) + 1;
    const t = new Float64Array(n), P = new Float32Array(n * N_LM * STRIDE); let j = 0;
    for (let i = 0; i < n; i++) {
      const ti = t0 + i * dt; t[i] = ti;
      while (j < n0 - 2 && raw.t[j + 1] < ti) j++;
      const ta = raw.t[j], tb = raw.t[j + 1], u = tb > ta ? Math.max(0, Math.min(1, (ti - ta) / (tb - ta))) : 0;
      const oa = j * N_LM * STRIDE, ob = (j + 1) * N_LM * STRIDE, o = i * N_LM * STRIDE;
      for (let k = 0; k < N_LM * STRIDE; k++) {
        const va = raw.P[oa + k], vb = raw.P[ob + k];
        // se in uno dei due fotogrammi la posa manca (tutto a 0) prendo il più vicino
        const missA = raw.P[oa + 2 + 23 * 3] === 0 && raw.P[oa + 23 * 3] === 0, missB = raw.P[ob + 2 + 23 * 3] === 0 && raw.P[ob + 23 * 3] === 0;
        P[o + k] = missA || missB ? (u < 0.5 ? va : vb) : va + (vb - va) * u;
      }
    }
    return { ...raw, t, P };
  }
  function prepare(raw0, cfg = METRIC_CONFIG) {
    const raw = resample(raw0);
    const n = raw.t.length, W = raw.W, H = raw.H, vm = cfg.visMin;
    const hip = [[], []], sh = [[], []], vis = { hips: [], shoulders: [], wrists: [], ankles: [], elbows: [] };
    const torso = [];
    for (let f = 0; f < n; f++) {
      const lh = pt(raw.P, f, LM.lHip, W, H), rh = pt(raw.P, f, LM.rHip, W, H), ls = pt(raw.P, f, LM.lSh, W, H), rs = pt(raw.P, f, LM.rSh, W, H);
      const hv = lh[2] >= vm && rh[2] >= vm, sv = ls[2] >= vm && rs[2] >= vm;
      // anche: se ne vedo una sola, uso quella spostata della metà della distanza media (solo se l'altra ha visibilità moderata)
      let hx = NaN, hy = NaN;
      if (hv) { hx = (lh[0] + rh[0]) / 2; hy = (lh[1] + rh[1]) / 2; }
      else if (lh[2] >= vm || rh[2] >= vm) { const a = lh[2] >= rh[2] ? lh : rh, b = lh[2] >= rh[2] ? rh : lh; if (b[2] >= 0.25) { hx = (a[0] + b[0]) / 2; hy = (a[1] + b[1]) / 2; } }
      hip[0].push(hx); hip[1].push(hy);
      sh[0].push(sv ? (ls[0] + rs[0]) / 2 : NaN); sh[1].push(sv ? (ls[1] + rs[1]) / 2 : NaN);
      if (Number.isFinite(hx) && sv) torso.push(Math.hypot((ls[0] + rs[0]) / 2 - hx, (ls[1] + rs[1]) / 2 - hy));
      const v2 = (a, b) => (pt(raw.P, f, a, W, H)[2] >= vm) + (pt(raw.P, f, b, W, H)[2] >= vm);
      vis.hips.push(Number.isFinite(hx) ? 1 : 0); vis.shoulders.push(sv ? 1 : 0);
      vis.wrists.push(v2(LM.lWr, LM.rWr) / 2); vis.ankles.push(v2(LM.lAn, LM.rAn) / 2); vis.elbows.push(v2(LM.lEl, LM.rEl) / 2);
    }
    // scala = mediana della lunghezza del busto su tutto il video (non per fotogramma: a 40° il busto si accorcia)
    const S = median(torso) || Math.min(W, H) / 6;
    const tt = Array.from(raw.t);
    const hx = fillGaps(hip[0].map(x => x / S), tt, cfg.gapMaxS), hy = fillGaps(hip[1].map(y => -y / S), tt, cfg.gapMaxS); // y verso l'alto
    const fx = oneEuro(hx, tt, cfg.oneEuro), fy = oneEuro(hy, tt, cfg.oneEuro);
    return { n, t: tt, S, W, H, fps: raw.fps, x: fx, y: fy, rawX: hx, rawY: hy, vis, torsoN: torso.length, P: raw.P, cfg };
  }

  /* Ritaglio automatico: inizio = ultimo minimo prima della salita, fine = poco dopo il punto più alto */
  function autoTrim(D) {
    const { t, y, cfg } = D;
    /* solo fotogrammi con il bacino davvero rilevato, in tratti continui di almeno 1,5 s:
       esclude i punti isolati sbagliati (es. quando ci si allontana verso la telecamera) */
    const idx = []; { let run = []; const flush = () => { if (run.length && t[run[run.length - 1]] - t[run[0]] >= 1.5) idx.push(...run); run = []; };
      for (let i = 0; i < D.n; i++) { const ok = D.vis.hips[i] === 1 && Number.isFinite(y[i]); if (!ok) continue;
        if (run.length) { const j = run[run.length - 1], gap = t[i] - t[j], jump = Math.hypot(D.rawX[i] - D.rawX[j], D.rawY[i] - D.rawY[j]) / Math.max(gap, 1e-3);
          if (gap > 0.3 || jump > 6) flush(); } // buco lungo o salto impossibile (> 6 busti/s) = tracciamento perso
        run.push(i); } flush(); }
    if (idx.length < 10) return { start: 0, end: t[D.n - 1] || 0, ok: false };
    // punto più alto (y massimo), tenendo solo fotogrammi con busto di dimensione plausibile
    let top = idx[0]; for (const i of idx) if (y[i] > y[top]) top = i;
    // inizio: risalendo indietro dal top, l'ultimo istante in cui il bacino era al suo minimo locale "da terra"
    let lowBefore = top; for (const i of idx) { if (i > top) break; if (y[i] < y[lowBefore]) lowBefore = i; }
    let start = lowBefore;
    for (let i = lowBefore; i <= top; i++) { if (!Number.isFinite(y[i])) continue; if (y[i] - y[lowBefore] < cfg.trimRiseTU * 0.25) start = i; else if (y[i] - y[lowBefore] > cfg.trimRiseTU) break; }
    // fine: dopo il top, quando il bacino scende di trimDropTU (salto o discesa) o il tracciamento si perde
    let end = top;
    for (const i of idx) { if (i < top) continue; if (t[i] - t[end] > 0.5) break; if (y[top] - y[i] > cfg.trimDropTU) break; end = i; }
    return { start: t[start], end: t[end], top: t[top], ok: y[top] - y[lowBefore] > cfg.trimRiseTU };
  }

  /* ============================================================== METRICHE */
  function compute(D, trim, meta = {}) {
    const cfg = D.cfg; const i0 = D.t.findIndex(v => v >= trim.start), i1x = D.t.findIndex(v => v > trim.end);
    const i1 = (i1x < 0 ? D.n : i1x) - 1;
    const I = []; for (let i = i0; i <= i1; i++) I.push(i);
    const T = D.t[i1] - D.t[i0]; const dt = 1 / D.fps;
    const cov = k => mean(I.map(i => D.vis[k][i]));
    const reliability = { hips: cov("hips"), shoulders: cov("shoulders"), wrists: cov("wrists"), ankles: cov("ankles"), elbows: cov("elbows") };
    reliability.overall = 0.4 * reliability.hips + 0.2 * reliability.shoulders + 0.2 * reliability.wrists + 0.2 * reliability.ankles;
    const okHip = reliability.hips >= cfg.coverageMin;

    // velocità del bacino (busti/s) con derivata Savitzky-Golay su posizione filtrata
    const xs = I.map(i => D.x[i]), ys = I.map(i => D.y[i]);
    const m = Math.max(2, Math.round(D.fps * 0.15));
    const vx = sgApply(xs, m, 2, 1, dt), vy = sgApply(ys, m, 2, 1, dt);
    const speed = Array.from(vx, (v, k) => Math.hypot(v, vy[k]));
    for (let k = 0; k < speed.length; k++) if (!Number.isFinite(speed[k]) && Number.isFinite(xs[k]) && k > 0 && Number.isFinite(xs[k - 1])) speed[k] = Math.hypot(xs[k] - xs[k - 1], ys[k] - ys[k - 1]) / dt;

    // stasi con isteresi
    const state = new Array(speed.length).fill(null); let moving = true;
    for (let k = 0; k < speed.length; k++) { const s = speed[k]; if (!Number.isFinite(s)) { state[k] = null; continue; } if (moving && s < cfg.vLow) moving = false; else if (!moving && s > cfg.vHigh) moving = true; state[k] = moving ? 1 : 0; }
    // segmenti statici (≥ staticMinS)
    const segs = []; let a = null;
    for (let k = 0; k <= state.length; k++) { const st = state[k]; if (st === 0 && a === null) a = k; if ((st !== 0 || k === state.length) && a !== null) { const d = (k - a) * dt; if (d >= cfg.staticMinS) segs.push([a, k - 1]); a = null; } }
    const valid = state.filter(s => s !== null).length; const staticT = segs.reduce((s, g) => s + (g[1] - g[0] + 1) * dt, 0);
    const immobility = valid ? staticT / (valid * dt) : NaN;

    // pause significative + stato delle braccia (angolo al gomito)
    const elbowAt = k => { const f = I[k]; const res = [];
      for (const [s, e, w] of [[LM.lSh, LM.lEl, LM.lWr], [LM.rSh, LM.rEl, LM.rWr]]) { const A = pt(D.P, f, s, D.W, D.H), B = pt(D.P, f, e, D.W, D.H), C = pt(D.P, f, w, D.W, D.H); if (A[2] >= cfg.visMin && B[2] >= cfg.visMin && C[2] >= cfg.visMin) res.push(angle(A, B, C)); }
      return res; };
    /* stato delle braccia in una pausa: "piegate" se almeno un braccio visibile è piegato nella maggior
       parte dei fotogrammi; "tese" solo se ENTRAMBE le braccia sono visibili e tese; altrimenti "semi" o "nd" */
    const pauses = segs.filter(g => (g[1] - g[0] + 1) * dt >= cfg.pauseMinS).map(g => {
      let n = 0, bent = 0, straight = 0, seen = 0; const mins = [];
      for (let k = g[0]; k <= g[1]; k++) { n++; const e = elbowAt(k); if (!e.length) continue; seen++; mins.push(Math.min(...e));
        if (e.some(x => x <= cfg.elbowBent)) bent++; else if (e.length === 2 && e.every(x => x >= cfg.elbowStraight)) straight++; }
      const minA = median(mins), cover = seen / n;
      const arms = cover < cfg.coverageMin ? "nd" : bent / seen >= 0.5 ? "piegate" : straight / seen >= 0.5 ? "tese" : "semi";
      return { t: +D.t[I[g[0]]].toFixed(2), rel: +(D.t[I[g[0]]] - D.t[i0]).toFixed(2), d: +((g[1] - g[0] + 1) * dt).toFixed(2), arms, elbow: Number.isFinite(minA) ? Math.round(minA) : null, h: +(ys[g[0]] - ys[0]).toFixed(2) };
    });

    // traiettoria: lunghezza, GIE (Cordier et al. 1994), efficienza
    let L = 0, Lx = 0, Ly = 0; const P2 = [];
    for (let k = 1; k < xs.length; k++) { if (!Number.isFinite(xs[k]) || !Number.isFinite(xs[k - 1])) continue; const dx = xs[k] - xs[k - 1], dy = ys[k] - ys[k - 1]; L += Math.hypot(dx, dy); Lx += Math.abs(dx); Ly += Math.abs(dy); }
    for (let k = 0; k < xs.length; k++) if (Number.isFinite(xs[k])) P2.push([xs[k], ys[k]]);
    const c = hullPerimeter(P2); const gie = c > 0 && L > 0 ? Math.log2(2 * L / c) : NaN;
    const first = P2[0], last = P2[P2.length - 1];
    const topK = ys.reduce((b, v, k) => (Number.isFinite(v) && v > (ys[b] ?? -Infinity) ? k : b), 0);
    const net = first && last ? Math.hypot(last[0] - first[0], last[1] - first[1]) : NaN;
    const gain = first ? ys[topK] - first[1] : NaN;
    const pathEff = L > 0 ? net / L : NaN;
    const lateralRatio = Ly > 0 ? Lx / Ly : NaN;

    // fluidità: SPARC sulla velocità + jerk adimensionale log (LDLJ) per confronto con la letteratura
    /* SPARC per tratti di movimento (tra una sosta e l'altra), media pesata sulla durata:
       è l'uso previsto della misura (movimenti discreti) e non dipende dalla lunghezza del blocco */
    const moveSegs = []; { let s0 = null; for (let k = 0; k <= state.length; k++) { const mv = state[k] === 1; if (mv && s0 === null) s0 = k; if ((!mv || k === state.length) && s0 !== null) { if (k - s0 >= Math.round(cfg.segMinS * D.fps)) moveSegs.push([s0, k - 1]); s0 = null; } } }
    const segSparc = moveSegs.map(([p, q]) => ({ k: p, n: q - p + 1, v: sparc(speed.slice(Math.max(0, p - 2), q + 3), D.fps, cfg) })).filter(s => Number.isFinite(s.v));
    const wAvg = arr => { const tot = arr.reduce((s, x) => s + x.n, 0); return tot ? arr.reduce((s, x) => s + x.v * x.n, 0) / tot : NaN; };
    const sp = wAvg(segSparc);
    const acc = sgApply(Array.from(speed), m, 3, 2, dt); // derivata seconda della velocità = jerk scalare
    let J = 0; for (const j of acc) if (Number.isFinite(j)) J += j * j * dt;
    const vPeak = Math.max(...speed.filter(Number.isFinite));
    const ldlj = J > 0 && vPeak > 0 ? -Math.log(T ** 3 / vPeak ** 2 * J) : NaN;
    // fluidità per metà (per le osservazioni)
    const half = Math.floor(speed.length / 2);
    const sp1 = wAvg(segSparc.filter(s => s.k < half)), sp2 = wAvg(segSparc.filter(s => s.k >= half));

    // stabilità laterale: deviazione del bacino dalla sua tendenza (media mobile) nelle fasi di movimento
    const w = Math.max(3, Math.round(cfg.lateralWinS * D.fps));
    const dev = [];
    for (let k = 0; k < xs.length; k++) { if (state[k] !== 1) continue; let s = 0, n = 0; for (let j = Math.max(0, k - w); j <= Math.min(xs.length - 1, k + w); j++) if (Number.isFinite(xs[j])) { s += xs[j]; n++; } if (n) dev.push(xs[k] - s / n); }
    const lateralSd = dev.length > 5 ? sd(dev) : NaN;

    // riaggiustamenti di mani e piedi (sperimentale)
    const readjust = (a, b, key) => {
      if (reliability[key] < cfg.coverageMin) return null;
      let moves = 0, corr = 0;
      for (const k of [a, b]) {
        const ser = I.map(f => { const q = pt(D.P, f, k, D.W, D.H); return q[2] >= cfg.visMin ? [q[0] / D.S, -q[1] / D.S, D.t[f]] : null; });
        let anchor = null; const hist = [];
        for (const q of ser) { if (!q) continue; if (!anchor) { anchor = q; continue; }
          if (Math.hypot(q[0] - anchor[0], q[1] - anchor[1]) > cfg.handMoveTU) { moves++; if (hist.some(h => q[2] - h[2] <= cfg.readjustWinS && Math.hypot(q[0] - h[0], q[1] - h[1]) <= cfg.readjustTU)) corr++; hist.push(anchor); anchor = q; } }
      }
      return { moves, corrections: corr, perMin: T > 0 ? +(corr / T * 60).toFixed(1) : null };
    };
    const hands = readjust(LM.lWr, LM.rWr, "wrists"), feet = readjust(LM.lAn, LM.rAn, "ankles");

    const metrics = {
      timeS: +T.toFixed(2),
      immobilityPct: okHip ? Math.round(immobility * 100) : null,
      pauses: okHip ? pauses : [],
      pausesLong: okHip ? pauses.filter(p => p.d >= cfg.longPauseS).length : null,
      gie: okHip && Number.isFinite(gie) ? +gie.toFixed(2) : null,
      pathEff: okHip && Number.isFinite(pathEff) ? +pathEff.toFixed(2) : null,
      lateralRatio: okHip && Number.isFinite(lateralRatio) ? +lateralRatio.toFixed(2) : null,
      gainTU: okHip && Number.isFinite(gain) ? +gain.toFixed(2) : null,
      pathTU: okHip ? +L.toFixed(2) : null,
      sparc: okHip && Number.isFinite(sp) ? +sp.toFixed(2) : null,
      moveSegments: okHip ? moveSegs.length : null,
      sparcHalves: okHip ? [Number.isFinite(sp1) ? +sp1.toFixed(2) : null, Number.isFinite(sp2) ? +sp2.toFixed(2) : null] : null,
      ldlj: okHip && Number.isFinite(ldlj) ? +ldlj.toFixed(2) : null,
      lateralSd: okHip && Number.isFinite(lateralSd) ? +lateralSd.toFixed(3) : null,
      hands, feet
    };
    const rel = {}; for (const k in reliability) rel[k] = Math.round(reliability[k] * 100);
    const score = scoreOf(metrics, rel, cfg);
    const traj = []; const step = Math.max(1, Math.round(D.fps / 5)); // 5 Hz
    for (let k = 0; k < xs.length; k += step) if (Number.isFinite(xs[k])) traj.push([+(D.t[I[k]] - D.t[i0]).toFixed(2), +(xs[k] - first[0]).toFixed(3), +(ys[k] - first[1]).toFixed(3), state[k] === 0 ? 0 : 1]);
    return { metrics, reliability: rel, score, traj, trim: { start: +trim.start.toFixed(2), end: +trim.end.toFixed(2) }, notes: observations(metrics, rel, score, cfg), speed: Array.from(speed), state, idx: I };
  }

  /* ============================================================ PUNTEGGIO */
  function scoreOf(M, rel, cfg) {
    const mp = cfg.map; const lin = (v, best, worst) => v == null ? null : Math.round(100 * clamp01((v - worst) / (best - worst)));
    // fluidità: SPARC normalizzato per la durata (l'arco cresce con il numero di sotto-movimenti)
    const comp = {
      fluency: lin(M.sparc, mp.sparcBest, mp.sparcWorst),
      trajectory: lin(M.gie, mp.gieBest, mp.gieWorst),
      rhythm: (() => { if (M.immobilityPct == null) return null; const bent = M.pauses.filter(p => p.arms === "piegate").reduce((s, p) => s + p.d, 0); const other = M.timeS * M.immobilityPct / 100 - bent; return Math.round(100 * clamp01(1 - (bent * 1 + Math.max(0, other) * 0.5) / Math.max(1, M.timeS))); })(),
      stability: lin(M.lateralSd, mp.latBest, mp.latWorst)
    };
    const w = cfg.weights; let s = 0, ws = 0; for (const k in w) if (comp[k] != null) { s += comp[k] * w[k]; ws += w[k]; }
    const value = rel.overall >= cfg.coverageMin * 100 && ws >= 0.6 ? Math.round(s / ws) : null;
    return { value, components: comp, weights: w };
  }

  /* ========================================================= OSSERVAZIONI */
  function observations(M, rel, S, cfg) {
    const o = [], f1 = x => String(Math.round(x * 10) / 10).replace(".", ",");
    if (rel.overall < cfg.coverageMin * 100) o.push(`Tracciamento poco affidabile (${rel.overall}%): inquadratura o occlusioni. I numeri vanno presi con cautela.`);
    if (M.sparcHalves && M.sparcHalves[0] != null && M.sparcHalves[1] != null) {
      const [a, b] = M.sparcHalves, d = b - a;
      if (Math.abs(d) > 0.6) o.push(d < 0 ? "Più fluido nella prima metà: nella seconda il movimento diventa più spezzettato (fatica o sezione più dura)." : "Partenza più spezzettata, poi il movimento diventa più fluido nella seconda metà.");
    }
    const longP = M.pauses.filter(p => p.d >= cfg.longPauseS);
    const nP = (n, s, p) => n === 1 ? `1 ${s}` : `${n} ${p}`;
    const bentAll = M.pauses.filter(p => p.arms === "piegate");
    if (longP.length) { const bent = longP.filter(p => p.arms === "piegate"); o.push(`${nP(longP.length, "pausa", "pause")} oltre ${cfg.longPauseS} s (a ${longP.map(p => f1(p.rel) + " s").join(", ")})` + (bent.length ? `, ${bent.length === 1 ? "a braccia piegate" : bent.length + " a braccia piegate"}: è lì che si consuma la riserva W′.` : ".")); }
    else if (M.pauses.length) { const tese = M.pauses.filter(p => p.arms === "tese").length; o.push(`${nP(M.pauses.length, "sosta", "soste")} oltre ${String(cfg.pauseMinS).replace(".", ",")} s` + (bentAll.length ? `, ${bentAll.length === 1 ? "una" : bentAll.length} a braccia piegate (a ${bentAll.map(p => f1(p.rel) + " s").join(", ")}): lì si consuma la riserva W′.` : tese ? `, ${tese === 1 ? "una" : tese} a braccia tese (recupero corretto).` : ".")); }
    else if (M.immobilityPct != null) o.push("Nessuna sosta significativa: salita continua.");
    if (M.immobilityPct != null) o.push(`Fermo per il ${M.immobilityPct}% del tempo sul blocco` + (M.immobilityPct > 45 ? ": molta esitazione, prova a leggere la sequenza da terra prima del tentativo." : "."));
    if (M.lateralRatio != null && M.lateralRatio > 0.8) o.push(`Il bacino si sposta di lato quasi quanto sale (${f1(M.lateralRatio)} cm laterali per ogni cm verticale): cerca posizioni più stabili prima di muovere le mani.`);
    if (M.hands == null) o.push("Riaggiustamenti delle mani: dato non affidabile (polsi poco visibili).");
    return o.slice(0, 5);
  }

  /* ============================================================ ESTRAZIONE */
  const WORKER_SRC = `
let lm = null, delegate = "CPU";
self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === "init") {
      const mod = await import(m.base + "/vision_bundle.mjs");
      const fs = await mod.FilesetResolver.forVisionTasks(m.base + "/wasm", true);
      const mk = d => mod.PoseLandmarker.createFromOptions(fs, { baseOptions: { modelAssetPath: m.model, delegate: d }, runningMode: "VIDEO", numPoses: m.numPoses, minPoseDetectionConfidence: 0.4, minPosePresenceConfidence: 0.4, minTrackingConfidence: 0.4 });
      if (m.gpu) { try { lm = await mk("GPU"); delegate = "GPU"; } catch (err) { lm = null; } }
      if (!lm) { lm = await mk("CPU"); delegate = "CPU"; }
      self.postMessage({ type: "ready", delegate });
    } else if (m.type === "frame") {
      const r = lm.detectForVideo(m.bitmap, m.ts); m.bitmap.close();
      const poses = r.landmarks.map(p => { const a = new Float32Array(${N_LM * STRIDE}); p.forEach((q, i) => { a[i * 3] = q.x; a[i * 3 + 1] = q.y; a[i * 3 + 2] = q.visibility ?? 0; }); return a; });
      self.postMessage({ type: "result", i: m.i, poses }, poses.map(a => a.buffer));
    } else if (m.type === "close") { if (lm) lm.close(); self.close(); }
  } catch (err) { self.postMessage({ type: "error", i: m.i, msg: String((err && err.message) || err) }); }
};`;

  /* Motore di posa: Web Worker (non blocca l'interfaccia), con ripiego sul thread principale */
  async function createPoseEngine(opt) {
    const model = opt.models[opt.model] || opt.models.full;
    try {
      const url = URL.createObjectURL(new Blob([WORKER_SRC], { type: "text/javascript" }));
      const wk = new Worker(url, { type: "module" }); URL.revokeObjectURL(url);
      const pending = new Map();
      const ready = new Promise((res, rej) => {
        wk.onmessage = e => { const m = e.data;
          if (m.type === "ready") res(m.delegate);
          else if (m.type === "result") { const p = pending.get(m.i); pending.delete(m.i); p && p.res(m.poses); }
          else if (m.type === "error") { if (m.i != null && pending.has(m.i)) { const p = pending.get(m.i); pending.delete(m.i); p.rej(new Error(m.msg)); } else rej(new Error(m.msg)); } };
        wk.onerror = e => rej(new Error(e.message || "Worker non disponibile"));
      });
      wk.postMessage({ type: "init", base: opt.mpBase, model, numPoses: opt.numPoses, gpu: opt.gpu !== false });
      const delegate = await Promise.race([ready, new Promise((_, r) => setTimeout(() => r(new Error("timeout")), 60000))]);
      return { where: "worker", delegate,
        detect: (bitmap, ts, i) => new Promise((res, rej) => { pending.set(i, { res, rej }); wk.postMessage({ type: "frame", bitmap, ts, i }, [bitmap]); }),
        close: () => { try { wk.postMessage({ type: "close" }); } catch (e) { } setTimeout(() => wk.terminate(), 200); } };
    } catch (err) {
      if (opt.noFallback) throw err;
      const mod = await import(opt.mpBase + "/vision_bundle.mjs");
      const fs = await mod.FilesetResolver.forVisionTasks(opt.mpBase + "/wasm");
      let lm = null, delegate = "CPU";
      const mk = d => mod.PoseLandmarker.createFromOptions(fs, { baseOptions: { modelAssetPath: model, delegate: d }, runningMode: "VIDEO", numPoses: opt.numPoses, minPoseDetectionConfidence: 0.4, minPosePresenceConfidence: 0.4, minTrackingConfidence: 0.4 });
      if (opt.gpu !== false) { try { lm = await mk("GPU"); delegate = "GPU"; } catch (e) { lm = null; } }
      if (!lm) lm = await mk("CPU");
      return { where: "main", delegate, workerError: String(err.message || err),
        detect: async (bitmap, ts) => { const r = lm.detectForVideo(bitmap, ts); bitmap.close && bitmap.close();
          return r.landmarks.map(p => { const a = new Float32Array(N_LM * STRIDE); p.forEach((q, i) => { a[i * 3] = q.x; a[i * 3 + 1] = q.y; a[i * 3 + 2] = q.visibility ?? 0; }); return a; }); },
        close: () => lm.close() };
    }
  }

  /* Sceglie, tra le pose trovate, quella dell'arrampicatore (continuità con il fotogramma precedente) */
  function pickPose(poses, prev, aspect) {
    if (!poses.length) return null;
    const c = a => { const h = [(a[LM.lHip * 3] + a[LM.rHip * 3]) / 2 * aspect, (a[LM.lHip * 3 + 1] + a[LM.rHip * 3 + 1]) / 2]; return h; };
    const visSum = a => { let s = 0; for (let i = 0; i < N_LM; i++) s += a[i * 3 + 2]; return s; };
    if (!prev || poses.length === 1) return poses.length === 1 ? poses[0] : poses.reduce((b, p) => (visSum(p) > visSum(b) ? p : b));
    const pc = c(prev); return poses.reduce((b, p) => { const d = Math.hypot(c(p)[0] - pc[0], c(p)[1] - pc[1]), db = Math.hypot(c(b)[0] - pc[0], c(b)[1] - pc[1]); return d < db ? p : b; });
  }

  /* Estrazione: campiona il video a opt.fps, un fotogramma alla volta (mai tutti in memoria) */
  async function extract(file, options = {}, onProgress = () => { }, signal) {
    const opt = { ...DEFAULTS, ...(root.BL_VIDEO_CONFIG || {}), ...options };
    const url = URL.createObjectURL(file);
    const video = document.createElement("video"); video.muted = true; video.playsInline = true; video.preload = "auto"; video.src = url;
    let engine = null; const t0 = performance.now();
    const cleanup = () => { try { engine && engine.close(); } catch (e) { } video.removeAttribute("src"); video.load(); URL.revokeObjectURL(url); };
    try {
      await new Promise((res, rej) => { video.onloadeddata = res; video.onerror = () => rej(new Error("FORMATO")); setTimeout(() => rej(new Error("FORMATO")), 20000); });
      if (!video.videoWidth) throw new Error("FORMATO");
      const dur = video.duration, vw = video.videoWidth, vh = video.videoHeight;
      const k = Math.min(1, opt.maxSide / Math.max(vw, vh)), w = Math.round(vw * k), h = Math.round(vh * k);
      const canvas = document.createElement("canvas"); canvas.width = w; canvas.height = h; const ctx = canvas.getContext("2d", { willReadFrequently: false });
      onProgress({ phase: "model", pct: 0 });
      engine = await createPoseEngine(opt);
      const nMax = Math.max(1, Math.floor(dur * opt.fps) + 1);
      const tA = [], P = new Float32Array(nMax * N_LM * STRIDE);
      let prev = null, i = 0;
      const step = async (ts) => {
        ctx.drawImage(video, 0, 0, w, h);
        const bmp = await createImageBitmap(canvas);
        const poses = await engine.detect(bmp, Math.round(ts * 1000) + 1 + i, i);
        const pose = pickPose(poses, prev, w / h);
        if (pose) { P.set(pose, i * N_LM * STRIDE); prev = pose; } else P.fill(0, i * N_LM * STRIDE, (i + 1) * N_LM * STRIDE);
        tA.push(ts); i++;
        const el = (performance.now() - t0) / 1000, pct = Math.min(1, ts / dur);
        if (i % 3 === 0) onProgress({ phase: "pose", pct, eta: pct > 0.02 ? el / pct * (1 - pct) : null, frame: i, of: nMax });
      };
      if ("requestVideoFrameCallback" in HTMLVideoElement.prototype && opt.mode !== "seek") {
        /* lettura sequenziale: il video scorre, ogni volta che passa l'istante di campionamento
           si mette in pausa, si analizza il fotogramma e si riparte (nessun salto = nessuna decodifica ripetuta) */
        await new Promise((resolve, reject) => {
          let next = 0, busy = false, done = false;
          const finish = () => { if (done) return; done = true; video.pause(); resolve(); };
          video.onended = finish;
          const cb = async (now, meta) => {
            if (done) return;
            if (signal && signal.aborted) { done = true; video.pause(); return reject(new Error("ANNULLATO")); }
            if (!busy && meta.mediaTime + 1e-3 >= next && i < nMax) {
              busy = true; video.pause();
              try { await step(meta.mediaTime); } catch (e) { done = true; return reject(e); }
              while (next <= meta.mediaTime + 1e-3) next += 1 / opt.fps;
              busy = false;
              if (i >= nMax || video.ended) return finish();
              video.requestVideoFrameCallback(cb);
              video.play().catch(reject);
              return;
            }
            video.requestVideoFrameCallback(cb);
          };
          video.requestVideoFrameCallback(cb);
          video.playbackRate = opt.playbackRate || 1;
          video.play().catch(reject);
        });
      } else {
        for (let k = 0; k < nMax; k++) {
          if (signal && signal.aborted) throw new Error("ANNULLATO");
          const ts = Math.min(k / opt.fps, dur - 0.001);
          await new Promise(res => { const to = setTimeout(res, 3000); video.onseeked = () => { clearTimeout(to); res(); }; video.currentTime = ts; });
          await step(ts);
        }
      }
      const n = i; const t = Float64Array.from(tA);
      onProgress({ phase: "pose", pct: 1, eta: 0, frame: n, of: n });
      const res = { t, P: P.slice(0, n * N_LM * STRIDE), W: w, H: h, fps: opt.fps, duration: dur, model: opt.model, delegate: engine.delegate, where: engine.where, secs: (performance.now() - t0) / 1000, srcW: vw, srcH: vh };
      return res;
    } finally { cleanup(); }
  }

  /* Miniatura JPEG (per la scheda del risultato) */
  async function thumbnail(file, atS, maxW = 320) {
    const url = URL.createObjectURL(file); const v = document.createElement("video"); v.muted = true; v.playsInline = true; v.src = url;
    try {
      await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = rej; });
      await new Promise(res => { v.onseeked = res; v.currentTime = Math.min(atS, v.duration - 0.01); });
      const k = maxW / Math.max(v.videoWidth, v.videoHeight); const c = document.createElement("canvas"); c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k);
      c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
      return await new Promise(res => c.toBlob(res, "image/jpeg", 0.6));
    } catch (e) { return null; } finally { v.removeAttribute("src"); v.load(); URL.revokeObjectURL(url); }
  }

  /* Confronto tra due risultati */
  function compare(a, b) {
    const keys = [["timeS", "Tempo (s)", -1], ["immobilityPct", "Immobilità (%)", -1], ["pausesLong", "Pause lunghe", -1], ["gie", "Entropia GIE", -1], ["pathEff", "Efficienza traiettoria", 1], ["sparc", "Fluidità SPARC", 1], ["lateralSd", "Oscillazione laterale", -1]];
    return keys.map(([k, l, better]) => { const x = a.metrics[k], y = b.metrics[k]; const d = x != null && y != null ? +(y - x).toFixed(2) : null; return { key: k, label: l, a: x, b: y, delta: d, improved: d == null || d === 0 ? null : (d * better > 0) }; })
      .concat([{ key: "score", label: "Indice 0–100", a: a.score.value, b: b.score.value, delta: a.score.value != null && b.score.value != null ? b.score.value - a.score.value : null, improved: a.score.value != null && b.score.value != null ? b.score.value > a.score.value : null }]);
  }

  /* ======================================================= SERIALIZZAZIONE */
  function packRaw(raw) { return { t: Array.from(raw.t), P: raw.P.buffer.slice(0), W: raw.W, H: raw.H, fps: raw.fps, duration: raw.duration, model: raw.model, srcW: raw.srcW, srcH: raw.srcH }; }
  function unpackRaw(o) { return { ...o, t: Float64Array.from(o.t), P: new Float32Array(o.P) }; }

  const API = { ENGINE_VERSION, MP_VERSION, DEFAULTS, METRIC_CONFIG, LM, extract, prepare, autoTrim, compute, compare, thumbnail, packRaw, unpackRaw, _createEngine: createPoseEngine, _internals: { oneEuro, sgCoeffs, sgApply, sparc, hullPerimeter, fillGaps, scoreOf } };
  if (typeof module !== "undefined" && module.exports) module.exports = API;
  root.VideoAnalyzer = API;
})(typeof window !== "undefined" ? window : globalThis);

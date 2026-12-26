// Amélioration fidèle : corrige lumière, couleurs, bruit et netteté sur les pixels de la photo.
// Aucun contenu n'est redessiné ni inventé.
'use strict';

// moyenne sur une fenêtre carrée, en temps constant par pixel
function boxMean(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let x = -r; x <= r; x++) sum += src[row + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / (2 * r + 1);
      sum += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -r; y <= r; y++) sum += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / (2 * r + 1);
      sum += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

// filtre guidé : lisse en respectant les contours
function guided(v, w, h, r, eps) {
  const mean = boxMean(v, w, h, r), sq = boxMean(v.map(x => x * x), w, h, r);
  const a = new Float32Array(v.length), b = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) {
    const variance = Math.max(0, sq[i] - mean[i] * mean[i]);
    a[i] = variance / (variance + eps);
    b[i] = mean[i] * (1 - a[i]);
  }
  const ma = boxMean(a, w, h, r), mb = boxMean(b, w, h, r);
  return v.map((x, i) => ma[i] * x + mb[i]);
}

// médiane 3 × 3 : retire les points isolés que le lissage laisserait passer
function median3(v, w, h) {
  const out = Float32Array.from(v), a = new Float32Array(9);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    for (let k = 0; k < 9; k++) {
      const value = v[i + ((k / 3 | 0) - 1) * w + (k % 3) - 1];
      let j = k - 1;
      while (j >= 0 && a[j] > value) { a[j + 1] = a[j]; j--; }
      a[j + 1] = value;
    }
    out[i] = a[4];
  }
  return out;
}

function percentile(values, p) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < values.length; i++) hist[Math.max(0, Math.min(255, values[i] | 0))]++;
  for (let v = 0, sum = 0; v < 256; v++) { sum += hist[v]; if (sum >= values.length * p) return v; }
  return 255;
}

function enhance(source) {
  const make = (w, h) => Object.assign(document.createElement('canvas'), { width: Math.round(w), height: Math.round(h) });
  const smooth = c => { c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high'; return c; };
  // travail à la taille d'origine (8 mégapixels au maximum, pour la mémoire des téléphones)
  const k = Math.min(1, Math.sqrt(8e6 / (source.width * source.height)));
  const cv = make(source.width * k, source.height * k), ctx = smooth(cv.getContext('2d', { willReadFrequently: true }));
  ctx.drawImage(source, 0, 0, cv.width, cv.height);
  const w = cv.width, h = cv.height, n = w * h;
  const img = ctx.getImageData(0, 0, w, h), d = img.data;

  let Y = new Float32Array(n), Cb = new Float32Array(n), Cr = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2];
    Y[i] = 0.299 * r + 0.587 * g + 0.114 * b; Cb[i] = b - Y[i]; Cr[i] = r - Y[i];
  }
  // 1. bruit : couleur lissée, luminance lissée hors contours
  const flat = boxMean(Y, w, h, 1), gaps = [];
  for (let i = 0; i < n; i += 11) gaps.push(Math.abs(Y[i] - flat[i]) * 20);
  const noise = percentile(gaps, 0.5) / 20;                  // grain typique, hors contours
  const grain = Math.min(1, Math.max(0, (noise - 0.8) / 3));
  const colorRadius = 2 + Math.round(6 * grain);
  Cb = boxMean(Cb, w, h, colorRadius); Cr = boxMean(Cr, w, h, colorRadius);
  // lissage qui respecte les contours : d'autant plus fort que la photo a du grain
  if (grain > 0.05) {
    const m = median3(Y, w, h);
    Y = Y.map((v, i) => Math.abs(m[i] - v) < 30 ? m[i] : v);
    const strength = 8 + 26 * grain;
    Y = guided(Y, w, h, 3, strength * strength);
  } else Y = guided(Y, w, h, 2, 20);

  // 2. balance des blancs, d'après les zones claires et peu colorées
  const low = percentile(Y, 0.55), high = percentile(Y, 0.975);
  let sr = 0, sg = 0, sb = 0, count = 0;
  for (let i = 0; i < n; i += 7) {
    if (Y[i] < low || Y[i] > high) continue;
    const r = Y[i] + Cr[i], b = Y[i] + Cb[i], g = (Y[i] - 0.299 * r - 0.114 * b) / 0.587;
    if (Math.max(r, g, b) - Math.min(r, g, b) > 0.3 * Math.max(r, g, b)) continue;
    if (Math.max(r, g, b) > 248) continue;                    // les blancs brûlés ne disent rien de la dominante
    sr += r; sg += g; sb += b; count++;
  }
  // correction aux deux tiers : la chaleur de la scène est conservée
  const gain = v => count > n / 700 ? 1 + 0.65 * (Math.min(1.3, Math.max(0.78, (sr + sg + sb) / 3 / v)) - 1) : 1;
  let gr = gain(sr), gg = gain(sg), gb = gain(sb);
  const violet = count > n / 700 ? Math.max(0, (sr + sb) / 2 / sg - 1.03) : 0;

  // 3. points noir et blanc
  const black = Math.min(52, percentile(Y, 0.006)), white = Math.max(150, percentile(Y, 0.993));
  const L = Y.map(v => Math.min(1, Math.max(0, (v - black) / (white - black))));

  // 4. éclairage : on n'éclaircit que les photos sombres, on densifie les photos délavées, puis on renforce le contraste
  const step = Math.max(1, Math.round(Math.max(w, h) / 600));
  const sw = Math.ceil(w / step), sh = Math.ceil(h / step), tiny = new Float32Array(sw * sh);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) tiny[y * sw + x] = L[Math.min(h - 1, y * step) * w + Math.min(w - 1, x * step)];
  const base = guided(tiny, sw, sh, Math.max(4, Math.round(Math.max(sw, sh) / 30)), 0.01);
  const mid = percentile(tiny.map(v => v * 255), 0.5) / 255;
  const dark = Math.min(1, Math.max(0, (0.42 - mid) / 0.25));
  const gamma = mid < 0.42 ? Math.max(0.68, Math.log(0.42) / Math.log(Math.max(0.08, mid))) : 1 + Math.min(0.14, Math.max(0, (mid - 0.5) * 0.9));

  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    const fx = Math.min(sw - 1.001, x / step), fy = Math.min(sh - 1.001, y / step), x0 = fx | 0, y0 = fy | 0, tx = fx - x0, ty = fy - y0;
    const j = y0 * sw + x0;
    const around = (base[j] * (1 - tx) + base[j + 1] * tx) * (1 - ty) + (base[j + sw] * (1 - tx) + base[j + sw + 1] * tx) * ty;
    let tone = Math.max(0, around);
    // densifier une photo claire ne doit toucher ni les ombres ni les visages à contre-jour
    tone += (Math.pow(tone, gamma) - tone) * (gamma > 1 ? Math.min(1, tone * 1.6) : 1);
    const bend = 0.3 * (tone * tone * (3 - 2 * tone) - tone);           // contraste en S, adouci dans les ombres
    tone += bend < 0 ? bend * Math.min(1, tone * 1.8) : bend;
    tone *= 1 - 0.15 * Math.max(0, 1 - tone / 0.12);                    // seuls les vrais noirs sont renforcés
    tone += (0.35 + 0.4 * dark) * tone * Math.pow(Math.max(0, 1 - tone), 3); // ombres ouvertes : les peaux foncées gardent leur éclat
    const out = Math.min(1.02, Math.max(0, tone + (L[i] - around) * 1.25)) * 253; // relief local (clarté)
    const lum = Math.max(8, Y[i]);
    const ratio = Math.min(3, out / lum);
    // la couleur suit la lumière : éclaircir sans cela rendrait la photo terne
    const chroma = Math.min(1.4, Math.max(0.92, ratio));
    let r = (Y[i] + Cr[i]) * gr, b = (Y[i] + Cb[i]) * gb, g = ((Y[i] - 0.299 * (Y[i] + Cr[i]) - 0.114 * (Y[i] + Cb[i])) / 0.587) * gg;
    // correction du violet, sans effet sur les zones très claires (elles vireraient au vert)
    const cast = violet * Math.min(1, Math.max(0, (215 - out) / 60));
    g *= 1 + 0.12 * cast; b *= 1 - 0.3 * cast;
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    const spread = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
    // blancs propres : la dominante des surfaces claires presque neutres est atténuée (la peau est épargnée)
    const pale = Math.min(1, Math.max(0, (0.24 - spread) / 0.12)) * Math.min(1, Math.max(0, (out - 120) / 80));
    // tons chair : on conserve la chaleur que la balance des blancs tend à effacer
    const skin = r > g && g >= b * 0.85 && spread > 0.08 && spread < 0.45 ? 1 : 0;
    if (skin) { r *= 1.02; b *= 0.98; }
    // vibrance : les couleurs ternes sont avivées davantage que les couleurs déjà fortes ; la peau reste naturelle
    const vivid = 1.18 + 0.36 * Math.min(1, spread * 4) * Math.max(0, 1 - spread * 1.6);
    const keep = chroma * (skin ? Math.min(1.18, vivid) : vivid) * (1 - 0.5 * pale);
    d[i * 4] = out + (r - l) * keep; d[i * 4 + 1] = out + (g - l) * keep; d[i * 4 + 2] = out + (b - l) * keep;
  }
  ctx.putImageData(img, 0, 0);

  // 5. agrandissement (jusqu'à 2 fois) puis netteté
  const up = Math.max(1, Math.min(2, 3840 / Math.max(w, h), Math.sqrt(8e6 / n)));
  const big = make(w * up, h * up), bc = smooth(big.getContext('2d', { willReadFrequently: true }));
  bc.drawImage(cv, 0, 0, big.width, big.height);
  const full = bc.getImageData(0, 0, big.width, big.height), f = full.data, m = big.width * big.height;
  const lum = new Float32Array(m);
  for (let i = 0; i < m; i++) lum[i] = 0.299 * f[i * 4] + 0.587 * f[i * 4 + 1] + 0.114 * f[i * 4 + 2];
  const soft = boxMean(lum, big.width, big.height, Math.max(1, Math.round(up)));
  for (let i = 0; i < m; i++) {
    let detail = lum[i] - soft[i];
    // la netteté ne s'applique qu'aux vrais contours, pour ne pas faire ressortir le grain
    const edge = Math.min(1, Math.max(0, (Math.abs(detail) - 3 - 6 * grain) / 6));
    detail = Math.max(-24, Math.min(24, detail * 0.9 * edge)); // ni grain, ni halos
    f[i * 4] += detail; f[i * 4 + 1] += detail; f[i * 4 + 2] += detail;
  }
  bc.putImageData(full, 0, 0);
  return big;
}

// Planificación por pueblos: primero pueblos con más paquetes, sin saltos largos entre pueblos,
// luego el mejor orden de calles dentro de cada pueblo. Calcula km, tiempos y gasoil.
import { matrix, optimizeOpen, hav } from './geo.js';

const OSRM = 'https://router.project-osrm.org';
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;

// stops: [{id, pob, pk:[], lon, lat}]   start: [lon,lat]
export async function planRoute(stops, start, o = {}) {
  const MAX1 = (o.salto ?? 10) * 60, MAX2 = (o.saltoMax ?? 15) * 60;
  // 1) agrupar por pueblo
  const g = {};
  for (const s of stops) (g[s.pob || '—'] ||= []).push(s);
  const towns = Object.entries(g).map(([name, ss]) => ({
    name, ss, pk: ss.reduce((a, s) => a + Math.max(1, s.pk.length), 0),
    c: [mean(ss.map(s => s.lon)), mean(ss.map(s => s.lat))]
  }));
  // 2) orden de pueblos: desde la salida, entre los pueblos a ≤10 min (o ≤15) el de más paquetes; si no, el más cercano
  const D = await matrix([start, ...towns.map(t => t.c)]);
  const seq = []; const left = new Set(towns.map((_, i) => i + 1)); let cur = 0;
  while (left.size) {
    const cand = [...left];
    const near10 = cand.filter(j => D[cur][j] <= MAX1), near15 = cand.filter(j => D[cur][j] <= MAX2);
    const pool = seq.length === 0 ? cand : (near10.length ? near10 : near15.length ? near15 : null);
    let pick;
    if (pool) pick = pool.sort((a, b) => towns[b - 1].pk - towns[a - 1].pk || D[cur][a] - D[cur][b])[0];
    else pick = cand.sort((a, b) => D[cur][a] - D[cur][b])[0];
    if (seq.length === 0) { // primer pueblo: el más cercano entre los 3 con más paquetes
      const top = cand.sort((a, b) => towns[b - 1].pk - towns[a - 1].pk).slice(0, 3);
      pick = top.sort((a, b) => D[0][a] - D[0][b])[0];
    }
    seq.push(pick); left.delete(pick); cur = pick;
  }
  // mejora: invertir tramos si baja el tiempo total sin crear saltos de más de 15 min
  const cost = s => { let c = D[0][s[0]]; for (let i = 0; i < s.length - 1; i++) c += D[s[i]][s[i + 1]]; return c; };
  const maxHop = s => { let m = 0; for (let i = 0; i < s.length - 1; i++) m = Math.max(m, D[s[i]][s[i + 1]]); return m; };
  let best = seq, bc = cost(seq), bm = Math.max(maxHop(seq), MAX2);
  const accept = c2 => { const cc = cost(c2); if (cc < bc - 30 && maxHop(c2) <= bm) { best = c2; bc = cc; return true; } return false; };
  for (let pass = 0, imp = true; imp && pass < 30; pass++) {
    imp = false;
    // invertir tramos
    for (let i = 0; i < best.length - 1; i++) for (let k = i + 1; k < best.length; k++)
      if (accept([...best.slice(0, i), ...best.slice(i, k + 1).reverse(), ...best.slice(k + 1)])) imp = true;
    // mover un pueblo (o dos seguidos) a otro sitio: evita dejar pueblos pequeños "huérfanos" al final
    for (let len = 1; len <= 2; len++) for (let i = 0; i + len <= best.length; i++) for (let j = 0; j <= best.length - len; j++) {
      if (j === i) continue;
      const rest = [...best.slice(0, i), ...best.slice(i + len)], seg = best.slice(i, i + len);
      if (accept([...rest.slice(0, j), ...seg, ...rest.slice(j)])) imp = true;
    }
  }
  // 3) dentro de cada pueblo: entrar por el lado del pueblo anterior y salir hacia el siguiente
  const order = []; let from = start;
  for (let n = 0; n < best.length; n++) {
    const t = towns[best[n] - 1], next = best[n + 1] ? towns[best[n + 1] - 1].c : null;
    const ord = await optimizeOpen(from, t.ss.map(s => [s.lon, s.lat]), next);
    ord.forEach(i => order.push(t.ss[i]));
    from = [order[order.length - 1].lon, order[order.length - 1].lat];
  }
  return { order, townSeq: best.map(i => towns[i - 1].name) };
}

// Distancia y tiempo reales entre paradas consecutivas (en tramos de 25 puntos)
export async function legs(points) {
  const out = [];
  for (let i = 0; i < points.length - 1; i += 24) {
    const chunk = points.slice(i, i + 25);
    let ok = false;
    try {
      const r = await fetch(`${OSRM}/route/v1/driving/${chunk.map(p => p.join(',')).join(';')}?overview=full&geometries=geojson`);
      const j = await r.json();
      if (j.code === 'Ok') { j.routes[0].legs.forEach(l => out.push({ km: l.distance / 1000, min: l.duration / 60 })); out.geo = (out.geo || []).concat([j.routes[0].geometry]); ok = true; }
    } catch (e) {}
    if (!ok) for (let k = 0; k < chunk.length - 1; k++) { const m = hav(chunk[k], chunk[k + 1]) * 1.3; out.push({ km: m / 1000, min: m / 1000 / 40 * 60, aprox: true }); }
  }
  return out;
}

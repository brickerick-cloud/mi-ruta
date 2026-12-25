// Geocodificación (OpenStreetMap / Nominatim), rutas (OSRM) y optimización
const NOMI = 'https://nominatim.openstreetmap.org/search';
const OSRM = 'https://router.project-osrm.org';
// Caja de la provincia de Valencia para priorizar resultados
const VIEWBOX = '-1.55,40.25,0.05,38.65';

let lastNomi = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function nomi(params) {
  const wait = 1100 - (Date.now() - lastNomi);
  if (wait > 0) await sleep(wait);
  lastNomi = Date.now();
  const u = new URL(NOMI);
  Object.entries({ format: 'jsonv2', countrycodes: 'es', limit: '1', viewbox: VIEWBOX, 'accept-language': 'ca,es', ...params })
    .forEach(([k, v]) => v && u.searchParams.set(k, v));
  const r = await fetch(u, { headers: { 'Accept': 'application/json' } });
  if (!r.ok) throw new Error('nominatim ' + r.status);
  const j = await r.json();
  return j[0] ? { lat: +j[0].lat, lon: +j[0].lon, exact: ['house', 'building', 'residential', 'yes'].includes(j[0].addresstype) || /\d/.test(j[0].display_name.split(',')[0]) } : null;
}

// dir: "Carrer Tossal, 7", pob: "Llutxent", cp: "46838"
// Centro de cada pueblo (se pide una vez y se recuerda)
const CENTROS = {};
export async function townCenter(pob, cp) {
  const k = (pob || '') + '|' + (cp || '');
  if (k in CENTROS) return CENTROS[k];
  let r = null;
  for (const t of [{ city: pob, postalcode: cp }, { city: pob }, { postalcode: cp }]) {
    if (!t.city && !t.postalcode) continue;
    try { r = await nomi(t); if (r) break; } catch (e) {}
  }
  return (CENTROS[k] = r ? [r.lon, r.lat] : null);
}
// Distancia máxima razonable de una dirección al centro de su pueblo
export const LEJOS = 3500;

export async function geocode(dir, pob, cp) {
  const clean = String(dir).replace(/\b(bajo|baix|pta\.?|puerta|piso|esc\.?)\b.*$/i, '').replace(/\s+/g, ' ').trim();
  const m = clean.match(/^(.*?)[, ]+(\d+)\s*[a-z]?\b/i);
  const street = m ? `${m[2]} ${m[1].replace(/,$/, '')}` : clean;
  const tries = clean && clean !== '(sin calle)' ? [
    { street, city: pob, postalcode: cp },
    { street, city: pob },
    { q: `${clean}, ${pob}` },
    { q: `${m ? m[1] : clean}, ${pob}` }
  ] : [];
  const centro = await townCenter(pob, cp);
  for (let i = 0; i < tries.length; i++) {
    try {
      const r = await nomi(tries[i]);
      // descartar resultados que caen lejos del pueblo (otra calle con el mismo nombre, un camino rural…)
      if (r && centro && hav([r.lon, r.lat], centro) > LEJOS) continue;
      if (r) return { ...r, approx: i >= 3 || !r.exact };
    } catch (e) { if (i === 0) await sleep(1500); }
  }
  // último recurso: el centro del pueblo (aproximado, para que entre en la ruta)
  if (centro) return { lon: centro[0], lat: centro[1], approx: true, pueblo: true };
  return null;
}

export const hav = (a, b) => {
  const R = 6371000, t = Math.PI / 180;
  const dLa = (b[1] - a[1]) * t, dLo = (b[0] - a[0]) * t;
  const x = Math.sin(dLa / 2) ** 2 + Math.cos(a[1] * t) * Math.cos(b[1] * t) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
};

// Matriz de tiempos (segundos). pts: [[lon,lat],...]
export async function matrix(pts) {
  if (pts.length <= 100) {
    try {
      const r = await fetch(`${OSRM}/table/v1/driving/${pts.map(p => p.join(',')).join(';')}?annotations=duration`);
      const j = await r.json();
      if (j.code === 'Ok') return j.durations.map(row => row.map(v => v ?? 1e7));
    } catch (e) { /* sin conexión: aproximación */ }
  }
  return pts.map(a => pts.map(b => hav(a, b) / 11)); // ~40 km/h
}

// Orden óptimo: empieza en pts[0]; si back=true vuelve a pts[0]
export async function optimize(pts, back = false) {
  const n = pts.length;
  if (n < 3) return [...Array(n).keys()];
  const D = await matrix(pts);
  // vecino más cercano
  const seen = new Set([0]), ord = [0];
  while (ord.length < n) {
    const last = ord[ord.length - 1]; let best = -1, bd = Infinity;
    for (let j = 0; j < n; j++) if (!seen.has(j) && D[last][j] < bd) { bd = D[last][j]; best = j; }
    ord.push(best); seen.add(best);
  }
  const cost = o => { let c = 0; for (let i = 0; i < o.length - 1; i++) c += D[o[i]][o[i + 1]]; return c + (back ? D[o[o.length - 1]][0] : 0); };
  // 2-opt + or-opt
  let improved = true, best = ord, bc = cost(ord), guard = 0;
  while (improved && guard++ < 60) {
    improved = false;
    for (let i = 1; i < n - 1; i++) for (let k = i + 1; k < n; k++) {
      const cand = [...best.slice(0, i), ...best.slice(i, k + 1).reverse(), ...best.slice(k + 1)];
      const c = cost(cand);
      if (c < bc - 1) { best = cand; bc = c; improved = true; }
    }
    for (let i = 1; i < n; i++) for (let j = 1; j < n; j++) {
      if (i === j) continue;
      const cand = [...best]; const [x] = cand.splice(i, 1); cand.splice(j, 0, x);
      const c = cost(cand);
      if (c < bc - 1) { best = cand; bc = c; improved = true; }
    }
  }
  return best;
}

const bearing = (a, b) => {
  const t = Math.PI / 180, y = Math.sin((b[0] - a[0]) * t) * Math.cos(b[1] * t);
  const x = Math.cos(a[1] * t) * Math.sin(b[1] * t) - Math.sin(a[1] * t) * Math.cos(b[1] * t) * Math.cos((b[0] - a[0]) * t);
  return (Math.atan2(y, x) / t + 360) % 360;
};
// ¿pasa la ruta por alguna corrección? cortada: cualquier sentido; contraria: en el sentido prohibido
export function hitsCorrection(coords, corr) {
  for (const c of corr) {
    const p = [c.lon, c.lat];
    for (let i = 0; i < coords.length - 1; i++) {
      if (distToLine(p, [coords[i], coords[i + 1]]) > 14) continue;
      if (c.tipo === 'cortada') return c;
      const b = bearing(coords[i], coords[i + 1]), d = Math.abs(((b - c.rumbo) + 540) % 360 - 180);
      if (d < 60) return c;
    }
  }
  return null;
}
export function bearingAt(coords, p) {
  let best = 0, bd = Infinity;
  for (let i = 0; i < coords.length - 1; i++) { const d = distToLine(p, [coords[i], coords[i + 1]]); if (d < bd) { bd = d; best = i; } }
  return coords.length > 1 ? bearing(coords[best], coords[best + 1]) : 0;
}
// Ruta evitando las correcciones del repartidor (calles cortadas / sentido contrario)
// Orden dentro de un pueblo: camino abierto desde 'from', terminando cerca de 'toward' si se da
export async function optimizeOpen(from, pts, toward) {
  if (pts.length === 1) return [0];
  const all = [from, ...pts, ...(toward ? [toward] : [])];
  const D = await matrix(all), n = pts.length, END = toward ? n + 1 : -1;
  const seen = new Set(), ord = []; let cur = 0;
  while (ord.length < n) { let b = -1, bd = Infinity; for (let j = 1; j <= n; j++) if (!seen.has(j) && D[cur][j] < bd) { bd = D[cur][j]; b = j; } ord.push(b); seen.add(b); cur = b; }
  const cost = o => { let c = D[0][o[0]]; for (let i = 0; i < o.length - 1; i++) c += D[o[i]][o[i + 1]]; return c + (END > 0 ? D[o[o.length - 1]][END] * 0.6 : 0); };
  let best = ord, bc = cost(ord);
  for (let pass = 0, imp = true; imp && pass < 40; pass++) {
    imp = false;
    for (let i = 0; i < n - 1; i++) for (let k = i + 1; k < n; k++) {
      const c2 = [...best.slice(0, i), ...best.slice(i, k + 1).reverse(), ...best.slice(k + 1)], cc = cost(c2);
      if (cc < bc - 1) { best = c2; bc = cc; imp = true; }
    }
  }
  return best.map(j => j - 1);
}

export async function route(from, to, corr = []) {
  const r = await fetch(`${OSRM}/route/v1/driving/${from.join(',')};${to.join(',')}?overview=full&geometries=geojson&steps=true&alternatives=3`);
  const j = await r.json();
  if (j.code !== 'Ok') throw new Error('route');
  const ok = j.routes.find(rt => !hitsCorrection(rt.geometry.coordinates, corr));
  if (ok) return { ...ok, avisos: ok === j.routes[0] ? 0 : 1 };
  // ninguna alternativa la evita: forzamos un rodeo pasando por un punto desplazado
  const c = hitsCorrection(j.routes[0].geometry.coordinates, corr);
  for (const off of [[0.004, 0], [-0.004, 0], [0, 0.004], [0, -0.004]]) {
    const via = [c.lon + off[0], c.lat + off[1]];
    try {
      const r2 = await fetch(`${OSRM}/route/v1/driving/${from.join(',')};${via.join(',')};${to.join(',')}?overview=full&geometries=geojson&steps=true`);
      const j2 = await r2.json();
      if (j2.code === 'Ok' && !hitsCorrection(j2.routes[0].geometry.coordinates, corr)) {
        const rt = j2.routes[0]; rt.legs = [{ steps: rt.legs.flatMap(l => l.steps).filter((s, i, a) => !(s.maneuver.type === 'arrive' && i < a.length - 1)) }];
        return { ...rt, avisos: 1 };
      }
    } catch (e) {}
  }
  return { ...j.routes[0], avisos: 2, choque: c };
}

// Instrucciones en castellano a partir de las maniobras de OSRM
const MOD = { left: 'a la izquierda', right: 'a la derecha', 'slight left': 'ligeramente a la izquierda', 'slight right': 'ligeramente a la derecha', 'sharp left': 'muy cerrado a la izquierda', 'sharp right': 'muy cerrado a la derecha', straight: 'recto', uturn: 'cambio de sentido' };
const ORD = ['primera', 'segunda', 'tercera', 'cuarta', 'quinta', 'sexta'];
export function instr(step) {
  const m = step.maneuver, name = step.name ? ` por ${step.name}` : '', mod = MOD[m.modifier] || '';
  switch (m.type) {
    case 'depart': return `Sal${name}`;
    case 'arrive': return 'Has llegado a la parada';
    case 'roundabout': case 'rotary': return `En la rotonda, toma la ${ORD[(m.exit || 1) - 1] || m.exit + 'ª'} salida${name}`;
    case 'exit roundabout': case 'exit rotary': return `Sal de la rotonda${name}`;
    case 'merge': return `Incorpórate ${mod}${name}`;
    case 'on ramp': return `Toma el acceso ${mod}${name}`;
    case 'off ramp': return `Toma la salida ${mod}${name}`;
    case 'fork': return `En la bifurcación, mantente ${mod}${name}`;
    case 'end of road': return `Al final de la calle, gira ${mod}${name}`;
    case 'continue': case 'new name': return m.modifier && m.modifier !== 'straight' ? `Continúa ${mod}${name}` : `Sigue recto${name}`;
    default: return m.modifier === 'uturn' ? `Haz un cambio de sentido${name}` : m.modifier === 'straight' ? `Sigue recto${name}` : `Gira ${mod}${name}`;
  }
}

// distancia (m) de un punto a la polilínea
export function distToLine(p, coords) {
  let best = Infinity;
  const k = Math.cos(p[1] * Math.PI / 180) * 111320, kk = 110540;
  for (let i = 0; i < coords.length - 1; i++) {
    const ax = (coords[i][0] - p[0]) * k, ay = (coords[i][1] - p[1]) * kk;
    const bx = (coords[i + 1][0] - p[0]) * k, by = (coords[i + 1][1] - p[1]) * kk;
    const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
    const t = l ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}
export const fmtDist = m => m >= 1000 ? (m / 1000).toFixed(m >= 10000 ? 0 : 1).replace('.', ',') + ' km' : Math.round(m / 10) * 10 + ' m';

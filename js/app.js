import { Base, parseLine, parseLabelText, tnorm } from './match.js';
import * as S from './store.js';
import { geocode, optimize, route, instr, distToLine, hav, fmtDist, bearingAt, matrix, townCenter, LEJOS } from './geo.js';
import { planRoute, legs } from './plan.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const FECHA = S.hoy();
const base = new Base();

let STOPS = [], COORDS = {}, CONT = {}, CFG = {}, CORR = [];
let PUNTOS = [
  { dir: 'Avinguda Reial, 28', pob: 'Benigànim', cp: '46830' },
  { dir: 'Carrer del Rei, 11', pob: 'Montitxelvo', cp: '46842' }
];
const DEF_CFG = { apiKey: '', voz: true, volver: false, inicio: '', minPaq: 3, consumo: 9, precio: 1.639, salto: 10, saltoMax: 15, naveTxt: '', naveLL: null, iniTxt: '', iniLL: null, volverNave: true, tarifa: 1.5, minPago: 80, alquiler: 550, diasAlq: 30, litrosDia: 23, modoGas: 'dia', horaIni: '11:00' };

// ---------- avisos ----------
let toastT;
function toast(t, ms = 3500) {
  const el = $('#toast'); el.textContent = t; el.classList.remove('hide');
  clearTimeout(toastT); if (ms) toastT = setTimeout(() => el.classList.add('hide'), ms);
}
function toastAction(t, label, fn) {
  const el = $('#toast'); el.textContent = t + ' ';
  const b = document.createElement('button'); b.className = 'tbtn'; b.textContent = label;
  b.onclick = () => { el.classList.add('hide'); fn(); };
  el.appendChild(b); el.classList.remove('hide');
  clearTimeout(toastT); toastT = setTimeout(() => el.classList.add('hide'), 7000);
}
function speak(t) {
  if (!CFG.voz || !('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(t); u.lang = 'es-ES'; u.rate = 1.05;
  speechSynthesis.cancel(); speechSynthesis.speak(u);
}

// ---------- datos ----------
let RUTA = { id: '', fecha: FECHA, estado: 'abierta' };
const saveStops = () => S.set('ruta-actual', { meta: RUTA, stops: STOPS });
const fmtF = f => { const [y, m, d] = String(f).split('-'); return `${+d}/${+m}`; };
const saveCoords = () => S.set('coords', COORDS);
const saveCont = () => S.set('contactos', CONT);
const saveCfg = () => S.set('cfg', CFG);
const saveCorr = () => S.set('correcciones', CORR);
const sorted = () => [...STOPS].sort((a, b) => (a.pos ?? 1e9) - (b.pos ?? 1e9) || a.t - b.t);
const ll = s => (s.lat != null ? [s.lon, s.lat] : null);
// Comercio o vivienda (automático, o lo que elija el repartidor)
const COM_RE = /\b(s\.?\s?l\.?u?|s\.?\s?a\.?|s\.?\s?coop|c\.?\s?b\.?|coop\w*|cooperativa|farmacia|bar|cafeter\w*|restaurante?|ferreter\w*|supermerc\w*|consum|mercadona|lidl|aldi|dia|taller\w*|ayuntamiento|ajuntament|colegio|col·legi|escola|instituto|hotel|tienda|botiga|cl[ií]nica|banco|caixa|estanco|panader\w*|forn|carnicer\w*|peluquer\w*|gestor[ií]a|asesor\w*|academia|almac[eé]n|magatzem|distribuci\w*|industria\w*|muebles|mobles|optica|óptica|veterinari\w*|autoescuela|gimnasio|floristeria|librer\w*|papeler\w*|kiosko|bazar)\b/i;
const POL_RE = /\b(pol\.?|pol[ií]gono|pol[ií]gon|parcela|nave|p\.?\s?i\.?|ctra\.?|carretera)\b/i;
const isCom = s => s.clase ? s.clase === 'com' : !!(s.neg || COM_RE.test(s.nom || '') || POL_RE.test(s.dir || ''));
const INC = { 'aus': 'Ausente', 'rech': 'Rechazado', 'cerr': 'Cerrado' };
const incOf = s => s.estado?.startsWith('aus') ? 'aus' : s.estado === 'rech' ? 'rech' : s.estado === 'cerr' ? 'cerr' : '';
const pending = s => !s.estado || s.estado === 'pend';
const kindCls = s => s.tipo === 'punto' ? 'punto' : isCom(s) ? 'com' : 'viv';
const stateCls = s => s.estado === 'ok' ? 'done' : incOf(s) ? 'inc' : '';
const nextPos = () => STOPS.reduce((m, s) => Math.max(m, s.pos || 0), 0) + 1;

function upsert(st) {
  if (st.pos == null) st.pos = nextPos();
  const i = STOPS.findIndex(x => x.id === st.id);
  if (i >= 0) STOPS[i] = st; else STOPS.push(st);
  saveStops(); render();
}
function removeStop(id) { STOPS = STOPS.filter(s => s.id !== id); saveStops(); render(); }
function rememberContact(st) {
  if (!st.ck || (!st.nom && !st.tel)) return;
  CONT[st.ck] = { ...(CONT[st.ck] || {}), nom: st.nom || '', tel: st.tel || '', f: FECHA }; saveCont();
}

// ---------- mapa ----------
let map, meMarker, MK = {}, routeShown = false;
function initMap() {
  map = new maplibregl.Map({
    container: 'map', style: 'https://tiles.openfreemap.org/styles/liberty',
    center: [-0.42, 38.87], zoom: 10, attributionControl: { compact: true }
  });
  map.on('load', () => {
    map.addSource('ruta', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({ id: 'ruta', type: 'line', source: 'ruta', paint: { 'line-color': '#1d2bd8', 'line-width': 5, 'line-opacity': .75 }, layout: { 'line-cap': 'round', 'line-join': 'round' } });
    map.addSource('nav', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({ id: 'nav', type: 'line', source: 'nav', paint: { 'line-color': '#0b8f55', 'line-width': 8 }, layout: { 'line-cap': 'round', 'line-join': 'round' } });
    drawMarkers(); fitAll();
  });
  map.on('click', e => { const p = [e.lngLat.lng, e.lngLat.lat]; if (marking) finishMark(p); });
  map.on('dragstart', () => { if (NAV) { NAV.follow = false; $('#nRecenter').classList.add('pri'); } });
  map.on('load', drawCorr);
}
function drawMarkers() {
  if (!map) return;
  const L = sorted(), seen = new Set(), dup = {};
  L.forEach((s, i) => {
    const p = ll(s); if (!p) return; seen.add(s.id);
    const cls = `mk ${kindCls(s)} ${stateCls(s)} ${s.approx || s.pueblo ? 'approx' : ''} ${navStop?.id === s.id ? 'cur' : ''}`;
    let m = MK[s.id];
    if (!m) {
      // el elemento raíz es de MapLibre (lleva su posición); el aspecto va en un hijo
      const el = document.createElement('div'), inner = document.createElement('div');
      el.appendChild(inner);
      el.addEventListener('click', ev => { ev.stopPropagation(); openStop(s.id); });
      m = MK[s.id] = new maplibregl.Marker({ element: el }).setLngLat(p).addTo(map);
    }
    // paradas en el mismo punto (p. ej. "solo pueblo"): se abren en círculo para poder verlas
    const k = p[0].toFixed(5) + ',' + p[1].toFixed(5), n = dup[k] = (dup[k] || 0) + 1;
    const ang = n * 2.4, r = n > 1 ? 9 + 3 * Math.sqrt(n) : 0;
    m.setLngLat(p).setOffset([Math.round(Math.cos(ang) * r * 1.6), Math.round(Math.sin(ang) * r * 1.6)]);
    const inner = m.getElement().firstChild; inner.className = cls; inner.textContent = i + 1;
  });
  for (const id of Object.keys(MK)) if (!seen.has(id)) { MK[id].remove(); delete MK[id]; }
}
// ---------- correcciones de calles ----------
let marking = null, CMK = [];
function drawCorr() {
  if (!map) return;
  CMK.forEach(m => m.remove()); CMK = [];
  CORR.forEach(c => {
    const el = document.createElement('div'); el.className = 'corr ' + c.tipo;
    el.textContent = c.tipo === 'cortada' ? '⛔' : '↯';
    if (c.tipo === 'contraria') el.style.transform = `rotate(${c.rumbo}deg)`;
    el.title = c.tipo === 'cortada' ? 'Calle cortada' : 'Sentido contrario';
    el.addEventListener('click', ev => { ev.stopPropagation(); openCorr(c.id); });
    CMK.push(new maplibregl.Marker({ element: el }).setLngLat([c.lon, c.lat]).addTo(map));
  });
}
function startMark(tipo) {
  marking = tipo; NAV && (NAV.follow = false);
  $('#fixBanner').firstChild.textContent = tipo === 'cortada' ? 'Toca en el mapa la calle cortada ' : 'Toca la calle en el punto donde el sentido está mal ';
  $('#fixBanner').classList.remove('hide'); setNavMin(true);
}
async function finishMark(p) {
  const tipo = marking; marking = null; $('#fixBanner').classList.add('hide');
  $('#fixBanner').firstChild.textContent = 'Toca en el mapa el sitio exacto de la parada ';
  // sentido prohibido = el de la ruta que nos mandaba por ahí
  const coords = NAV?.route?.geometry.coordinates;
  const rumbo = coords ? bearingAt(coords, p) : 0;
  CORR.push({ id: uid(), tipo, lon: p[0], lat: p[1], rumbo, fecha: FECHA });
  saveCorr(); drawCorr();
  toast(tipo === 'cortada' ? 'Calle cortada guardada. Recalculando…' : 'Sentido contrario guardado. Recalculando…');
  if (NAV) calcNav();
}
function openCorr(id) {
  const c = CORR.find(x => x.id === id); if (!c) return;
  openModal(`<h2>${c.tipo === 'cortada' ? 'Calle cortada' : 'Sentido contrario'}</h2><p class="mut">Marcada el ${esc(c.fecha)}. La ruta la evita.</p>
    <div class="row"><button class="warn" id="cDel">Quitar (ya está abierta / era correcto)</button></div><div class="row"><button id="cClose">Cerrar</button></div>`);
  $('#cDel').onclick = () => { CORR = CORR.filter(x => x.id !== id); saveCorr(); drawCorr(); closeModal(); toast('Corrección quitada.'); if (NAV) calcNav(); };
  $('#cClose').onclick = closeModal;
}

function fitAll() {
  const pts = STOPS.map(ll).filter(Boolean);
  if (!map || !pts.length) return;
  const b = new maplibregl.LngLatBounds(pts[0], pts[0]); pts.forEach(p => b.extend(p));
  map.fitBounds(b, { padding: { top: 90, bottom: 160, left: 40, right: 40 }, maxZoom: 15, duration: 600 });
}
async function drawRouteLine() {
  const pts = sorted().filter(s => s.estado !== 'ok').map(ll).filter(Boolean);
  if (pts.length < 2 || !map.getSource('ruta')) return;
  const feats = [];
  for (let i = 0; i < pts.length - 1; i += 24) {
    const chunk = pts.slice(i, i + 25);
    try {
      const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${chunk.map(p => p.join(',')).join(';')}?overview=full&geometries=geojson`);
      const j = await r.json();
      if (j.code === 'Ok') feats.push({ type: 'Feature', geometry: j.routes[0].geometry });
    } catch (e) { feats.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: chunk } }); }
  }
  map.getSource('ruta').setData({ type: 'FeatureCollection', features: feats });
  routeShown = true;
}

// ---------- GPS ----------
let ME = null, watchId = null;
function startGPS() {
  if (!('geolocation' in navigator) || watchId != null) return;
  watchId = navigator.geolocation.watchPosition(p => {
    ME = { p: [p.coords.longitude, p.coords.latitude], acc: p.coords.accuracy, head: p.coords.heading, sp: p.coords.speed };
    if (map) {
      if (!meMarker) { const el = document.createElement('div'); el.className = 'me'; meMarker = new maplibregl.Marker({ element: el }).setLngLat(ME.p).addTo(map); }
      meMarker.setLngLat(ME.p);
    }
    if (NAV) onNavPos();
  }, () => toast('No tengo tu ubicación. Activa el GPS y da permiso.'), { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
}

// ---------- geocodificación en cola ----------
let geoQ = [], geoRunning = false;
function queueGeo(st) { if (st.lat == null) { geoQ.push(st.id); runGeo(); } }
async function runGeo() {
  if (geoRunning) return; geoRunning = true;
  while (geoQ.length) {
    const id = geoQ.shift(), s = STOPS.find(x => x.id === id);
    if (!s || s.lat != null) continue;
    let known = COORDS[s.ck];
    // una ubicación automática que cae lejos del pueblo se descarta y se vuelve a buscar
    if (known && !known.fixed) {
      const c = await townCenter(s.pob, s.cp);
      if (c && hav([known.lon, known.lat], c) > LEJOS) { delete COORDS[s.ck]; saveCoords(); known = null; }
    }
    if (known) { Object.assign(s, { lat: known.lat, lon: known.lon, approx: !known.fixed && known.approx }); saveStops(); render(); continue; }
    const r = await geocode(s.dir, s.pob, s.cp);
    const cur = STOPS.find(x => x.id === id); if (!cur) continue;
    if (r) {
      if (RUTA.optimizada) { RUTA.desfase = (RUTA.desfase || 0) + 1; }
      Object.assign(cur, { lat: r.lat, lon: r.lon, approx: r.approx, pueblo: !!r.pueblo });
      if (cur.ck && !r.pueblo) { COORDS[cur.ck] = { lat: r.lat, lon: r.lon, approx: r.approx, fixed: false }; saveCoords(); }
    } else cur.noGeo = true;
    saveStops(); render();
  }
  geoRunning = false; fitAll();
  if (RUTA.optimizada && RUTA.desfase) toast(`${RUTA.desfase} paradas se ubicaron después de optimizar y están al final. Pulsa Optimizar otra vez.`, 8000);
}

// ---------- fijar ubicación ----------
let fixing = null;
// Fijar en mapa: la parada queda "flotando" en el centro; mueves el mapa debajo y pulsas Fijar aquí
function startFix(id) {
  const s = STOPS.find(x => x.id === id); if (!s) return;
  fixing = id; closeModal();
  $('#sheet').classList.add('hide'); $('#top').classList.add('hide'); if (NAV) $('#nav').classList.add('hide');
  MK[id]?.getElement().classList.add('hide');
  const i = sorted().indexOf(s);
  $('#pinNum').textContent = i + 1; $('#pinTxt').textContent = `${s.pk.length ? s.pk.join(' · ') + ' — ' : ''}${s.dir}, ${s.pob}`;
  $('#fixPin').className = kindCls(s); $('#fixUI').classList.remove('hide');
  if (ll(s)) map.jumpTo({ center: ll(s), zoom: Math.max(map.getZoom(), 17) });
  else if (ME) map.jumpTo({ center: ME.p, zoom: 17 });
}
function endFix() {
  const id = fixing; fixing = null; $('#fixUI').classList.add('hide');
  $('#sheet').classList.remove('hide'); $('#top').classList.remove('hide'); if (NAV) $('#nav').classList.remove('hide');
  MK[id]?.getElement().classList.remove('hide');
}
$('#fixHere').onclick = () => { const c = map.getCenter(); finishFix([c.lng, c.lat]); };
$('#fixMe').onclick = () => {
  if (!('geolocation' in navigator)) { toast('Este móvil no da la ubicación.'); return; }
  $('#fixMe').disabled = true; $('#fixMe').textContent = 'Buscando tu posición…';
  navigator.geolocation.getCurrentPosition(pos => {
    $('#fixMe').disabled = false; $('#fixMe').textContent = 'Usar mi ubicación';
    const p = [pos.coords.longitude, pos.coords.latitude];
    if (pos.coords.accuracy > 40) { map.jumpTo({ center: p, zoom: 18 }); toast(`Tu GPS tiene un margen de ${Math.round(pos.coords.accuracy)} m. Ajusta moviendo el mapa y pulsa Fijar aquí.`, 6000); return; }
    finishFix(p);
  }, () => { $('#fixMe').disabled = false; $('#fixMe').textContent = 'Usar mi ubicación'; toast('No tengo tu ubicación. Activa el GPS.'); },
  { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
};
$('#fixNo').onclick = endFix;
function finishFix(p) {
  const s = STOPS.find(x => x.id === fixing); endFix();
  if (!s) return;
  Object.assign(s, { lon: p[0], lat: p[1], approx: false, noGeo: false, pueblo: false });
  if (s.ck) { COORDS[s.ck] = { lat: p[1], lon: p[0], fixed: true }; saveCoords(); }
  saveStops(); render(); toast('Ubicación guardada para siempre en esta dirección.');
}
$('#fixCancel').onclick = () => { marking = null; $('#fixBanner').classList.add('hide'); };

// ---------- lista ----------
function stopHTML(s, i) {
  const inc = incOf(s);
  const pkt = s.tipo === 'punto' ? (s.pk.length ? 'Dejar: ' + s.pk.join(', ') : 'Punto de recogida') : (s.pk.length ? s.pk.join(' · ') : '—');
  return `<div class="st ${kindCls(s)} ${stateCls(s)}" data-id="${esc(s.id)}">
    <div class="n">${i + 1}</div><div style="flex:1">
      <div class="pk">${esc(pkt)}</div>
      <div class="d">${esc(s.dir)}${s.nueva ? '<span class="tag b">nueva</span>' : ''}${s.arrastre ? `<span class="tag g">del ${fmtF(s.arrastre)}</span>` : ''}${inc ? `<span class="tag r">${INC[inc]}</span>` : ''}${s.tipo !== 'punto' && isCom(s) ? '<span class="tag c">comercio</span>' : ''}${s.lat == null ? `<span class="tag g">${s.noGeo ? 'sin ubicar' : 'ubicando…'}</span>` : s.pueblo ? '<span class="tag o">solo pueblo: fíjala</span>' : s.approx ? '<span class="tag g">aprox.</span>' : ''}</div>
      <div class="mut">${esc(s.pob)}${s.neg ? ' · ' + esc(s.neg) : ''}${s.eta && s.estado !== 'ok' && !incOf(s) ? ' · ~' + hhmm(new Date(s.eta)) : ''}</div>
      ${s.nom || s.tel ? `<div class="w">${esc(s.nom)}${s.tel ? ` · <a href="tel:${esc(s.tel.replace(/[^\d+]/g, ''))}">${esc(s.tel)}</a>` : ''}</div>` : ''}
      ${s.nota ? `<div class="note">${esc(s.nota)}</div>` : ''}
    </div></div>`;
}
function render() {
  const L = sorted();
  const cerrada = RUTA.estado === 'cerrada';
  $('#list').innerHTML = (cerrada ? `<div class="closed">Ruta del ${fmtF(RUTA.fecha)} finalizada.<button class="pri" data-m2="nueva">Crear nueva ruta</button></div>` : '')
    + (L.length ? L.map(stopHTML).join('') : (cerrada ? '' : `<p class="mut" style="text-align:center;padding:24px">Escribe, dicta o fotografía la etiqueta para añadir paradas.</p>${PEND_N ? `<div class="closed">Tienes ${PEND_N} paradas sin entregar del ${fmtF(PEND_F)}.<button class="pri" data-m2="cargar">Cargar paradas del día anterior</button></div>` : ''}`));
  $('#bOpt').classList.toggle('hide', cerrada);
  const pl = RUTA.plan; $('#planLine').innerHTML = pl && !cerrada ? `<button class="planBtn" id="planOpen">${num(pl.km)} km · ${fmtMin(pl.drive + pl.serv)} · fin ~${hhmm(new Date(pl.fin))} · ${num(pl.litros)} L gasoil <u>ver plan</u></button>` : '';
  $('#planOpen') && ($('#planOpen').onclick = showPlan); $('#bGo').textContent = cerrada ? 'Nueva ruta' : 'Empezar';
  const n = STOPS.filter(s => s.tipo !== 'punto');
  const pk = n.reduce((a, s) => a + s.pk.length, 0), ok = n.filter(s => s.estado === 'ok').length;
  $('#sCount').textContent = `${STOPS.length} ${STOPS.length === 1 ? 'parada' : 'paradas'} · ${pk} paq.`;
  const sinU = STOPS.filter(s => s.lat == null).length;
  $('#sSub').textContent = STOPS.length ? `${n.filter(pending).length} pendientes · ${ok} entregadas · ${n.filter(s => incOf(s)).length} incidencias${sinU ? ' · ' + sinU + ' sin ubicar' : ''}` : 'Añade paradas para empezar';
  drawMarkers();
}
$('#grab').onclick = () => $('#sheet').classList.toggle('collapsed');
$('#list').onclick = e => {
  const b = e.target.closest('[data-m2]');
  if (b) { if (b.dataset.m2 === 'nueva') nuevaRuta(); else cargarPendientes(); return; }
  const el = e.target.closest('.st'); if (el && !e.target.closest('a')) openStop(el.dataset.id);
};

// ---------- hojas ----------
function openModal(html) { $('#mbody').innerHTML = html; $('#modal').classList.remove('hide'); }
function closeModal() { $('#modal').classList.add('hide'); $('#mbody').innerHTML = ''; setTimeout(showNextConfirm, 50); }
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });

const AUSOPT = () => [['aus-esp', 'Esperando a la empresa'], ['aus-man', 'Reparto mañana (misma dirección)'], ...PUNTOS.map((p, i) => ['aus-p' + i, `Asignado a punto: ${p.dir}, ${p.pob}`])];
function openStop(id) {
  const s = STOPS.find(x => x.id === id); if (!s) return;
  const i = sorted().indexOf(s);
  openModal(`<h2>Parada ${i + 1}</h2>${stopHTML(s, i).replace('class="st', 'class="st" style="border:0;padding:0" data-x="')}
    ${s.tipo === 'punto' ? `<label>Recogidos en este punto</label><div class="row"><button data-a="r-">−</button><div class="big" style="text-align:center">${s.recog || 0}</div><button data-a="r+">+</button></div>` : ''}
    <div class="row"><button data-a="ok" class="ok">${s.estado === 'ok' ? 'Deshacer entrega' : s.tipo === 'punto' ? 'Hecho' : 'Entregado'}</button></div>
    ${s.tipo === 'punto' ? '' : `<label>Incidencia</label><div class="row seg">${Object.entries(INC).map(([k, t]) => `<button data-inc="${k}" class="${incOf(s) === k ? 'sel' : ''}">${t}</button>`).join('')}</div>
    <label>Tipo de parada</label><div class="row seg"><button data-cl="viv" class="${!isCom(s) ? 'sel' : ''}">Vivienda</button><button data-cl="com" class="${isCom(s) ? 'sel' : ''}">Comercio</button></div>`}
    ${s.estado?.startsWith('aus') ? `<label>Ausente: ¿qué ha decidido la empresa?</label>${AUSOPT().map(([v, t]) => `<button class="opt ${s.estado === v ? 'pri' : ''}" data-aus="${v}">${esc(t)}</button>`).join('')}` : ''}
    ${incOf(s) ? '<button class="opt" data-aus="pend">Quitar incidencia (vuelve a pendiente)</button>' : ''}
    <div class="row"><button data-a="nav" class="pri">Navegar aquí</button><button data-a="fix">Fijar en mapa</button></div>
    ${s.tipo !== 'punto' && (s.lat == null || s.pueblo) ? `<div class="alert">No he encontrado esta dirección en el mapa. Corrígela aquí abajo y pulsa <b>Guardar cambios</b>, o usa <b>Fijar en mapa</b>.</div>` : ''}
    ${s.tipo !== 'punto' ? `<label>Dirección (calle y número)</label><input id="eDir" value="${esc(s.dir)}" autocomplete="off">
    <div class="row" style="margin-top:0"><div><label>Pueblo</label><input id="ePob" value="${esc(s.pob)}" autocomplete="off"></div><div style="flex:0 0 34%"><label>C. postal</label><input id="eCp" inputmode="numeric" value="${esc(s.cp)}"></div></div>` : ''}
    <label>Paquetes</label><input id="ePk" inputmode="numeric" value="${esc(s.pk.join(' '))}">
    <label>Nombre</label><input id="eNom" value="${esc(s.nom)}"><label>Teléfono</label><input id="eTel" inputmode="tel" value="${esc(s.tel)}">
    <label>Nota</label><input id="eNota" value="${esc(s.nota)}">
    <div class="row"><button data-a="save" class="pri">Guardar cambios</button></div>
    <div class="row"><button data-a="up">↑ Subir en la ruta</button><button data-a="dn">↓ Bajar en la ruta</button></div>
    <div class="danger"><button data-a="del" class="del">Eliminar parada</button></div>`);
  $('#mbody').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    const a = b.dataset.a, au = b.dataset.aus, inc = b.dataset.inc, cl = b.dataset.cl;
    if (au) { s.estado = au; upsert(s); syncPuntos(); openStop(id); return; }
    if (inc) { s.estado = incOf(s) === inc ? 'pend' : inc === 'aus' ? 'aus-esp' : inc; upsert(s); syncPuntos(); openStop(id); return; }
    if (cl) { s.clase = cl; upsert(s); if (s.ck) { CONT[s.ck] = { ...(CONT[s.ck] || {}), clase: cl }; saveCont(); } openStop(id); return; }
    if (a === 'ok') { s.estado = s.estado === 'ok' ? 'pend' : 'ok'; upsert(s); closeModal(); if (NAV && s.estado === 'ok') nextNav(); }
    else if (a === 'aus') { s.estado = 'aus-esp'; upsert(s); openStop(id); }
    else if (a === 'r+' || a === 'r-') { s.recog = Math.max(0, (s.recog || 0) + (a === 'r+' ? 1 : -1)); upsert(s); openStop(id); }
    else if (a === 'nav') { closeModal(); startNav(s.id); }
    else if (a === 'fix') startFix(s.id);
    else if (a === 'save') {
      s.pk = ($('#ePk').value.match(/\d+/g) || []).map(Number); s.nom = $('#eNom').value.trim(); s.tel = $('#eTel').value.trim(); s.nota = $('#eNota').value.trim();
      let msg = 'Guardado.';
      if ($('#eDir')) {
        const dir = $('#eDir').value.trim(), pob = base.canonTown($('#ePob').value.trim()), cp = $('#eCp').value.trim();
        if (dir && (dir !== s.dir || pob !== s.pob || cp !== s.cp)) {
          // ¿la dirección corregida ya está en mi base?
          const r = base.search(dir + ' ' + pob, { cp, pob }), best = r.list[0];
          if (best && best.sc >= 90) {
            const c = best.c, ck = 'c' + c.id, k = COORDS[ck], old = CONT[ck] || {};
            Object.assign(s, { cid: c.id, ck, dir: c.d, pob: c.p, cp: c.cp || cp, neg: s.neg || c.n, nota: s.nota || c.no, nueva: false, clase: s.clase || old.clase });
            msg = 'Encontrada en tu base: ' + c.d + ', ' + c.p;
          } else {
            Object.assign(s, { cid: null, ck: 'n' + tnorm(dir + ' ' + pob).replace(/ /g, '-'), dir, pob, cp, nueva: true });
            msg = 'Dirección corregida. Ubicándola en el mapa…';
          }
          Object.assign(s, { lat: null, lon: null, approx: false, pueblo: false, noGeo: false });
          const k = COORDS[s.ck]; if (k) Object.assign(s, { lat: k.lat, lon: k.lon, approx: !k.fixed && k.approx });
        }
      }
      upsert(s); rememberContact(s); queueGeo(s); closeModal(); toast(msg, 4500);
    }
    else if (a === 'up' || a === 'dn') {
      const L = sorted(); L.forEach((x, k) => x.pos = k + 1);
      const k = L.indexOf(s), j = a === 'up' ? k - 1 : k + 1;
      if (j >= 0 && j < L.length) [L[k].pos, L[j].pos] = [L[j].pos, L[k].pos];
      saveStops(); render(); openStop(id);
    }
    else if (a === 'del') {
      if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = '¿Seguro? Pulsa otra vez para eliminar'; b.classList.add('warn'); return; }
      const copia = { ...s };
      removeStop(id); syncPuntos(); closeModal();
      toastAction(`Parada eliminada: ${s.dir}`, 'Deshacer', () => { upsert(copia); syncPuntos(); toast('Parada recuperada.'); });
    }
  };
}
function syncPuntos() {
  PUNTOS.forEach((P, i) => {
    const key = 'punto-' + i, pk = STOPS.filter(s => s.estado === 'aus-p' + i).flatMap(s => s.pk).sort((a, b) => a - b);
    let st = STOPS.find(s => s.id === key);
    if (!st && !pk.length) return;
    if (!st) { st = { id: key, tipo: 'punto', dir: P.dir, pob: P.pob, cp: P.cp, ck: 'p' + i, pk: [], estado: 'pend', recog: 0, t: Date.now() }; }
    st.pk = pk; upsert(st); queueGeo(st);
  });
}

// ---------- añadir paradas ----------
function addFromText(text, extra = {}) {
  if (RUTA.estado === 'cerrada') { toast('Esta ruta está finalizada. Crea una nueva ruta para añadir paradas.', 5000); nuevaRuta(); return; }
  text.split(/\n+/).map(l => l.trim()).filter(Boolean).forEach(line => {
    const { pk, addr } = parseLine(line);
    if (addr) confirmQueue.push({ pk: extra.pk?.length ? extra.pk : pk, addr, ...extra, r: base.search(addr, { cp: extra.cp, pob: extra.pob }) });
  });
  showNextConfirm();
}
let confirmQueue = [];
function showNextConfirm() {
  if (!$('#modal').classList.contains('hide') || !confirmQueue.length) return;
  const p = confirmQueue[0], town = p.r.town || base.canonTown(p.pob) || '';
  const contactOf = c => CONT['c' + c.id];
  openModal(`<h2>${p.pk.length ? 'Paquetes ' + esc(p.pk.join(', ')) : 'Nueva parada'}</h2>
    <div class="mut">“${esc(p.addr)}”${town ? ' · ' + esc(town) : ''}${confirmQueue.length > 1 ? ` · quedan ${confirmQueue.length - 1}` : ''}</div>
    ${p.r.list.map((x, i) => `<div class="cand"><div><b>${esc(x.c.d)}</b><span class="mut">${esc(x.c.p)}${x.c.n ? ' · ' + esc(x.c.n) : ''}${contactOf(x.c) ? ' · ' + esc(contactOf(x.c).nom) : ''} · ${x.c.dias} ${x.c.dias === 1 ? 'día' : 'días'}${COORDS['c' + x.c.id]?.fixed ? ' · ubicada' : ''}</span></div><button class="pri" data-use="${i}">Usar</button></div>`).join('') || '<p class="mut">No está en tu base. Revisa los datos y guárdala como nueva.</p>'}
    <label>Paquetes</label><input id="cPk" inputmode="numeric" value="${esc(p.pk.join(' '))}">
    <label>Nombre</label><input id="cNom" value="${esc(p.nom || '')}">
    <label>Teléfono</label><input id="cTel" inputmode="tel" value="${esc(p.tel || '')}">
    ${p.ref ? `<div class="mut" style="margin-top:8px">Envío: ${esc(p.ref)}</div>` : ''}${p.obs ? `<div class="note">${esc(p.obs)}</div>` : ''}
    <label>Dirección</label><input id="cDir" value="${esc(p.addr.replace(new RegExp(town ? town.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$' : '$^', 'i'), '').trim())}">
    <label>Pueblo</label><input id="cPob" value="${esc(town)}">
    <div class="row"><button data-new="1">${p.r.list.length ? 'Ninguna: guardar como nueva' : 'Guardar como nueva'}</button><button data-skip="1">Descartar</button></div>`);
  $('#mbody').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    const pk = ($('#cPk').value.match(/\d+/g) || []).map(Number), nom = $('#cNom').value.trim(), tel = $('#cTel').value.trim();
    let st = null;
    if (b.dataset.use != null) {
      const c = p.r.list[+b.dataset.use].c, ck = 'c' + c.id, old = CONT[ck] || {}, k = COORDS[ck];
      st = { id: uid(), pk, cid: c.id, ck, clase: old.clase, dir: c.d, pob: c.p, cp: c.cp, neg: c.n, nota: c.no, nom: nom || old.nom || '', tel: tel || old.tel || '', ref: p.ref || '', obs: p.obs || '', estado: 'pend', t: Date.now(), ord: base.townOrder(c.p) * 1000 + c.o };
      if (k) Object.assign(st, { lat: k.lat, lon: k.lon, approx: !k.fixed && k.approx });
    } else if (b.dataset.new) {
      const dir = $('#cDir').value.trim(), pob = base.canonTown($('#cPob').value.trim()), ck = 'n' + tnorm(dir + ' ' + pob).replace(/ /g, '-');
      st = { id: uid(), pk, cid: null, ck, dir, pob, cp: p.cp || '', neg: '', nota: '', nom, tel, ref: p.ref || '', obs: p.obs || '', nueva: true, estado: 'pend', t: Date.now(), ord: base.townOrder(pob) * 1000 + .5 };
      const k = COORDS[ck]; if (k) Object.assign(st, { lat: k.lat, lon: k.lon, approx: !k.fixed && k.approx });
    }
    if (st) { upsert(st); rememberContact(st); queueGeo(st); toast(`Añadida: ${st.dir}, ${st.pob}`); }
    confirmQueue.shift(); closeModal(); showNextConfirm();
  };
}
function submitQ() {
  const v = $('#q').value.trim(); if (!v) { $('#q').focus(); return; }
  if (!base.list.length) toast('Aún no has cargado tu base de direcciones (menú).');
  $('#q').value = ''; $('#q').blur(); addFromText(v);
}
$('#qForm').addEventListener('submit', e => { e.preventDefault(); submitQ(); });
$('#bAdd').onclick = submitQ;

// ---------- voz ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null;
$('#bMic').onclick = () => {
  if (!SR) { toast('Este navegador no reconoce la voz. Usa Chrome, o el micrófono del teclado.'); $('#q').focus(); return; }
  if (rec) { rec.stop(); return; }
  rec = new SR(); rec.lang = 'es-ES'; rec.interimResults = true; rec.maxAlternatives = 1;
  $('#bMic').classList.add('on'); toast('Escuchando… di paquetes y dirección', 0);
  let finalTxt = '';
  rec.onresult = ev => {
    let t = ''; for (const r of ev.results) { t += r[0].transcript; if (r.isFinal) finalTxt = t; }
    $('#q').value = t;
  };
  rec.onend = () => {
    $('#bMic').classList.remove('on'); $('#toast').classList.add('hide'); rec = null;
    const v = (finalTxt || $('#q').value).trim().replace(/\s+(y|e)\s+(?=\d)/gi, ' ');
    if (v) { $('#q').value = ''; addFromText(v); }
  };
  rec.onerror = ev => { if (ev.error === 'not-allowed') toast('Sin permiso de micrófono.'); };
  rec.start();
};

// ---------- cámara ----------
let camStream = null, barcode = null;
$('#bCam').onclick = async () => {
  try {
    camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
  } catch (e) { toast('No puedo abrir la cámara. Da permiso a la cámara para esta app.'); return; }
  const v = $('#video'); v.srcObject = camStream; await v.play().catch(() => {});
  $('#cam').classList.remove('hide'); $('#camInfo').textContent = 'Encuadra solo la zona del DESTINATARIO y pulsa Capturar';
  if ('BarcodeDetector' in window && !barcode) try { barcode = new BarcodeDetector(); } catch (e) { barcode = null; }
};
function closeCam() { camStream?.getTracks().forEach(t => t.stop()); camStream = null; $('#cam').classList.add('hide'); }
$('#camClose').onclick = closeCam;
$('#camShot').onclick = async () => {
  // recorta solo lo que hay dentro del recuadro (la zona del destinatario)
  const v = $('#video'), c = document.createElement('canvas');
  const vr = v.getBoundingClientRect(), fr = $('#camFrame').getBoundingClientRect();
  const sc = Math.max(vr.width / v.videoWidth, vr.height / v.videoHeight); // object-fit: cover
  const ox = (v.videoWidth * sc - vr.width) / 2, oy = (v.videoHeight * sc - vr.height) / 2;
  const sx = Math.max(0, (fr.left - vr.left + ox) / sc), sy = Math.max(0, (fr.top - vr.top + oy) / sc);
  const sw = Math.min(v.videoWidth - sx, fr.width / sc), sh = Math.min(v.videoHeight - sy, fr.height / sc);
  const k = Math.min(1, 1800 / Math.max(sw, sh));
  c.width = Math.round(sw * k); c.height = Math.round(sh * k);
  c.getContext('2d').drawImage(v, sx, sy, sw, sh, 0, 0, c.width, c.height);
  $('#camShot').disabled = true; $('#camInfo').textContent = 'Leyendo la etiqueta…';
  let ref = '';
  try { if (barcode) { const codes = await barcode.detect(c); ref = codes.map(x => x.rawValue).find(x => x.length >= 8) || ''; } } catch (e) {}
  try {
    const items = CFG.apiKey ? await readWithClaude(c) : await readWithOCR(c);
    closeCam();
    const ok = items.filter(x => x.direccion);
    if (!ok.length) { toast('No he encontrado la dirección. Prueba más cerca o escríbela.'); return; }
    ok.forEach(x => addFromText((x.direccion + ' ' + (x.poblacion || '')).trim(), {
      pk: (x.paquetes || []).map(Number).filter(n => n > 0), cp: x.cp || '', pob: x.poblacion || '',
      nom: x.nombre || '', tel: x.telefono || '', ref: x.referencia || ref, obs: x.observaciones || ''
    }));
  } catch (e) { $('#camInfo').textContent = 'No se pudo leer. Prueba otra vez.'; }
  finally { $('#camShot').disabled = false; }
};
async function readWithClaude(canvas) {
  const data = canvas.toDataURL('image/jpeg', .85).split(',')[1];
  const prompt = 'Etiqueta de paquetería en la Comunitat Valenciana. La etiqueta tiene un REMITENTE (quien envía, a menudo marcado como Remitente/Origen/From) y un DESTINATARIO (a quien se entrega, marcado como Destinatario/Destino/To/Entregar a). Ignora por completo los datos del remitente. Extrae SOLO los destinatarios. Para cada uno: "direccion" (calle, número, piso/puerta), "poblacion", "cp" (5 cifras o vacío), "nombre", "telefono", "referencia" (número de envío o seguimiento), "observaciones" (notas de entrega impresas, breves), "paquetes" (números escritos a mano en el paquete; si no hay, lista vacía). Cadena vacía si no aparece. No inventes. Responde SOLO JSON: {"paradas":[...]}';
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': CFG.apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
    body: JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: 1024, messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } }, { type: 'text', text: prompt }] }] })
  });
  if (!r.ok) throw new Error('api ' + r.status);
  const j = await r.json(), t = j.content.map(x => x.text || '').join('');
  const m = t.match(/\{[\s\S]*\}/); return (JSON.parse(m ? m[0] : t).paradas) || [];
}
let tess = null;
async function readWithOCR(canvas) {
  if (!window.Tesseract) {
    $('#camInfo').textContent = 'Preparando el lector (solo la primera vez)…';
    await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js'; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  }
  if (!tess) tess = await Tesseract.createWorker('spa');
  const { data } = await tess.recognize(canvas);
  return [parseLabelText(data.text)];
}

// ---------- optimizar ----------
$('#bOpt').onclick = async () => {
  // esperar a que terminen de ubicarse las paradas: si no, entran al final y desordenan la ruta
  if (geoRunning || geoQ.length) {
    const t0 = Date.now();
    while ((geoRunning || geoQ.length) && Date.now() - t0 < 180000) {
      toast(`Esperando a ubicar ${geoQ.length + (geoRunning ? 1 : 0)} paradas antes de optimizar…`, 0);
      await new Promise(r => setTimeout(r, 1000));
    }
  }
  const pend = sorted().filter(s => s.estado !== 'ok' && !incOf(s) && ll(s));
  if (pend.length < 2) { toast('Necesito al menos 2 paradas ubicadas.'); return; }
  const sal = salidaRuta(pend.map(ll)), start = sal.p;
  RUTA.salidaTipo = sal.tipo;
  toast('Planificando la ruta por pueblos…', 0);
  const { order } = await planRoute(pend, start, { salto: CFG.salto, saltoMax: CFG.saltoMax });
  const done = sorted().filter(s => s.estado === 'ok' || incOf(s)), sinUbicar = sorted().filter(s => s.estado !== 'ok' && !incOf(s) && !ll(s));
  let k = 1;
  done.forEach(s => s.pos = k++);
  order.forEach(s => s.pos = k++);
  sinUbicar.forEach(s => s.pos = k++);
  saveStops(); render(); fitAll(); await drawRouteLine();
  RUTA.salida = start; RUTA.optimizada = Date.now(); RUTA.desfase = 0; saveStops();
  await calcPlan(true);
  const solo = pend.filter(s => s.pueblo).length;
  if (sinUbicar.length || solo) toast(sinUbicar.length ? `${sinUbicar.length} paradas sin ubicar al final: tócalas y usa "Fijar en mapa".` : `${solo} paradas solo ubicadas por pueblo: conviene fijarlas.`, 6000);
};

// Salida: punto de inicio guardado; si no, tu GPS solo si estás en la zona (a menos de 25 km)
const XATIVA = [-0.5197, 38.9897];
function salidaRuta(pts) {
  if (CFG.iniLL) return { p: CFG.iniLL, tipo: 'punto de inicio guardado' };
  const c = [pts.reduce((s, x) => s + x[0], 0) / pts.length, pts.reduce((s, x) => s + x[1], 0) / pts.length];
  if (ME?.p && hav(ME.p, c) < 25000) return { p: ME.p, tipo: 'GPS del móvil' };
  return { p: XATIVA, tipo: 'Xàtiva (aprox.; guarda tu punto de inicio en ☰)' };
}
// Hora de empezar a repartir: ahora si ya estás en jornada; si no, la hora de inicio configurada
function horaSalida() {
  const d = new Date(), [h, m] = (CFG.horaIni || '11:00').split(':').map(Number);
  const ini = new Date(d); ini.setHours(h, m || 0, 0, 0);
  const tarde = new Date(d); tarde.setHours(20, 0, 0, 0);
  return d < ini || d > tarde ? +ini : Date.now();
}

// ---------- plan: km, tiempos, gasoil ----------
const hhmm = d => d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
const fmtMin = m => { m = Math.round(m); return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min` : `${m} min`; };
const num = (x, d = 1) => x.toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d });
async function calcPlan(show) {
  const L = sorted().filter(s => s.estado !== 'ok' && !incOf(s) && ll(s));
  if (!L.length) { toast('No hay paradas pendientes ubicadas.'); return; }
  toast('Calculando kilómetros y tiempos…', 0);
  const start = RUTA.salida || salidaRuta(L.map(ll)).p;
  const lg = await legs([start, ...L.map(ll)]);
  // tramos fijos: nave -> punto de inicio, y vuelta a la nave
  let ida = null, vuelta = null;
  if (CFG.naveLL) {
    ida = (await legs([CFG.naveLL, start]))[0];
    if (CFG.volverNave) vuelta = (await legs([ll(L[L.length - 1]), CFG.naveLL]))[0];
  }
  let t = horaSalida(), km = 0, drive = 0, serv = 0; const t0 = t;
  const towns = [];
  L.forEach((s, i) => {
    const l = lg[i] || { km: 0, min: 0 };
    km += l.km; drive += l.min; t += l.min * 60000; s.legKm = l.km; s.legMin = l.min; s.legAprox = !!l.aprox;
    s.eta = t; const sv = Math.max(1, s.pk.length) * CFG.minPaq; serv += sv; t += sv * 60000;
    const last = towns[towns.length - 1];
    if (!last || last.name !== s.pob) towns.push({ name: s.pob, hop: l.min, hopKm: l.km, n: 1, pk: Math.max(1, s.pk.length), llega: s.eta, sale: t });
    else { last.n++; last.pk += Math.max(1, s.pk.length); last.sale = t; }
  });
  const totalPk = L.reduce((a, s) => a + Math.max(1, s.pk.length), 0);
  const kmReparto = km, kmIda = ida?.km || 0, kmVuelta = vuelta?.km || 0;
  km += kmIda + kmVuelta; drive += (ida?.min || 0) + (vuelta?.min || 0); t += (vuelta?.min || 0) * 60000;
  const { litros, eur } = gasDia(km);
  const soloPueblo = L.filter(s => s.pueblo).length;
  RUTA.plan = { soloPueblo, inicio: t0, km, kmReparto, kmIda, kmVuelta, drive, serv, fin: t, litros, eur, pk: totalPk, paradas: L.length, towns, aprox: lg.some(x => x.aprox), hecho: Date.now() };
  saveStops(); render(); $('#toast').classList.add('hide');
  if (show) showPlan();
}
// Gasoil del día: por litros reales al día (de tus repostajes) o por km × consumo
const gasDia = kmTotal => CFG.modoGas === 'dia' ? { litros: CFG.litrosDia, eur: CFG.litrosDia * CFG.precio } : { litros: kmTotal * CFG.consumo / 100, eur: kmTotal * CFG.consumo / 100 * CFG.precio };
// Repostajes: con depósito lleno y km del cuentakilómetros calcula el consumo real
let REPO = [];
function statsRepo() {
  const r = [...REPO].sort((x, y) => x.f.localeCompare(y.f));
  const out = { n: r.length };
  const conKm = r.filter(x => x.km > 0);
  if (conKm.length >= 2) {
    const l = conKm.slice(1).reduce((s, x) => s + x.l, 0), km = conKm[conKm.length - 1].km - conKm[0].km;
    if (km > 0) out.l100 = l / km * 100;
  }
  if (r.length >= 2) {
    const dias = (new Date(r[r.length - 1].f) - new Date(r[0].f)) / 864e5;
    const diasTrab = r.slice(1).reduce((s, x) => s + (x.dias || 0), 0);
    const l = r.slice(1).reduce((s, x) => s + x.l, 0);
    if (diasTrab > 0) out.lDia = l / diasTrab; else if (dias > 0) out.lDia = l / dias;
  }
  const last = r[r.length - 1]; if (last?.eur && last?.l) out.precio = last.eur / last.l;
  return out;
}
function openRepo() {
  const st = statsRepo();
  openModal(`<h2>Repostajes</h2>
    <p class="mut">Apunta cada vez que llenas el depósito. Con 2 o más, la app calcula tu consumo real y lo usa en las cuentas.</p>
    <div class="row" style="margin-top:0"><div><label>Litros</label><input id="rL" inputmode="decimal"></div><div><label>Euros</label><input id="rE" inputmode="decimal"></div></div>
    <div class="row" style="margin-top:0"><div><label>Km cuentakilómetros (opcional)</label><input id="rK" inputmode="numeric"></div><div><label>Días de reparto desde el anterior</label><input id="rD" inputmode="numeric" value="2"></div></div>
    <div class="row"><button class="pri" id="rAdd">Guardar repostaje</button></div>
    ${st.n ? `<div class="kpis" style="margin-top:12px">
      <div><b>${st.lDia ? num(st.lDia) + ' L' : '—'}</b><span>litros por día de reparto</span></div>
      <div><b>${st.l100 ? num(st.l100) + ' L' : '—'}</b><span>cada 100 km</span></div>
      <div><b>${st.precio ? num(st.precio, 3) + ' €' : '—'}</b><span>último precio por litro</span></div>
      <div><b>${st.lDia && st.precio ? num(st.lDia * st.precio, 2) + ' €' : '—'}</b><span>gasoil por día</span></div></div>` : ''}
    ${[...REPO].reverse().map(x => `<div class="cand"><div><b>${fmtF(x.f)} · ${num(x.l)} L · ${num(x.eur, 2)} €</b><span class="mut">${x.eur && x.l ? num(x.eur / x.l, 3) + ' €/L' : ''}${x.km ? ' · ' + x.km + ' km' : ''}</span></div><button data-del="${x.id}">✕</button></div>`).join('')}
    <div class="row"><button id="rOk">Cerrar</button></div>`);
  const nn = id => parseFloat(($(id).value || '').replace(',', '.'));
  $('#rAdd').onclick = async () => {
    const l = nn('#rL'), eur = nn('#rE'), km = nn('#rK'), dias = nn('#rD');
    if (!(l > 0)) { toast('Pon los litros.'); return; }
    REPO.push({ id: uid(), f: S.hoy(), l, eur: eur > 0 ? eur : 0, km: km > 0 ? km : 0, dias: dias > 0 ? dias : 0 });
    await S.set('repostajes', REPO); aplicarRepo(); openRepo(); toast('Repostaje guardado.');
  };
  $('#mbody').querySelectorAll('[data-del]').forEach(b => b.onclick = async () => { REPO = REPO.filter(x => x.id !== b.dataset.del); await S.set('repostajes', REPO); aplicarRepo(); openRepo(); });
  $('#rOk').onclick = closeModal;
}
function aplicarRepo() {
  const st = statsRepo();
  if (st.precio) CFG.precio = +st.precio.toFixed(3);
  if (st.lDia) CFG.litrosDia = +st.lDia.toFixed(1);
  if (st.l100) CFG.consumo = +st.l100.toFixed(1);
  saveCfg();
}

// Cuentas del día: cobro por paquete (mínimo garantizado), alquiler prorrateado y gasoil
// Acuerdo con Paack: si sales con MENOS de 80 paquetes asignados, se paga como 80; si no, por entregado
function cuentas(pkPagables, pkAsignados, gasoil) {
  const base = pkAsignados < CFG.minPago ? CFG.minPago : pkPagables;
  const ingreso = base * CFG.tarifa, alq = CFG.alquiler / CFG.diasAlq, coste = gasoil + alq;
  // por paquete PAGADO: coste + ganancia = tarifa (1,50 €)
  return { base, ingreso, alq, coste, neto: ingreso - coste, costePk: coste / Math.max(1, base), netoPk: (ingreso - coste) / Math.max(1, base), minimo: base !== pkPagables };
}
// Exportar el plan (como el informe de Spoke) para revisarlo
const VERSION = 'v20';
async function exportPlan() {
  const p = RUTA.plan || {}, L = sorted();
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const ubic = s => s.lat == null ? 'sin ubicar' : s.pueblo ? 'solo pueblo' : s.approx ? 'aproximada' : COORDS[s.ck]?.fixed ? 'fijada a mano' : 'exacta';
  const head = [
    ['Mi Ruta', VERSION], ['Ruta del', RUTA.fecha], ['Exportado', new Date().toLocaleString('es-ES')],
    ['Dispositivo', navigator.userAgent], ['Salida usada', RUTA.salidaTipo || ''], ['Salida coord.', (RUTA.salida || []).map(x => x.toFixed(5)).join(' ')],
    ['Optimizada', RUTA.optimizada ? new Date(RUTA.optimizada).toLocaleString('es-ES') : 'no'], ['Ubicadas tras optimizar', RUTA.desfase || 0],
    ['Km totales', p.km ? p.km.toFixed(1) : ''], ['Km reparto', p.kmReparto ? p.kmReparto.toFixed(1) : ''], ['Km nave ida/vuelta', `${(p.kmIda || 0).toFixed(1)} / ${(p.kmVuelta || 0).toFixed(1)}`],
    ['Conducción min', p.drive ? Math.round(p.drive) : ''], ['Entregas min', p.serv ? Math.round(p.serv) : ''], ['Fin estimado', p.fin ? hhmm(new Date(p.fin)) : ''],
    ['Gasoil L / €', p.litros ? `${p.litros.toFixed(1)} / ${p.eur.toFixed(2)}` : ''], ['Orden de pueblos', (p.towns || []).map(t => t.name).join(' > ')]
  ].map(r => r.map(q).join(';'));
  const cols = ['Orden', 'Orden Spoke', 'Pueblo', 'Dirección', 'CP', 'Paquetes', 'Tipo', 'Estado', 'Llegada estimada', 'Km desde anterior', 'Min desde anterior', 'Ubicación', 'Lat', 'Lon'];
  const rows = L.map((s, i) => [i + 1, s.ordenSpoke ?? '', s.pob, s.dir, s.cp, s.pk.join(' '), s.tipo === 'punto' ? 'punto' : isCom(s) ? 'comercio' : 'vivienda',
    s.estado || 'pend', s.eta ? hhmm(new Date(s.eta)) : '', s.legKm != null ? s.legKm.toFixed(2) : '', s.legMin != null ? s.legMin.toFixed(1) : '',
    ubic(s), s.lat?.toFixed(6) ?? '', s.lon?.toFixed(6) ?? ''].map(q).join(';'));
  const csv = '\ufeff' + head.join('\n') + '\n\n' + cols.map(q).join(';') + '\n' + rows.join('\n');
  const isIOS = /iPhone|iPad/.test(navigator.userAgent);
  const name = `plan-${RUTA.fecha}-${isIOS ? 'iphone' : 'android'}-${Date.now().toString().slice(-5)}.csv`;
  const file = new File([csv], name, { type: 'text/csv' });
  try { if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: 'Plan de ruta' }); return; } } catch (e) { if (e.name === 'AbortError') return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  toast('Plan descargado: ' + name);
}
function showPlan() {
  const p = RUTA.plan; if (!p) { calcPlan(true); return; }
  const cls = m => m > CFG.saltoMax ? 'bad' : m > CFG.salto ? 'mid' : '';
  openModal(`<h2>Plan de la ruta</h2>
    <div class="kpis">
      <div><b>${num(p.km)} km</b><span>recorrido</span></div>
      <div><b>${fmtMin(p.drive + p.serv)}</b><span>jornada estimada</span></div>
      <div><b>${hhmm(new Date(p.fin))}</b><span>fin aprox.</span></div>
      <div><b>${num(p.litros)} L</b><span>gasoil · ${num(p.eur, 2)} €</span></div>
    </div>
    ${p.soloPueblo ? `<div class="alert">${p.soloPueblo} paradas están situadas solo en el centro del pueblo. El orden dentro de esos pueblos y los km no serán exactos: tócalas y usa "Fijar en mapa" cuando pases por ellas.</div>` : ''}
    <p class="mut">Empieza a repartir a las ${hhmm(new Date(p.inicio || Date.now()))} desde: ${esc(RUTA.salidaTipo || '')}.</p>
    <p class="mut">${p.paradas} paradas · ${p.pk} paquetes · conducción ${fmtMin(p.drive)} · entregas ${fmtMin(p.serv)} (${CFG.minPaq} min/paquete)${p.aprox ? ' · algunos tramos estimados sin conexión' : ''}</p>
    ${p.kmIda || p.kmVuelta ? `<p class="mut">Km: nave → inicio ${num(p.kmIda)} · reparto ${num(p.kmReparto)}${p.kmVuelta ? ' · vuelta a la nave ' + num(p.kmVuelta) : ''}</p>` : `<p class="mut">Sin nave configurada: solo cuenta los km del reparto. Configúrala en ☰ → Mi jornada.</p>`}
    ${(() => { const c = cuentas(p.pk, p.pk, p.eur); return `<h3>Cuentas estimadas del día</h3>
    <table class="plan"><tbody>
      <tr><td>Cobro (${c.base} paq. × ${num(CFG.tarifa, 2)} €)${c.minimo ? ' · mínimo garantizado' : ''}</td><td class="r"><b>${num(c.ingreso, 2)} €</b></td></tr>
      <tr><td>Gasoil (${num(p.litros)} L × ${num(CFG.precio, 3)} €${CFG.modoGas === 'dia' ? ', tu consumo real por día' : ''})</td><td class="r">− ${num(p.eur, 2)} €</td></tr>
      <tr><td>Alquiler furgoneta (${num(CFG.alquiler, 0)} € / ${CFG.diasAlq} días)</td><td class="r">− ${num(c.alq, 2)} €</td></tr>
      <tr><td><b>Te queda</b></td><td class="r"><b class="${c.neto < 0 ? 'bad' : 'good'}">${num(c.neto, 2)} €</b></td></tr>
      <tr><td>Por paquete pagado: coste · ganancia</td><td class="r">${num(c.costePk, 2)} € · ${num(c.netoPk, 2)} €</td></tr>
    </tbody></table>`; })()}
    <table class="plan"><thead><tr><th>Pueblo</th><th>Desde el anterior</th><th>Paq.</th><th>Llegada</th></tr></thead><tbody>
    ${p.towns.map(t => `<tr><td>${esc(t.name)}</td><td class="${cls(t.hop)}">${fmtMin(t.hop)} · ${num(t.hopKm)} km</td><td>${t.pk}</td><td>${hhmm(new Date(t.llega))}</td></tr>`).join('')}
    </tbody></table>
    <p class="mut">Saltos entre pueblos: <span class="mid">más de ${CFG.salto} min</span> · <span class="bad">más de ${CFG.saltoMax} min</span>. El primer tramo es desde donde estás.</p>
    <div class="row"><button id="plExp" class="pri">Descargar / compartir plan</button></div>
    <div class="row"><button id="plRe">Recalcular</button><button id="plOk">Cerrar</button></div>`);
  $('#plExp').onclick = exportPlan;
  $('#plOk').onclick = closeModal; $('#plRe').onclick = () => { closeModal(); calcPlan(true); };
}

// ---------- navegación ----------
let NAV = null, navStop = null, wake = null;
const ARROWS = {
  left: '<path d="M18 20v-7a4 4 0 0 0-4-4H6M10 5 6 9l4 4"/>', right: '<path d="M6 20v-7a4 4 0 0 1 4-4h8M14 5l4 4-4 4"/>',
  straight: '<path d="M12 21V4M6 10l6-6 6 6"/>', uturn: '<path d="M8 21V9a5 5 0 0 1 10 0v4M14 11l4 4 4-4"/>',
  roundabout: '<circle cx="12" cy="9" r="4"/><path d="M12 13v8M16 9h5"/>', arrive: '<circle cx="12" cy="10" r="4"/><path d="M12 14v7"/>'
};
function arrowFor(step) {
  const m = step.maneuver; if (m.type === 'arrive') return ARROWS.arrive;
  if (m.type === 'roundabout' || m.type === 'rotary') return ARROWS.roundabout;
  if (m.modifier?.includes('left')) return ARROWS.left; if (m.modifier?.includes('right')) return ARROWS.right;
  if (m.modifier === 'uturn') return ARROWS.uturn; return ARROWS.straight;
}
async function startNav(id) {
  startGPS();
  const s = id ? STOPS.find(x => x.id === id) : sorted().find(x => x.estado === 'pend' || x.estado == null);
  if (!s) { toast('No quedan paradas pendientes.'); showSummary(); return; }
  if (!ll(s)) { toast('Esa parada no está ubicada. Fíjala en el mapa.'); openStop(s.id); return; }
  navStop = s; NAV = { route: null, step: 0, off: 0, last: 0, said: {}, follow: true }; setNavMin(false); $('#nRecenter').classList.remove('pri');
  $('#nav').classList.remove('hide'); $('#sheet').classList.add('hide'); $('#top').classList.add('hide');
  try { wake = await navigator.wakeLock?.request('screen'); } catch (e) {}
  renderNavCard(); drawMarkers();
  if (!ME) { $('#navTxt').textContent = 'Buscando tu posición…'; $('#navDist').textContent = ''; }
  else await calcNav();
}
async function calcNav() {
  if (!ME || !navStop) return;
  NAV.last = Date.now();
  try {
    NAV.route = await route(ME.p, ll(navStop), CORR); NAV.step = 1; NAV.said = {}; NAV.off = 0;
    if (NAV.route.avisos === 2) toast('Ojo: no encuentro otro camino y la ruta pasa por una calle que marcaste.', 6000);
    map.getSource('nav')?.setData({ type: 'Feature', geometry: NAV.route.geometry });
    showStep();
  } catch (e) { $('#navTxt').textContent = 'Sin conexión para calcular la ruta. Reintentando…'; }
}
function steps() { return NAV.route.legs[0].steps; }
function showStep() {
  const st = steps()[Math.min(NAV.step, steps().length - 1)];
  $('#navArrow').innerHTML = `<svg viewBox="0 0 24 24">${arrowFor(st)}</svg>`;
  $('#navTxt').textContent = instr(st);
}
function onNavPos() {
  if (!navStop) return;
  if (!NAV.route) { if (Date.now() - NAV.last > 5000) calcNav(); return; }
  const p = ME.p, dest = ll(navStop), dDest = hav(p, dest);
  if (NAV.follow) map.easeTo({ center: p, zoom: 17, bearing: ME.head && ME.sp > 2 ? ME.head : map.getBearing(), pitch: 45, duration: 800 });
  if (dDest < 35) {
    if (!NAV.said.arrive) { NAV.said.arrive = 1; speak(`Has llegado. ${navStop.pk.length ? 'Paquetes ' + navStop.pk.join(', ') : ''}`); }
    $('#navDist').textContent = 'Has llegado'; $('#navTxt').textContent = navStop.dir; return;
  }
  // desvío de la ruta
  if (distToLine(p, NAV.route.geometry.coordinates) > 60) {
    if (++NAV.off >= 2 && Date.now() - NAV.last > 8000) { speak('Recalculando'); calcNav(); }
  } else NAV.off = 0;
  const S2 = steps();
  while (NAV.step < S2.length - 1 && hav(p, S2[NAV.step].maneuver.location) < 25) NAV.step++;
  const st = S2[NAV.step], d = hav(p, st.maneuver.location);
  $('#navDist').textContent = fmtDist(d); showStep();
  const key = NAV.step + ':' + (d < 60 ? 'now' : d < 250 ? 'soon' : '');
  if ((d < 60 || d < 250) && !NAV.said[key]) { NAV.said[key] = 1; speak((d >= 60 ? `En ${fmtDist(d)}, ` : '') + instr(st).toLowerCase()); }
}
function renderNavCard() {
  const s = navStop, i = sorted().indexOf(s);
  $('#navStop').innerHTML = `<div class="mut">Parada ${i + 1} de ${STOPS.length}</div>
    <div class="pk">${esc(s.tipo === 'punto' ? 'Punto: dejar ' + (s.pk.join(', ') || '—') : s.pk.join(' · ') || '—')}</div>
    <div class="d">${esc(s.dir)}</div><div class="mut">${esc(s.pob)}${s.neg ? ' · ' + esc(s.neg) : ''}</div>
    ${s.nom || s.tel ? `<div class="w">${esc(s.nom)}${s.tel ? ` · <a href="tel:${esc(s.tel.replace(/[^\d+]/g, ''))}">${esc(s.tel)}</a>` : ''}</div>` : ''}
    ${s.nota ? `<div class="note">${esc(s.nota)}</div>` : ''}`;
  $('#nAus').classList.toggle('hide', s.tipo === 'punto');
}
function nextNav() {
  const L = sorted(), i = L.indexOf(navStop);
  const nx = L.slice(i + 1).find(x => x.estado === 'pend' || x.estado == null) || L.find(x => (x.estado === 'pend' || x.estado == null) && x !== navStop);
  if (!nx) { exitNav(); showSummary(); speak('Ruta terminada'); return; }
  startNav(nx.id);
}
function exitNav() {
  NAV = null; navStop = null; wake?.release?.(); wake = null;
  map.getSource('nav')?.setData({ type: 'FeatureCollection', features: [] });
  $('#nav').classList.add('hide'); $('#sheet').classList.remove('hide'); $('#top').classList.remove('hide');
  map.easeTo({ pitch: 0, bearing: 0 }); drawMarkers();
}
$('#bGo').onclick = () => RUTA.estado === 'cerrada' ? nuevaRuta() : startNav();
$('#nOk').onclick = () => { navStop.estado = 'ok'; upsert(navStop); nextNav(); };
$('#nAus').onclick = () => {
  openModal(`<h2>Incidencia</h2><p class="mut">${esc(navStop.pk.join(' · '))} · ${esc(navStop.dir)}</p>
    ${Object.entries(INC).map(([k, t]) => `<button class="opt" data-inc="${k}">${t}</button>`).join('')}<button class="opt" data-inc="">Cancelar</button>`);
  $('#mbody').onclick = e => {
    const b = e.target.closest('button'); if (!b) return; const k = b.dataset.inc; closeModal(); if (!k) return;
    navStop.estado = k === 'aus' ? 'aus-esp' : k; upsert(navStop);
    toast(k === 'aus' ? 'Ausente. Cuando la empresa decida, indícalo en la parada.' : INC[k] + ' anotado.'); nextNav();
  };
};
$('#nSkip').onclick = () => nextNav();
$('#nExit').onclick = exitNav;
$('#nRecenter').onclick = () => { if (NAV) NAV.follow = true; $('#nRecenter').classList.remove('pri'); ME && map.easeTo({ center: ME.p, zoom: 17 }); };
$('#nCort').onclick = () => startMark('cortada');
$('#nContra').onclick = () => startMark('contraria');
$('#nList').onclick = () => { setNavMin(true); NAV.follow = false; fitAll(); toast('Toca una parada del mapa y pulsa "Navegar aquí" para cambiar.', 5000); };
// panel de navegación deslizable
function setNavMin(min) { $('#navCard').classList.toggle('min', min); }
{
  const card = $('#navCard'), h = $('#navGrab'); let y0 = null, dy = 0;
  h.addEventListener('click', () => setNavMin(!card.classList.contains('min')));
  h.addEventListener('touchstart', e => { y0 = e.touches[0].clientY; dy = 0; card.style.transition = 'none'; }, { passive: true });
  h.addEventListener('touchmove', e => { if (y0 == null) return; dy = e.touches[0].clientY - y0; card.style.transform = `translateY(${Math.max(-40, dy)}px)`; }, { passive: true });
  h.addEventListener('touchend', () => { card.style.transition = ''; card.style.transform = ''; if (dy > 40) setNavMin(true); else if (dy < -30) setNavMin(false); y0 = null; });
}

// ---------- nueva ruta / finalizar ----------
let PEND_N = 0, PEND_F = '';
async function loadPend() { const p = await S.get('pendientes'); PEND_N = p?.stops?.length || 0; PEND_F = p?.fecha || ''; }
const CARRY = [
  ['pend', 'Sin intentar (pendientes)', s => !s.estado || s.estado === 'pend', true],
  ['man', 'Ausentes: reparto mañana', s => s.estado === 'aus-man', true],
  ['esp', 'Ausentes sin respuesta de la empresa', s => s.estado === 'aus-esp', true],
  ['cerr', 'Cerrados', s => s.estado === 'cerr', true],
  ['rech', 'Rechazados', s => s.estado === 'rech', false]
];
function finalizarRuta() {
  const n = STOPS.filter(s => s.tipo !== 'punto');
  openModal(`<h2>Finalizar la ruta del ${fmtF(RUTA.fecha)}</h2>
    <p class="mut">Entregadas ${n.filter(s => s.estado === 'ok').length} de ${n.length}. Marca qué paradas no entregadas pasan al día siguiente:</p>
    ${CARRY.map(([k, t, f, def]) => { const c = n.filter(f).length; return `<label class="chk"><input type="checkbox" data-k="${k}" ${def && c ? 'checked' : ''} ${c ? '' : 'disabled'}> ${t} <b>(${c})</b></label>`; }).join('')}
    <p class="mut">Los asignados a punto de recogida no pasan: ya los dejaste en el punto.</p>
    <div class="row"><button class="warn" id="fin">Finalizar ruta</button><button id="finNo">Cancelar</button></div>`);
  $('#finNo').onclick = closeModal;
  $('#fin').onclick = async () => {
    const ks = [...document.querySelectorAll('#mbody [data-k]:checked')].map(x => x.dataset.k);
    const carry = n.filter(s => CARRY.some(([k, , f]) => ks.includes(k) && f(s)));
    const prev = await S.get('pendientes');
    const keep = prev?.stops ? prev.stops : [];
    await S.set('pendientes', { fecha: RUTA.fecha, stops: [...keep, ...carry.map(s => ({ ...s, motivo: s.estado }))] });
    await S.set('hist-' + RUTA.fecha + '-' + RUTA.id, { meta: { ...RUTA, estado: 'cerrada' }, stops: STOPS });
    RUTA = { ...RUTA, estado: 'cerrada', fin: Date.now() }; saveStops();
    await loadPend(); closeModal(); render(); showSummary();
    toast(carry.length ? `Ruta finalizada. ${carry.length} paradas pasan al día siguiente.` : 'Ruta finalizada.', 5000);
  };
}
async function nuevaRuta() {
  const abiertas = STOPS.filter(s => s.tipo !== 'punto' && s.estado !== 'ok');
  if (RUTA.estado !== 'cerrada' && abiertas.length) {
    openModal(`<h2>Nueva ruta</h2><p>La ruta actual tiene <b>${abiertas.length}</b> paradas sin entregar. Finalízala primero para decidir cuáles pasan a la nueva ruta.</p>
      <div class="row"><button class="pri" id="nrFin">Finalizar ruta actual</button><button id="nrNo">Cancelar</button></div>`);
    $('#nrFin').onclick = finalizarRuta; $('#nrNo').onclick = closeModal; return;
  }
  if (RUTA.estado !== 'cerrada' && STOPS.length) await S.set('hist-' + RUTA.fecha + '-' + RUTA.id, { meta: { ...RUTA, estado: 'cerrada' }, stops: STOPS });
  RUTA = { id: uid(), fecha: S.hoy(), estado: 'abierta' }; STOPS = [];
  Object.values(MK).forEach(m => m.remove()); MK = {};
  map?.getSource('ruta')?.setData({ type: 'FeatureCollection', features: [] });
  saveStops(); await loadPend(); closeModal(); render();
  if (PEND_N) {
    openModal(`<h2>Nueva ruta del ${fmtF(RUTA.fecha)}</h2><p>Tienes <b>${PEND_N}</b> paradas sin entregar del ${fmtF(PEND_F)}.</p>
      <div class="row"><button class="pri" id="nrLoad">Cargarlas en esta ruta</button><button id="nrLater">Ahora no</button></div>`);
    $('#nrLoad').onclick = () => { closeModal(); cargarPendientes(); }; $('#nrLater').onclick = closeModal;
  } else toast('Nueva ruta creada. Añade las paradas del día.');
}
async function cargarPendientes() {
  const p = await S.get('pendientes'); if (!p?.stops?.length) { toast('No hay paradas pendientes del día anterior.'); return; }
  p.stops.forEach(s => {
    const st = { ...s, id: uid(), estado: 'pend', arrastre: s.arrastre || p.fecha, t: Date.now() };
    delete st.pos; delete st.motivo; upsert(st); if (st.lat == null) queueGeo(st);
  });
  await S.del('pendientes'); await loadPend(); render(); fitAll();
  toast(`${p.stops.length} paradas del ${fmtF(p.fecha)} cargadas. Revisa los números de paquete si los has cambiado.`, 6000);
}

// ---------- tiempos entre mis pueblos ----------
const MIS_PUEBLOS = ['Barxeta', "Llocnou d'en Fenollet", 'El Genovés', 'Benigànim', 'Bellús', 'Guadasséquies', 'Benissuera', 'Alfarrasí', 'Montaverner',
  'La Pobla del Duc', 'Castelló de Rugat', 'Salem', 'El Ràfol de Salem', 'Rugat', 'Aielo de Rugat', 'Montitxelvo', 'Terrateig', 'Benicolet', 'Llutxent', 'Quatretonda', 'Pinet'];
async function tablaPueblos() {
  let T = await S.get('pueblos-centro') || {};
  const falta = MIS_PUEBLOS.filter(p => !T[p]);
  if (falta.length) {
    toast(`Situando ${falta.length} pueblos en el mapa (solo la primera vez)…`, 0);
    for (const p of falta) { const r = await geocode('', p, ''); if (r) T[p] = [r.lon, r.lat]; }
    await S.set('pueblos-centro', T);
  }
  const ok = MIS_PUEBLOS.filter(p => T[p]);
  toast('Calculando tiempos…', 0);
  const D = await matrix(ok.map(p => T[p])); $('#toast').classList.add('hide');
  const m = s => Math.round(s / 60), cls = s => s / 60 > CFG.saltoMax ? 'bad' : s / 60 > CFG.salto ? 'mid' : '';
  openModal(`<h2>Tiempos entre mis pueblos</h2><p class="mut">Minutos en coche de centro a centro. Toca un pueblo para ver sus vecinos más cercanos.</p>
    <div id="tpList">${ok.map((p, i) => {
      const near = ok.map((q, j) => [q, D[i][j]]).filter(([q]) => q !== p).sort((a, b) => a[1] - b[1]).slice(0, 4);
      return `<details class="tp"><summary>${esc(p)} <span class="mut">· más cerca: ${esc(near[0][0])} ${m(near[0][1])} min</span></summary>
        <div>${near.map(([q, s]) => `<span class="chip ${cls(s)}">${esc(q)} ${m(s)} min</span>`).join('')}</div></details>`;
    }).join('')}</div>
    ${MIS_PUEBLOS.length - ok.length ? `<p class="mut">No encontré: ${esc(MIS_PUEBLOS.filter(p => !T[p]).join(', '))}</p>` : ''}
    <div class="row"><button class="pri" id="tpOk">Cerrar</button></div>`);
  $('#tpOk').onclick = closeModal;
}

// ---------- resumen ----------
function showSummary() {
  const n = STOPS.filter(s => s.tipo !== 'punto'), list = f => n.filter(f).map(s => s.pk.join(',') || s.dir).join(' · ');
  const esp = list(s => s.estado === 'aus-esp'), man = list(s => s.estado === 'aus-man'), pto = list(s => s.estado?.startsWith('aus-p'));
  const rech = list(s => s.estado === 'rech'), cerr = list(s => s.estado === 'cerr');
  const rec = STOPS.filter(s => s.tipo === 'punto').reduce((a, s) => a + (s.recog || 0), 0);
  openModal(`<h2>Resumen · ruta del ${fmtF(RUTA.fecha)}${RUTA.estado === 'cerrada' ? ' (finalizada)' : ''}</h2>
    <p><b>${n.filter(s => s.estado === 'ok').length}</b> de ${n.length} paradas entregadas · ${n.reduce((a, s) => a + s.pk.length, 0)} paquetes</p>
    ${man ? `<p>Reparto mañana: ${esc(man)}</p>` : ''}${pto ? `<p>Asignados a punto: ${esc(pto)}</p>` : ''}
    ${rec ? `<p>Recogidos para la nave: <b>${rec}</b></p>` : ''}
    ${rech ? `<p>Rechazados: ${esc(rech)}</p>` : ''}${cerr ? `<p>Cerrados: ${esc(cerr)}</p>` : ''}
    ${(() => {
      const ent = n.filter(s => s.estado === 'ok').reduce((a, s) => a + Math.max(1, s.pk.length), 0);
      const inc = n.filter(s => incOf(s) && !s.estado?.startsWith('aus-p')).reduce((a, s) => a + Math.max(1, s.pk.length), 0);
      const asig = n.reduce((a, s) => a + Math.max(1, s.pk.length), 0);
      const gas = RUTA.plan?.eur || gasDia(0).eur, c = cuentas(ent, asig, gas);
      return `<h3>Cuentas del día</h3><table class="plan"><tbody>
        <tr><td>Paquetes entregados · con incidencia</td><td class="r">${ent} · ${inc}</td></tr>
        <tr><td>Cobro${c.minimo ? ` (mínimo ${CFG.minPago} paq.: saliste con ${asig} asignados)` : ''}</td><td class="r"><b>${num(c.ingreso, 2)} €</b></td></tr>
        <tr><td>Gasoil${CFG.modoGas === 'dia' ? ` (${num(CFG.litrosDia)} L/día real)` : RUTA.plan ? ' (según el plan)' : ''}</td><td class="r">− ${num(gas, 2)} €</td></tr>
        <tr><td>Alquiler furgoneta (día)</td><td class="r">− ${num(c.alq, 2)} €</td></tr>
        <tr><td><b>Te queda</b></td><td class="r"><b class="${c.neto < 0 ? 'bad' : 'good'}">${num(c.neto, 2)} €</b></td></tr>
      </tbody></table>`;
    })()}
    ${esp ? `<p style="color:var(--inc);font-weight:700">Ausentes sin resolver: ${esc(esp)}</p>` : ''}
    <div class="row">${RUTA.estado === 'cerrada' ? '<button class="pri" id="sumNew">Crear nueva ruta</button>' : '<button class="warn" id="sumFin">Finalizar ruta</button>'}<button id="sumClose">Cerrar</button></div>`);
  $('#sumClose').onclick = closeModal;
  $('#sumFin') && ($('#sumFin').onclick = finalizarRuta);
  $('#sumNew') && ($('#sumNew').onclick = nuevaRuta);
}

// ---------- menú ----------
$('#bMenu').onclick = () => {
  openModal(`<h2>Mi Ruta <span class="mut">${VERSION}</span></h2>
    <p class="mut">Base: ${base.list.length} direcciones · ${Object.keys(COORDS).length} ubicadas · ${Object.keys(CONT).length} contactos</p>
    <p class="mut">Ruta del ${fmtF(RUTA.fecha)} · ${RUTA.estado === 'cerrada' ? 'finalizada' : 'en curso'}</p>
    <div class="row"><button class="pri" data-m="nueva">Nueva ruta</button><button class="warn" data-m="fin" ${RUTA.estado === 'cerrada' ? 'disabled' : ''}>Finalizar ruta</button></div>
    ${PEND_N ? `<button class="opt" data-m="cargar">Cargar ${PEND_N} paradas sin entregar del ${fmtF(PEND_F)}</button>` : ''}
    <h3>Cargar archivo</h3>
    <div class="row" style="margin-top:0"><button data-m="ldBase">Base de clientes</button><button data-m="ldRuta" class="pri">Ruta del día</button></div>
    <p class="mut">Base de clientes: actualiza tus direcciones (base.txt) y no toca la ruta. Ruta del día: carga las paradas de un día (p. ej. prueba-14dic) y no toca tu base.</p>
    <input type="file" id="fBase" class="hide"><input type="file" id="fRuta" class="hide">
    <button class="opt" data-m="sum">Resumen del día</button>
    <button class="opt" data-m="plan">Plan de la ruta (km, tiempos, gasoil)</button>
    <button class="opt" data-m="exp2">Descargar / compartir el plan</button>
    <button class="opt" data-m="tabla">Tiempos entre mis pueblos</button>
    <button class="opt" data-m="repo">Repostajes y consumo real</button>
    <button class="opt" data-m="punto">Añadir punto de recogida a la ruta</button>
    <button class="opt" data-m="fit">Ver todas las paradas en el mapa</button>
    <button class="opt" data-m="geo">Revisar la ubicación de las paradas</button>
    <button class="opt" data-m="corrC">Marcar calle cortada en el mapa (${CORR.filter(c => c.tipo === 'cortada').length} guardadas)</button>
    <button class="opt" data-m="corrS">Marcar sentido contrario en el mapa (${CORR.filter(c => c.tipo === 'contraria').length} guardados)</button>
    <h3>Mi jornada</h3>
    <label>Nave donde cargas (punto de partida del día)</label>
    <div class="row" style="margin-top:0"><input id="kNave" value="${esc(CFG.naveTxt)}" placeholder="Dirección de la nave, pueblo"><button data-m="naveMe" style="flex:0 0 auto">Aquí</button></div>
    <div class="mut">${CFG.naveLL ? 'Guardada ✓' : 'Sin guardar'}</div>
    <label>Punto donde empiezas a repartir (ej.: Mercadona de Xàtiva)</label>
    <div class="row" style="margin-top:0"><input id="kIni" value="${esc(CFG.iniTxt)}" placeholder="Dirección o lugar, pueblo"><button data-m="iniMe" style="flex:0 0 auto">Aquí</button></div>
    <div class="mut">${CFG.iniLL ? 'Guardado ✓' : 'Sin guardar'}</div>
    <label>Hora a la que empiezas a repartir</label><input id="kHora" type="time" value="${esc(CFG.horaIni)}">
    <label><input type="checkbox" id="kVNave" ${CFG.volverNave ? 'checked' : ''} style="width:auto;min-height:0"> Contar la vuelta a la nave al terminar</label>
    <div class="row" style="margin-top:0"><div><label>Cobro €/paquete</label><input id="kTar" inputmode="decimal" value="${CFG.tarifa}"></div><div><label>Mínimo pagado si salgo con menos de</label><input id="kMinP" inputmode="numeric" value="${CFG.minPago}"></div></div>
    <div class="row" style="margin-top:0"><div><label>Alquiler furgoneta €</label><input id="kAlq" inputmode="decimal" value="${CFG.alquiler}"></div><div><label>por cada (días)</label><input id="kDias" inputmode="numeric" value="${CFG.diasAlq}"></div></div>
    <p class="mut">"Aquí" guarda tu posición GPS actual como ese punto. Pulsa Guardar ajustes al terminar.</p>
    <label>Clave de Claude para leer etiquetas mejor (opcional)</label><input id="kApi" type="password" value="${esc(CFG.apiKey)}" placeholder="sk-ant-…">
    <label><input type="checkbox" id="kVoz" ${CFG.voz ? 'checked' : ''} style="width:auto;min-height:0"> Indicaciones por voz</label>
    <label><input type="checkbox" id="kVolver" ${CFG.volver ? 'checked' : ''} style="width:auto;min-height:0"> Volver al punto de salida al terminar</label>
    <div class="row" style="margin-top:0"><div><label>Min. por paquete</label><input id="kMin" inputmode="decimal" value="${CFG.minPaq}"></div><div><label>Consumo L/100 km</label><input id="kCons" inputmode="decimal" value="${CFG.consumo}"></div><div><label>Gasoil €/L</label><input id="kPre" inputmode="decimal" value="${CFG.precio}"></div></div>
    <label>Cómo calcular el gasoil</label>
    <div class="row seg" style="margin-top:0"><button type="button" data-gm="dia" class="${CFG.modoGas === 'dia' ? 'sel' : ''}">Litros reales por día</button><button type="button" data-gm="km" class="${CFG.modoGas === 'km' ? 'sel' : ''}">Por km recorridos</button></div>
    <div class="row" style="margin-top:0"><div><label>Litros por día de reparto</label><input id="kLD" inputmode="decimal" value="${CFG.litrosDia}"></div></div>
    <div class="row" style="margin-top:0"><div><label>Salto ideal entre pueblos (min)</label><input id="kS1" inputmode="numeric" value="${CFG.salto}"></div><div><label>Salto máximo (min)</label><input id="kS2" inputmode="numeric" value="${CFG.saltoMax}"></div></div>
    <div class="row"><button data-m="saveCfg" class="pri">Guardar ajustes</button></div>
    <label>Copia de seguridad completa (todo lo guardado en el móvil: base, ruta, ubicaciones, contactos y ajustes)</label>
    <div class="row"><button data-m="exp">Descargar copia</button><button data-m="impBtn">Restaurar copia</button></div><input type="file" id="fBak" class="hide">`);
  $('#fBase').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    let j; try { j = JSON.parse(await f.text()); } catch (err) { toast('No puedo leer ese archivo.'); return; }
    if (j['ruta-actual']) { toast('Ese archivo es una RUTA, no una base. Usa el botón "Ruta del día".', 6000); return; }
    if (!j.c) { toast('Ese archivo no es una base de clientes.'); return; }
    const antes = base.list.length;
    await S.set('base', j); base.load(j); closeModal();
    toast(`Base de clientes actualizada: ${base.list.length} direcciones (antes ${antes}). Tu ruta no se ha tocado.`, 6000);
  };
  $('#fRuta').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    let j; try { j = JSON.parse(await f.text()); } catch (err) { toast('No puedo leer ese archivo.'); return; }
    if (j.c) { toast('Ese archivo es una BASE de clientes. Usa el botón "Base de clientes".', 6000); return; }
    const r = j['ruta-actual']; if (!r?.stops) { toast('Ese archivo no es una ruta.'); return; }
    const actuales = STOPS.filter(s => s.tipo !== 'punto').length;
    openModal(`<h2>Cargar ruta del ${fmtF(r.meta?.fecha || '')}</h2>
      <p><b>${r.stops.length}</b> paradas · ${r.stops.reduce((a, s) => a + (s.pk?.length || 0), 0)} paquetes.</p>
      ${actuales ? `<div class="alert">Sustituye la ruta que tienes ahora (${actuales} paradas). Si es una ruta real que no has terminado, finalízala antes.</div>` : ''}
      <p class="mut">Tu base de clientes, las ubicaciones fijadas y los contactos no se tocan.</p>
      <div class="row"><button class="pri" id="lrOk">Cargar ruta</button><button id="lrNo">Cancelar</button></div>`);
    $('#lrNo').onclick = closeModal;
    $('#lrOk').onclick = () => {
      RUTA = { ...(r.meta || {}), id: r.meta?.id || uid(), estado: 'abierta' }; delete RUTA.plan; delete RUTA.optimizada;
      STOPS = r.stops.map(s => {
        const st = { ...s }, k = COORDS[st.ck];
        if (k?.fixed) Object.assign(st, { lat: k.lat, lon: k.lon, approx: false });
        else { delete st.lat; delete st.lon; }
        const ct = CONT[st.ck]; if (ct) { st.nom = st.nom || ct.nom || ''; st.tel = st.tel || ct.tel || ''; if (ct.clase) st.clase = ct.clase; }
        return st;
      });
      Object.values(MK).forEach(m => m.remove()); MK = {};
      map?.getSource('ruta')?.setData({ type: 'FeatureCollection', features: [] });
      saveStops(); closeModal(); render(); fitAll();
      STOPS.filter(s => s.lat == null).forEach(queueGeo);
      const falta = STOPS.filter(s => s.lat == null).length;
      toast(falta ? `Ruta cargada. Ubicando ${falta} paradas en el mapa; espera a que terminen antes de optimizar.` : 'Ruta cargada.', 7000);
    };
  };
  $('#fBak').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try { await S.importAll(JSON.parse(await f.text())); location.reload(); } catch (err) { toast('No se pudo restaurar la copia.'); }
  };
  $('#mbody').onclick = async e => {
    const b = e.target.closest('button'); if (!b) return; const m = b.dataset.m;
    if (b.dataset.gm) { CFG.modoGas = b.dataset.gm; b.parentElement.querySelectorAll('button').forEach(x => x.classList.toggle('sel', x === b)); return; }
    if (m === 'sum') showSummary();
    else if (m === 'fit') { closeModal(); fitAll(); }
    else if (m === 'corrC' || m === 'corrS') { closeModal(); $('#sheet').classList.add('collapsed'); startMark(m === 'corrC' ? 'cortada' : 'contraria'); }
    else if (m === 'geo') {
      // revisa también las ya ubicadas automáticamente (no las fijadas a mano)
      STOPS.forEach(s => { if (!COORDS[s.ck]?.fixed && s.tipo !== 'punto') { s.lat = s.lon = null; s.noGeo = false; s.pueblo = false; queueGeo(s); } });
      saveStops(); render(); closeModal(); toast('Revisando la ubicación de las paradas…');
    }
    else if (m === 'punto') {
      const i = PUNTOS.findIndex((_, k) => !STOPS.find(s => s.id === 'punto-' + k));
      if (i < 0) { toast('Ya están todos los puntos en la ruta.'); return; }
      const P = PUNTOS[i], st = { id: 'punto-' + i, tipo: 'punto', ck: 'p' + i, dir: P.dir, pob: P.pob, cp: P.cp, pk: [], estado: 'pend', recog: 0, t: Date.now() };
      upsert(st); queueGeo(st); closeModal(); toast('Punto añadido: ' + P.dir);
    }
    else if (m === 'saveCfg') {
      const n = (id, d) => { const v = parseFloat($(id).value.replace(',', '.')); return isFinite(v) && v > 0 ? v : d; };
      CFG.apiKey = $('#kApi').value.trim(); CFG.voz = $('#kVoz').checked; CFG.volver = $('#kVolver').checked;
      CFG.minPaq = n('#kMin', 3); CFG.consumo = n('#kCons', 9); CFG.precio = n('#kPre', 1.639); CFG.salto = n('#kS1', 10); CFG.saltoMax = n('#kS2', 15);
      CFG.litrosDia = n('#kLD', 23); CFG.horaIni = $('#kHora').value || '11:00';
      CFG.tarifa = n('#kTar', 1.5); CFG.minPago = n('#kMinP', 80); CFG.alquiler = n('#kAlq', 550); CFG.diasAlq = n('#kDias', 30); CFG.volverNave = $('#kVNave').checked;
      const nv = $('#kNave').value.trim(), ini = $('#kIni').value.trim();
      closeModal();
      for (const [txt, key, llk, label] of [[nv, 'naveTxt', 'naveLL', 'la nave'], [ini, 'iniTxt', 'iniLL', 'el punto de inicio']]) {
        if (txt === CFG[key]) continue;
        CFG[key] = txt; CFG[llk] = null;
        if (!txt) continue;
        toast(`Buscando ${label}…`, 0);
        const parts = txt.split(','); const pob = parts.length > 1 ? parts.pop().trim() : '';
        const r = await geocode(parts.join(',').trim(), pob, '');
        if (r) { CFG[llk] = [r.lon, r.lat]; toast(`Ubicado ${label}${r.approx ? ' (aproximado)' : ''}.`); }
        else toast(`No encuentro ${label}. Ve allí y pulsa "Aquí" en ☰.`, 6000);
      }
      saveCfg(); if (!$('#toast').textContent.startsWith('No')) toast('Ajustes guardados.'); if (RUTA.plan) calcPlan(false);
    }
    else if (m === 'plan') { closeModal(); showPlan(); }
    else if (m === 'exp2') { closeModal(); exportPlan(); }
    else if (m === 'repo') { closeModal(); openRepo(); }
    else if (m === 'naveMe' || m === 'iniMe') {
      if (!ME) { toast('Todavía no tengo tu ubicación GPS.'); return; }
      if (m === 'naveMe') { CFG.naveLL = ME.p; CFG.naveTxt = CFG.naveTxt || 'Mi nave'; } else { CFG.iniLL = ME.p; CFG.iniTxt = CFG.iniTxt || 'Punto de inicio'; }
      saveCfg(); toast('Guardado con tu ubicación actual.'); closeModal(); $('#bMenu').click();
    }
    else if (m === 'tabla') { closeModal(); tablaPueblos(); }
    else if (m === 'exp') {
      const blob = new Blob([JSON.stringify(await S.exportAll())], { type: 'application/json' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `mi-ruta-copia-${FECHA}.json`; a.click();
    }
    else if (m === 'impBtn') $('#fBak').click();
    else if (m === 'ldBase') $('#fBase').click();
    else if (m === 'ldRuta') $('#fRuta').click();
    else if (m === 'nueva') nuevaRuta();
    else if (m === 'fin') finalizarRuta();
    else if (m === 'cargar') { closeModal(); if (RUTA.estado === 'cerrada') nuevaRuta(); else cargarPendientes(); }
  };
};

// ---------- arranque ----------
(async () => {
  CFG = { ...DEF_CFG, ...(await S.get('cfg') || {}) };
  if (CFG.precio === 1.45) { CFG.precio = 1.639; saveCfg(); } // precio de ejemplo anterior -> precio real
  const cur = await S.get('ruta-actual');
  if (cur) { RUTA = cur.meta; STOPS = cur.stops || []; }
  else { STOPS = await S.get('ruta-' + FECHA) || []; RUTA = { id: uid(), fecha: FECHA, estado: 'abierta' }; saveStops(); }
  COORDS = await S.get('coords') || {};
  CORR = await S.get('correcciones') || [];
  REPO = await S.get('repostajes') || [];
  CONT = await S.get('contactos') || {};
  let b = await S.get('base');
  if (!b) { try { const r = await fetch('base.json'); if (r.ok) { b = await r.json(); await S.set('base', b); } } catch (e) {} }
  if (b) base.load(b); else toast('Carga tu base de direcciones desde el menú (☰).', 8000);
  if (window.maplibregl) initMap(); else toast('No se pudo cargar el mapa. Revisa la conexión.');
  await loadPend(); render(); startGPS();
  STOPS.filter(s => s.lat == null && !s.noGeo).forEach(queueGeo);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();

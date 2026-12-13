// Normalización y búsqueda de direcciones (castellano / valenciano)
export const deacc = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '');

const WMAP = {
  mayor:'major',iglesia:'esglesia',san:'sant',virgen:'verge',cruz:'creu',rey:'rei',real:'reial',nuevo:'nou',nueva:'nova',
  pozo:'pou',molino:'moli',horno:'forn',huerto:'hort',castillo:'castell',fuente:'font',luna:'lluna',puerta:'porta',norte:'nord',
  sur:'sud',alto:'alt',ancho:'ample',largo:'llarg',rosario:'roser',cementerio:'cementeri',escuelas:'escoles',maestro:'mestre',
  dr:'doctor',jose:'josep',juan:'joan',vicente:'vicent',pedro:'pere',miguel:'miquel',francisco:'francesc',jaime:'jaume',
  jorge:'jordi',antonio:'antoni',luis:'lluis',pablo:'pau',andres:'andreu',roque:'roc',blas:'blai',constitucion:'constitucio',
  libertad:'llibertat',paz:'pau',estacion:'estacio',huertos:'horts',molinos:'molins',hornos:'forns',arrabal:'raval',
  calvario:'calvari',angeles:'angels',hermanos:'germans',reyes:'reis',catolicos:'catolics',llano:'pla',plano:'pla',
  carrrer:'c',carrer:'c',calle:'c',c:'c',cl:'c',cr:'c',avinguda:'av',avenida:'av',avda:'av',av:'av',placa:'pl',plaza:'pl',pl:'pl',
  pza:'pl',cami:'cami',camino:'cami',passeig:'pg',paseo:'pg',pg:'pg',pje:'ptge',pasaje:'ptge',passatge:'ptge',travesia:'trv',
  travessera:'trv',carretera:'ctra',ctra:'ctra',partida:'pda',poligono:'pol',poligon:'pol',pol:'pol',urbanizacion:'urb',
  urbanitzacio:'urb',urb:'urb'
};
export const TYPES = new Set(['c','av','pl','cami','pg','ptge','trv','ctra','pda','pol','urb']);
const STOP = new Set(['de','del','la','el','les','los','las','d','l','en','i','y','dels','al','a','n','num','numero','s','sn',
  'bajo','baix','pta','puerta','piso','esc']);

export function toks(s) {
  return deacc(String(s).toLowerCase()).replace(/[^a-z0-9ñç]+/g, ' ').split(' ').filter(Boolean)
    .map(w => (w in WMAP ? WMAP[w] : w)).filter(w => w && !STOP.has(w));
}

const TALIAS = {
  luchente:'Llutxent',cuatretonda:'Quatretonda','castellon de rugat':'Castelló de Rugat',jativa:'Xàtiva',xativa:'Xàtiva',
  'puebla del duc':'La Pobla del Duc',genoves:'El Genovés',montichelvo:'Montitxelvo',barcheta:'Barxeta',
  'lugar nuevo de fenollet':"Llocnou d'en Fenollet",onteniente:'Ontinyent',bocairente:'Bocairent',olleria:"L'Olleria",
  mogente:'Moixent','ayelo de malferit':'Aielo de Malferit','ayelo de rugat':'Aielo de Rugat',montaberner:'Montaverner',
  chella:'Xella',sagunto:'Sagunt',puzol:'Puçol','rafol de salem':'El Ràfol de Salem',adzaneta:"Atzeneta d'Albaida",
  'rotgla y corbera':'Rotglà i Corberà','alcudia de crespins':"L'Alcúdia de Crespins",'llosa de ranes':'La Llosa de Ranes',
  'granja de la costera':'La Granja de la Costera',guadasequies:'Guadasséquies',navarres:'Navarrès',palomar:'El Palomar',
  'el puig':'El Puig de Santa Maria',puig:'El Puig de Santa Maria',benisoda:'Benissoda',valencia:'València'
};
export const tnorm = s => deacc(String(s).toLowerCase()).replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const numOf = s => { const m = String(s).match(/(?:^|[ ,])(\d+)\s*[a-z]?\b/i); return m ? m[1] : ''; };
const lev = (a, b) => {
  if (Math.abs(a.length - b.length) > 1) return 2;
  let p = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) {
    const c = [i];
    for (let j = 1; j <= b.length; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    p = c;
  }
  return p[b.length];
};
const tokMatch = (q, c) => q === c || (q.length >= 4 && c.length >= 4 && (c.startsWith(q) || q.startsWith(c) || lev(q, c) <= 1));

export class Base {
  constructor() { this.list = []; this.tord = {}; this.towns = []; }
  load(json) {
    this.tord = json.t || {};
    this.list = (json.c || []).map(([id, p, cp, d, n, v, dias, no, o]) => {
      const t0 = toks(d);
      const tk = [...new Set(toks([d, v, n].join(' ')).filter(w => !/^\d+$/.test(w) && !TYPES.has(w)))];
      const ty = (TYPES.has(t0[1]) && t0[0] === 'c') ? t0[1] : TYPES.has(t0[0]) ? t0[0] : 'c';
      return { id, p, cp, d, n, v, dias, no, o, tk, ty, num: numOf(d) };
    });
    const m = {};
    for (const t of Object.keys(this.tord)) {
      m[tnorm(t)] = t;
      const s = tnorm(t).replace(/^(el|la|l|els|les) /, '');
      if (s.length > 3) m[s] = t;
    }
    for (const [k, v] of Object.entries(TALIAS)) m[k] = v;
    this.towns = Object.entries(m).sort((a, b) => b[0].length - a[0].length);
  }
  townOrder(t) { return this.tord[t] ?? 0.5; }
  canonTown(s) { if (!s) return ''; const f = this.findTown(s); return f.town || s; }
  findTown(q) {
    const n = ' ' + tnorm(q) + ' ';
    for (const [k, v] of this.towns) {
      const i = n.lastIndexOf(' ' + k + ' ');
      if (i >= 0) return { town: v, rest: (n.slice(0, i) + ' ' + n.slice(i + k.length + 1)).trim() };
    }
    return { town: null, rest: q };
  }
  search(addr, opt = {}) {
    let { town, rest } = this.findTown(addr);
    if (!town && opt.pob) { const f = this.findTown(opt.pob); if (f.town) town = f.town; }
    const qt0 = toks(rest), qType = TYPES.has(qt0[0]) ? qt0[0] : '';
    const qt = qt0.filter(w => !TYPES.has(w)), qWords = qt.filter(w => !/^\d+$/.test(w));
    const qNum = qt.find(w => /^\d+$/.test(w)) || '';
    const out = [];
    if (!qWords.length) return { town, list: out };
    for (const c of this.list) {
      if (town && c.p !== town) continue;
      if (!town && opt.cp && c.cp && c.cp !== opt.cp) continue;
      let hit = 0;
      for (const w of qWords) if (c.tk.some(t => tokMatch(w, t))) hit++;
      if (!hit) continue;
      let sc = hit / qWords.length * 60 + (town ? 10 : 0);
      if (qNum) sc += c.num === qNum ? 30 : (c.num ? -15 : 0);
      if (qType && c.ty && qType !== c.ty) sc -= 12;
      if (sc >= 40) out.push({ c, sc });
    }
    out.sort((a, b) => b.sc - a.sc || b.c.dias - a.c.dias);
    return { town, list: out.slice(0, 5) };
  }
}

// "34 35 y 36 Carrer Tossal 7 Llutxent" -> {pk:[34,35,36], addr:"Carrer Tossal 7 Llutxent"}
export function parseLine(line) {
  let s = String(line).trim().replace(/^paquetes?\s*/i, '');
  const pk = []; let m;
  while ((m = s.match(/^(\d{1,3})\s*(?:,|y|e|-)?\s*/i)) && /\D/.test(s.slice(m[0].length))) { pk.push(+m[1]); s = s.slice(m[0].length); }
  const m2 = s.match(/\bpaquetes?\s+([\d ,y]+)$/i);
  if (m2) { pk.push(...m2[1].match(/\d+/g).map(Number)); s = s.slice(0, m2.index); }
  return { pk, addr: s.trim() };
}

// Texto de OCR -> datos de etiqueta (sin IA). Solo usa el bloque del DESTINATARIO.
const DEST = /\b(destinatari[oa]?|destino|dest\.|entregar a|entrega a|enviar a|para:|consignee|ship to|deliver to|recipient|to:)/i;
const SEND = /\b(remitente|remitent|origen|expedidor|exp\.|sender|shipper|from:|de:|devolver a|return to|en caso de no entrega)/i;
export function destBlock(lines) {
  const di = lines.findIndex(l => DEST.test(l));
  if (di >= 0) {
    // desde "Destinatario" hasta el siguiente bloque de remitente (o 8 líneas)
    const out = [lines[di].replace(DEST, '').replace(/^[\s:.-]+/, '')].filter(l => l.length > 2);
    for (let i = di + 1; i < lines.length && out.length < 8; i++) { if (SEND.test(lines[i])) break; out.push(lines[i]); }
    return out;
  }
  // sin palabra "destinatario": quitamos el bloque del remitente (hasta su código postal y su teléfono)
  const si = lines.findIndex(l => SEND.test(l));
  if (si >= 0) {
    let end = si;
    for (let i = si; i < lines.length && i <= si + 6; i++) { end = i; if (/\b\d{5}\b/.test(lines[i]) && !/\d{9}/.test(lines[i].replace(/\D/g, ''))) break; }
    if (end + 1 < lines.length && /^(tel|tlf|telf|telefono|teléfono)?[\s.:]*(\+34)?[\s\d.-]{9,}$/i.test(lines[end + 1])) end++;
    return lines.filter((_, i) => i < si || i > end);
  }
  return lines;
}
export function parseLabelText(text) {
  const all = String(text).split(/\n+/).map(l => l.replace(/\s+/g, ' ').trim()).filter(l => l.length > 2);
  const lines = destBlock(all);
  const STREET = /\b(c\/|calle|carrer|cl\.?|av\.?|avda\.?|avenida|avinguda|pl\.?|pza\.?|plaza|pla[cç]a|cam[ií]|camino|partida|pda\.?|pol\.?|pol[ií]gono|urb\.?|passeig|paseo|ctra\.?|carretera|ronda|traves[ií]a)\b/i;
  const phoneRe = /(?:\+34[\s.-]?)?\b([6789]\d{2})[\s.-]?(\d{3})[\s.-]?(\d{3})\b/;
  let cp = '', pob = '', tel = '', dir = '', nom = '';
  let cpLineIdx = lines.findIndex(l => /\b46\d{3}\b/.test(l));
  if (cpLineIdx < 0) cpLineIdx = lines.findIndex(l => /\b\d{5}\b/.test(l) && !phoneRe.test(l));
  if (cpLineIdx >= 0) {
    cp = lines[cpLineIdx].match(/\b(\d{5})\b/)[1];
    pob = lines[cpLineIdx].replace(/.*\b\d{5}\b/, '').replace(/[(),-]/g, ' ').replace(/\bvalencia\s*$/i, '').trim();
  }
  const telM = lines.join(' ').match(phoneRe);
  if (telM) tel = telM[1] + telM[2] + telM[3];
  let di = lines.findIndex((l, i) => STREET.test(l) && i !== cpLineIdx);
  if (di < 0 && cpLineIdx > 0) di = cpLineIdx - 1;
  if (di >= 0) {
    dir = lines[di];
    if (di > 0 && !phoneRe.test(lines[di - 1]) && !/\d{5}/.test(lines[di - 1])) nom = lines[di - 1];
    else if (di === 0 && lines.length > 1 && lines.indexOf(dir) !== 0) nom = '';
  }
  return { direccion: dir, poblacion: pob, cp, telefono: tel, nombre: nom, referencia: '', observaciones: '', paquetes: [] };
}

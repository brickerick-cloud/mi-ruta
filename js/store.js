// Almacén clave-valor en IndexedDB (todo se queda en el móvil)
const DBN = 'mi-ruta', ST = 'kv';
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DBN, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(ST);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(ST, mode), s = t.objectStore(ST);
    const out = fn(s);
    t.oncomplete = () => res(out && 'result' in out ? out.result : undefined);
    t.onerror = () => rej(t.error);
  });
}
export const get = k => tx('readonly', s => s.get(k));
export const set = (k, v) => tx('readwrite', s => s.put(v, k));
export const del = k => tx('readwrite', s => s.delete(k));
export const keys = () => tx('readonly', s => s.getAllKeys());

export const hoy = () => {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
};

// Copia de seguridad completa (base, coordenadas, contactos, rutas)
export async function exportAll() {
  const out = {};
  for (const k of await keys()) out[k] = await get(k);
  return out;
}
export async function importAll(obj) {
  for (const [k, v] of Object.entries(obj)) await set(k, v);
}

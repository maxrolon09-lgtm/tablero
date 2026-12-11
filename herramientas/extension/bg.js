/* Ceta · Herramientas ARCA — coordinador de la extensión.
   El tablero pide "ejecutar" → se abre el login de ARCA → el operador pone su clave → la extensión entra sola a
   Libro de Sueldos y Declaración en línea, lee todo, sube cada empresa al tablero y avisa el avance. */
const VERSION = chrome.runtime.getManifest().version;
const PROD = {
  login: 'https://auth.afip.gob.ar/contribuyente_/login.xhtml',
  portal: /^https:\/\/portalcf\.cloud\.afip\.gob\.ar\/portal\/app\/?([?#].*)?$/i,
  lsd: /^https:\/\/serviciossegsoc\.afip\.gob\.ar\/librodesueldos\//i,
  dj: /^https:\/\/serviciossegsoc\.afip\.gob\.ar\/djproforma\//i
};
let URLS = PROD;
let JOB = null;
const PUERTOS = new Set();

function enviar(o) { for (const p of PUERTOS) { try { p.postMessage(o); } catch (e) { } } }
function hora() { return new Date().toLocaleTimeString('es-AR', { hour12: false }); }
function log(msg, n) {
  if (!JOB) return;
  const l = { ts: hora(), msg, n: n || 'in' };
  JOB.log.push(l); if (JOB.log.length > 800) JOB.log.shift();
  enviar({ t: 'log', l });
}
function estado(e, extra) { if (!JOB) return; JOB.estado = e; Object.assign(JOB, extra || {}); enviar({ t: 'estado', job: resumen() }); }
function resumen() { return JOB && { estado: JOB.estado, mensaje: JOB.mensaje || '', empresas: JOB.empresas, total: JOB.total, hechas: JOB.hechas, inicio: JOB.inicio, fin: JOB.fin || null }; }
const esperar = ms => new Promise(r => setTimeout(r, ms));

/* ── conexión con el tablero ── */
chrome.runtime.onConnectExternal.addListener(port => {
  PUERTOS.add(port);
  port.onDisconnect.addListener(() => PUERTOS.delete(port));
  port.onMessage.addListener(m => recibir(m, port));
  port.postMessage({ t: 'hola', version: VERSION, job: resumen(), log: JOB ? JOB.log.slice(-300) : [] });
});

async function recibir(m, port) {
  if (!m || !m.cmd) return;
  if (m.cmd === 'ping') return port.postMessage({ t: 'pong', version: VERSION });
  if (m.cmd === 'detener') {
    if (JOB && JOB.tabLsd) { try { await chrome.tabs.sendMessage(JOB.tabLsd, { cmd: 'detener' }); } catch (e) { } }
    if (JOB) { JOB.cancelar = true; log('Deteniendo al terminar el paso en curso…', 'wa'); }
    return;
  }
  if (m.cmd === 'ejecutar') {
    if (JOB && !['terminado', 'error', 'detenido'].includes(JOB.estado)) return port.postMessage({ t: 'rechazo', msg: 'Ya hay una corrida en curso.' });
    const origen = (port.sender && (port.sender.origin || port.sender.url)) || '';
    URLS = PROD;
    if (m.prueba && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?/.test(origen)) URLS = { login: m.prueba.login, portal: new RegExp(m.prueba.portal, 'i'), lsd: new RegExp(m.prueba.lsd, 'i'), dj: new RegExp(m.prueba.dj, 'i') };
    ejecutar(m.params).catch(e => { log('Error: ' + e.message, 'er'); estado('error', { mensaje: e.message, fin: Date.now() }); });
  }
}

/* ── pestañas de ARCA ── */
async function buscarTab(re) {
  const tabs = await chrome.tabs.query({});
  return tabs.find(t => re.test(t.url || t.pendingUrl || ''));
}
async function esperarTab(re, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (JOB.cancelar) throw new Error('Detenido');
    const t = await buscarTab(re);
    if (t && t.status === 'complete' && re.test(t.url || '')) return t;
    await esperar(800);
  }
  return null;
}
async function clicEnPortal(tabId, nombre) {
  const [r] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (nombre) => {
      const re = new RegExp(nombre, 'i');
      const cand = [...document.querySelectorAll('a,button,h1,h2,h3,h4,span,div,p')].filter(e => re.test((e.textContent || '').trim()) && (e.textContent || '').trim().length < 60);
      cand.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
      for (const e of cand) {
        const c = e.closest('a,button,[role=button],[onclick]') || e;
        if (c && c.offsetParent !== null) { c.click(); return true; }
      }
      return false;
    },
    args: [nombre]
  });
  return r && r.result;
}
/* El portal no tiene links comunes: al hacer clic pide un permiso (token/sign) y recién después abre la pestaña
   con un formulario target=_blank. Chrome bloquea esa ventana si el clic no lo hizo una persona. Por eso tomamos
   el permiso que arma el portal y abrimos nosotros la pestaña (página propia de la extensión que lo envía). */
const PAYLOADS = new Map();
async function capturarPermiso(portalId, nombre) {
  const [r] = await chrome.scripting.executeScript({
    target: { tabId: portalId }, world: 'MAIN',
    func: (nombre) => {
      window.__cetaCap = null;
      if (!window.__cetaHook) {
        window.__cetaHook = 1;
        const tomar = (f) => ({ action: f.action, method: (f.method || 'post').toLowerCase(), campos: [...f.elements].filter(e => e.name).map(e => [e.name, e.value]) });
        const sub = HTMLFormElement.prototype.submit, rsub = HTMLFormElement.prototype.requestSubmit, wo = window.open;
        HTMLFormElement.prototype.submit = function () { if (window.__cetaArmado) { window.__cetaArmado = false; window.__cetaCap = tomar(this); return; } return sub.call(this); };
        if (rsub) HTMLFormElement.prototype.requestSubmit = function (b) { if (window.__cetaArmado) { window.__cetaArmado = false; window.__cetaCap = tomar(this); return; } return rsub.call(this, b); };
        window.open = function (u, n, f) { if (window.__cetaArmado && u) { window.__cetaArmado = false; window.__cetaCap = { url: new URL(u, location.href).href }; return null; } return wo.call(window, u, n, f); };
        document.addEventListener('submit', e => { if (window.__cetaArmado) { e.preventDefault(); window.__cetaArmado = false; window.__cetaCap = tomar(e.target); } }, true);
      }
      window.__cetaArmado = true;
      const re = new RegExp(nombre, 'i');
      const cand = [...document.querySelectorAll('a,button,h1,h2,h3,h4,span,div,p')].filter(e => re.test((e.textContent || '').trim()) && (e.textContent || '').trim().length < 60);
      cand.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
      for (const e of cand) {
        const c = e.closest('a,button,[role=button],[onclick]') || e;
        if (c && c.offsetParent !== null) { c.click(); return true; }
      }
      window.__cetaArmado = false;
      return false;
    },
    args: [nombre]
  });
  if (!r || !r.result) return null;
  const t0 = Date.now();
  while (Date.now() - t0 < 25000) {
    await esperar(400);
    const [c] = await chrome.scripting.executeScript({ target: { tabId: portalId }, world: 'MAIN', func: () => window.__cetaCap });
    if (c && c.result) return c.result;
  }
  return null;
}
async function abrirServicio(nombre, etiqueta, re, portalId) {
  const ya = await buscarTab(re);
  if (ya) { try { await chrome.tabs.remove(ya.id); } catch (e) { } }
  log(`Entrando a ${etiqueta}…`);
  let cap = null;
  try { cap = await capturarPermiso(portalId, nombre); } catch (e) { cap = null; }
  if (cap && cap.url) await chrome.tabs.create({ url: cap.url, active: false });
  else if (cap && cap.action) {
    const id = Math.random().toString(36).slice(2);
    PAYLOADS.set(id, cap);
    await chrome.tabs.create({ url: chrome.runtime.getURL('abrir.html#' + id), active: false });
  }
  let t = await esperarTab(re, 45000);
  if (!t) {
    estado('necesito', { mensaje: `No pude abrir ${etiqueta} desde el portal. Abrilo vos desde el portal de ARCA: el bot sigue solo.` });
    log(`No pude abrir ${etiqueta}. Abrilo vos desde el portal de ARCA; el bot sigue apenas lo detecte.`, 'wa');
    await chrome.tabs.update(portalId, { active: true }).catch(() => { });
    t = await esperarTab(re, 10 * 60000);
    if (!t) throw new Error(`No se abrió ${etiqueta}.`);
    estado('preparando', { mensaje: 'Entrando a ARCA…' });
  }
  log(`${etiqueta}: listo.`, 'ok');
  return t;
}
/* La pestaña donde corre el lector se busca en el momento (no se guarda de antes): si ARCA la reemplazó o
   se cerró y reabrió, igual la encontramos. */
async function pestanaLectora(P) {
  for (let i = 0; i < 20; i++) {
    const t = (await buscarTab(URLS.lsd)) || (P.f931 ? await buscarTab(URLS.dj) : null);
    if (t && t.status === 'complete') return t;
    await esperar(500);
  }
  throw new Error('Se cerró la pestaña de ARCA (Libro de Sueldos). Volvé a apretar Ejecutar.');
}
chrome.tabs.onRemoved.addListener(id => {
  if (JOB && JOB.tabLsd === id && JOB.estado === 'leyendo' && !JOB.finLector) {
    log('Se cerró la pestaña de ARCA donde estaba leyendo. Volvé a apretar Ejecutar: lo ya subido queda guardado.', 'er');
    JOB.finLector = 'error'; JOB.mensaje = 'Se cerró la pestaña de ARCA.'; cerrarSiListo();
  }
});

/* ── corrida ── */
async function ejecutar(P) {
  JOB = { estado: 'login', log: [], empresas: [], total: 0, hechas: 0, inicio: Date.now(), params: P, cancelar: false, subidas: 0 };
  estado('login', { mensaje: 'Iniciá sesión en ARCA en la pestaña que se abrió.' });
  log(`Corrida pedida desde el tablero · ${P.periodosTxt} · ${P.cuits && P.cuits.length ? P.cuits.length + ' empresa(s)' : 'todas las empresas'}.`);
  let portal = await buscarTab(URLS.portal);
  if (portal) {                                   // confirmar que la sesión del portal sigue viva
    try { await chrome.tabs.reload(portal.id); } catch (e) { }
    await esperar(2500);
    portal = await esperarTab(URLS.portal, 6000);
  }
  if (!portal) {
    const tab = await chrome.tabs.create({ url: URLS.login, active: true });
    JOB.tabLogin = tab.id;
    log('Se abrió el login de ARCA. Esperando que inicies sesión…');
    portal = await esperarTab(URLS.portal, 15 * 60000);
    if (!portal) throw new Error('No se detectó el inicio de sesión en ARCA (15 minutos).');
  } else {
    log('Ya había una sesión de ARCA abierta: la uso.');
  }
  log('Sesión de ARCA detectada.', 'ok');
  estado('preparando', { mensaje: 'Entrando a Libro de Sueldos y Declaración en línea…' });
  await esperar(1200);
  await abrirServicio('^\\s*Libro de Sueldos Digital\\s*$', 'Libro de Sueldos', URLS.lsd, portal.id);
  if (P.f931) {
    await esperar(800);
    await abrirServicio('^\\s*Declaraci[oó]n en l[ií]nea\\s*$', 'Declaración en línea', URLS.dj, portal.id);
  }
  const lsd = await pestanaLectora(P);
  JOB.tabLsd = lsd.id;
  await chrome.tabs.update(lsd.id, { active: true }).catch(() => { });
  estado('leyendo', { mensaje: 'Leyendo ARCA… no cierres las pestañas de ARCA ni el tablero.' });
  await chrome.scripting.executeScript({ target: { tabId: lsd.id }, files: ['scraper.js'] });
  await chrome.tabs.sendMessage(lsd.id, { cmd: 'correr', params: { claves: P.claves, cuits: P.cuits || null, ret: P.ret, f931: P.f931 } });
}

/* ── mensajes del lector (dentro de ARCA) ── */
chrome.runtime.onMessage.addListener((m, sender, responder) => {
  if (m && m.t === 'permiso') { const x = PAYLOADS.get(m.id); PAYLOADS.delete(m.id); responder(x || null); return; }
  if (!JOB || !m || !sender.tab || sender.tab.id !== JOB.tabLsd) return;
  if (m.t === 'log') log(m.msg, m.n);
  if (m.t === 'empresas') { JOB.empresas = m.lista.map(e => ({ cuit: e.cuit, razon: e.razon, estado: 'pendiente' })); JOB.total = m.lista.length; enviar({ t: 'estado', job: resumen() }); }
  if (m.t === 'empresa_inicio') { const e = JOB.empresas.find(x => x.cuit === m.cuit); if (e) e.estado = 'leyendo'; estado('leyendo', { mensaje: `Empresa ${m.i + 1} de ${m.n}: ${m.razon}` }); }
  if (m.t === 'empresa') subir(m.datos, m.ultima);
  if (m.t === 'fin') JOB.finLector = m.cancelado ? 'detenido' : 'terminado', cerrarSiListo();
  if (m.t === 'error') {
    log(m.sesion ? 'ARCA cerró la sesión. Volvé a apretar Ejecutar en el tablero: las empresas ya subidas quedan guardadas.' : 'Error: ' + m.msg, 'er');
    JOB.finLector = 'error'; JOB.mensaje = m.sesion ? 'ARCA cerró la sesión.' : m.msg; cerrarSiListo();
  }
});
let SUBIENDO = 0;
function cerrarSiListo() {
  if (!JOB.finLector || SUBIENDO) return;
  const e = JOB.finLector;
  const min = Math.max(1, Math.round((Date.now() - JOB.inicio) / 60000));
  if (e === 'terminado') log(`Terminado en ${min} min. ${JOB.subidas} empresa(s) actualizadas en el tablero.`, 'ok');
  estado(e, { fin: Date.now(), mensaje: e === 'terminado' ? `Terminado en ${min} min.` : e === 'detenido' ? 'Detenido.' : JOB.mensaje });
}

const iso = k => `${Math.floor(k / 100)}-${String(k % 100).padStart(2, '0')}-01`;
const fc = c => `${c.slice(0, 2)}-${c.slice(2, 10)}-${c.slice(10)}`;
async function subir(R, ultima) {
  const emp = JOB.empresas.find(x => x.cuit === R.cuit);
  const P = JOB.params;
  const d = { periodos: [], retenciones: [], f931: [], presentaciones: [] };
  Object.entries(R.ret).forEach(([k, v]) => {
    d.periodos.push({ cuit: fc(R.cuit), empresa: R.razon, periodo: iso(+k), total_arca: v.total_arca, total_detalle: v.total_detalle, certificados: v.filas.length });
    v.filas.forEach(f => { const [dd, mm, yy] = f.fecha.split('/'); d.retenciones.push({ cuit: fc(R.cuit), empresa: R.razon, periodo: iso(+k), cuit_agente: f.cuit_agente, fecha: `${yy}-${mm}-${dd}`, certificado: f.certificado, importe: f.importe }); });
  });
  Object.entries(R.f931).forEach(([k, x]) => d.f931.push(Object.assign({ cuit: fc(R.cuit), empresa: R.razon, periodo: iso(+k) }, x)));
  Object.entries(R.pres).forEach(([k, L]) => L.forEach(x => d.presentaciones.push(Object.assign({ cuit: fc(R.cuit), periodo: iso(+k) }, x))));
  if (ultima) d.corrida = { origen: 'Extensión Chrome', periodos: P.periodosTxt, empresas: JOB.total, version: VERSION };
  if (!d.periodos.length && !d.f931.length) {
    if (emp) emp.estado = R.error ? 'error' : 'sin datos';
    JOB.hechas++; enviar({ t: 'estado', job: resumen() }); return;
  }
  SUBIENDO++;
  try {
    const r = await fetch(P.sb + '/rest/v1/rpc/ingest_retsuss', {
      method: 'POST',
      headers: { apikey: P.key, Authorization: 'Bearer ' + P.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_token: P.token, p_data: d })
    });
    if (!r.ok) throw new Error((await r.text()).slice(0, 180));
    const j = await r.json();
    JOB.subidas++;
    if (emp) emp.estado = R.error ? 'parcial' : 'ok';
    log(`${R.razon}: subido al tablero (${j.periodos} meses de retenciones, ${j.f931} F.931).`, 'ok');
    enviar({ t: 'subido', cuit: R.cuit });
  } catch (e) {
    if (emp) emp.estado = 'error';
    log(`${R.razon}: no pude subir al tablero (${e.message}).`, 'er');
  } finally {
    SUBIENDO--; JOB.hechas++; enviar({ t: 'estado', job: resumen() }); cerrarSiListo();
  }
}

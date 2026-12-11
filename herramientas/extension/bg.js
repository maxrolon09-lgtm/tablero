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
function estado(e, extra) {
  if (!JOB) return; JOB.estado = e; Object.assign(JOB, extra || {}); enviar({ t: 'estado', job: resumen() });
  if (['terminado', 'error', 'detenido'].includes(e) && JOB.tabTrabajo) { const id = JOB.tabTrabajo; JOB.tabTrabajo = null; setTimeout(() => chrome.tabs.remove(id).catch(() => { }), 1500); }
}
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
  if (m.cmd === 'recargar') {                     // toma los archivos nuevos de la carpeta sin entrar a chrome://extensions
    if (JOB && !['terminado', 'error', 'detenido'].includes(JOB.estado)) return port.postMessage({ t: 'rechazo', msg: 'Hay una corrida en curso.' });
    port.postMessage({ t: 'recargando' }); setTimeout(() => chrome.runtime.reload(), 300); return;
  }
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
/* El portal no tiene links comunes: al hacer clic pide un permiso y después abre el servicio en una ventana nueva,
   que Chrome bloquea si el clic no lo hizo una persona. Probado en ARCA real: si el mismo formulario se envía en la
   misma pestaña, entra sin problema. Entonces: abrimos una pestaña nueva del portal, hacemos clic ahí y el servicio
   se abre en esa misma pestaña. */
async function clicMismaPestana(tabId, nombre) {
  const [r] = await chrome.scripting.executeScript({
    target: { tabId }, world: 'MAIN',
    func: (nombre) => {
      if (!window.__cetaHook) {
        window.__cetaHook = 1;
        const sub = HTMLFormElement.prototype.submit, rsub = HTMLFormElement.prototype.requestSubmit, wo = window.open;
        HTMLFormElement.prototype.submit = function () { this.target = '_self'; return sub.call(this); };
        if (rsub) HTMLFormElement.prototype.requestSubmit = function (b) { this.target = '_self'; return rsub.call(this, b); };
        window.open = function (u, n, f) { if (u) { location.assign(u); return window; } return wo.call(window, u, n, f); };
        document.addEventListener('submit', e => { if (e.target) e.target.target = '_self'; }, true);
        document.addEventListener('click', e => { const a = e.target.closest && e.target.closest('a[target]'); if (a) a.target = '_self'; }, true);
      }
      /* el nombre aparece en varias capas (recuadro, link, título): siempre se hace clic en el link */
      const re = new RegExp(nombre, 'i');
      const txt = e => (e.textContent || '').trim();
      const visible = e => e && e.offsetParent !== null;
      const links = [...document.querySelectorAll('a,button,[role=button]')].filter(e => re.test(txt(e)) && visible(e));
      let destino = links[0];
      if (!destino) {
        const cand = [...document.querySelectorAll('h1,h2,h3,h4,h5,span,div,p')].filter(e => re.test(txt(e)) && txt(e).length < 60 && visible(e));
        for (const e of cand) { destino = e.closest('a,button,[role=button],[onclick]') || e.querySelector('a,button,[role=button]'); if (destino) break; }
      }
      if (!destino) return false;
      destino.click();
      return true;
    },
    args: [nombre]
  });
  return r && r.result;
}
async function abrirServicio(nombre, etiqueta, re, portalUrl, portalId) {
  /* Una sola pestaña de trabajo: se reutiliza para cada servicio y se cierra al terminar. */
  for (const t of await chrome.tabs.query({})) {           // pestañas viejas de servicios (de corridas anteriores) molestan a la sesión
    if (t.id !== JOB.tabTrabajo && (URLS.lsd.test(t.url || '') || URLS.dj.test(t.url || ''))) { try { await chrome.tabs.remove(t.id); } catch (e) { } }
  }
  log(`Entrando a ${etiqueta}…`);
  let tabId = JOB.tabTrabajo;
  const existe = tabId && await chrome.tabs.get(tabId).catch(() => null);
  if (existe) await chrome.tabs.update(tabId, { url: portalUrl, active: true });
  else { const t = await chrome.tabs.create({ url: portalUrl, active: true }); tabId = JOB.tabTrabajo = t.id; }
  let ok = false;
  for (let i = 0; i < 40 && !ok; i++) {                    // el portal tarda en mostrar los servicios
    await esperar(750);
    if (JOB.cancelar) throw new Error('Detenido');
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) break;
    if (t.status !== 'complete' || !URLS.portal.test(t.url || '')) continue;
    ok = await clicMismaPestana(tabId, nombre).catch(() => false);
  }
  let t = null;
  if (ok) {
    const t0 = Date.now();
    while (Date.now() - t0 < 45000 && !t) {
      await esperar(700);
      const x = await chrome.tabs.get(tabId).catch(() => null);
      if (x && x.status === 'complete' && re.test(x.url || '')) t = x;
    }
  }
  if (!t) {
    estado('necesito', { mensaje: `No pude abrir ${etiqueta} desde el portal. Abrilo vos desde el portal de ARCA: el bot sigue solo.` });
    log(`No pude abrir ${etiqueta}. Abrilo vos desde el portal de ARCA; el bot sigue apenas lo detecte.`, 'wa');
    t = await esperarTab(re, 10 * 60000);
    if (!t) throw new Error(`No se abrió ${etiqueta}.`);
    estado('preparando', { mensaje: 'Entrando a ARCA…' });
  }
  log(`${etiqueta}: listo.`, 'ok');
  return t;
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
  JOB.portal = { url: portal.url, id: portal.id };
  JOB.retTot = {};
  await corrida();
}

/* Reglas de ARCA que respeta la corrida (probadas en ARCA real):
   · Libro de Sueldos y Declaración en línea comparten servidor: entrar a una cierra la otra → primero todas las
     retenciones, después todos los F.931.
   · Dentro de cada servicio se elige empresa una sola vez por entrada → se vuelve a entrar desde el portal para cada
     empresa, siempre en la misma pestaña de trabajo. */
async function entrar(f) {
  const tab = f === 'lsd'
    ? await abrirServicio('^\\s*Libro de Sueldos Digital\\s*$', 'Libro de Sueldos', URLS.lsd, JOB.portal.url, JOB.portal.id)
    : await abrirServicio('^\\s*Declaraci[oó]n en l[ií]nea\\s*$', 'Declaración en línea', URLS.dj, JOB.portal.url, JOB.portal.id);
  JOB.tabLsd = tab.id;
  return tab;
}
async function pedir(tabId, p) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['scraper.js'] });
  return chrome.tabs.sendMessage(tabId, { cmd: 'una', p });
}
async function corrida() {
  const P = JOB.params;
  const fases = [...(P.ret ? ['lsd'] : []), ...(P.f931 ? ['dj'] : [])];
  let tab = await entrar(fases[0]);
  const L = await pedir(tab.id, { modo: 'lista', fase: fases[0] });
  if (!L || L.error) throw new Error(L && L.sesion ? 'ARCA cerró la sesión. Volvé a apretar Ejecutar.' : (L && L.error) || 'No pude leer la lista de empresas.');
  let lista = L.lista;
  if (P.cuits && P.cuits.length) {
    const faltan = P.cuits.filter(c => !lista.some(e => e.cuit === c));
    if (faltan.length) log(`Tu clave no tiene acceso a: ${faltan.map(fc).join(', ')}`, 'wa');
    lista = lista.filter(e => P.cuits.includes(e.cuit));
  }
  if (!lista.length) throw new Error('Ninguna de las empresas elegidas está disponible con esta clave.');
  JOB.empresas = lista.map(e => ({ cuit: e.cuit, razon: e.razon, estado: 'pendiente' }));
  JOB.total = lista.length * fases.length;
  enviar({ t: 'estado', job: resumen() });
  const pk = k => String(k % 100).padStart(2, '0') + '/' + Math.floor(k / 100);
  log(`Empresas a procesar: ${lista.length} · períodos ${pk(P.claves[0])} a ${pk(P.claves[P.claves.length - 1])}`);
  let reusar = true;                                   // la primera entrada sólo leyó la lista: sirve para la 1ª empresa
  for (const f of fases) {
    if (f === 'dj' && fases.length > 1) log('Retenciones listas. Ahora los F.931 en Declaración en línea…', 'ok');
    for (const [i, e] of lista.entries()) {
      if (JOB.cancelar) break;
      const emp = JOB.empresas.find(x => x.cuit === e.cuit); if (emp) emp.estado = 'leyendo';
      estado('leyendo', { mensaje: `${f === 'lsd' ? 'Retenciones' : 'F.931'} · empresa ${i + 1} de ${lista.length}: ${e.razon}` });
      let r = null;
      for (let intento = 0; intento < 2 && !r && !JOB.cancelar; intento++) {
        if (!reusar || intento > 0) tab = await entrar(f);
        reusar = false;
        const x = await pedir(tab.id, { modo: 'empresa', fase: f, cuit: e.cuit, razon: e.razon, claves: P.claves, retTot: JOB.retTot });
        if (x && x.sesion) {
          if (intento === 0) { log('ARCA cortó la sesión; vuelvo a entrar…', 'wa'); continue; }
          throw new Error('ARCA cerró la sesión dos veces seguidas. Volvé a apretar Ejecutar: lo ya subido queda guardado.');
        }
        if (!x || !x.R) throw new Error((x && x.error) || 'El lector no respondió.');
        r = x;
      }
      if (!r) continue;
      await subir(r.R, f === fases[fases.length - 1] && i === lista.length - 1);
    }
    reusar = false;
    if (JOB.cancelar) break;
  }
  JOB.finLector = JOB.cancelar ? 'detenido' : 'terminado';
  cerrarSiListo();
}

/* ── mensajes del lector (dentro de ARCA) ── */
chrome.runtime.onMessage.addListener((m, sender) => {
  if (!JOB || !m || !sender.tab || sender.tab.id !== JOB.tabLsd) return;
  if (m.t === 'log') log(m.msg, m.n);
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
  JOB.retTot[R.cuit] = Object.assign(JOB.retTot[R.cuit] || {}, Object.fromEntries(Object.entries(R.ret).map(([k, v]) => [k, v.total_arca])));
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
    (JOB.subidasSet = JOB.subidasSet || new Set()).add(R.cuit); JOB.subidas = JOB.subidasSet.size;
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

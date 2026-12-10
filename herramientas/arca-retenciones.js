/* Ceta · Retenciones SUSS + F.931 — corre dentro de la pestaña de ARCA, con la sesión que abriste vos.
   Lee Libro de Sueldos Digital (retenciones con detalle) y Declaración en línea (F.931 por concepto),
   controla cada mes y sube todo al tablero (Herramientas › Ceta). No guarda tu clave fiscal ni abre ventanas. */
(function () {
  'use strict';
  const CFG = window.__CETA_RET || {};
  if (window.__cetaRetAbierto) { const p = document.getElementById('ceta-ret'); if (p) p.style.display = 'flex'; return; }
  window.__cetaRetAbierto = true;

  const O = location.origin;
  const URL_LSD = O + '/librodesueldos/app/login/IndexContribuyente.aspx';
  const URL_DJ = O + '/djproforma/app/login/checkIngreso.aspx';
  const URL_GRILLA = O + '/djproforma/app/consultar/dj_generadas.aspx';
  const URL_F931 = O + '/djproforma/app/consultar/ver_formulario.aspx';
  const CONC = ['301', '302', '351', '352', '360', '312', '028', '270', '935'];
  const PARSER = new DOMParser();
  const LS = 'ceta_ret_cfg';
  const ST = { corriendo: false, cancelar: false, empresas: [], res: {}, pendientes: [], subidoOk: 0 };

  /* ───────── utilidades ───────── */
  const num = s => { s = String(s || '').trim().replace(/\./g, '').replace(',', '.'); const v = parseFloat(s); return isNaN(v) ? 0 : Math.round(v * 100) / 100; };
  const ar = v => '$ ' + (+v || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fcuit = c => { c = String(c || '').replace(/\D/g, ''); return c.length === 11 ? `${c.slice(0, 2)}-${c.slice(2, 10)}-${c.slice(10)}` : c; };
  const keyPer = p => +p.slice(3) * 100 + +p.slice(0, 2);
  const perKey = k => String(k % 100).padStart(2, '0') + '/' + Math.floor(k / 100);
  const perIso = k => `${Math.floor(k / 100)}-${String(k % 100).padStart(2, '0')}-01`;
  const esperar = ms => new Promise(r => setTimeout(r, ms));
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  class Sesion extends Error {}

  function parsearPeriodos(txt) {
    const out = new Set(), err = [];
    String(txt || '').split(',').map(x => x.trim()).filter(Boolean).forEach(p => {
      let m = p.match(/^(\d{1,2}\/\d{4}|\d{4})\s*(?:a|al|-|hasta)\s*(\d{1,2}\/\d{4}|\d{4})$/i);
      if (m) {
        let a = m[1].includes('/') ? keyPer(m[1].padStart(7, '0')) : +m[1] * 100 + 1;
        let b = m[2].includes('/') ? keyPer(m[2].padStart(7, '0')) : +m[2] * 100 + 12;
        if (a > b) [a, b] = [b, a];
        for (let k = a, n = 0; k <= b && n < 240; n++) { out.add(k); k = k % 100 < 12 ? k + 1 : (Math.floor(k / 100) + 1) * 100 + 1; }
        return;
      }
      if (/^\d{1,2}\/\d{4}$/.test(p) && +p.split('/')[0] >= 1 && +p.split('/')[0] <= 12) { out.add(keyPer(p.padStart(7, '0'))); return; }
      if (/^\d{4}$/.test(p)) { for (let i = 1; i <= 12; i++) out.add(+p * 100 + i); return; }
      err.push(p);
    });
    return { claves: [...out].sort((a, b) => a - b), err };
  }

  function finSesion(r) {
    return /auth\.afip|expiredsession|finsession/i.test(r.url) ||
      /tiempo de sesi[oó]n ha finalizado|no ha iniciado su sesi[oó]n|Ingresar con Clave Fiscal/i.test(r.html.slice(0, 20000));
  }
  async function get(u) {
    const r = await fetch(u, { credentials: 'include' });
    const html = await r.text();
    const res = { url: r.url, html, doc: PARSER.parseFromString(html, 'text/html') };
    if (finSesion(res)) throw new Sesion();
    return res;
  }
  function campos(doc) {
    const f = doc.forms[0], fd = new URLSearchParams();
    if (!f) return fd;
    f.querySelectorAll('input,select,textarea').forEach(e => {
      if (!e.name || e.disabled) return;
      const t = (e.type || '').toLowerCase();
      if (['submit', 'image', 'button', 'file', 'reset'].includes(t)) return;
      if ((t === 'checkbox' || t === 'radio') && !e.checked) return;
      fd.set(e.name, e.tagName === 'SELECT' ? (e.value || (e.options[0] && e.options[0].value) || '') : e.value);
    });
    return fd;
  }
  async function post(base, fd) {
    const f = base.doc.forms[0];
    const accion = new URL((f && f.getAttribute('action')) || '', base.url).href;
    const r = await fetch(accion, { method: 'POST', body: fd, credentials: 'include', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    const html = await r.text();
    const res = { url: r.url, html, doc: PARSER.parseFromString(html, 'text/html') };
    if (finSesion(res)) throw new Sesion();
    return res;
  }
  const destino = a => { const h = a.getAttribute('href') || ''; const m = h.match(/__doPostBack\('([^']+)'/) || h.match(/WebForm_PostBackOptions\("([^"]+)"/); return m ? m[1] : a.id.replace(/_/g, '$'); };
  function textoVisible(doc) {           // texto como se ve en pantalla (respeta renglones de tablas)
    const d = document.createElement('div');
    d.style.cssText = 'position:absolute;left:-100000px;top:0;width:1100px;white-space:normal';
    d.innerHTML = doc.body ? doc.body.innerHTML : '';
    d.querySelectorAll('script,style,link').forEach(x => x.remove());
    document.body.appendChild(d);
    const t = d.innerText;
    d.remove();
    return t;
  }

  /* ───────── Libro de Sueldos ───────── */
  async function lsdEmpresas() {
    const r = await get(URL_LSD);
    const s = r.doc.getElementById('ddlCUIT');
    if (!s) return null;
    return [...s.options].map(o => ({ cuit: o.value, razon: o.text.split(' - ').slice(1).join(' - ').trim() || o.text }));
  }
  async function lsdRetenciones(cuit, razon, claves) {
    const ini = await get(URL_LSD);
    if (!ini.doc.getElementById('ddlCUIT')) throw new Error('No hay sesión de Libro de Sueldos. Entrá a Libro de Sueldos desde el portal de ARCA.');
    const fd = campos(ini.doc);
    fd.set('ddlCUIT', cuit);
    const b = ini.doc.getElementById('btnAceptar'); fd.set(b ? b.name || 'btnAceptar' : 'btnAceptar', b ? b.value || 'Aceptar' : 'Aceptar');
    let pg = await post(ini, fd);
    const desde = claves[0], set = new Set(claves), res = {}, vistas = new Set();
    for (let vuelta = 0; vuelta < 80 && !ST.cancelar; vuelta++) {
      const txt = pg.doc.body ? pg.doc.body.textContent : '';
      const cu = (txt.match(/CUIT:\s*(\d{11})/) || [])[1];
      if (cu && cu !== cuit) throw new Error(`Libro de Sueldos quedó en el CUIT ${fcuit(cu)}`);
      const pag = txt.match(/Mostrando p[aá]gina\s*(\d+)\s*de\s*(\d+)/) || [];
      if (pag[1] && vistas.has(pag[1])) break;
      vistas.add(pag[1]);
      let minimo = null;
      for (const a of pg.doc.querySelectorAll('a[id$="_LinkButton1"]')) {
        let el = a, per = '';
        for (let i = 0; i < 14 && el; i++) { el = el.parentElement; const m = el && (el.textContent || '').match(/(?<![\d\/])(\d{2})\/(\d{4})(?!\/)/); if (m) { per = m[1] + '/' + m[2]; break; } }
        if (!per) continue;
        const k = keyPer(per);
        minimo = minimo === null ? k : Math.min(minimo, k);
        if (!set.has(k) || ST.cancelar) continue;
        const f2 = campos(pg.doc); f2.set('__EVENTTARGET', destino(a)); f2.set('__EVENTARGUMENT', '');
        const r = await post(pg, f2);
        const t = r.doc.body ? r.doc.body.textContent : '';
        const perR = (t.match(/Per[ií]odo\s*(\d{2}\/\d{4})/) || [])[1];
        if (perR !== per) throw new Error(`Retenciones ${per}: ARCA devolvió otra pantalla`);
        const filas = [];
        r.doc.querySelectorAll('tr').forEach(tr => {
          const c = [...tr.querySelectorAll('td')].map(td => td.textContent.trim());
          if (c.length >= 4 && /^\d{2}-\d{8}-\d$/.test(c[0])) filas.push({ cuit_agente: c[0], fecha: c[1], certificado: c[2], importe: num(c[3]) });
        });
        const tot = num((t.match(/Total Retenciones del Per[ií]odo:\s*([\d\.,]+)/) || [])[1]);
        const det = Math.round(filas.reduce((s, x) => s + x.importe, 0) * 100) / 100;
        res[k] = { total_arca: tot, total_detalle: det, filas };
        log(`${razon} · ${per}: ${filas.length} certificados, ${ar(tot)}` + (Math.abs(tot - det) > 0.005 ? ` · ¡el detalle suma ${ar(det)}!` : ''), Math.abs(tot - det) > 0.005 ? 'wa' : 'ok');
        await esperar(150);
      }
      if (minimo === null || minimo <= desde || (pag[2] && +pag[1] >= +pag[2])) break;
      const nx = pg.doc.getElementById('ctl00_ContentPlaceHolder1_next_page');
      if (!nx) break;
      const f3 = campos(pg.doc); f3.set('__EVENTTARGET', destino(nx)); f3.set('__EVENTARGUMENT', '');
      pg = await post(pg, f3);
      await esperar(150);
    }
    return res;
  }

  /* ───────── Declaración en línea ───────── */
  async function djEntrar(cuit) {
    const r = await get(URL_DJ);
    const s = r.doc.getElementById('ctl00_ContentPlaceHolder1_ddlCUIT');
    if (!s) throw new Error('No hay sesión de Declaración en línea. Entrá a Declaración en línea desde el portal de ARCA.');
    const fd = campos(r.doc);
    fd.set(s.name, cuit);
    const b = r.doc.getElementById('ctl00_ContentPlaceHolder1_btnAceptar'); if (b && b.name) fd.set(b.name, b.value || 'Aceptar');
    let x = await post(r, fd);
    for (let i = 0; i < 2 && /avisoinicial/i.test(x.url); i++) {          // aviso de ARCA: Aceptar
      const a = [...x.doc.querySelectorAll('input')].find(e => /ceptar/i.test((e.id || '') + (e.value || '') + (e.getAttribute('src') || '')));
      const f2 = campos(x.doc);
      if (a && a.name) { if (a.type === 'image') { f2.set(a.name + '.x', '10'); f2.set(a.name + '.y', '8'); } else f2.set(a.name, a.value || 'Aceptar'); }
      x = await post(x, f2);
    }
    const g = await get(URL_GRILLA);
    const cu = (g.doc.getElementById('ctl00_lblCUIT') || {}).textContent || '';
    if (cu.replace(/\D/g, '') !== cuit) throw new Error(`Declaración en línea quedó en el CUIT ${cu || '?'}`);
    return [...g.doc.querySelectorAll('div[onclick*="AbrirPopupF931"]')].map(d => {
      const m = (d.getAttribute('onclick') || '').match(/AbrirPopupF931\('(\d{6})'\s*,\s*'(\d+)'\)/);
      if (!m) return null;
      const tds = d.closest('tr') ? [...d.closest('tr').children].map(td => td.textContent.replace(/\s+/g, ' ').trim()) : [];
      return { periodo: m[1], sec: m[2], secTxt: tds[0] || '', cant: tds[2] || '', fecha: tds[3] || '' };
    }).filter(Boolean);
  }
  function leerF931(t) {
    t = t.replace(/[ \t\r]+/g, ' ');
    const IMP = '(-?[\\d\\.]+,\\d{2})', d = {};
    CONC.forEach(c => { const m = t.match(new RegExp('(?<!\\d)' + c + ' - [^\\n\\d]*?' + IMP)); d['c' + c] = m ? num(m[1]) : 0; });
    const K = { saldo_ret_anterior: 'Saldo retenciones per[ií]odo anterior', ret_periodo: 'Retenciones del per[ií]odo', ret_total: 'Total retenciones',
      ret_aplicadas_ss: 'Retenciones aplicadas a Seguridad Social', ret_aplicadas_os: 'Retenciones aplicadas a Obra Social',
      saldo_ret_futuro: 'Saldo de retenciones a per[ií]odo futuro', ley27430_detraido: 'Monto Total Detraido:?' };
    Object.entries(K).forEach(([k, p]) => { const m = t.match(new RegExp(p + '\\s*' + IMP, 'i')); d[k] = m ? num(m[1]) : 0; });
    const n = t.match(/Empleados en n[oó]mina:\s*(\d+)/); d.nomina = n ? +n[1] : null;
    const extra = {};
    for (let i = 1; i <= 10; i++) { const m = t.match(new RegExp('Suma de Rem\\. ' + i + ':\\s*' + IMP)); if (m) extra['rem' + i] = num(m[1]); }
    d.extra = extra;
    d.total_ingresar = Math.round(CONC.reduce((s, c) => s + d['c' + c], 0) * 100) / 100;
    return d;
  }
  async function djF931(cuit, periodo, sec) {
    const r = await get(`${URL_F931}?Periodo=${periodo}&SecDJVig=${sec}`);
    const per = ((r.doc.getElementById('ucF931_lblPeriodo') || {}).textContent || '').trim();
    const cu = ((r.doc.getElementById('ucF931_lblCUIT') || {}).textContent || '').replace(/\D/g, '');
    const esperado = periodo.slice(4) + '/' + periodo.slice(0, 4);
    if (per && per !== esperado) throw new Error(`ARCA abrió el F.931 de ${per} en lugar de ${esperado}`);
    if (cu && cu !== cuit) throw new Error(`ARCA abrió el F.931 del CUIT ${fcuit(cu)}`);
    if (!per && !/MONTOS QUE SE INGRESAN/i.test(r.html)) throw new Error(`No se pudo leer el F.931 de ${esperado}`);
    return leerF931(textoVisible(r.doc));
  }

  /* ───────── tablero ───────── */
  function paquete(cuit) {
    const e = ST.res[cuit], out = { periodos: [], retenciones: [], f931: [], presentaciones: [] };
    Object.entries(e.ret).forEach(([k, v]) => {
      out.periodos.push({ cuit: fcuit(cuit), empresa: e.razon, periodo: perIso(+k), total_arca: v.total_arca, total_detalle: v.total_detalle, certificados: v.filas.length });
      v.filas.forEach(f => { const [dd, mm, yy] = f.fecha.split('/'); out.retenciones.push({ cuit: fcuit(cuit), empresa: e.razon, periodo: perIso(+k), cuit_agente: f.cuit_agente, fecha: `${yy}-${mm}-${dd}`, certificado: f.certificado, importe: f.importe }); });
    });
    Object.entries(e.f931).forEach(([k, d]) => out.f931.push(Object.assign({ cuit: fcuit(cuit), empresa: e.razon, periodo: perIso(+k) }, d)));
    Object.entries(e.pres).forEach(([k, L]) => L.forEach(x => out.presentaciones.push(Object.assign({ cuit: fcuit(cuit), periodo: perIso(+k) }, x))));
    return out;
  }
  async function subir(cuit, corrida) {
    const p = paquete(cuit);
    if (corrida) p.corrida = corrida;
    if (!CFG.token || !CFG.sb) throw new Error('El botón no tiene la clave del tablero');
    const r = await fetch(CFG.sb + '/rest/v1/rpc/ingest_retsuss', { method: 'POST', headers: { apikey: CFG.key, Authorization: 'Bearer ' + CFG.key, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_token: CFG.token, p_data: p }) });
    if (!r.ok) throw new Error((await r.text()).slice(0, 160));
    return r.json();
  }
  function bajarArchivo() {
    const out = { periodos: [], retenciones: [], f931: [], presentaciones: [], corrida: { origen: 'Botón de Chrome', generado: new Date().toISOString() } };
    Object.keys(ST.res).forEach(c => { const p = paquete(c); Object.keys(out).forEach(k => { if (p[k]) out[k].push(...p[k]); }); });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(out)], { type: 'application/json' }));
    a.download = `Retenciones_SUSS_y_F931_${new Date().toISOString().slice(0, 16).replace(/\D/g, '')}.json`;
    document.body.appendChild(a); a.click(); setTimeout(() => a.remove(), 1000);
  }

  /* ───────── proceso ───────── */
  async function correr() {
    const { claves, err } = parsearPeriodos($('#cr-per').value);
    const marcadas = [...document.querySelectorAll('#ceta-ret .cr-e:checked')].map(c => c.value);
    const hacerRet = $('#cr-ret').checked, hacerF = $('#cr-f').checked;
    if (err.length) return aviso('No entiendo estos períodos: ' + err.join(', '));
    if (!claves.length) return aviso('Indicá los períodos.');
    if (claves.length > 60) return aviso('Máximo 60 meses por corrida.');
    if (!marcadas.length) return aviso('Marcá al menos una empresa.');
    if (!hacerRet && !hacerF) return aviso('Marcá Retenciones, F.931 o ambos.');
    try { localStorage.setItem(LS, JSON.stringify({ periodos: $('#cr-per').value, empresas: marcadas, ret: hacerRet, f: hacerF })); } catch (e) {}
    aviso('');
    ST.corriendo = true; ST.cancelar = false; ST.pendientes = [];
    botones();
    const emp = ST.empresas.filter(e => marcadas.includes(e.cuit));
    const t0 = Date.now();
    log(`Corrida: ${emp.length} empresa(s), ${perKey(claves[0])} a ${perKey(claves[claves.length - 1])}.`);
    let fallo = '';
    try {
      for (const [i, e] of emp.entries()) {
        if (ST.cancelar) break;
        const R = ST.res[e.cuit] = ST.res[e.cuit] || { razon: e.razon, ret: {}, f931: {}, pres: {} };
        estado(`Empresa ${i + 1} de ${emp.length}: ${e.razon}`, (i) / emp.length);
        if (hacerRet) {
          log(`Libro de Sueldos · ${e.razon}`, 'h');
          const r = await lsdRetenciones(e.cuit, e.razon, claves);
          Object.assign(R.ret, r);
          const faltan = claves.filter(k => !(k in r));
          if (faltan.length) log(`${e.razon}: Libro de Sueldos no tiene ${faltan.map(perKey).join(', ')}`, 'wa');
        }
        if (hacerF && !ST.cancelar) {
          log(`Declaración en línea · ${e.razon}`, 'h');
          const filas = await djEntrar(e.cuit);
          const porPer = {};
          filas.forEach(f => (porPer[+f.periodo] = porPer[+f.periodo] || []).push(f));
          for (const k of claves) {
            if (ST.cancelar) break;
            const L = (porPer[k] || []).sort((a, b) => +a.sec - +b.sec);
            if (!L.length) continue;
            R.pres[k] = L.map(f => ({ secuencia: +f.sec, secuencia_txt: f.secTxt, empleados: +(f.cant.replace(/\D/g, '')) || null, fecha: f.fecha }));
            const u = L[L.length - 1];
            const d = await djF931(e.cuit, u.periodo, u.sec);
            Object.assign(d, { secuencia: +u.sec, rectificativas: L.length - 1, fecha_presentacion: u.fecha });
            R.f931[k] = d;
            const lsd = R.ret[k] ? R.ret[k].total_arca : null;
            const dif = lsd != null && Math.abs(lsd - d.ret_periodo) > 0.005;
            log(`${e.razon} · ${perKey(k)} (${+u.sec ? 'Rect. ' + +u.sec : 'Original'}${L.length > 1 ? ', ' + (L.length - 1) + ' rectif.' : ''}): ingresa ${ar(d.total_ingresar)} · saldo ret. futuro ${ar(d.saldo_ret_futuro)}` +
              (lsd == null ? '' : dif ? ` · ¡retenciones difieren de Libro de Sueldos por ${ar(lsd - d.ret_periodo)}!` : ' · retenciones = Libro de Sueldos'), dif ? 'wa' : 'ok');
            await esperar(200);
          }
          const sin = claves.filter(k => !porPer[k]);
          if (sin.length) log(`${e.razon}: sin F.931 presentado para ${sin.map(perKey).join(', ')}`);
        }
        try {
          const last = i === emp.length - 1 || ST.cancelar;
          const r = await subir(e.cuit, last ? { origen: 'Botón de Chrome', periodos: $('#cr-per').value, empresas: emp.length } : null);
          ST.subidoOk++;
          log(`${e.razon}: subido al tablero (${r.periodos} meses de retenciones, ${r.f931} F.931).`, 'ok');
        } catch (x) {
          ST.pendientes.push(e.cuit);
          log(`${e.razon}: no pude subir al tablero (${x.message}). Al final bajá el archivo y cargalo con "Importar corrida".`, 'wa');
        }
        e.hecha = true;
        marcarHecha(e.cuit);
      }
    } catch (x) {
      fallo = x instanceof Sesion ? 'ARCA cerró la sesión. Volvé a iniciar sesión, entrá a Libro de Sueldos y a Declaración en línea desde el portal, y apretá el botón de nuevo: las empresas ya terminadas quedan destildadas.' : x.message;
      log(fallo, 'er');
    }
    ST.corriendo = false;
    const min = Math.round((Date.now() - t0) / 60000);
    estado(fallo ? 'Corrida interrumpida' : ST.cancelar ? 'Detenido' : `Terminado en ${min} min`, 1);
    if (!fallo && !ST.cancelar) log(`Terminado en ${min} min.` + (ST.pendientes.length ? ' Hay datos sin subir: bajá el archivo.' : ' Todo quedó en el tablero.'), 'ok');
    botones();
  }

  /* ───────── interfaz ───────── */
  const $ = s => document.querySelector(s);
  function log(m, n) { const L = $('#cr-log'); if (!L) return; const d = document.createElement('div'); d.className = 'cr-' + (n || 'in'); d.textContent = new Date().toLocaleTimeString('es-AR', { hour12: false }) + '  ' + m; L.appendChild(d); L.scrollTop = L.scrollHeight; }
  function aviso(m) { $('#cr-aviso').textContent = m; return false; }
  function estado(m, p) { $('#cr-est').textContent = m; $('#cr-bar').style.width = Math.round(p * 100) + '%'; }
  function marcarHecha(c) { const i = document.querySelector(`#ceta-ret .cr-e[value="${c}"]`); if (i) { i.checked = false; i.parentElement.querySelector(".cr-chk").textContent = '✓'; } }
  function botones() {
    $('#cr-go').disabled = ST.corriendo; $('#cr-stop').style.display = ST.corriendo ? '' : 'none';
    $('#cr-file').style.display = !ST.corriendo && Object.keys(ST.res).length ? '' : 'none';
    $('#cr-tab').style.display = !ST.corriendo && ST.subidoOk && CFG.tablero ? '' : 'none';
  }
  const css = `#ceta-ret{position:fixed;top:12px;right:12px;bottom:12px;width:440px;z-index:2147483647;display:flex;flex-direction:column;background:#0a0c0f;color:#e7e9ec;border:1px solid #323946;border-radius:12px;box-shadow:0 20px 60px rgba(0,0,0,.55);font:13.5px Inter,"Segoe UI",system-ui,Arial,sans-serif;text-align:left}
#ceta-ret *{box-sizing:border-box;font-family:inherit}
#ceta-ret .h{display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid #262c36;background:#111418;border-radius:12px 12px 0 0}
#ceta-ret .h b{font-size:14.5px}#ceta-ret .h span{font-size:11px;color:#8b93a1;border:1px solid #323946;border-radius:20px;padding:1px 8px}
#ceta-ret .x{margin-left:auto;background:none;border:0;color:#8b93a1;font-size:20px;cursor:pointer;line-height:1}
#ceta-ret .b{padding:12px 14px;overflow:auto;flex:1;display:flex;flex-direction:column;gap:10px}
#ceta-ret .l{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#8b93a1;font-weight:650;display:flex;gap:8px;align-items:center}
#ceta-ret .l a{color:#4c8dff;cursor:pointer;text-transform:none;letter-spacing:0;font-weight:500}
#ceta-ret .emps{max-height:190px;overflow:auto;border:1px solid #262c36;border-radius:8px;padding:4px 10px;background:#171b21}
#ceta-ret label{display:flex;align-items:center;gap:8px;padding:3px 0;cursor:pointer;color:#e7e9ec;font-size:13px}
#ceta-ret label small{margin-left:auto;color:#5f6774;font-variant-numeric:tabular-nums}#ceta-ret .cr-chk{color:#2fb67c;width:12px;display:inline-block}
#ceta-ret input[type=text]{width:100%;background:#171b21;border:1px solid #262c36;color:#e7e9ec;border-radius:6px;padding:8px 10px;font-size:13.5px;outline:none}
#ceta-ret input[type=checkbox]{accent-color:#4c8dff;width:15px;height:15px;margin:0}
#ceta-ret .btn{background:#1e232b;border:1px solid #323946;color:#e7e9ec;border-radius:6px;padding:8px 12px;font-weight:600;cursor:pointer;font-size:13px}
#ceta-ret .btn.pri{background:#2f6fe0;border-color:#2f6fe0;color:#fff}#ceta-ret .btn:disabled{opacity:.45;cursor:default}
#ceta-ret .row{display:flex;gap:8px;flex-wrap:wrap}
#ceta-ret .hint{font-size:12px;color:#8b93a1;line-height:1.45}#ceta-ret #cr-aviso{color:#ffb4ae;font-size:12.5px}
#ceta-ret .bar{height:5px;background:#1e232b;border-radius:4px;overflow:hidden}#ceta-ret .bar i{display:block;height:100%;width:0;background:#4c8dff;transition:width .3s}
#ceta-ret #cr-log{flex:1;min-height:170px;overflow:auto;background:#07080a;border:1px solid #262c36;border-radius:8px;padding:8px 10px;font:12px ui-monospace,Consolas,monospace;white-space:pre-wrap}
#ceta-ret .cr-ok{color:#8fe3b9}#ceta-ret .cr-wa{color:#f1cf86}#ceta-ret .cr-er{color:#ffb4ae}#ceta-ret .cr-h{color:#9cc0ff;margin-top:4px}#ceta-ret .cr-in{color:#c9ced6}`;
  function montar() {
    const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    const w = document.createElement('div'); w.id = 'ceta-ret';
    let prev = {}; try { prev = JSON.parse(localStorage.getItem(LS) || '{}'); } catch (e) {}
    w.innerHTML = `<div class="h"><b>Retenciones SUSS + F.931</b><span>Ceta · Herramientas</span><button class="x" title="Ocultar">×</button></div>
<div class="b">
  <div class="l">Empresas <a id="cr-all">Todas</a><a id="cr-none">Ninguna</a></div>
  <div class="emps" id="cr-emps"><div class="hint">Leyendo empresas de ARCA…</div></div>
  <div class="l">Períodos</div>
  <input type="text" id="cr-per" placeholder="07/2025 a 11/2026" value="${esc(prev.periodos || '')}">
  <div class="hint">Rango (07/2025 a 11/2026), un mes (09/2026) o un año (2026). Podés incluir el período en curso.</div>
  <div class="row"><label><input type="checkbox" id="cr-ret" ${prev.ret === false ? '' : 'checked'}> Retenciones con detalle</label><label><input type="checkbox" id="cr-f" ${prev.f === false ? '' : 'checked'}> F.931 por concepto</label></div>
  <div class="row"><button class="btn pri" id="cr-go">Iniciar</button><button class="btn" id="cr-stop" style="display:none">Detener</button><button class="btn" id="cr-file" style="display:none">⤓ Bajar archivo</button><button class="btn" id="cr-tab" style="display:none">Ver en el tablero</button></div>
  <div id="cr-aviso"></div>
  <div class="hint" id="cr-est">${CFG.token ? 'Listo para empezar. No cierres esta pestaña mientras corre.' : 'Este botón no tiene la clave del tablero: los datos se bajan como archivo para importar.'}</div>
  <div class="bar"><i id="cr-bar"></i></div>
  <div id="cr-log"></div>
</div>`;
    document.body.appendChild(w);
    w.querySelector('.x').onclick = () => { if (ST.corriendo) w.style.display = 'none'; else { w.remove(); st.remove(); window.__cetaRetAbierto = false; } };
    $('#cr-all').onclick = () => document.querySelectorAll('#ceta-ret .cr-e').forEach(c => c.checked = true);
    $('#cr-none').onclick = () => document.querySelectorAll('#ceta-ret .cr-e').forEach(c => c.checked = false);
    $('#cr-go').onclick = () => { if (!ST.corriendo) correr(); };
    $('#cr-stop').onclick = () => { ST.cancelar = true; log('Deteniendo al terminar el paso en curso…', 'wa'); };
    $('#cr-file').onclick = bajarArchivo;
    $('#cr-tab').onclick = () => window.open(CFG.tablero, '_blank');
    return prev;
  }

  async function iniciar() {
    if (!/afip\.gob\.ar$/i.test(location.hostname) && !CFG.prueba) {
      alert('Este botón se usa dentro de ARCA.\n\nIniciá sesión con tu clave fiscal, entrá a Libro de Sueldos Digital desde el portal y apretá el botón en esa pestaña.');
      window.__cetaRetAbierto = false; return;
    }
    const prev = montar();
    try {
      const L = await lsdEmpresas();
      if (!L) { $('#cr-emps').innerHTML = '<div class="hint">No hay sesión de Libro de Sueldos. Desde el portal de ARCA entrá a <b>Libro de Sueldos Digital</b> y a <b>Declaración en línea</b> (dejá abiertas esas pestañas) y apretá el botón de nuevo.</div>'; $('#cr-go').disabled = true; return; }
      ST.empresas = L;
      const sel = new Set(prev.empresas || L.filter(e => !/TRADIMEX/i.test(e.razon)).map(e => e.cuit));
      $('#cr-emps').innerHTML = L.map(e => `<label><input type="checkbox" class="cr-e" value="${esc(e.cuit)}" ${sel.has(e.cuit) ? 'checked' : ''}><span class="cr-chk"></span>${esc(e.razon)}<small>${fcuit(e.cuit)}</small></label>`).join('');
      try { const r = await get(URL_DJ); if (!r.doc.getElementById('ctl00_ContentPlaceHolder1_ddlCUIT')) log('Para el F.931 entrá también a Declaración en línea desde el portal (no hace falta elegir empresa).', 'wa'); } catch (x) { log('Para el F.931 entrá también a Declaración en línea desde el portal.', 'wa'); }
    } catch (x) {
      $('#cr-emps').innerHTML = `<div class="hint">${x instanceof Sesion ? 'La sesión de ARCA está cerrada. Iniciá sesión y entrá a Libro de Sueldos Digital desde el portal.' : esc(x.message)}</div>`;
      $('#cr-go').disabled = true;
    }
  }
  iniciar();
})();

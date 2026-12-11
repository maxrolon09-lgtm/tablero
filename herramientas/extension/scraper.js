/* Ceta · Herramientas ARCA — lector que corre dentro de la pestaña de ARCA (Libro de Sueldos),
   con la sesión que abrió el operador. Solo LEE: no presenta, no modifica, no guarda la clave. */
(function () {
  'use strict';
  if (window.__cetaLector) return;
  window.__cetaLector = true;

  const O = location.origin;
  const URL_LSD = O + '/librodesueldos/app/login/IndexContribuyente.aspx';
  const URL_DJ = O + '/djproforma/app/login/checkIngreso.aspx';
  const URL_GRILLA = O + '/djproforma/app/consultar/dj_generadas.aspx';
  const URL_F931 = O + '/djproforma/app/consultar/ver_formulario.aspx';
  const CONC = ['301', '302', '351', '352', '360', '312', '028', '270', '935'];
  const PARSER = new DOMParser();
  let CANCELAR = false;

  const num = s => { s = String(s || '').trim().replace(/\./g, '').replace(',', '.'); const v = parseFloat(s); return isNaN(v) ? 0 : Math.round(v * 100) / 100; };
  const ar = v => '$ ' + (+v || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fcuit = c => { c = String(c || '').replace(/\D/g, ''); return c.length === 11 ? `${c.slice(0, 2)}-${c.slice(2, 10)}-${c.slice(10)}` : c; };
  const keyPer = p => +p.slice(3) * 100 + +p.slice(0, 2);
  const perKey = k => String(k % 100).padStart(2, '0') + '/' + Math.floor(k / 100);
  const esperar = ms => new Promise(r => setTimeout(r, ms));
  const enviar = m => { try { chrome.runtime.sendMessage(m); } catch (e) { } };
  const log = (msg, n) => enviar({ t: 'log', msg, n: n || 'in' });
  class Sesion extends Error { }

  /* ARCA cerró la sesión solo si nos manda al login o muestra el aviso explícito. */
  function finSesion(r) {
    if (/auth\.afip\.gob\.ar|\/contribuyente_\/login|expiredsession|finsession/i.test(r.url)) return true;
    const t = (r.doc.body ? r.doc.body.textContent : '').slice(0, 6000);
    return /tiempo de sesi[oó]n ha finalizado|ha finalizado (la|su) sesi[oó]n|no ha iniciado (su )?sesi[oó]n|la sesi[oó]n (ha )?expir/i.test(t);
  }
  function diag(r) {
    const tt = (r.doc.title || '').trim(), tx = (r.doc.body ? r.doc.body.textContent : '').replace(/\s+/g, ' ').trim().slice(0, 140);
    return `[${new URL(r.url).pathname}] ${tt}${tx ? ' · ' + tx : ''}`;
  }
  async function cargar(r0) {
    const html = await r0.text();
    const r = { url: r0.url, html, doc: PARSER.parseFromString(html, 'text/html') };
    if (finSesion(r)) throw new Sesion('ARCA cerró la sesión');
    return r;
  }
  const get = u => fetch(u, { credentials: 'include' }).then(cargar);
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
  function post(base, fd) {
    const f = base.doc.forms[0];
    const accion = new URL((f && f.getAttribute('action')) || '', base.url).href;
    return fetch(accion, { method: 'POST', body: fd, credentials: 'include', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }).then(cargar);
  }
  const destino = a => { const h = a.getAttribute('href') || ''; const m = h.match(/__doPostBack\('([^']+)'/) || h.match(/WebForm_PostBackOptions\("([^"]+)"/); return m ? m[1] : a.id.replace(/_/g, '$'); };
  function textoVisible(doc) {
    const d = document.createElement('div');
    d.style.cssText = 'position:absolute;left:-100000px;top:0;width:1100px;white-space:normal';
    d.innerHTML = doc.body ? doc.body.innerHTML : '';
    d.querySelectorAll('script,style,link,img,iframe').forEach(x => x.remove());
    document.body.appendChild(d);
    const t = d.innerText;
    d.remove();
    return t;
  }

  /* ───────── Libro de Sueldos ───────── */
  async function lsdIndice() {
    const r = await get(URL_LSD);
    if (!r.doc.getElementById('ddlCUIT')) throw new Error('Libro de Sueldos no mostró la selección de empresa ' + diag(r));
    return r;
  }
  async function lsdEmpresas() {
    const r = await lsdIndice();
    return [...r.doc.getElementById('ddlCUIT').options].map(o => ({ cuit: o.value.replace(/\D/g, ''), razon: o.text.split(' - ').slice(1).join(' - ').trim() || o.text.trim() }))
      .filter(e => e.cuit.length === 11);
  }
  async function lsdRetenciones(cuit, razon, claves) {
    const ini = await lsdIndice();
    const fd = campos(ini.doc);
    fd.set('ddlCUIT', cuit);
    const b = ini.doc.getElementById('btnAceptar'); fd.set(b && b.name ? b.name : 'btnAceptar', (b && b.value) || 'Aceptar');
    let pg = await post(ini, fd);
    if (!pg.doc.querySelector('a[id$="_LinkButton1"]') && !/Mostrando p[aá]gina/i.test(pg.html)) throw new Error('Libro de Sueldos no mostró la lista de períodos ' + diag(pg));
    const desde = claves[0], set = new Set(claves), res = {}, vistas = new Set();
    for (let vuelta = 0; vuelta < 80 && !CANCELAR; vuelta++) {
      const txt = pg.doc.body ? pg.doc.body.textContent : '';
      const cu = (txt.match(/CUIT:\s*(\d{11})/) || [])[1];
      if (cu && cu !== cuit) throw new Error(`Libro de Sueldos quedó en el CUIT ${fcuit(cu)} en lugar de ${fcuit(cuit)}`);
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
        if (!set.has(k) || CANCELAR) continue;
        const f2 = campos(pg.doc); f2.set('__EVENTTARGET', destino(a)); f2.set('__EVENTARGUMENT', '');
        const r = await post(pg, f2);
        const t = r.doc.body ? r.doc.body.textContent : '';
        const perR = (t.match(/Per[ií]odo\s*(\d{2}\/\d{4})/) || [])[1];
        if (perR !== per) throw new Error(`Retenciones ${per}: ARCA devolvió otra pantalla ${diag(r)}`);
        const filas = [];
        r.doc.querySelectorAll('tr').forEach(tr => {
          const c = [...tr.querySelectorAll('td')].map(td => td.textContent.trim());
          if (c.length >= 4 && /^\d{2}-\d{8}-\d$/.test(c[0])) filas.push({ cuit_agente: c[0], fecha: c[1], certificado: c[2], importe: num(c[3]) });
        });
        const tot = num((t.match(/Total Retenciones del Per[ií]odo:\s*([\d\.,]+)/) || [])[1]);
        const det = Math.round(filas.reduce((s, x) => s + x.importe, 0) * 100) / 100;
        res[k] = { total_arca: tot, total_detalle: det, filas };
        const dif = Math.abs(tot - det) > 0.005;
        log(`${razon} · ${per}: ${filas.length} certificados, ${ar(tot)}` + (dif ? ` · ¡el detalle suma ${ar(det)}!` : ''), dif ? 'wa' : 'ok');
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
    if (!s) throw new Error('Declaración en línea no mostró la selección de empresa ' + diag(r));
    const fd = campos(r.doc);
    fd.set(s.name, cuit);
    const b = r.doc.getElementById('ctl00_ContentPlaceHolder1_btnAceptar'); if (b && b.name) fd.set(b.name, b.value || 'Aceptar');
    let x = await post(r, fd);
    for (let i = 0; i < 2 && /avisoinicial/i.test(x.url); i++) {
      const a = [...x.doc.querySelectorAll('input')].find(e => /ceptar/i.test((e.id || '') + (e.value || '') + (e.getAttribute('src') || '')));
      const f2 = campos(x.doc);
      if (a && a.name) { if (a.type === 'image') { f2.set(a.name + '.x', '10'); f2.set(a.name + '.y', '8'); } else f2.set(a.name, a.value || 'Aceptar'); }
      x = await post(x, f2);
    }
    const g = await get(URL_GRILLA);
    const cu = (g.doc.getElementById('ctl00_lblCUIT') || {}).textContent || '';
    if (cu.replace(/\D/g, '') !== cuit) throw new Error(`Declaración en línea quedó en el CUIT ${cu || '?'} en lugar de ${fcuit(cuit)} ${diag(g)}`);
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
    const K = {
      saldo_ret_anterior: 'Saldo retenciones per[ií]odo anterior', ret_periodo: 'Retenciones del per[ií]odo', ret_total: 'Total retenciones',
      ret_aplicadas_ss: 'Retenciones aplicadas a Seguridad Social', ret_aplicadas_os: 'Retenciones aplicadas a Obra Social',
      saldo_ret_futuro: 'Saldo de retenciones a per[ií]odo futuro', ley27430_detraido: 'Monto Total Detraido:?'
    };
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
    if (cu && cu !== cuit) throw new Error(`ARCA abrió el F.931 del CUIT ${fcuit(cu)} en lugar de ${fcuit(cuit)}`);
    if (!per && !/MONTOS QUE SE INGRESAN/i.test(r.html)) throw new Error(`No se pudo leer el F.931 de ${esperado} ${diag(r)}`);
    return leerF931(textoVisible(r.doc));
  }

  /* ───────── corrida ───────── */
  async function correr(P) {
    CANCELAR = false;
    const claves = P.claves;
    try {
      const todas = await lsdEmpresas();
      const pedidas = P.cuits && P.cuits.length ? todas.filter(e => P.cuits.includes(e.cuit)) : todas;
      const faltan = (P.cuits || []).filter(c => !todas.some(e => e.cuit === c));
      if (faltan.length) log(`Tu clave no tiene acceso a: ${faltan.map(fcuit).join(', ')}`, 'wa');
      if (!pedidas.length) throw new Error('Ninguna de las empresas elegidas está disponible con esta clave.');
      enviar({ t: 'empresas', lista: pedidas });
      log(`Empresas a procesar: ${pedidas.length} · períodos ${perKey(claves[0])} a ${perKey(claves[claves.length - 1])}`);
      for (const [i, e] of pedidas.entries()) {
        if (CANCELAR) break;
        enviar({ t: 'empresa_inicio', cuit: e.cuit, razon: e.razon, i, n: pedidas.length });
        const R = { cuit: e.cuit, razon: e.razon, ret: {}, f931: {}, pres: {}, error: '' };
        try {
          if (P.ret) {
            log(`Libro de Sueldos · ${e.razon}`, 'h');
            R.ret = await lsdRetenciones(e.cuit, e.razon, claves);
            const sin = claves.filter(k => !(k in R.ret));
            if (sin.length) log(`${e.razon}: Libro de Sueldos no tiene ${sin.map(perKey).join(', ')}`, 'wa');
          }
          if (P.f931 && !CANCELAR) {
            log(`Declaración en línea · ${e.razon}`, 'h');
            const filas = await djEntrar(e.cuit);
            const porPer = {};
            filas.forEach(f => (porPer[+f.periodo] = porPer[+f.periodo] || []).push(f));
            for (const k of claves) {
              if (CANCELAR) break;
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
            const sinF = claves.filter(k => !porPer[k]);
            if (sinF.length) log(`${e.razon}: sin F.931 presentado para ${sinF.map(perKey).join(', ')}`);
          }
        } catch (x) {
          if (x instanceof Sesion) throw x;
          R.error = x.message;
          log(`${e.razon}: ${x.message}`, 'er');
        }
        enviar({ t: 'empresa', datos: R, ultima: i === pedidas.length - 1 || CANCELAR });
      }
      enviar({ t: 'fin', cancelado: CANCELAR });
    } catch (x) {
      enviar({ t: 'error', sesion: x instanceof Sesion, msg: x instanceof Sesion ? 'ARCA cerró la sesión.' : x.message });
    }
  }

  chrome.runtime.onMessage.addListener((m, s, resp) => {
    if (m && m.cmd === 'correr') { correr(m.params); resp({ ok: true }); }
    if (m && m.cmd === 'detener') { CANCELAR = true; resp({ ok: true }); }
  });
})();

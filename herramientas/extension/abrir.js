/* Recibe el permiso que armó el portal de ARCA y lo envía, igual que lo haría el portal. */
chrome.runtime.sendMessage({ t: 'permiso', id: location.hash.slice(1) }, cap => {
  if (!cap || !cap.action) { document.body.firstChild.textContent = 'No se pudo entrar. Volvé a apretar Ejecutar en el tablero.'; return; }
  const f = document.createElement('form');
  f.method = cap.method || 'post'; f.action = cap.action;
  for (const [k, v] of cap.campos) { const i = document.createElement('input'); i.type = 'hidden'; i.name = k; i.value = v; f.appendChild(i); }
  document.body.appendChild(f); f.submit();
});

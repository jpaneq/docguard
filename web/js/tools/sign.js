'use strict';
// Herramienta Firma digital (archivo .p12/.pfx y DNIe).

/* ======================================================================
   FIRMA DIGITAL
   ====================================================================== */

const Sign = {
  init() {
    this.root = $('#tool-sign');
    this.viewer = new ContViewer($('.viewer-host', this.root), { keepOverlays: true, firstClickActivates: false });
    this.viewer.onrender = () => this.draw();
    this.viewer.on('mousedown', e => this.down(e));
    makeResizable($('.props', this.root), 'left', 'sign', 260, 620);
    this.rect = null; this.p12 = null;
    dropTarget(this.viewer.el, async fs => { for (const f of fs) await this.openFile(f); });
    const act = (a, f) => { $(`[data-act=${a}]`, this.root).onclick = f; };
    const k = n => $(`[data-k=${n}]`, this.root);
    this.k = k;
    act('open', async () => { for (const f of await pickFiles(ACCEPT_PDF, true)) await this.openFile(f); });
    act('certinfo', () => this.certInfo());
    act('newsig', async () => { const id = await Sigs.create(); if (id) this.fillSigs(id); });
    act('managesigs', () => Sigs.manage());
    act('oslist', () => this.loadOsCerts());
    k('oscert').onchange = () => { this.osInfo(); document.dispatchEvent(new Event('signer-changed')); };
    this.initOsTab();
    act('vforget_file', () => this.vaultForget('file'));
    act('vforget_card', () => this.vaultForget('card'));
    act('certadd', () => this.addCert());
    act('certren', () => this.renameCert());
    act('certdel', () => this.deleteCert());
    k('certsel').onchange = () => this.selectCert(k('certsel').value);
    k('remember').onchange = () => { if (!k('remember').checked) this.pwCache = {}; };
    this.pwCache = {}; this.loadCerts();
    act('sign', () => this.sign('save'));
    act('signnext', () => this.sign('next'));
    act('signmail', () => this.sign('mail'));
    act('verify', () => this.verify());
    act('testsign', () => this.testSign());
    act('batch', () => this.batch());
    act('tracklist', () => this.trackList());
    act('prepfields', () => this.togglePrep());
    this.fields = []; this.field = null; this.prep = null;
    // sello de tiempo y validación: se recuerda lo último que se eligió
    try {
      const t = localStorage.getItem('dg_sign_tsa');
      if (t !== null && [...k('tsa').options].some(o => o.value === t)) k('tsa').value = t;
      k('tsa_custom').value = localStorage.getItem('dg_sign_tsa_custom') || '';
      k('ltv').checked = localStorage.getItem('dg_sign_ltv') === '1';
    } catch (e) { /* sin almacenamiento */ }
    k('tsa_custom').hidden = k('tsa').value !== 'custom';
    const keep = () => { try { localStorage.setItem('dg_sign_tsa', k('tsa').value); localStorage.setItem('dg_sign_tsa_custom', k('tsa_custom').value); localStorage.setItem('dg_sign_ltv', k('ltv').checked ? '1' : '0'); } catch (e) { /* sin almacenamiento */ } };
    k('tsa').onchange = () => { k('tsa_custom').hidden = k('tsa').value !== 'custom'; keep(); };
    k('tsa_custom').onchange = keep;
    k('ltv').onchange = keep;
    this.source = 'file';
    $$('[data-src]', this.root).forEach(b => b.onclick = () => this.setSource(b.dataset.src));
    k('margin').onchange = () => { this.draw(); document.dispatchEvent(new Event('signer-changed')); };
    k('module').onchange = () => { k('module_custom').hidden = k('module').value !== 'custom'; };
    act('p11list', () => this.listCards());
    act('p11login', () => this.login());
    this.card = { state: 'off' };
    k('p11cert').onchange = () => { if (this.card.state === 'ok') this.setCard('found', this.card.text); };
    setInterval(() => this.poll(), 4000);
    k('visible').onchange = () => this.draw();
    document.addEventListener('sigs-changed', () => this.fillSigs());
  },
  /** Origen del certificado: 'file' (.p12/.pfx) o 'card' (DNIe/tarjeta). Lo comparte el modo rápido. */
  setSource(src) {
    this.source = src;
    $$('[data-src]', this.root).forEach(x => x.classList.toggle('on', x.dataset.src === src));
    $$('[data-pane]', this.root).forEach(p => { p.hidden = p.dataset.pane !== src; });
    if (src === 'card' && !this.modulesLoaded) this._modules = this.loadModules();
    if (src === 'os' && !this.osLoaded) this.loadOsCerts();
    document.dispatchEvent(new Event('signer-changed'));
  },
  /* ---- Certificados guardados: varias personas (p. ej. tú y tu pareja) en el mismo equipo ---- */
  async loadCerts(select) {
    try { this.certs = (await api('certs/list')).items; } catch (e) { this.certs = []; }
    const sel = this.k('certsel');
    const cur = select ?? this.certId ?? sel.value;
    sel.replaceChildren(h('option', { value: '' }, this.certs.length ? 'Elige un certificado…' : 'Aún no hay certificados guardados'),
      ...this.certs.map(c => h('option', { value: c.id }, `${c.name} (hasta ${c.valid_to})`)));
    sel.value = this.certs.some(c => c.id === cur) ? cur : '';
    for (const b of ['certren', 'certdel']) $(`[data-act=${b}]`, this.root).disabled = !sel.value;
  },
  async selectCert(id) {
    const c = this.certs.find(x => x.id === id);
    if (!c) {
      this.p12 = null; this.certId = null; this.certName = this.certSubject = '';
      $('.cert-name', this.root).textContent = 'Ninguno';
    } else {
      const r = await run('Cargando…', () => api('certs/get', { id }));
      if (!r) return;
      this.p12 = r.p12; this.certId = id; this.certName = c.name; this.certSubject = c.subject || c.name;
      $('.cert-name', this.root).textContent = `${c.name} · emitido por ${(c.issuer || '').replace(/^.*Common Name:\s*/, '').split(',')[0]} · hasta ${c.valid_to}`;
      this.k('password').value = this.pwCache[id] || '';
    }
    for (const b of ['certren', 'certdel']) $(`[data-act=${b}]`, this.root).disabled = !c;
    $('.cert-info', this.root).innerHTML = '';
    document.dispatchEvent(new Event('signer-changed'));
    this.vaultRefresh();
  },
  /** Añade un certificado (.p12/.pfx) a la lista: se pide su contraseña una vez para comprobarlo y ponerle nombre. */
  async addCert() {
    const [f] = await pickFiles('');
    if (!f) return null;
    const p12 = await fileToB64(f);
    const pw = await ask('Contraseña del certificado', `Contraseña de ${f.name} (solo se usa para comprobarlo; no se guarda)`, '', { password: true });
    if (pw === null) return null;
    let info;
    try { info = await run('Comprobando…', () => api('certinfo', { p12, password: pw })); } catch (e) { return null; }
    if (!info) return null;
    const subject = info.subject.replace(/^Common Name:\s*/, '').split(/, [A-Z][A-Za-z ]+:/)[0];
    const name = await ask('Nombre del certificado', 'Para reconocerlo (por ejemplo «Jairo» o «María (FNMT)»)', subject);
    if (name === null) return null;
    const r = await run('Guardando…', () => api('certs/add', { p12, password: pw, name: name.trim() || subject }));
    if (!r) return null;
    if (this.k('remember').checked) this.pwCache[r.id] = pw;
    await this.loadCerts(r.id);
    await this.selectCert(r.id);
    toast(`Certificado «${r.name}» guardado. Puedes añadir más (el de tu pareja, por ejemplo).`, 'ok', [], 5000);
    return r.id;
  },
  async renameCert() {
    const c = this.certs.find(x => x.id === this.k('certsel').value);
    if (!c) return;
    const name = await ask('Renombrar certificado', 'Nombre', c.name);
    if (name === null) return;
    await api('certs/rename', { id: c.id, name: name.trim() });
    await this.loadCerts(c.id);
    await this.selectCert(c.id);
  },
  async deleteCert() {
    const c = this.certs.find(x => x.id === this.k('certsel').value);
    if (!c || !(await confirmBox('Quitar certificado', `¿Quitar «${c.name}» de la lista? No se borra el archivo original; solo la copia que guarda DocGuard.`, 'Quitar'))) return;
    await api('certs/delete', { id: c.id });
    delete this.pwCache[c.id];
    this.certId = null;
    await this.loadCerts('');
    await this.selectCert('');
  },
  /** Elegir con qué certificado firmar (también desde otras herramientas): lista guardada o añadir uno nuevo. */
  async pickCert() {
    await this.loadCerts();
    if (!this.certs.length) return !!(await this.addCert());
    return new Promise(resolve => {
      let chosen = this.certId || this.certs[0].id;
      const list = h('div', { class: 'cert-pick' }, this.certs.map(c => h('label', { class: 'cert-opt' },
        h('input', { type: 'radio', name: 'cp', checked: c.id === chosen, onchange: () => { chosen = c.id; } }),
        h('div', {}, h('b', {}, c.name), h('small', { class: 'muted' }, `${c.subject || ''} · hasta ${c.valid_to}`)))));
      modal({
        title: 'Elegir certificado', body: h('div', {}, list, h('button', { onclick: async () => { const id = await this.addCert(); if (id) { document.querySelector('.modal-bg')?.remove(); resolve(true); } } }, '＋ Añadir otro certificado…')),
        onclose: () => resolve(false),
        actions: [{ label: 'Cancelar', fn: () => resolve(false) }, { label: 'Usar este', primary: true, fn: async () => { await this.loadCerts(chosen); await this.selectCert(chosen); resolve(true); } }],
      });
    });
  },
  /* ---- Contraseña / PIN guardados con huella o Windows Hello (opcional) ---- */
  vaultKey(which) {
    if (which === 'card') {
      try { const c = JSON.parse(this.k('p11cert').value || 'null'); return c?.serial ? 'dnie:' + c.serial : null; } catch (e) { return null; }
    }
    return this.certId ? 'cert:' + this.certId : null;
  },
  async vaultRefresh() {
    if (!this.vstat) this.vstat = await api('vault/status').catch(() => ({ available: false }));
    for (const which of ['file', 'card']) {
      const box = $(`[data-role=vault-${which}]`, this.root);
      if (!box) continue;
      const key = this.vaultKey(which);
      box.hidden = !this.vstat.available || !key;
      if (box.hidden) continue;
      const has = !!(await api('vault/has', { key }).catch(() => ({}))).has;
      $('.vault-check', box).hidden = has;
      $('.vault-note', box).hidden = !has;
      $$('[data-role=vlabel]', box).forEach(e => { e.textContent = this.vstat.label; });
    }
  },
  /** Devuelve lo guardado para este certificado o tarjeta (pide huella / Windows Hello) o null si no hay nada. */
  async vaultGet(which) {
    const key = this.vaultKey(which);
    if (!key || !this.vstat?.available || !(await api('vault/has', { key }).catch(() => ({}))).has) return null;
    const r = await run(`Esperando ${this.vstat.label}…`, () => api('vault/get', { key }));
    return r ? r.secret : undefined;  // undefined = se canceló: no se sigue
  },
  /** Si se marcó «guardar», guarda el secreto con el que se acaba de firmar bien. */
  async vaultSaveIfAsked(which, secret) {
    const key = this.vaultKey(which);
    const box = $(`[data-role=vault-${which}]`, this.root);
    if (!key || !secret || !box || box.hidden || !this.k('vault_' + which).checked) return;
    const r = await api('vault/save', { key, secret, label: this.certName || this.card?.text || '' }).catch(e => { toast('No se pudo guardar: ' + e.message, 'err'); return null; });
    this.k('vault_' + which).checked = false;
    if (r) { toast(`Guardado con ${this.vstat.label}. La próxima vez no tendrás que escribirlo.`, 'ok', [], 5000); this.vaultRefresh(); }
  },
  async vaultForget(which) {
    const key = this.vaultKey(which);
    if (!key || !(await confirmBox('Olvidar', '¿Olvidar lo guardado? La próxima vez tendrás que escribirlo.', 'Olvidar'))) return;
    await api('vault/delete', { key });
    this.vaultRefresh();
  },
  /** Detecta el DNIe (o tarjeta) desde otra herramienta. */
  async useCard() {
    this.setSource('card');
    await this._modules;
    if (this.module()) await this.listCards();
  },
  /* ---- Certificados del propio sistema (Llavero de macOS / almacén de Windows) ---- */
  initOsTab() {
    const mac = /Mac/.test(navigator.platform), win = /Win/.test(navigator.platform);
    if (!mac && !win) return;
    const label = mac ? 'Llavero de Mac' : 'Almacén de Windows';
    for (const b of [$('[data-role=ossrc]', this.root), $('[data-role=qossrc]')]) if (b) { b.hidden = false; b.textContent = label; }
    $('[data-role=osstore]', this.root).textContent = mac ? 'el Llavero de macOS' : 'el almacén de certificados de Windows';
  },
  osSelected() { return (this.osCerts || []).find(c => c.id === this.k('oscert').value) || null; },
  osName() { return this.osSelected()?.name || ''; },
  osInfo() {
    const c = this.osSelected();
    $('.os-info', this.root).replaceChildren(...(c ? [h('div', { class: 'kv' },
      h('b', {}, 'Titular'), h('span', {}, c.name), h('b', {}, 'Emisor'), h('span', {}, c.issuer),
      h('b', {}, 'Válido'), h('span', {}, `${c.valid_from} – ${c.valid_to}${c.expired ? ' · CADUCADO' : ''}`))] : []));
  },
  async loadOsCerts() {
    const r = await run('Buscando certificados del equipo…', () => api('os/list'));
    if (!r) return false;
    this.osLoaded = true;
    this.osCerts = r.items;
    const sel = this.k('oscert');
    const prev = sel.value;
    sel.replaceChildren(h('option', { value: '' }, r.items.length ? 'Elige un certificado…' : `No hay certificados con clave privada en ${r.store}`),
      ...r.items.map(c => h('option', { value: c.id }, `${c.name} — hasta ${c.valid_to}${c.expired ? ' (caducado)' : ''}`)));
    const first = r.items.find(c => c.id === prev) || r.items.find(c => !c.expired && !c.not_yet);
    sel.value = first ? first.id : '';
    this.osInfo();
    document.dispatchEvent(new Event('signer-changed'));
    return !!first;
  },
  /** Elegir el certificado del sistema desde otra herramienta (modo rápido de Proteger documentación). */
  async pickOsCert() {
    if (!this.osLoaded && !(await this.loadOsCerts()) && !(this.osCerts || []).length) return false;
    return new Promise(resolve => {
      let chosen = this.k('oscert').value || (this.osCerts[0] && this.osCerts[0].id);
      const list = h('div', { class: 'cert-pick' }, this.osCerts.map(c => h('label', { class: 'cert-opt' },
        h('input', { type: 'radio', name: 'oc', checked: c.id === chosen, onchange: () => { chosen = c.id; } }),
        h('div', {}, h('b', {}, c.name), h('small', { class: 'muted' }, `${c.issuer} · hasta ${c.valid_to}${c.expired ? ' · caducado' : ''}`)))));
      modal({
        title: 'Certificados del equipo', body: list, onclose: () => resolve(false),
        actions: [{ label: 'Cancelar', fn: () => resolve(false) }, { label: 'Usar este', primary: true, fn: () => {
          this.k('oscert').value = chosen; this.osInfo(); document.dispatchEvent(new Event('signer-changed')); resolve(true);
        } }],
      });
    });
  },
  /** Nombre del titular si ya se conoce (para la vista previa). */
  signerHint() {
    if (this.source === 'os') return this.osName();
    if (this.source === 'card') return this.card.state === 'ok' ? this.card.text : '';
    return this.certSubject || '';
  },
  /** Credenciales para firmar. Pide siempre el PIN o la contraseña (no se guardan). */
  async credential() {
    if (this.source === 'os') {
      if (!this.k('oscert').value && !(await this.pickOsCert())) return null;
      const id = this.k('oscert').value;
      return id ? { source: 'os', os_id: id } : null;
    }
    if (this.source === 'card') {
      if (!this.k('p11cert').value) await this.useCard();
      const c = this.k('p11cert').value;
      if (!c) { toast('No se detecta el DNIe. Insértalo en el lector (ver «Firma digital» para instalar el módulo).', 'err', [], 8000); return null; }
      await this.vaultRefresh();
      let pin = await this.vaultGet('card');
      if (pin === undefined) return null;
      if (!pin) pin = await ask('PIN del DNIe', 'PIN de la tarjeta (se bloquea tras 3 intentos fallidos; no se guarda)', '', { password: true });
      if (!pin) return null;
      const { token, serial, id } = JSON.parse(c);
      return { source: 'card', module: this.module(), token, serial, cert_id: id, pin };
    }
    if (!this.p12 && !(await this.pickCert())) return null;
    await this.vaultRefresh();
    const saved = await this.vaultGet('file');
    if (saved === undefined) return null;
    const cached = saved || (this.certId && this.pwCache[this.certId]);
    const pw = cached || await ask('Contraseña del certificado', `Contraseña de ${this.certName || 'tu certificado'} (no se guarda)`, '', { password: true });
    if (pw === null) return null;
    if (this.certId && this.k('remember').checked) this.pwCache[this.certId] = pw;
    return { source: 'file', p12: this.p12, password: pw };
  },
  /** Firma por lotes: varios PDF con el PIN o la contraseña una sola vez. */
  async batch() {
    const files = await pickFiles(ACCEPT_PDF, true);
    if (!files.length) return;
    const infos = [];
    busy(true, 'Abriendo…');
    try {
      for (const f of files) {
        try {
          const i = await uploadFile(f);
          if (i.kind === 'pdf' && !i.encrypted && i.pages.length) infos.push(i);
          else toast(`${f.name}: no se puede firmar (no es un PDF o tiene contraseña).`, 'err');
        } catch (e) { toast(e.message, 'err'); }
      }
    } finally { busy(false); }
    if (!infos.length) return;
    const close = () => infos.forEach(i => api('close', { id: i.id }).catch(() => {}));
    const place = h('select', {},
      h('option', { value: 'margin_last' }, 'En un margen añadido abajo, en la última página'),
      h('option', { value: 'margin_first' }, 'En un margen añadido abajo, en la primera página'),
      h('option', { value: 'invisible' }, 'Invisible (va en el PDF, sin recuadro)'));
    const go = await new Promise(res => modal({
      title: `Firmar ${infos.length} PDF`,
      body: h('div', {}, h('ul', { class: 'help' }, infos.map(i => h('li', {}, i.name))), h('label', {}, 'Dónde va la firma', place),
        h('small', {}, 'Se usan el certificado o DNIe, el motivo, el lugar, el sello de tiempo y la validación de esta pestaña. El PIN o la contraseña se piden una sola vez. Los PDF que ya tengan firmas no admiten el margen: fírmalos de uno en uno.')),
      actions: [{ label: 'Cancelar', fn: () => res(false) }, { label: 'Firmar todos', primary: true, fn: () => res(true) }],
    }));
    if (!go) return close();
    const cred = await this.credential();
    if (!cred) return close();
    const tsa = this.k('tsa').value === 'custom' ? this.k('tsa_custom').value.trim() : this.k('tsa').value;
    const res = await run(`Firmando ${infos.length} PDF…`, () => api('sign/batch', {
      ids: infos.map(i => i.id), place: place.value, ...cred, tsa, ltv: this.k('ltv').checked,
      reason: this.k('reason').value, location: this.k('location').value, contact: this.k('contact').value,
    }));
    close();
    if (this.source === 'card' && !res && this.card.state === 'ok') this.setCard('found', this.card.text);
    if (res) saveResult(res);
  },
  /** «Probar mi firma»: firma un PDF de prueba y explica qué funciona y qué no. */
  async testSign() {
    const cred = await this.credential();
    if (!cred) return;
    const tsa = this.k('tsa').value === 'custom' ? this.k('tsa_custom').value.trim() : this.k('tsa').value;
    const r = await run('Firmando el PDF de prueba…', () => api('sign/test', { ...cred, tsa, ltv: this.k('ltv').checked }));
    if (this.source === 'card' && !r && this.card.state === 'ok') this.setCard('found', this.card.text);
    if (!r) return;
    const p = r.profile, s = r.signature;
    const line = (good, yes, no) => h('div', { class: 'test-line' }, h('b', { class: good ? 'ok' : 'bad' }, good ? '✔ ' : '✘ '), good ? yes : no);
    const body = h('div', {},
      line(s.intact && s.valid, 'Tu firma funciona: el PDF queda firmado y la firma es íntegra.', 'La firma no es válida.'),
      h('div', { class: 'kv' },
        h('b', {}, 'Titular'), h('span', {}, p.subject),
        h('b', {}, 'Emisor'), h('span', {}, p.issuer),
        h('b', {}, 'Válido'), h('span', {}, `${p.valid_from} – ${p.valid_to}${p.expired ? ' (CADUCADO)' : ''}`),
        h('b', {}, 'Tipo de firma'), h('span', {}, p.level)),
      r.tsa_requested ? line(!!s.timestamp, `Sello de tiempo: ${s.timestamp?.time || ''} (${s.timestamp?.by || ''})`, 'No se ha podido añadir el sello de tiempo.')
        : h('div', { class: 'muted' }, 'Sello de tiempo desactivado (se elige en «Sello de tiempo»).'),
      r.ltv_requested ? line(s.ltv, 'Validación a largo plazo incluida.', 'No se ha podido añadir la validación a largo plazo.')
        : h('div', { class: 'muted' }, 'Validación a largo plazo desactivada.'),
      line(s.trusted, 'Este equipo reconoce la autoridad que emitió tu certificado.',
        'Este equipo no reconoce la autoridad que emitió tu certificado (pasa con certificados de prueba o si falta su certificado raíz en el sistema). La firma es válida igualmente; Adobe y Autofirma usan sus propias listas.'),
      r.notes?.length ? h('p', { class: 'muted' }, 'Avisos: ' + r.notes.join(' · ')) : null,
      h('p', { class: 'muted' }, 'Ábrelo también en Adobe Acrobat Reader o Autofirma para confirmarlo allí. Este PDF no tiene ningún valor y no se anota en ningún historial.'));
    const actions = [];
    if (window.pywebview?.api?.open_result) actions.push({ label: 'Abrir el PDF de prueba', fn: () => { window.pywebview.api.open_result(r.rid); return false; } });
    actions.push({ label: 'Guardar el PDF…', fn: () => { saveResult(r); return false; } }, { label: 'Cerrar', primary: true });
    modal({ title: 'Prueba de firma', body, actions });
  },
  async loadModules() {
    this.modulesLoaded = true;
    const r = await run('Buscando módulos…', () => api('p11/modules'));
    const s = this.k('module');
    s.innerHTML = '';
    for (const m of r?.modules || []) s.append(h('option', { value: m }, m.split(/[\\/]/).pop() + ' — ' + m));
    s.append(h('option', { value: 'custom' }, 'Otro (indicar ruta)…'));
    if (!r?.modules.length) {
      s.value = 'custom';
      this.k('module_custom').hidden = false;
      toast('No se ha encontrado el módulo del DNIe ni OpenSC. Instálalo (ver ayuda) o indica su ruta.', 'err', [], 9000);
    }
  },
  module() { return this.k('module').value === 'custom' ? this.k('module_custom').value.trim() : this.k('module').value; },
  /** Indicador del DNIe: off (gris), found (ámbar, falta PIN), ok (verde, conectado). */
  setCard(state, text) {
    this.card = { state, text };
    setTimeout(() => this.vaultRefresh(), 0);
    const labels = { off: 'Sin tarjeta', found: 'Tarjeta detectada — introduce el PIN', ok: 'DNIe conectado' };
    for (const el of $$('.card-status')) {
      el.className = el.className.replace(/\b(off|found|ok)\b/g, '').trim() + ' ' + state;
      const t = el.querySelector('.txt');
      if (el.classList.contains('nav-card')) {
        el.hidden = state === 'off';
        t.textContent = state === 'ok' ? `DNIe conectado · ${text}` : 'Tarjeta detectada';
      } else t.textContent = state === 'ok' ? `✔ DNIe conectado correctamente · ${text}` : (text && state === 'found' ? `${labels.found} (${text})` : labels[state]);
    }
  },
  async poll() {
    if (this.source !== 'card' && this.card.state === 'off') return;
    const module = this.module();
    if (!module || this.polling) return;
    this.polling = true;
    try {
      const r = await api('p11/list', { module });
      const present = r.tokens.some(t => t.certs.length);
      const serials = r.tokens.filter(t => t.certs.length).map(t => t.serial).join();
      const changed = present && this.cardSerials !== undefined && serials !== this.cardSerials;
      this.cardSerials = serials;
      if (!present && this.card.state !== 'off') {
        this.setCard('off');
        this.k('pin').value = '';
        toast('Se ha retirado la tarjeta.', '');
      } else if (present && (this.card.state === 'off' || changed)) {
        // otra tarjeta (p. ej. el DNIe del siguiente firmante): sus certificados y PIN nuevo
        this.fillCerts(r.tokens);
        this.k('pin').value = '';
        this.setCard('found', r.tokens[0].token);
        const who = r.tokens.find(t => t.certs.length)?.certs[0]?.subject;
        if (changed && who) toast(`Tarjeta detectada: ${who}. Escribe su PIN.`, '');
      }
    } catch (e) { /* lector no disponible: se ignora en el sondeo */ } finally { this.polling = false; }
  },
  fillCerts(tokens) {
    const s = this.k('p11cert');
    const cur = s.value;
    s.innerHTML = '';
    for (const t of tokens) for (const c of t.certs) {
      s.append(h('option', { value: JSON.stringify({ token: t.token, serial: t.serial, id: c.id }) },
        `${c.signing ? '✍ ' : ''}${c.subject} · ${c.label} (${t.token}, caduca ${c.valid_to})`));
    }
    if ([...s.options].some(o => o.value === cur)) s.value = cur;
    return s.options.length;
  },
  async login() {
    const c = this.k('p11cert').value;
    if (!c) return toast('Detecta primero la tarjeta.', 'err');
    if (!this.k('pin').value) return toast('Escribe el PIN.', 'err');
    const { token, serial, id } = JSON.parse(c);
    const r = await run('Verificando el PIN…', () => api('p11/login', { module: this.module(), token, serial, cert_id: id, pin: this.k('pin').value }));
    if (!r) { this.k('pin').value = ''; return; }
    this.setCard('ok', r.subject);
    toast(`DNIe conectado: ${r.subject}`, 'ok');
  },
  async listCards() {
    const module = this.module();
    if (!module) return toast('Indica el módulo PKCS#11.', 'err');
    const r = await run('Leyendo la tarjeta…', () => api('p11/list', { module }));
    if (!r) return;
    if (!this.fillCerts(r.tokens)) {
      this.k('p11cert').append(h('option', { value: '' }, 'No hay tarjeta o certificados'));
      this.setCard('off');
      toast('No se ha encontrado ninguna tarjeta con certificados. ¿Está bien insertada en el lector?', 'err');
    } else {
      if (this.card.state !== 'ok') this.setCard('found', r.tokens[0].token);
      toast(`Tarjeta detectada: ${r.tokens.map(t => t.token).join(', ')}`, 'ok');
    }
  },
  fillSigs(select) {
    const s = this.k('sig');
    const cur = select ?? s.value;
    s.innerHTML = '';
    s.append(h('option', { value: '' }, 'Sin imagen'), ...Sigs.items.map(it => h('option', { value: it.id }, Sigs.label(it))));
    s.value = Sigs.items.some(i => i.id === cur) ? cur : '';
  },
  async openFile(f) { const info = await run('Abriendo…', () => uploadFile(f)); if (info) this.loadInfo(info); },
  loadInfo(info) {
    if (!info.pages.length) return toast('Solo se pueden firmar PDFs o imágenes (se convierten a PDF).', 'err');
    if (info.encrypted) return toast('Quita primero la contraseña del PDF.', 'err');
    this.info = info; this.rect = null;
    setCurrent(info);
    $('.doc-name', this.root).textContent = info.name;
    this.viewer.load(info);
    this.listSignatures(info.id);
    this.loadFields();
    this.trackCheck(info.id);
  },
  /** ¿Es un documento que enviaste a firmar? Qué ha pasado desde entonces. */
  async trackCheck(id) {
    const box = $('.track-box', this.root);
    box.hidden = true;
    const r = await api('track/check', { id }).catch(() => null);
    if (!r || (!r.match && !r.mismatch) || id !== this.info?.id) return;
    box.hidden = false;
    if (r.mismatch) {
      box.className = 'track-box bad';
      box.replaceChildren(h('b', {}, '⚠ Se llama como un documento que enviaste a firmar'),
        h('div', {}, `(${r.record.archivo}, ${r.record.fecha}), pero no contiene intacto lo que enviaste: puede que se haya editado, vuelto a guardar o «impreso como PDF», y entonces las firmas anteriores ya no valen. Revísalo con «Verificar firmas».`));
      return;
    }
    box.className = 'track-box ' + (r.all_ok ? 'ok' : 'bad');
    box.replaceChildren(
      h('b', {}, `📨 Documento que enviaste a firmar el ${r.record.fecha}`),
      h('div', {}, r.exact ? 'Es exactamente lo que enviaste: todavía no ha firmado nadie más.' : 'Lo que enviaste sigue intacto.'),
      r.after.length ? h('div', {}, 'Han firmado después: ', r.after.map((a, i) => h('span', {}, i ? ', ' : '', h('b', { class: a.ok ? 'ok' : 'bad' }, a.ok ? '✔ ' : '✘ '), `${a.signer}${a.time ? ' (' + a.time + ')' : ''}`))) : null,
      r.pending.length ? h('div', {}, `Falta: ${r.pending.join(', ')}`) : h('div', {}, h('b', { class: 'ok' }, 'Todas las firmas están completas.')),
      r.all_ok ? null : h('div', { class: 'bad' }, 'Alguna firma no es válida: revisa «Verificar firmas».'));
  },
  async trackList() {
    const r = await run('Cargando…', () => api('track/list'));
    if (!r) return;
    let close;
    const del = async x => {
      if (!(await confirmBox('Quitar del seguimiento', `¿Quitar «${x.archivo}» de los documentos enviados a firmar?`, 'Quitar'))) return;
      await api('track/delete', { key: x.key });
      close();
      this.trackList();
    };
    const estado = x => x.estado === 'completo' ? '✔ completo' : x.estado === 'pendiente' ? `pendiente (${x.recuadros.filter(n => !(x.firmados || []).includes(n)).join(', ') || '—'})` : 'enviado';
    const body = r.items.length ? h('table', { class: 'reg' },
      h('tr', {}, h('th', {}, 'Enviado'), h('th', {}, 'Archivo'), h('th', {}, 'Estado'), h('th', {}, 'Última comprobación'), h('th', {}, '')),
      r.items.map(x => h('tr', {}, h('td', {}, x.fecha), h('td', {}, x.archivo), h('td', {}, estado(x)), h('td', {}, x.ultima_comprobacion || '—'),
        h('td', {}, h('button', { class: 'mini', title: 'Quitar', onclick: () => del(x) }, '✕')))))
      : h('p', {}, 'Todavía no has enviado documentos a firmar. Se anotan al usar «Firmar y enviar por correo» o al guardar un PDF con recuadros pendientes.');
    close = modal({ title: 'Documentos enviados a firmar', body: h('div', {}, body,
      h('p', { class: 'muted' }, 'Cuando te devuelvan uno, ábrelo aquí en Firma digital: DocGuard te dirá si lo que enviaste sigue intacto, quién ha firmado y quién falta.')),
      actions: [{ label: 'Cerrar', primary: true }], wide: true });
  },
  draw() {
    const v = this.viewer;
    if (!this.info) return;
    (v.pages || []).forEach((p, i) => { p.ov.replaceChildren(); p.ov.classList.add('draw'); });
    // recuadros preparados (y los que se están preparando)
    for (const f of [...this.fields, ...(this.prep || []).map(p => ({ ...p, pending: true }))]) {
      const ov = v.pageOv(f.page);
      if (!ov) continue;
      const d = v.box(f.rect, 'sigfield' + (f.signed ? ' signed' : '') + (this.field === f.name ? ' cur' : ''), ov);
      d.append(h('span', { class: 'lbl' }, (f.signed ? '✔ ' : '') + f.name + (f.pending ? ' (sin crear)' : '')));
      if (!f.pending && !f.signed) d.addEventListener('mousedown', e => { e.stopPropagation(); this.pickField(f.name); });
    }
    if (this.rect && this.k('visible').checked && !this.k('margin').checked) {
      const ov = v.pageOv(this.rect.n);
      if (ov) v.box(this.rect.r, 'sigbox', ov);
    }
  },
  async down(e) {
    if (e.button !== 0 || !this.info) return;
    if (this.prep) {
      const d = await this.viewer.drag(e);
      if (!d.moved) return;
      const name = await ask('Recuadro de firma', 'Nombre del firmante (o su papel)', `Firmante ${this.fields.length + this.prep.length + 1}`);
      if (name) { this.prep.push({ name, page: this.viewer.n, rect: d.rect }); this.renderFields(); this.draw(); }
      return;
    }
    if (!this.k('visible').checked || this.k('margin').checked) return;
    const d = await this.viewer.drag(e);
    if (d.moved) { this.rect = { n: this.viewer.n, r: d.rect }; this.field = null; this.renderFields(); this.draw(); }
  },

  /* ---- recuadros de firma para varios firmantes ---- */
  async loadFields() {
    if (!this.info) return;
    const r = await api('sign/fields', { id: this.info.id }).catch(() => ({ fields: [] }));
    this.fields = r.fields;
    // con firmas ya hechas no se puede añadir el margen (las invalidaría)
    const signedAny = this.fields.some(f => f.signed);
    this.k('margin').disabled = signedAny;
    if (signedAny) this.k('margin').checked = false;
    const pending = this.fields.filter(f => !f.signed);
    if (!this.fields.some(f => f.name === this.field && !f.signed)) this.field = pending[0]?.name || null;
    if (this.field) this.rect = null;
    this.renderFields();
    this.draw();
  },
  pickField(name) { this.field = name; this.rect = null; this.renderFields(); this.draw(); },
  renderFields() {
    const box = $('.field-list', this.root);
    box.innerHTML = '';
    if (this.prep) {
      box.append(h('p', {}, 'Arrastra en la página el recuadro de cada firmante.'),
        ...this.prep.map((p, i) => h('div', { class: 'field-row' }, `✎ ${p.name} · pág. ${p.page + 1}`,
          h('button', { onclick: () => { this.prep.splice(i, 1); this.renderFields(); this.draw(); } }, '✕'))),
        h('div', { class: 'row' },
          h('button', { class: 'primary', disabled: !this.prep.length, onclick: () => this.createFields() }, `Crear ${this.prep.length} recuadro(s)`),
          h('button', { onclick: () => this.togglePrep() }, 'Cancelar')));
      return;
    }
    if (!this.fields.length) { box.append(h('span', { class: 'muted' }, 'Sin recuadros preparados: la firma irá donde dibujes.')); return; }
    for (const f of this.fields) {
      box.append(h('div', { class: 'field-row' + (this.field === f.name ? ' cur' : '') },
        f.signed ? h('b', { class: 'ok' }, '✔') : h('input', { type: 'radio', name: 'sigfield', checked: this.field === f.name, onchange: () => this.pickField(f.name) }),
        h('span', {}, `${f.name} · pág. ${f.page + 1}`), f.signed ? h('small', {}, 'firmado') : null));
    }
    const left = this.fields.filter(f => !f.signed).length;
    box.append(h('small', {}, left ? `Faltan ${left} firma(s). Firma ahora: ${this.field || '—'}.` : 'Todas las firmas están completas.'));
  },
  togglePrep() {
    if (!this.info) return toast('Abre primero un PDF.', 'err');
    this.prep = this.prep ? null : [];
    $('[data-act=prepfields]', this.root).textContent = this.prep ? 'Terminar de preparar' : 'Preparar recuadros para varios firmantes…';
    this.renderFields();
    this.draw();
  },
  async createFields() {
    const specs = this.prep.map(p => ({ name: p.name, page: p.page, rect: p.rect }));
    const r = await run('Creando recuadros…', () => api('sign/fields/add', { id: this.info.id, fields: specs }));
    if (!r) return;
    this.prep = null;
    $('[data-act=prepfields]', this.root).textContent = 'Preparar recuadros para varios firmantes…';
    this.loadInfo(r.info);
    toast('Recuadros creados. Cada firmante elige su recuadro y firma; puedes guardar esta versión y enviarla.', 'ok', [{ label: 'Guardar…', fn: async () => {
      if (await saveResult({ rid: r.rid, files: [{ name: r.info.name, size: r.info.size }] })) api('track/add', { rid: r.rid }).catch(() => {});
    } }], 9000);
  },
  async certInfo() {
    if (!this.p12) return toast('Elige primero el archivo del certificado.', 'err');
    const r = await run('Comprobando…', () => api('certinfo', { p12: this.p12, password: this.k('password').value }));
    if (!r) return;
    this.certSubject = r.subject.replace(/^Common Name:\s*/, '').split(', Serial')[0];
    document.dispatchEvent(new Event('signer-changed'));
    $('.cert-info', this.root).replaceChildren(h('div', { class: 'kv' },
      h('b', {}, 'Titular'), h('span', {}, r.subject), h('b', {}, 'Emisor'), h('span', {}, r.issuer),
      h('b', {}, 'Válido'), h('span', {}, `${r.valid_from} – ${r.valid_to}`)));
  },
  async sign(mode = 'save') {
    if (!this.info) return toast('Abre primero un PDF.', 'err');
    let cred, secretUsed = null;
    if (this.source === 'os') {
      const id = this.k('oscert').value;
      if (!id) return toast('Pulsa «Buscar certificados del equipo» y elige uno.', 'err');
      cred = { source: 'os', os_id: id };
    } else if (this.source === 'card') {
      const c = this.k('p11cert').value;
      if (!c) return toast('Detecta la tarjeta y elige un certificado.', 'err');
      let pin = this.k('pin').value;
      if (!pin) { pin = await this.vaultGet('card'); if (pin === undefined) return; }
      if (!pin) return toast('Escribe el PIN de la tarjeta.', 'err');
      const { token, serial, id } = JSON.parse(c);
      cred = { source: 'card', module: this.module(), token, serial, cert_id: id, pin };
      secretUsed = { which: 'card', value: this.k('pin').value };
    } else {
      if (!this.p12) return toast('Elige el certificado (.p12 / .pfx).', 'err');
      let pw = this.k('password').value;
      if (!pw) { const saved = await this.vaultGet('file'); if (saved === undefined) return; pw = saved || ''; }
      cred = { source: 'file', p12: this.p12, password: pw };
      secretUsed = { which: 'file', value: this.k('password').value };
      if (this.certId && this.k('remember').checked) this.pwCache[this.certId] = cred.password;
    }
    const margin = this.k('margin').checked;  // tiene prioridad sobre un recuadro preparado (queda libre para su firmante)
    const visible = this.k('visible').checked && !margin;
    if (visible && !this.rect && !this.field) return toast('Arrastra en la página el recuadro donde irá la firma, elige un recuadro preparado, marca «En un margen añadido abajo» o desmarca «Firma visible».', 'err');
    const tsa = this.k('tsa').value === 'custom' ? this.k('tsa_custom').value.trim() : this.k('tsa').value;
    const res = await run('Firmando…', () => api('sign', {
      id: this.info.id, ...cred, margin,
      n: margin ? this.viewer.n : (visible && this.rect ? this.rect.n : null), rect: visible && this.rect && !this.field ? this.rect.r : null,
      field: margin ? null : this.field || null, sig: visible ? this.k('sig').value : '', track: mode === 'mail',
      reason: this.k('reason').value, location: this.k('location').value, contact: this.k('contact').value, tsa,
      ltv: this.k('ltv').checked,
    }));
    if (this.source === 'card' && !res && this.card.state === 'ok') this.setCard('found', this.card.text);
    if (!res) return;
    if (secretUsed?.value) this.vaultSaveIfAsked(secretUsed.which, secretUsed.value);  // firmó bien: ya se puede guardar
    if (res.notes?.length && mode !== 'save') toast(res.notes.join(' · '), '', [], 8000);
    if (mode === 'next') return this.nextSigner(res);
    if (mode === 'mail') return this.mailResult(res);
    saveResult(res);
    this.nextSignerDoc(res, false);
  },
  /** Deja abierto el documento ya firmado para que firme otra persona (sin invalidar la firma anterior). */
  async nextSigner(res) {
    await this.nextSignerDoc(res, true);
    // se borran las credenciales del firmante anterior
    this.p12 = null;
    this.certName = this.certSubject = '';
    $('.cert-name', this.root).textContent = 'Ninguno';
    $('.cert-info', this.root).innerHTML = '';
    this.k('password').value = '';
    this.k('pin').value = '';
    if (this.card.state === 'ok') this.setCard('found', this.card.text);
    modal({
      title: 'Firma añadida',
      body: h('div', {}, h('p', {}, 'El documento ya tiene tu firma. Ahora puede firmar la siguiente persona en este mismo equipo:'),
        h('ol', { class: 'help' },
          h('li', {}, 'Elige su certificado (.p12 / .pfx) o que inserte su DNIe y escriba su PIN.'),
          h('li', {}, 'Dibuja el recuadro de su firma (en otro sitio o página).'),
          h('li', {}, 'Pulsa «Firmar y guardar» o vuelve a pasar al siguiente.'))),
      actions: [{ label: 'Guardar ahora esta versión…', fn: () => saveResult(res) }, { label: 'Entendido', primary: true }],
    });
  },
  async nextSignerDoc(res, open) {
    const info = await api('open_result', { rid: res.rid }).catch(() => null);
    if (!info) return;
    if (open) { this.loadInfo(info); this.rect = null; this.draw(); }
    else if (this.fields.length) { this.loadInfo(info); }
    this.listSignatures(info.id);
    this.loadFields();
  },
  async mailResult(res) {
    if (window.pywebview?.api?.save_result) {
      const paths = await window.pywebview.api.save_result(res.rid);
      if (!paths) return toast('No se ha guardado.', '');
      const how = await window.pywebview.api.email(paths[0]);
      toast(how === 'reveal' ? 'Guardado. No se ha encontrado Mail/Outlook: adjunta el archivo que se muestra en la carpeta.' : 'Guardado y adjuntado a un correo nuevo.', 'ok', [], 7000);
    } else {
      await saveResult(res);
      toast('Descargado. Adjúntalo a un correo para enviarlo al siguiente firmante.', '', [], 6000);
    }
    this.nextSignerDoc(res, false);
  },
  async listSignatures(id = this.info?.id) {
    const box = $('.sig-list', this.root);
    if (!id) { box.textContent = '—'; return; }
    try {
      const r = await api('verify', { id });
      box.replaceChildren(...(r.signatures.length ? r.signatures.map((s, i) => h('div', { class: 'sig-result' },
        h('b', { class: s.level === 'ok' ? 'ok' : (s.level === 'aviso' ? 'warn' : 'bad'), style: s.level === 'aviso' ? 'color:#e68c00' : '' }, `${{ ok: '✔', aviso: '⚠', mal: '✘' }[s.level]} ${i + 1}. `), s.signer.replace('Common Name: ', ''),
        h('div', { class: 'muted' }, s.time))) : [h('span', {}, 'Todavía no hay firmas digitales.')]));
    } catch (e) { box.textContent = '—'; }
  },
  async verify() {
    if (!this.info) return toast('Abre primero un PDF.', 'err');
    const r = await run('Verificando…', () => api('verify', { id: this.info.id }));
    if (!r) return;
    const body = h('div', {}, r.signatures.length ? r.signatures.map(s => h('div', { class: 'sig-result' },
      h('div', {}, h('b', {}, s.field), ' — ', s.signer),
      h('div', { class: 'muted' }, `Emisor: ${s.issuer}${s.time ? ' · ' + s.time : ''}${s.reason ? ' · Motivo: ' + s.reason : ''}`),
      h('div', {}, s.intact && s.valid ? h('b', { class: 'ok' }, '✔ Firma íntegra: el documento no ha cambiado desde la firma')
        : h('b', { class: 'bad' }, '✘ Firma NO válida o documento alterado')),
      h('div', { class: 'muted' }, s.trusted ? 'Certificado de confianza.' : 'Certificado no verificado contra una autoridad de confianza de este equipo (normal con certificados propios o si falta la cadena).'),
      s.modified_after ? h('div', { class: 'muted' }, 'Hay cambios posteriores a esta firma (otras firmas o anotaciones).') : null,
      h('ul', {}, s.notes.map(n => h('li', { style: `color:${{ g: '#1f9d55', w: '#c27400', b: '#d23b3b' }[n.k]}` }, n.t))),
    )) : h('p', {}, 'Este PDF no tiene firmas digitales.'));
    modal({ title: 'Firmas del documento', body, actions: [{ label: 'Cerrar', primary: true }] });
  },
};

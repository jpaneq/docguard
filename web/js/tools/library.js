'use strict';
// Herramienta Visor PDF: varios PDFs a la vez, búsqueda en todos (⌘F) y lector
// que se abre por encima al pinchar en una página.

const Library = {
  /** Visor del panel activo del lector (el que se está leyendo o el último pulsado). */
  get viewer() { return this.active ? this.active.viewer : null; },
  init() {
    this.root = $('#tool-library');
    this.docs = [];          // infos de los documentos abiertos
    this.res = null;         // resultados de la última búsqueda
    this.term = '';
    const act = (a, f) => { $(`[data-act=${a}]`, this.root).onclick = f; };
    act('add', async () => this.add(await pickFiles(ACCEPT_DOCS, true)));
    act('clear', () => { this.docs.forEach(d => api('close', { id: d.id }).catch(() => {})); this.docs = []; this.res = null; this.render(); });
    act('rclose', () => this.closeReader());
    act('rnext', () => this.step(1));
    act('rprev', () => this.step(-1));
    act('rprint', () => printDoc(this.reading));
    act('redit', () => { const d = this.reading; this.closeReader(); showTool('edit'); Edit.loadInfo(d); });
    dropTarget($('.lib-list', this.root), f => this.add(f));
    const term = $('[data-k=term]', this.root);
    const rerun = () => { if (this.term) this.search(this.term); };
    $('[data-role=sopt]', this.root).replaceWith(SearchOpts.button(rerun));
    $('[data-role=sopt-r]', this.root).replaceWith(SearchOpts.button(rerun));
    term.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') this.search(term.value.trim());
      if (e.key === 'Escape') { term.value = ''; this.search(''); }
    });
    $('[data-k=only]', this.root).onchange = () => this.render();
    // Vista flotante: se recuerda si estaba activada o no entre una sesión y otra
    this.hoverOn = true;
    const hv = $('[data-k=hover]', this.root);
    hv.onchange = () => { this.hoverOn = hv.checked; if (!hv.checked) this.hoverClose(true); api('ui', { set: { hoverPreview: hv.checked } }).catch(() => {}); };
    api('ui', {}).then(ui => { if (ui.hoverPreview === false) { this.hoverOn = false; hv.checked = false; } }).catch(() => {});
    // Buscador dentro del documento abierto: Intro siguiente, Mayús+Intro anterior, Esc borra y cierra
    const rterm = $('[data-k=rterm]', this.root);
    rterm.addEventListener('keydown', async e => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); return this.closeFind(); }
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const t = rterm.value.trim();
      if (!t) return this.closeFind();
      if (t !== this.term) { term.value = t; await this.search(t); if (this.hits?.length) this.step(1); }
      else this.step(e.shiftKey ? -1 : 1);
    });
    document.addEventListener('keydown', e => {
      if (!this.root.classList.contains('active')) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        if (!$('.reader', this.root).hidden) this.openFind(); else { term.focus(); term.select(); }
      }
      if (e.key === 'Escape' && !$('.reader', this.root).hidden) this.closeReader();
      if (!$('.reader', this.root).hidden && e.key === 'Enter' && document.activeElement === document.body) this.step(e.shiftKey ? -1 : 1);
      // ⌘Z / ⇧⌘Z en el lector: deshacer / rehacer (p. ej. un giro)
      if (!$('.reader', this.root).hidden && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) {
        e.preventDefault();
        this.undoRedo(e.shiftKey ? 'redo' : 'undo');
      }
    });
    act('rrotl', () => this.rotate(-90));
    act('rrotr', () => this.rotate(90));
    // El lector tiene uno, dos o tres paneles (un PDF cada uno), todos con el mismo buscador
    this.panes = []; this.active = null;
    this.paneBox = h('div', { class: 'reader-panes' });
    $('.reader-host', this.root).append(this.paneBox);
    act('split', () => this.splitDialog());
    makeResizable($('.lib-results', this.root), 'left', 'lib', 220, 620);
  },
  loadInfo(info) { if (!this.docs.some(d => d.id === info.id)) { this.docs.push(info); this.render(); } },
  /** Abre un documento directamente en el lector, con la hoja entera (doble clic, «Abrir con…», «Añadir» de un archivo). */
  async openDoc(info) {
    info = await unlockInfo(info);
    if (!info?.pages?.length || info.encrypted) return toast(`${info?.name || 'El archivo'}: no se puede mostrar (con contraseña o formato no admitido).`, 'err');
    this.loadInfo(info);
    setCurrent(info);
    this.openReader(this.docs.find(d => d.id === info.id) || info, 0);
  },

  async add(files) {
    if (!files.length) return;
    const before = this.docs.length;
    busy(true, 'Abriendo…');
    try {
      for (const info of await uploadMany(files)) {
        if (!info.pages.length || info.encrypted) toast(`${info.name}: no se puede mostrar (con contraseña o formato no admitido).`, 'err');
        else this.docs.push(info);
      }
    } finally { busy(false); }
    this.render();
    if (this.term) this.search(this.term);
    if (files.length === 1 && this.docs.length > before) this.openDoc(this.docs[this.docs.length - 1]);  // uno solo: se abre ya
  },
  hitsOf(id) { return this.res?.docs.find(d => d.id === id); },

  render() {
    const list = $('.lib-list', this.root);
    list.innerHTML = '';
    const pages = this.docs.reduce((a, d) => a + d.pages.length, 0);
    $('[data-role=count]', this.root).textContent = this.docs.length ? `${this.docs.length} PDF · ${pages} páginas` : '';
    if (!this.docs.length) {
      list.append(h('div', { class: 'empty' }, 'Añade o arrastra aquí varios PDFs. Con ⌘F buscas en todos a la vez; pincha en una página para leer ese PDF.'));
      this.renderResults();
      return;
    }
    const only = $('[data-k=only]', this.root).checked && this.res;
    for (const d of this.docs) {
      const hd = this.hitsOf(d.id);
      const hitPages = new Map((hd?.pages || []).map(p => [p.n, p.count ?? p.rects.length]));
      const count = [...hitPages.values()].reduce((a, b) => a + b, 0);
      if (only && !count) continue;
      const strip = h('div', { class: 'lib-strip' });
      d.pages.forEach((_, n) => {
        if (only && !hitPages.has(n)) return;
        const c = hitPages.get(n);
        const cell = h('div', { class: 'lib-page' + (c ? ' hit' : ''), title: `Página ${n + 1}`, onclick: () => { this.hoverClose(true); this.openReader(d, n); } },
          h('img', { src: pageUrl(d.id, n, 0.25), loading: 'lazy', alt: '' }), c ? h('span', { class: 'hc' }, c) : null, h('div', {}, n + 1));
        if (c) this.hoverBind(cell, d, n);
        strip.append(cell);
      });
      list.append(h('div', { class: 'lib-doc' + (this.res && !count ? ' nohit' : '') },
        h('div', { class: 'lib-head' }, h('b', { title: d.name }, d.name), h('small', {}, `${d.pages.length} pág.`),
          count ? h('span', { class: 'badge' }, `${count} coincidencia(s)`) : null,
          hd?.no_text ? h('small', { class: 'muted', title: 'Pásale OCR en Editar para poder buscar' }, 'sin texto (escaneado)') : null,
          h('button', { title: 'Leer', onclick: () => this.openReader(d, hitPages.size ? [...hitPages.keys()][0] : 0) }, 'Leer'),
          h('button', { title: 'Quitar de la lista', onclick: () => { this.docs = this.docs.filter(x => x !== d); api('close', { id: d.id }).catch(() => {}); this.render(); } }, '✕')),
        strip));
    }
    this.renderResults();
  },
  renderResults() {
    const box = $('.lib-results', this.root);
    box.innerHTML = '';
    box.append(h('h3', {}, 'Resultados'));
    $('.findcount', this.root).textContent = this.res ? `${this.res.total}` : '';
    if (!this.res) { box.append(h('p', { class: 'muted' }, 'Escribe un término y pulsa Intro. Se busca en todos los PDFs abiertos.')); return; }
    if (!this.res.total) {
      const m = SearchOpts.state.mode;
      box.append(h('p', {}, `No se ha encontrado ${m === 'any' ? 'ninguna de las palabras de' : m === 'all' ? 'una página con todas las palabras de' : ''} «${this.term}».`),
        SearchOpts.summary() ? h('p', { class: 'muted' }, 'Búsqueda con opciones: ' + SearchOpts.summary() + '.') : null);
      return;
    }
    const esc = t => t.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    for (const hd of this.res.docs) {
      if (!hd.pages.length) continue;
      const d = this.docs.find(x => x.id === hd.id);
      if (!d) continue;
      box.append(h('div', { class: 'res-doc' }, `${d.name} (${hd.pages.reduce((a, p) => a + (p.count ?? p.rects.length), 0)})`));
      for (const p of hd.pages) {
        const el = h('div', { class: 'res', onclick: () => { this.hoverClose(true); this.openReader(d, p.n); } }, h('b', {}, `Pág. ${p.n + 1} · `));
        this.hoverBind(el, d, p.n);
        const span = h('span');
        span.innerHTML = esc(p.snippet).replace(/\x01/g, '<mark>').replace(/\x02/g, '</mark>');
        el.append(span);
        box.append(el);
      }
    }
  },
  async search(term) {
    this.term = term;
    if (!term || !this.docs.length) { this.res = null; this.render(); return; }
    this.res = await run('Buscando en todos los PDFs…', () => api('search_many', { ids: this.docs.map(d => d.id), term, ...SearchOpts.get() }));
    this.render();
    if (!$('.reader', this.root).hidden) { this.readerHits(); this.drawHits(); }
  },

  /* ---- vista flotante de una coincidencia ---- */
  hoverBind(el, d, n) {
    let t = 0;
    el.addEventListener('mouseenter', () => {
      if (!this.hoverOn || !$('.reader', this.root).hidden) return;
      clearTimeout(this._hOut);
      t = setTimeout(() => this.hoverOpen(d, n, el), 220);  // un instante, para que no salte al cruzar el ratón
    });
    el.addEventListener('mouseleave', () => { clearTimeout(t); this.hoverLater(); });
  },
  hoverLater() { clearTimeout(this._hOut); this._hOut = setTimeout(() => this.hoverClose(false), 450); },
  hoverClose(force) {
    clearTimeout(this._hOut);
    if (!this.hov || (this.hov.pinned && !force)) return;
    this.hov.el.remove();
    this.hov = null;
  },
  /** Ventana flotante con el PDF en esa página: se puede subir y bajar para leer las anteriores y las siguientes.
   *  Los resultados de la búsqueda van resaltados. 📌 la deja fija. */
  hoverOpen(d, n, anchor) {
    if (this.hov?.pinned) return;
    this.hoverClose(true);
    const W = Math.min(480, innerWidth - 40), H = Math.min(innerHeight - 60, 680);
    const pw = d.pages[n]?.[0] || 595, zoom = (W - 28) / pw;
    const hd = this.hitsOf(d.id), hitsBy = new Map((hd?.pages || []).map(p => [p.n, p.rects]));
    const scroll = h('div', { class: 'hw-scroll' });
    const pages = d.pages.map(([w, hh], i) => {
      const wrap = h('div', { class: 'hw-page', 'data-n': i, style: `width:${w * zoom}px;height:${hh * zoom}px` }, h('span', { class: 'hw-n' }, i + 1));
      (hitsBy.get(i) || []).forEach(r => {
        const b = h('div', { class: 'bx hit', style: `left:${r[0] * zoom}px;top:${r[1] * zoom}px;width:${(r[2] - r[0]) * zoom}px;height:${(r[3] - r[1]) * zoom}px` });
        wrap.append(b);
      });
      scroll.append(wrap);
      return wrap;
    });
    const info = h('span', { class: 'hw-info' }, `Pág. ${n + 1} / ${d.pages.length}`);
    const pin = h('button', { class: 'hw-pin', title: 'Dejar fija esta ventana', onclick: () => { this.hov.pinned = !this.hov.pinned; pin.classList.toggle('on', this.hov.pinned); } }, '📌');
    const el = h('div', { class: 'hover-win', style: `width:${W}px;height:${H}px` },
      h('div', { class: 'hw-head' }, h('b', { title: d.name }, d.name), info, pin,
        h('button', { title: 'Cerrar', onclick: () => this.hoverClose(true) }, '✕')),
      scroll);
    const r = anchor.getBoundingClientRect();
    const left = r.right + 14 + W <= innerWidth ? r.right + 14 : Math.max(8, r.left - W - 14);
    Object.assign(el.style, { left: left + 'px', top: Math.max(8, Math.min(r.top - 30, innerHeight - H - 8)) + 'px' });
    el.addEventListener('mouseenter', () => clearTimeout(this._hOut));
    el.addEventListener('mouseleave', () => this.hoverLater());
    document.body.append(el);
    this.hov = { el, pinned: false };
    // las imágenes se piden al acercarse; la ventana empieza en la página de la coincidencia
    const io = new IntersectionObserver(es => es.forEach(e => {
      if (!e.isIntersecting) return;
      const wrap = e.target, i = +wrap.dataset.n;
      if (!wrap.querySelector('img')) wrap.prepend(h('img', { src: pageUrl(d.id, i, Math.min(2.5, zoom * (devicePixelRatio || 1) * 1.0)), alt: '', draggable: false }));
    }), { root: scroll, rootMargin: '600px 0px' });
    pages.forEach(p => io.observe(p));
    scroll.scrollTop = pages[n].offsetTop - 8;
    scroll.addEventListener('scroll', () => {
      const mid = scroll.scrollTop + scroll.clientHeight / 3;
      let cur = 0;
      pages.forEach((p, i) => { if (p.offsetTop <= mid) cur = i; });
      info.textContent = `Pág. ${cur + 1} / ${d.pages.length}`;
    });
  },

  /* ---- lector ---- */
  openReader(d, n) { this.openPanes([d], n); },
  /** Abre el lector con uno, dos o tres PDF lado a lado. La búsqueda se hace en todos a la vez. */
  openPanes(docs, n = 0) {
    this.destroyPanes();
    $('.reader', this.root).hidden = false;
    docs = docs.slice(0, 3);
    this.paneBox.dataset.n = docs.length;
    docs.forEach(d => this.panes.push(this.makePane(d)));
    this.setActive(this.panes[0], true);
    this.panes.forEach(p => p.viewer.load(p.d));
    this.readerHits();
    requestAnimationFrame(() => {
      this.panes.forEach((p, i) => {
        p.viewer.fit();
        const first = p.hits.length ? p.hits[0].n : 0;
        p.viewer.go(i === 0 ? n : first);
      });
      const k = this.hits.findIndex(x => x.pane === this.panes[0] && x.n === n);
      if (k >= 0) this.showHit(k); else this.drawHits();
    });
  },
  /** Un panel del lector: cabecera con el nombre y el número de coincidencias + su propio visor. */
  makePane(d) {
    const host = h('div', { class: 'viewer-host pane' });
    const pane = { d, host, hits: [] };
    pane.head = h('div', { class: 'pane-head' }, h('b', { title: d.name }, d.name), h('span', { class: 'pane-hits' }),
      h('button', { class: 'pane-x', title: 'Quitar este PDF de la pantalla', onclick: e => { e.stopPropagation(); this.closePane(pane); } }, '✕'));
    host.append(pane.head);
    this.paneBox.append(host);
    const v = pane.viewer = new ContViewer(host, { keepOverlays: true, firstClickActivates: false });
    v.fitPage = true;  // «Ajustar» muestra la hoja entera
    const ib = (ic, title, fn) => h('button', { class: 'vb-ic', title, innerHTML: uiIcon(ic, 16), onclick: fn });
    v.bar.append(h('span', { class: 'vsep' }),
      ib('search', 'Buscar en todos los PDF de la pantalla (⌘F)', () => this.openFind()),
      ib('share', 'Compartir (AirDrop, correo, Mensajes…)', e => shareDoc(pane.d, e.currentTarget)),
      ib('rotl', 'Girar a la izquierda (todas las páginas; ⌘Z para deshacer)', () => { this.setActive(pane); this.rotate(-90); }),
      ib('rotr', 'Girar a la derecha (todas las páginas; ⌘Z para deshacer)', () => { this.setActive(pane); this.rotate(90); }),
      h('span', { class: 'vsep' }),
      ib('columns', 'Ver dos o tres PDF a la vez, lado a lado', () => this.splitDialog()),
      ib('close', 'Cerrar y volver a la lista (Esc)', () => this.closeReader()));
    v.onrender = () => { this.drawHits(); this.textLayers(pane); };
    v.el.addEventListener('scroll', () => { clearTimeout(pane._tl); pane._tl = setTimeout(() => this.textLayers(pane), 120); });
    host.addEventListener('mousedown', () => this.setActive(pane), true);
    return pane;
  },
  /** El panel sobre el que se actúa (girar, deshacer, firmas…): el último pulsado o donde está la coincidencia actual. */
  setActive(pane, force = false) {
    if (!pane || (this.active === pane && !force)) return;
    this.active = pane;
    this.reading = pane.d;
    this.panes.forEach(p => p.host.classList.toggle('active', p === pane));
    $('.reader-name', this.root).textContent = this.panes.length > 1 ? this.panes.map(p => p.d.name).join('  ·  ') : pane.d.name;
    updateTitle(pane.d.name);
    this.showSignatures(pane.d);
  },
  destroyPanes() {
    this.panes.forEach(p => p.host.remove());
    this.panes = []; this.active = null;
  },
  closePane(pane) {
    if (this.panes.length <= 1) return this.closeReader();
    pane.host.remove();
    this.panes = this.panes.filter(p => p !== pane);
    this.paneBox.dataset.n = this.panes.length;
    if (this.active === pane) this.setActive(this.panes[0], true);
    else $('.reader-name', this.root).textContent = this.panes.length > 1 ? this.panes.map(p => p.d.name).join('  ·  ') : this.panes[0].d.name;
    this.readerHits();
    requestAnimationFrame(() => { this.panes.forEach(p => p.viewer.fit()); this.drawHits(); });
  },
  /** Elegir qué PDF ver juntos (2 o 3) entre los abiertos, o añadir otro. */
  splitDialog() {
    if (!this.docs.length) return toast('Añade primero los PDF que quieras ver juntos.', 'err');
    const chosen = new Set(this.panes.length ? this.panes.map(p => p.d.id) : this.docs.slice(0, 2).map(d => d.id));
    const list = h('div', { class: 'split-list' });
    const draw = () => {
      list.replaceChildren(...this.docs.map(d => h('label', { class: 'cert-opt' },
        h('input', { type: 'checkbox', checked: chosen.has(d.id), onchange: e => {
          if (e.target.checked && chosen.size >= 3) { e.target.checked = false; return toast('Se pueden ver hasta 3 PDF a la vez.', '', [], 2500); }
          e.target.checked ? chosen.add(d.id) : chosen.delete(d.id);
        } }),
        h('div', {}, h('b', {}, d.name), h('small', { class: 'muted' }, `${d.pages.length} pág.`)))));
    };
    draw();
    modal({
      title: 'Ver varios PDF a la vez',
      body: h('div', {}, h('p', { class: 'muted' }, 'Elige 2 o 3. Se ven lado a lado y la búsqueda (⌘F) los recorre todos a la vez, resaltando lo encontrado en cada uno.'), list,
        h('button', { onclick: async () => {
          const before = this.docs.length;
          await this.add(await pickFiles(ACCEPT_DOCS, true));
          this.docs.slice(before).forEach(d => { if (chosen.size < 3) chosen.add(d.id); });
          draw();
        } }, '＋ Añadir otro PDF…')),
      actions: [{ label: 'Cancelar' }, { label: 'Ver juntos', primary: true, fn: () => {
        const docs = this.docs.filter(d => chosen.has(d.id));
        if (!docs.length) { toast('Marca al menos un PDF.', 'err'); return false; }
        this.openPanes(docs, 0);
      } }],
    });
  },
  closeReader() { this.closeFind(false); $('.reader', this.root).hidden = true; this.destroyPanes(); this.reading = null; updateTitle(); },
  openFind() {
    const r = $('.reader', this.root), inp = $('[data-k=rterm]', this.root);
    r.classList.add('finding');
    if (this.term) inp.value = this.term;
    inp.focus(); inp.select();
  },
  closeFind(clear = true) {
    const r = $('.reader', this.root), inp = $('[data-k=rterm]', this.root);
    r.classList.remove('finding');
    inp.blur();
    if (clear && this.term) { inp.value = ''; $('[data-k=term]', this.root).value = ''; this.search(''); }
  },
  /** Franja con el estado de cada firma digital: verde si todo está bien, naranja si hay avisos, rojo si no vale.
   *  Primero se verifica sin conexión (rápido) y luego se consulta en línea si el certificado está revocado. */
  async showSignatures(d) {
    const box = $('.sig-banner', this.root);
    box.hidden = true;
    box.replaceChildren();
    if (d.kind !== 'pdf' || d.encrypted) return;
    const paint = (sigs, checking) => {
      if (this.reading !== d) return;
      box.hidden = !sigs.length;
      const n = sigs.length;
      box.replaceChildren(...sigs.map((s, i) => {
        const st = { ok: '✔ Firma válida', aviso: '⚠ Firma válida con avisos', mal: '✘ Firma NO válida' }[s.level];
        const list = h('ul', { hidden: s.level === 'ok' }, s.notes.map(t => h('li', { class: t.k }, t.t)));
        return h('div', { class: 'sig-row ' + s.level, title: 'Ver detalles', onclick: () => { list.hidden = !list.hidden; } },
          h('span', { class: 'st' }, st), ` · ${n > 1 ? `Firma ${i + 1} de ${n} · ` : ''}${s.name}${s.time ? ' · ' + s.time : ''}`,
          checking ? h('span', { class: 'chk' }, ' · comprobando revocación…') : null, list);
      }));
    };
    let sigs;
    try { sigs = (await api('verify', { id: d.id })).signatures; } catch (e) { return; }
    if (!sigs.length) return;
    paint(sigs, true);
    try { sigs = (await api('verify', { id: d.id, online: true })).signatures; } catch (e) { /* sin conexión */ }
    paint(sigs, false);
  },
  /** Coincidencias de todos los PDF de la pantalla, en orden (de izquierda a derecha y de arriba abajo). */
  readerHits() {
    this.hits = [];
    for (const p of this.panes) {
      const hd = this.hitsOf(p.d.id);
      p.hits = (hd?.pages || []).flatMap(pg => pg.rects.map(r => ({ pane: p, n: pg.n, r })));
      this.hits.push(...p.hits);
      const badge = $('.pane-hits', p.head);
      badge.textContent = this.term ? (p.hits.length ? `${p.hits.length} coincidencia(s)` : 'sin coincidencias') : '';
      badge.classList.toggle('none', !!this.term && !p.hits.length);
    }
    this.hitIdx = -1;
    $('.reader-count', this.root).textContent = this.hits.length ? `${this.hits.length} coincidencia(s)` : (this.term ? 'Sin coincidencias' : '');
    $('.reader', this.root).classList.toggle('has-hits', this.hits.length > 0);
  },
  showHit(k) {
    this.hitIdx = k;
    const hit = this.hits[k];
    this.setActive(hit.pane);
    const v = hit.pane.viewer;
    v.go(hit.n);
    v.el.scrollTop = v.pages[hit.n].wrap.offsetTop + hit.r[1] * v.zoom - v.el.clientHeight / 3;
    $('.reader-count', this.root).textContent = `${k + 1} / ${this.hits.length}`;
    this.drawHits();
  },
  /** ▲ ▼: con una búsqueda, coincidencia anterior / siguiente; sin búsqueda, página anterior / siguiente. */
  step(d) {
    if (this.hits?.length) this.showHit((this.hitIdx + d + this.hits.length) % this.hits.length);
    else this.viewer.go(this.viewer.n + d);
  },
  /** Gira todas las páginas del documento que se está leyendo (cambio real del PDF, con deshacer):
   *  así se imprime, se copia el texto y se guarda ya girado. */
  async rotate(deg) {
    const d = this.reading;
    if (!d) return;
    const r = await run('Girando…', () => api('edit/rotate', { id: d.id, deg }));
    if (r !== undefined) this.reloadReading();
  },
  async undoRedo(what) {
    const d = this.reading;
    if (!d) return;
    const r = await run(what === 'undo' ? 'Deshaciendo…' : 'Rehaciendo…', () => api('edit/' + what, { id: d.id }));
    if (r !== undefined) this.reloadReading();
  },
  /** Vuelve a cargar el documento del lector tras cambiarlo (tamaños de página nuevos), en la misma página. */
  async reloadReading() {
    const d = this.reading, n = this.viewer.n;
    const info = await api('info', { id: d.id }).catch(() => null);
    if (!info) return;
    // el mismo documento puede estar abierto en Editar, en las pestañas o como documento actual
    for (const o of new Set([d, CURRENT, typeof Edit !== 'undefined' ? Edit.info : null, ...this.docs])) {
      if (o && o.id === d.id) Object.assign(o, info);
    }
    this.viewer.load(d);
    requestAnimationFrame(() => { this.viewer.fit(); this.viewer.go(n); });
    if (typeof Tabs !== 'undefined') Tabs.refresh();
  },
  /** Capa de texto invisible sobre las páginas del lector, para seleccionar y copiar (⌘C) como en un
   *  lector de PDF. Se crea para las páginas cercanas a la vista y se escala con el zoom. */
  textLayers(pane = this.active) {
    if (!pane) return;
    const v = pane.viewer, d = pane.d;
    if (!v.pages || !d) return;
    const top = v.el.scrollTop - 600, bottom = v.el.scrollTop + v.el.clientHeight + 600;
    v.pages.forEach((p, i) => {
      const [pw, ph] = v.info.pages[i];
      let tl = $('.textlayer', p.wrap);
      if (tl) { tl.style.transform = `scale(${p.wrap.clientWidth / pw})`; return; }
      const y0 = p.wrap.offsetTop, y1 = y0 + p.wrap.offsetHeight;
      if (y1 < top || y0 > bottom) return;
      tl = h('div', { class: 'textlayer' });
      Object.assign(tl.style, { width: pw + 'px', height: ph + 'px', transform: `scale(${p.wrap.clientWidth / pw})` });
      p.wrap.append(tl);
      api('edit/words', { id: d.id, n: i }).then(r => { if (this.panes.includes(pane)) this.fillText(tl, r.words, r.rotation || 0); }).catch(() => {});
    });
  },
  fillText(tl, words, rot = 0) {
    const ctx = this._measure || (this._measure = document.createElement('canvas').getContext('2d'));
    const frag = document.createDocumentFragment();
    const side = rot === 90 || rot === 270;  // página girada: el texto va en vertical
    words.forEach((w, k) => {
      const [x0, y0, x1, y1] = w.bbox, hh = y1 - y0, ww = x1 - x0;
      if (hh <= 0 || ww <= 0) return;
      const next = words[k + 1];
      const sep = !next ? '' : next.line === w.line ? ' ' : '\n';  // al copiar: espacios y saltos de línea
      const fs = (side ? ww : hh) * 0.9, len = side ? hh : ww;
      ctx.font = `${fs}px sans-serif`;
      const sx = len / (ctx.measureText(w.text).width || len);
      // origen y giro de la palabra según cómo esté girada la página (como el texto de la imagen)
      const [left, top] = { 0: [x0, y0], 90: [x1, y0], 180: [x1, y1], 270: [x0, y1] }[rot] || [x0, y0];
      const s = h('span', {}, w.text + sep);
      s.style.cssText = `left:${left}px;top:${top}px;font-size:${fs}px;transform:rotate(${rot}deg) scaleX(${sx})`;
      frag.append(s);
    });
    tl.append(frag);
  },
  /** Resalta lo encontrado en cada PDF: recuadros amarillos, el actual en naranja, y marcas en el borde de cada
   *  panel (como en un navegador) para ver de un vistazo dónde hay resultados y saltar a ellos. */
  drawHits() {
    for (const p of this.panes) {
      const v = p.viewer;
      if (!v.pages) continue;
      v.pages.forEach(pg => pg.ov.replaceChildren());
      p.host.querySelector('.hit-ticks')?.remove();
    }
    (this.hits || []).forEach((hit, i) => {
      const ov = hit.pane.viewer.pageOv(hit.n);
      if (ov) hit.pane.viewer.box(hit.r, 'hit' + (i === this.hitIdx ? ' cur' : ''), ov);
    });
    for (const p of this.panes) {
      if (!p.hits.length || !p.viewer.pages) continue;
      const v = p.viewer, total = v.el.scrollHeight || 1;
      const ticks = h('div', { class: 'hit-ticks' });
      Object.assign(ticks.style, { top: v.el.offsetTop + 'px', height: v.el.clientHeight + 'px' });
      p.hits.forEach(hit => {
        const pg = v.pages[hit.n];
        if (!pg) return;
        const gi = this.hits.indexOf(hit);
        const t = h('i', { class: gi === this.hitIdx ? 'cur' : '', title: `Página ${hit.n + 1}`, onclick: () => this.showHit(gi) });
        t.style.top = ((pg.wrap.offsetTop + hit.r[1] * v.zoom) / total * 100) + '%';
        ticks.append(t);
      });
      p.host.append(ticks);
    }
  },
};

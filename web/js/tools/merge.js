'use strict';
// Herramienta Unir PDFs: vista de lista de archivos y vista de páginas (cuadrícula)
// con reordenación libre e inserción de documentos en cualquier punto.

const DOC_COLORS = ['#2563d9', '#e0822b', '#1f9d55', '#b83280', '#7c3aed', '#0e9aa7', '#c53030', '#8a6d1f'];

const Merge = {
  init() {
    this.root = $('#tool-merge');
    this.view = 'list';
    this.pages = null;       // [{id, idx, rot}] cuando se ha tocado la cuadrícula; null = orden de la lista
    this.sel = new Set();    // páginas seleccionadas en la cuadrícula
    this.lastSel = null;
    this.files = new FileList($('[data-role=files]', this.root), {
      accept: ACCEPT_DOCS, onchange: () => this.syncFromList(), onmove: (it, j) => this.onListMove(it, j),
    });
    $$('[data-view]', this.root).forEach(b => b.onclick = () => this.setView(b.dataset.view));
    $('[data-act=add]', this.root).onclick = async () => this.insertFiles(await pickFiles(ACCEPT_DOCS, true), null);
    $('[data-act=merge]', this.root).onclick = () => this.merge();
    $('[data-act=reset]', this.root).onclick = () => { this.pages = null; this.sel.clear(); this.render(); };
    document.addEventListener('keydown', e => {
      if (!this.root.classList.contains('active') || this.view !== 'grid' || /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && this.sel.size) { e.preventDefault(); this.removeSelected(); }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); this.sel = new Set(this.currentPages().map((_, i) => i)); this.render(); }
    });
    dropTarget($('[data-pane=grid]', this.root), f => this.insertFiles(f, null));
  },
  loadInfo(info) { this.files.setItems([info]); },

  color(id) {
    const i = this.files.items.findIndex(f => f.id === id);
    return DOC_COLORS[(i < 0 ? 0 : i) % DOC_COLORS.length];
  },
  docOf(id) { return this.files.items.find(f => f.id === id); },
  /** Páginas en el orden actual (las de la lista si no se ha reordenado a mano). */
  currentPages() {
    if (this.pages) return this.pages;
    return this.files.items.flatMap(f => (f.pages.length ? f.pages : [[0, 0]]).map((_, idx) => ({ id: f.id, idx, rot: 0 })));
  },
  syncFromList() {
    if (this.pages) {
      const ids = new Set(this.files.items.map(f => f.id));
      this.pages = this.pages.filter(p => ids.has(p.id));
      // documentos añadidos desde la lista: sus páginas van al final
      for (const f of this.files.items) {
        if (!this.pages.some(p => p.id === f.id)) f.pages.forEach((_, idx) => this.pages.push({ id: f.id, idx, rot: 0 }));
      }
    }
    this.render();
  },
  setView(v) {
    this.view = v;
    $$('[data-view]', this.root).forEach(b => b.classList.toggle('on', b.dataset.view === v));
    $$('[data-pane]', this.root).forEach(p => { p.hidden = p.dataset.pane !== v; });
    this.render();
  },
  /** Sube archivos y los inserta en la posición pos de la cuadrícula (null = al final). */
  async insertFiles(files, pos) {
    if (!files.length) return;
    const infos = [];
    busy(true, 'Abriendo…');
    try {
      for (const f of files) {
        try { infos.push(await uploadFile(f)); } catch (e) { toast(e.message, 'err'); }
      }
    } finally { busy(false); }
    const bad = infos.filter(i => !i.pages.length || i.encrypted);
    if (bad.length) toast(`No se pueden unir: ${bad.map(b => b.name).join(', ')} (con contraseña o formato no admitido).`, 'err');
    const ok = infos.filter(i => i.pages.length && !i.encrypted);
    if (!ok.length) return;
    if (pos !== null || this.pages) {
      const cur = this.currentPages().slice();
      const add = ok.flatMap(i => i.pages.map((_, idx) => ({ id: i.id, idx, rot: 0 })));
      cur.splice(pos === null ? cur.length : pos, 0, ...add);
      this.pages = cur;
    }
    this.files.items.push(...ok);
    this.files.render();
    this.render();
    toast(`${ok.length} documento(s) añadido(s)${pos !== null ? ` en la posición ${pos + 1}` : ''}.`, 'ok', [], 2500);
  },
  render() {
    const pages = this.currentPages();
    this.sel = new Set([...this.sel].filter(i => i < pages.length));
    $('[data-role=count]', this.root).textContent = this.files.items.length
      ? `${this.files.items.length} documento(s) · ${pages.length} página(s)${this.sel.size ? ` · ${this.sel.size} seleccionada(s)` : ''}` : '';
    $('[data-act=reset]', this.root).hidden = !this.pages;
    if (this.view !== 'grid') return;
    const grid = $('[data-pane=grid]', this.root);
    const keep = grid.scrollTop;
    grid.innerHTML = '';
    if (!pages.length) {
      grid.append(h('div', { class: 'empty' }, 'Añade o arrastra aquí PDFs o imágenes para ver sus páginas.'));
      return;
    }
    const order = this.docOrder();
    // grupos (un documento = un color): se arrastran enteros o se mueven con ◀ ▶
    grid.append(h('div', { class: 'merge-help' }, 'Arrastra una página (o varias, con ⌘/Ctrl o Mayús) para colocarla donde quieras. Arrastra un grupo de color para mover el documento entero, o usa ◀ ▶.'),
      h('div', { class: 'merge-legend' }, order.map((id, gi) => {
        const f = this.docOf(id);
        const chip = h('span', { class: 'lg grp', style: `--dc:${this.color(id)}`, title: 'Arrastra para mover todo el documento' },
          h('i', { style: `background:${this.color(id)}` }), h('b', {}, f?.name || ''),
          h('button', { title: 'Mover el documento antes', disabled: gi === 0, onclick: () => this.shiftGroup(id, -1) }, '◀'),
          h('button', { title: 'Mover el documento después', disabled: gi === order.length - 1, onclick: () => this.shiftGroup(id, 1) }, '▶'));
        chip.addEventListener('mousedown', e => {
          if (e.target.closest('button')) return;
          startPointerDrag(e, chip, { container: wrap, itemSel: '.mp', axis: 'x', scroller: grid, onDrop: to => this.moveGroup(id, to) });
        });
        return chip;
      })));
    const wrap = h('div', { class: 'merge-pages' });
    const slot = pos => {
      const b = h('button', { class: 'ins', 'data-pos': pos, title: 'Insertar aquí un PDF o una imagen' }, '+');
      b.onclick = async () => this.insertFiles(await pickFiles(ACCEPT_DOCS, true), pos);
      b.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); b.classList.add('over'); } });
      b.addEventListener('dragleave', () => b.classList.remove('over'));
      b.addEventListener('drop', e => {
        e.preventDefault(); e.stopPropagation(); b.classList.remove('over');
        if (e.dataTransfer.files.length) this.insertFiles([...e.dataTransfer.files], pos);
      });
      return b;
    };
    pages.forEach((p, k) => {
      wrap.append(slot(k));
      const doc = this.docOf(p.id);
      const card = h('div', { class: 'mp' + (this.sel.has(k) ? ' sel' : ''), style: `--dc:${this.color(p.id)}`, title: `${doc?.name || ''} — página ${p.idx + 1}` },
        h('div', { class: 'mp-img' }, h('img', { src: pageUrl(p.id, p.idx, 0.3), style: `transform:rotate(${p.rot}deg)`, draggable: false, loading: 'lazy' })),
        h('div', { class: 'mp-foot' },
          h('span', { class: 'mp-n' }, k + 1),
          h('span', { class: 'mp-doc' }, `${(doc?.name || '').replace(/\.[^.]+$/, '').slice(0, 12)} · p${p.idx + 1}`),
          h('span', { class: 'mp-btns' },
            h('button', { title: 'Mover una posición antes', disabled: k === 0, onclick: () => this.movePages([k], k - 1) }, '◀'),
            h('button', { title: 'Mover una posición después', disabled: k === pages.length - 1, onclick: () => this.movePages([k], k + 2) }, '▶'),
            h('button', { title: 'Girar', onclick: () => { this.edit(); this.pages[k].rot = (this.pages[k].rot + 90) % 360; this.render(); } }, '↻'),
            h('button', { title: 'Quitar esta página', onclick: () => { this.edit(); this.pages.splice(k, 1); this.sel.clear(); this.syncListOrder(); this.render(); } }, '✕'))));
      card.addEventListener('mousedown', e => {
        if (e.target.closest('button')) return;
        startPointerDrag(e, card, {
          container: wrap, itemSel: '.mp', axis: 'x', scroller: grid,
          onClick: ev => this.select(k, ev),
          onDrop: to => this.movePages(this.sel.has(k) ? [...this.sel] : [k], to),
        });
      });
      wrap.append(card);
    });
    wrap.append(slot(pages.length));
    grid.append(wrap);
    grid.scrollTop = keep;
  },
  /** Documentos en el orden en que aparecen sus páginas. */
  docOrder() {
    const seen = [];
    for (const p of this.currentPages()) if (!seen.includes(p.id)) seen.push(p.id);
    return seen;
  },
  select(k, ev) {
    if (ev.metaKey || ev.ctrlKey) { this.sel.has(k) ? this.sel.delete(k) : this.sel.add(k); }
    else if (ev.shiftKey && this.lastSel !== null) {
      const [a, b] = [Math.min(this.lastSel, k), Math.max(this.lastSel, k)];
      for (let i = a; i <= b; i++) this.sel.add(i);
    } else this.sel = this.sel.size === 1 && this.sel.has(k) ? new Set() : new Set([k]);
    this.lastSel = k;
    this.render();
  },
  edit() { if (!this.pages) this.pages = this.currentPages().map(p => ({ ...p })); },
  /** Los documentos de la lista siguen el orden de las páginas (así lista y cuadrícula nunca se contradicen). */
  syncListOrder() {
    const order = this.docOrder();
    this.files.items.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    this.files.render();
  },
  /** Mueve las páginas `idx` para que queden antes de la posición `to` (de 0 a n, sobre el orden actual). */
  movePages(idx, to) {
    this.edit();
    idx = [...new Set(idx)].sort((a, b) => a - b);
    const moving = idx.map(i => this.pages[i]);
    const before = idx.filter(i => i < to).length;
    const rest = this.pages.filter((_, i) => !idx.includes(i));
    const at = Math.max(0, Math.min(rest.length, to - before));
    rest.splice(at, 0, ...moving);
    if (rest.every((p, i) => p === this.pages[i])) return;  // no cambia nada
    this.pages = rest;
    this.sel = new Set(moving.map((_, k) => at + k));
    this.syncListOrder();
    this.render();
  },
  /** Mueve un documento entero (todas sus páginas, en su orden) para que quede antes de la posición `to`. */
  moveGroup(id, to) {
    this.edit();
    const P = this.pages, grp = P.filter(p => p.id === id), rest = P.filter(p => p.id !== id);
    const at = P.slice(0, to).filter(p => p.id !== id).length;
    rest.splice(at, 0, ...grp);
    if (rest.every((p, i) => p === P[i])) return;
    this.pages = rest;
    this.sel.clear();
    this.syncListOrder();
    this.render();
  },
  /** El documento `id` pasa a colocarse justo antes del documento `beforeId` (null = al final). */
  placeGroupBefore(id, beforeId) {
    this.edit();
    const grp = this.pages.filter(p => p.id === id), rest = this.pages.filter(p => p.id !== id);
    const at = beforeId ? rest.findIndex(p => p.id === beforeId) : rest.length;
    rest.splice(at < 0 ? rest.length : at, 0, ...grp);
    this.pages = rest;
  },
  /** ◀ ▶ de un grupo: un documento antes o después. */
  shiftGroup(id, dir) {
    const order = this.docOrder(), i = order.indexOf(id), j = i + dir;
    if (j < 0 || j >= order.length) return;
    this.placeGroupBefore(id, dir < 0 ? order[j] : (order[j + 1] || null));
    this.sel.clear();
    this.syncListOrder();
    this.render();
  },
  /** Se reordenó un documento en la lista: si ya se tocaron páginas, su grupo de páginas se mueve igual. */
  onListMove(it, j) {
    if (!this.pages) return;
    const next = this.files.items[j + 1];
    this.placeGroupBefore(it.id, next ? next.id : null);
    this.sel.clear();
  },
  removeSelected() {
    if (!this.sel.size) return;
    this.edit();
    this.pages = this.pages.filter((_, i) => !this.sel.has(i));
    this.sel.clear();
    this.syncListOrder();
    this.render();
  },
  async merge() {
    const pages = this.currentPages();
    if (!pages.length) return toast('Añade algún documento.', 'err');
    if (!this.pages && this.files.items.length < 2) return toast('Añade al menos dos documentos (o reordena páginas en «Ver páginas»).', 'err');
    const res = await run('Uniendo…', () => this.pages
      ? api('merge_pages', { items: pages.map(p => [p.id, p.idx, p.rot]) })
      : api('merge', { ids: this.files.ids }));
    const saved = await saveResult(res);
    // Ya está unido y guardado: la lista se vacía para poder unir otros sin quitar los anteriores uno a uno.
    // (Si no se llegó a guardar, se conserva para volver a intentarlo.)
    if (res?.rid && saved !== null) {
      this.pages = null;
      this.files.reset();
      this.render();
      toast('Lista vaciada: ya puedes unir otros documentos.', '', [], 3500);
    }
  },
};

'use strict';
// Firmas manuscritas guardadas (compartidas por Editar y Firma digital).

/* ======================================================================
   Firmas manuscritas (compartido entre Editar y Firma digital)
   ====================================================================== */

const Sigs = {
  items: [],
  async load() {
    try { this.items = (await api('sigimgs')).items; } catch (e) { this.items = []; }
    document.dispatchEvent(new Event('sigs-changed'));
    return this.items;
  },
  src(it) { return 'data:image/png;base64,' + it.png; },
  ratio(id) {
    return new Promise(res => {
      const it = this.items.find(s => s.id === id);
      if (!it) return res(3);
      const im = new Image();
      im.onload = () => res(im.width / im.height);
      im.src = this.src(it);
    });
  },
  /** Nombre que se ve de una firma («Firma 3» si no se le ha puesto uno). */
  label(it) { const i = this.items.indexOf(it); return it?.name || `Firma ${i + 1}`; },
  /** Ventana para dibujar o subir una firma nueva. Devuelve el id guardado. */
  create() { return this.editor(null); },
  /** Edita una firma guardada: nombre e imagen (dibujar encima, subir otra o quitar el fondo). Devuelve el id. */
  edit(id) { return this.editor(this.items.find(s => s.id === id) || null); },
  editor(item) {
    return new Promise(res => {
      const cv = h('canvas', { class: 'sig-canvas', width: 520, height: 200 });
      const ctx = cv.getContext('2d');
      ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#1a3fa8';
      let drawing = false, changed = !item, upload = null, strokes = false;
      const fit = (src, then) => {
        const im = new Image();
        im.onload = () => {
          ctx.clearRect(0, 0, cv.width, cv.height);
          const k = Math.min(cv.width / im.width, cv.height / im.height);
          ctx.drawImage(im, (cv.width - im.width * k) / 2, (cv.height - im.height * k) / 2, im.width * k, im.height * k);
          then?.();
        };
        im.src = src;
      };
      if (item) fit(this.src(item));
      const pos = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height]; };
      cv.addEventListener('pointerdown', e => { drawing = true; changed = true; strokes = true; ctx.beginPath(); ctx.moveTo(...pos(e)); cv.setPointerCapture(e.pointerId); });
      cv.addEventListener('pointermove', e => { if (drawing) { ctx.lineTo(...pos(e)); ctx.stroke(); } });
      cv.addEventListener('pointerup', () => { drawing = false; });
      const color = h('select', { onchange: () => { ctx.strokeStyle = color.value; } },
        h('option', { value: '#1a3fa8' }, 'Azul'), h('option', { value: '#111111' }, 'Negro'));
      const white = h('input', { type: 'checkbox', checked: !item });
      const name = h('input', { value: item?.name || '', placeholder: item ? this.label(item) : `Firma ${this.items.length + 1}`, maxlength: 60 });
      const body = h('div', {},
        h('label', {}, 'Nombre', name),
        h('p', { class: 'muted' }, item ? 'Puedes cambiar el nombre, dibujar encima o subir otra imagen.' : 'Dibuja tu firma con el ratón o el trackpad, o sube una imagen (foto o escaneo).'),
        cv,
        h('div', { class: 'row' }, 'Trazo', color,
          h('button', { onclick: () => { ctx.clearRect(0, 0, cv.width, cv.height); changed = true; upload = null; strokes = false; } }, 'Borrar todo'),
          h('button', {
            onclick: async () => {
              const [f] = await pickFiles('image/*');
              if (!f) return;
              upload = await fileToB64(f);
              changed = true; strokes = false;
              fit('data:image/*;base64,' + upload);
            },
          }, item ? 'Cambiar imagen…' : 'Subir imagen…')),
        h('label', { class: 'inline' }, white, 'Quitar el fondo blanco (para imágenes escaneadas)'));
      modal({
        title: item ? 'Editar firma manuscrita' : 'Nueva firma manuscrita', body,
        onclose: () => res(null),
        actions: [{ label: 'Cancelar', fn: () => res(null) }, {
          label: 'Guardar firma', primary: true, fn: async () => {
            const nm = name.value.trim();
            if (item) {
              const payload = { id: item.id, name: nm };
              if (changed) { payload.png = upload && !strokes ? upload : cv.toDataURL('image/png').split(',')[1]; payload.remove_white = !!upload && white.checked; }
              const r = await run('Guardando…', () => api('sigimg/update', payload));
              if (!r) return false;
              await this.load();
              return res(item.id);
            }
            if (!changed || (blank(cv) && !upload)) { toast('Dibuja o sube una firma.', 'err'); return false; }
            const png = upload && !strokes ? upload : cv.toDataURL('image/png').split(',')[1];
            const r = await run('Guardando…', () => api('sigimg/save', { png, name: nm, remove_white: !!upload && white.checked }));
            if (!r) return false;
            await this.load();
            res(r.id);
          },
        }],
      });
      function blank(c) { return !c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 === 3 && v); }
    });
  },
  /** Todas las firmas: cambiar nombre, editar la imagen o borrarlas. */
  manage() {
    const list = h('div', { class: 'sig-manage' });
    const draw = () => {
      list.replaceChildren(...(this.items.length ? this.items.map(it => {
        const nm = h('input', { value: it.name || '', placeholder: this.label(it), maxlength: 60, title: 'Nombre de la firma' });
        const save = async () => { if ((nm.value.trim()) !== (it.name || '')) { await api('sigimg/update', { id: it.id, name: nm.value.trim() }); await this.load(); } };
        nm.addEventListener('change', save);
        nm.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') nm.blur(); });
        return h('div', { class: 'sig-mrow' },
          h('img', { src: this.src(it) }), nm,
          h('button', { title: 'Editar la imagen', onclick: async () => { await this.edit(it.id); draw(); } }, '✎ Editar'),
          h('button', { class: 'danger', title: 'Borrar esta firma', onclick: async () => {
            if (await confirmBox('Borrar firma', `¿Borrar «${this.label(it)}»?`, 'Borrar')) { await api('sigimg/delete', { id: it.id }); await this.load(); draw(); }
          } }, '✕'));
      }) : [h('p', { class: 'muted' }, 'Aún no tienes firmas guardadas.')]));
    };
    draw();
    modal({
      wide: true, title: 'Mis firmas manuscritas',
      body: h('div', {}, h('p', { class: 'muted' }, 'Ponles un nombre (por ejemplo «Jairo» o «Firma de María») para reconocerlas. Los cambios se guardan al momento.'), list,
        h('button', { onclick: async () => { await this.create(); draw(); } }, '＋ Nueva firma…')),
      actions: [{ label: 'Cerrar', primary: true }],
    });
  },
  /** Galería con selección. onpick(id) */
  gallery(selected, onpick) {
    const g = h('div', { class: 'sig-gallery' });
    for (const it of this.items) {
      g.append(h('div', { class: 'sig-item' + (it.id === selected ? ' sel' : ''), onclick: () => onpick(it.id), title: `Usar «${this.label(it)}»` },
        h('img', { src: this.src(it) }), h('span', { class: 'sig-nm' }, this.label(it)),
        h('button', { title: 'Editar nombre o imagen', class: 'sig-ed', onclick: async e => { e.stopPropagation(); await this.edit(it.id); } }, '✎'),
        h('button', {
          title: 'Borrar', onclick: async e => {
            e.stopPropagation();
            if (await confirmBox('Borrar firma', '¿Borrar esta firma guardada?', 'Borrar')) {
              await api('sigimg/delete', { id: it.id });
              await this.load();
              if (it.id === selected) onpick(null);
            }
          },
        }, '✕')));
    }
    if (!this.items.length) g.append(h('small', {}, 'Aún no tienes firmas guardadas.'));
    return g;
  },
};

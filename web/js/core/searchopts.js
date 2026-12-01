/* Opciones de búsqueda compartidas (Visor en varios PDF, lector y Editar): modo y coincidencia. */
const SearchOpts = {
  state: { mode: 'phrase', whole: false, case: false, accents: false },
  modes: [
    ['phrase', 'La frase exacta', 'Las palabras juntas y en ese orden.'],
    ['any', 'Alguna de las palabras', 'Basta con que aparezca al menos una de ellas.'],
    ['all', 'Todas las palabras', 'Todas en la misma página, en cualquier orden y en cualquier sitio.'],
  ],
  init() {
    try { Object.assign(this.state, JSON.parse(localStorage.getItem('dg_search') || '{}')); } catch (e) { /* sin almacenamiento */ }
    api('ui', {}).then(ui => { if (ui.search) { Object.assign(this.state, ui.search); this.refresh(); } }).catch(() => {});
  },
  get() { return { ...this.state }; },
  save() {
    try { localStorage.setItem('dg_search', JSON.stringify(this.state)); } catch (e) { /* sin almacenamiento */ }
    api('ui', { set: { search: this.state } }).catch(() => {});
  },
  /** Texto corto cuando algo no es lo habitual (se ve junto al botón). */
  summary() {
    const s = this.state, bits = [];
    if (s.mode !== 'phrase') bits.push(s.mode === 'any' ? 'alguna palabra' : 'todas las palabras');
    if (s.whole) bits.push('palabra completa');
    if (s.case) bits.push('mayúsculas');
    if (s.accents) bits.push('acentos');
    return bits.join(' · ');
  },
  buttons: [],
  refresh() { this.buttons.forEach(b => { const t = this.summary(); b.classList.toggle('on', !!t); b.title = 'Búsqueda avanzada' + (t ? ': ' + t : ''); }); },
  /** Botón «⚙» que abre el panel de opciones; onchange se llama al cambiar algo (para repetir la búsqueda). */
  button(onchange) {
    const b = h('button', { class: 'sopt-btn', type: 'button', innerHTML: uiIcon('filter', 16) });
    b.addEventListener('click', e => { e.stopPropagation(); this.pop(b, onchange); });
    this.buttons.push(b);
    this.refresh();
    return b;
  },
  pop(anchor, onchange) {
    $$('.sopt-pop').forEach(p => p.remove());
    const change = () => { this.save(); this.refresh(); onchange?.(); };
    const box = h('div', { class: 'sopt-pop' },
      h('div', { class: 'sopt-h' }, 'Buscar…'),
      ...this.modes.map(([k, name, desc]) => h('label', { class: 'sopt-mode' + (this.state.mode === k ? ' on' : '') },
        h('input', { type: 'radio', name: 'sopt-mode', checked: this.state.mode === k, onchange: () => { this.state.mode = k; $$('.sopt-mode', box).forEach(l => l.classList.toggle('on', l.querySelector('input').checked)); change(); } }),
        h('span', {}, h('b', {}, name), h('small', {}, desc)))),
      h('div', { class: 'sopt-h' }, 'Coincidencia'),
      ...[['whole', 'Solo palabras completas'], ['case', 'Distinguir mayúsculas y minúsculas'], ['accents', 'Distinguir acentos']].map(([k, name]) =>
        h('label', { class: 'inline' }, h('input', { type: 'checkbox', checked: this.state[k], onchange: e => { this.state[k] = e.target.checked; change(); } }), name)),
      h('small', { class: 'muted' }, 'Sin marcar nada, no importan las mayúsculas ni los acentos («accion» encuentra «Acción»).'));
    const r = anchor.getBoundingClientRect();
    Object.assign(box.style, { left: Math.max(8, Math.min(innerWidth - 330, r.right - 320)) + 'px', top: r.bottom + 6 + 'px' });
    document.body.append(box);
    const away = e => { if (!box.contains(e.target) && e.target !== anchor) { box.remove(); document.removeEventListener('mousedown', away, true); } };
    setTimeout(() => document.addEventListener('mousedown', away, true), 0);
  },
};

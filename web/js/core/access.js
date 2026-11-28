'use strict';
// Accesibilidad de color: modos para daltonismo y alto contraste. Cambia los colores de la interfaz
// (correcto / error / aviso, herramientas, comparación), no el contenido de los PDF.

const Access = {
  mode: 'normal',
  modes: [
    ['normal', 'Normal', 'Los colores de siempre.'],
    ['rg', 'Rojo-verde (protanopia / deuteranopia)', 'Evita rojo y verde: usa azul y naranja, con tramas en la comparación.'],
    ['tr', 'Azul-amarillo (tritanopia)', 'Evita azul-verde y amarillo-violeta: usa turquesa, rojo y magenta.'],
    ['hc', 'Alto contraste', 'Texto negro sobre blanco, bordes marcados y colores muy distintos.'],
  ],
  samples: {
    normal: ['#1f9d55', '#d23b3b', '#c27400'], rg: ['#0072B2', '#D55E00', '#B8860B'],
    tr: ['#007a78', '#b71c1c', '#ef6c00'], hc: ['#006400', '#b00020', '#8a4b00'],
  },
  // Colores de las herramientas (paleta de Okabe-Ito, pensada para daltonismo) cuando hay un modo activo
  palette: ['#E69F00', '#56B4E9', '#009E73', '#0072B2', '#D55E00', '#CC79A7'],
  toolColor(name, base) {
    if (this.mode === 'normal') return base;
    if (this.mode === 'hc') return '#1a1a1a';
    const i = Object.keys(TOOL_META).indexOf(name);
    return this.palette[(i < 0 ? 0 : i) % this.palette.length];
  },
  apply(mode, save = true) {
    this.mode = this.modes.some(m => m[0] === mode) ? mode : 'normal';
    if (this.mode === 'normal') document.documentElement.removeAttribute('data-cb');
    else document.documentElement.dataset.cb = this.mode;
    try { localStorage.setItem('dg_cb', this.mode); } catch (e) { /* sin almacenamiento */ }
    if (save) api('ui', { set: { cb: this.mode } }).catch(() => {});
    // los colores de cada herramienta viajan en un estilo propio: se repintan sin recargar
    $$('[data-tool]').forEach(el => { el.style.cssText = tcolor(el.dataset.tool); });
    if (typeof Shell !== 'undefined' && Shell.view) Shell.onView(Shell.view);
  },
  init() {
    let m = 'normal';
    try { m = localStorage.getItem('dg_cb') || 'normal'; } catch (e) { /* sin almacenamiento */ }
    this.apply(m, false);
    api('ui', {}).then(ui => { if (ui.cb && ui.cb !== this.mode) this.apply(ui.cb, false); }).catch(() => {});
  },
  dialog() {
    const list = h('div', { class: 'cb-list' });
    const draw = () => {
      list.replaceChildren(...this.modes.map(([k, name, desc]) => h('label', { class: 'cb-opt' + (k === this.mode ? ' on' : '') },
        h('input', { type: 'radio', name: 'cb', checked: k === this.mode, onchange: () => { this.apply(k); draw(); } }),
        h('div', {}, h('b', {}, name), h('small', { class: 'muted' }, desc)),
        h('span', { class: 'cb-chips' }, [['✔ Correcto', 0], ['✖ Error', 1], ['! Aviso', 2]].map(([t, i]) =>
          h('span', { class: 'cb-chip', style: `--c:${this.samples[k][i]}` }, t))))));
    };
    draw();
    modal({
      title: 'Accesibilidad de color',
      body: h('div', {}, h('p', { class: 'muted' }, 'Ajusta los colores de DocGuard si te cuesta distinguir algunos. Se aplica al momento y se recuerda. Los colores de tus documentos no cambian.'), list),
      actions: [{ label: 'Cerrar', primary: true }],
    });
  },
};

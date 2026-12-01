/* Simulador de restauración para la conectividad estructural (escenarios A y B frente al actual).
   Todo se calcula en el navegador sobre la red precalculada de cada subcuenca. Una franja
   restaurada se modela como un enlace nuevo entre dos parches; su superficie no se suma al
   hábitat, de modo que los resultados son conservadores y estrictamente estructurales. */
(async function () {
  const { $, $$, escapeHtml: esc, number, hectares, api, mapFile } = window.CHCP;
  const R = window.CHCP_RED;
  const PALETA = ['#1b7837', '#2166ac', '#b2182b', '#762a83', '#e08214', '#01665e', '#c51b7d', '#8c510a', '#4d9221', '#35978f', '#5e3c99', '#d6604d'];
  const st = {
    data: null, territory: null, id: null, geo: null, areas: null, aristas: [], umbral: 500, paisaje: 0,
    prep: null, candidatos: [], esc: 'A', escenarios: { A: [], B: [] }, unir: null, map: null, capas: {},
    rutas: { activo: false, base: null, capa: null, ultimo: null, tolerancia: 0.1 },
    // Red ampliada (datos v2): subcuenca + margen exterior, aristas con distancia hasta 1 km.
    ampliada: false, objetivo: new Set(), aristasDist: [], distMax: 500, redes: new Map(),
    cruces: new Map(), cob: null, validacion: null, evaluados: [],
    // Franjas que siguen el terreno: trazado de menor costo de restauración por par de parches.
    malla: null, trazos: new Map(),
    // Tres tareas; lo esencial arriba y el detalle técnico en un desplegable, en una sola vista para todos.
    tarea: 'red', detalleAbierto: false, kpiPrev: null,
  };
  // Preferencia ribereña: multiplica el puntaje de orden por (1 + PESO_RIBERA × f), donde f es la
  // fracción del tramo sin bosque de la brecha que es orilla sin bosque (franja de 50 m del IGNTG).
  // Solo cambia el orden de las sugerencias; las ganancias de IIC informadas no se modifican.
  // Ver DECISIONES_METODOLOGICAS, «Simulador: preferencia ribereña».
  const PESO_RIBERA = 0.5;
  const RADIO_RIO_M = 150;
  const CORTE_SUGERENCIA = 0.1;
  const UMBRALES = [250, 500, 1000];
  const clave = (a, b) => `${Math.min(a, b)}-${Math.max(a, b)}`;
  // Efectividad supuesta de un enlace según su ancho: proporción del ancho funcional de
  // referencia (por debajo, buena parte de la franja es borde). Ver DECISIONES_METODOLOGICAS.
  const efectividad = (ancho) => Math.min(1, ancho / Number($('#rs-ref').value || 100));
  const aristasUmbral = (t) => st.aristasDist.filter((x) => x[2] == null || x[2] <= t).map(([a, b]) => [a, b]);
  function redUmbral(t) {
    if (!st.redes.has(t)) st.redes.set(t, R.preparar_red(st.areas, aristasUmbral(t)));
    return st.redes.get(t);
  }
  const umbralesDisponibles = () => UMBRALES.filter((t) => t <= st.distMax);
  const featureParche = (id) => st.geo.parches.features.find((f) => f.properties.patch_id === id) || (st.geo.contexto?.features || []).find((f) => f.properties.patch_id === id);
  const RC = window.CHCP_RUTAS;
  const FR = window.CHCP_FRANJAS;
  const P = window.CHCP_POLIGONO;
  const pct = (v, d = 1) => `${number(v, d)} %`;
  // Ganancias pequeñas con decimales suficientes para no mostrar «0.0 %» cuando hay mejora.
  const gpct = (v) => (v == null ? '—' : Math.abs(v) >= 0.1 ? `${number(v, 1)} %` : Math.abs(v) >= 0.01 ? `${number(v, 2)} %` : v > 0 ? '< 0.01 %' : '0 %');
  // mejor = 'alto' o 'bajo': colorea en verde la mejora y en rojo el empeoramiento
  const delta = (v, base, d = 1, suf = '', mejor = 'alto') => {
    const x = v - base;
    if (Math.abs(x) < 10 ** -d / 2) return '<span class="rs-eq">=</span>';
    const bueno = mejor === 'alto' ? x > 0 : x < 0;
    return `<span class="${bueno ? 'rs-up' : 'rs-down'}">${x > 0 ? '+' : '−'}${number(Math.abs(x), d)}${suf}</span>`;
  };

  // ---------------------------------------------------------------- escenarios
  const enlaces = (s) => st.aristas.concat(st.escenarios[s].map((x) => [x.a, x.b]));
  /** Metros que habría que restaurar: los del trazado sobre el terreno o, mientras no esté, la distancia recta. */
  const metros = (x) => { const t = st.trazos.get(clave(x.a, x.b)); return t && !t.sin_paso ? Math.max(t.restaurar_m, st.malla?.paso || 0) : x.d; };
  const haFranja = (x, ancho = x.ancho) => metros(x) * ancho / 10_000;
  const haRestaurada = (s) => st.escenarios[s].reduce((t, x) => t + haFranja(x), 0);
  const efectividadEscenario = (s) => { const l = st.escenarios[s]; const L0 = l.reduce((t, x) => t + x.d, 0); return L0 ? l.reduce((t, x) => t + x.d * efectividad(x.ancho), 0) / L0 : 1; };
  function guardarHash() {
    const cod = (s) => st.escenarios[s].map((x) => `${x.a}-${x.b}-${Math.round(x.d)}-${x.ancho}`).join('_');
    history.replaceState(null, '', `${location.pathname}?id=${encodeURIComponent(st.id)}${location.search.match(/[?&](modo=rutas)/) ? '&modo=rutas' : ''}${((q) => (q ? `&pregunta=${q}` : ''))(new URLSearchParams(location.search).get('pregunta'))}${st.escenarios.A.length ? `&A=${cod('A')}` : ''}${st.escenarios.B.length ? `&B=${cod('B')}` : ''}`);
  }
  function leerHash() {
    const q = new URLSearchParams(location.search);
    for (const s of ['A', 'B']) {
      st.escenarios[s] = (q.get(s) || '').split('_').filter(Boolean).map((t) => {
        const [a, b, d, ancho] = t.split('-').map(Number);
        if (!st.areas.has(a) || !st.areas.has(b)) return null;
        const c = R.masCercano(st.prep.get(a), st.prep.get(b));
        return { a, b, d: d || c.d, ancho: ancho || 60, linea: [c.a, c.b], tipo: 'franja' };
      }).filter(Boolean);
    }
  }
  function agregar(item) {
    const lista = st.escenarios[st.esc];
    const i = lista.findIndex((x) => (x.a === item.a && x.b === item.b) || (x.a === item.b && x.b === item.a));
    if (i >= 0) lista.splice(i, 1); else { lista.push({ ...item, ancho: Number($('#rs-ancho').value) }); trazoDe(item); }
    actualizar();
  }

  // ---------------------------------------------------------------- mapa
  function dibujar() {
    const map = st.map;
    Object.values(st.capas).forEach((c) => c && map.removeLayer(c));
    const r = R.analizar(st.areas, enlaces(st.esc), st.paisaje);
    if (st.geo.contexto?.features?.length) {
      st.capas.contexto = L.geoJSON(st.geo.contexto, {
        style: (f) => { const red = r.red.get(f.properties.patch_id); return { color: '#455a64', weight: st.unir === f.properties.patch_id ? 3 : 0.8, dashArray: '3 3', fillColor: PALETA[(red ?? 0) % PALETA.length], fillOpacity: 0.3 }; },
        onEachFeature: (f, l) => {
          l.bindTooltip(`Parche del margen exterior #${f.properties.patch_id}, ${hectares(f.properties.area_ha)}, fuera de la subcuenca, se usa como contexto de la red`);
          l.on('click', () => clicParche(f.properties.patch_id));
        },
      }).addTo(map);
    }
    st.capas.parches = L.geoJSON(st.geo.parches, {
      style: (f) => { const red = r.red.get(f.properties.patch_id); return { color: '#0b3d17', weight: st.unir === f.properties.patch_id ? 3 : 0.6, fillColor: PALETA[red % PALETA.length], fillOpacity: red === 0 ? 0.85 : 0.7 }; },
      onEachFeature: (f, l) => {
        const total = st.areas.get(f.properties.patch_id);
        l.bindTooltip(`Parche #${f.properties.patch_id}, ${hectares(f.properties.area_ha)} en la subcuenca${total > f.properties.area_ha + 0.01 ? ` (${hectares(total)} en total: continúa fuera)` : ''}, red ${r.red.get(f.properties.patch_id) + 1}`);
        l.on('click', () => clicParche(f.properties.patch_id));
      },
    }).addTo(map);
    const activos = new Set(st.escenarios[st.esc].map((x) => `${Math.min(x.a, x.b)}-${Math.max(x.a, x.b)}`));
    st.capas.candidatos = L.layerGroup(st.candidatos.filter((c) => !activos.has(`${Math.min(c.a, c.b)}-${Math.max(c.a, c.b)}`)).map((c) => {
      const tz = st.trazos.get(clave(c.a, c.b));
      const ll = tz?.linea?.length > 1 ? tz.linea : c.linea.map(([x, y]) => [y, x]);
      const cr = st.cruces.get(clave(c.a, c.b)), malo = tz ? Boolean(tz.sin_paso) : cr?.problema;
      const color = malo ? '#78909c' : '#e53935';
      const g = L.layerGroup([
        L.polyline(ll, { color, weight: 3.5, dashArray: malo ? '2 6' : '7 6' }),
        ...[ll[0], ll[ll.length - 1]].map((p) => L.circleMarker(p, { radius: 4.5, color: '#fff', weight: 1, fillColor: color, fillOpacity: 1 })),
      ]);
      const corta = tz && !tz.sin_paso ? `<br>Sigue el terreno: ${number(tz.restaurar_m, 0)} m a restaurar${tz.por_bosque_m ? ` y ${number(tz.por_bosque_m, 0)} m por bosque existente` : ''}.` : cr?.fuera_m > 0 ? `<br>Corta el bosque: ${textoComposicion(cr.composicion)}` : '';
      const motivo = tz?.sin_paso ? ' <b>No hay paso sin cruzar un lago o una zona urbana</b>: excluida de las prioridades.' : malo ? ` <b>Cruza ${esc(textoCruce(cr))}</b>: excluida de las prioridades.` : '';
      g.eachLayer((l) => { l.bindTooltip(`Brecha entre los parches #${c.a} y #${c.b}.${motivo}${corta} <br>Clic para añadirla a la propuesta ${st.esc}.`); l.on('click', () => agregar(c)); });
      return g;
    })).addTo(map);
    st.capas.restaurado = L.layerGroup(st.escenarios[st.esc].map((x) => {
      const tz = st.trazos.get(clave(x.a, x.b));
      // Grosor en pantalla = ancho real de la franja a este zoom (mínimo visible de 4 px).
      const mpp = 40075016.686 * Math.cos(map.getCenter().lat * Math.PI / 180) / 2 ** (map.getZoom() + 8);
      const ancho = Math.max(4, Math.min(48, x.ancho / mpp)) - 3;
      let g, medio;
      if (tz?.tramos?.length) {
        // Gruesa donde hay que restaurar; fina y punteada donde la franja aprovecha bosque existente.
        g = L.layerGroup(tz.tramos.flatMap((tr) => (tr.linea.length < 2 ? [] : tr.fuera
          ? [L.polyline(tr.linea, { color: '#fff', weight: ancho + 6, opacity: 0.85 }), L.polyline(tr.linea, { color: '#7cb342', weight: ancho + 3, opacity: 0.95, lineJoin: 'round' })]
          : [L.polyline(tr.linea, { color: '#1b5e20', weight: 2.5, dashArray: '2 5', opacity: 0.95 })])));
        const largo = tz.tramos.filter((tr) => tr.fuera && tr.linea.length).sort((a, b) => b.linea.length - a.linea.length)[0] || tz.tramos[0];
        medio = largo.linea[Math.floor(largo.linea.length / 2)];
      } else {
        const ll = x.linea.map(([a, b]) => [b, a]);
        g = L.layerGroup([L.polyline(ll, { color: '#7cb342', weight: ancho + 4, opacity: 0.95 }), L.polyline(ll, { color: '#fff', weight: 2, dashArray: '6 5' })]);
        medio = [(ll[0][0] + ll[1][0]) / 2, (ll[0][1] + ll[1][1]) / 2];
      }
      const k = st.escenarios[st.esc].indexOf(x) + 1;
      g.addLayer(L.marker(medio, { icon: L.divIcon({ className: 'rs-num-mapa', html: String(k), iconSize: [24, 24] }), keyboard: false })
        .bindTooltip(`<b>Franja ${k}: por qué aquí</b><br>${porQue(x).join('<br>')}`, { direction: 'top' }));
      g.eachLayer((l) => { if (l instanceof L.Marker) return; l.bindTooltip(`Franja propuesta ${k}: ${number(metros(x), 0)} m a restaurar × ${x.ancho} m (${hectares(haFranja(x), 2)} hipotéticas), efectividad supuesta ${number(efectividad(x.ancho) * 100, 0)} %. Clic para quitar.`); l.on('click', () => agregar(x)); });
      return g;
    })).addTo(map);
    // Los ríos van sobre los parches (se ven dentro del bosque) y bajo brechas y enlaces.
    if (st.capaRios) { st.capaRios.bringToFront(); st.capas.candidatos?.eachLayer?.((g) => g.eachLayer?.((l) => l.bringToFront?.())); st.capas.restaurado?.eachLayer?.((g) => g.eachLayer?.((l) => l.bringToFront?.())); }
    aplicarVisibilidad();
  }

  // Capas que el usuario puede mostrar u ocultar desde la leyenda.
  st.ocultas = new Set();
  const capaDe = {
    parches: () => st.capas.parches, contexto: () => st.capas.contexto,
    candidatos: () => st.capas.candidatos, restaurado: () => st.capas.restaurado,
    rutas: () => st.rutas.capa, borde: () => st.borde, rios: () => st.capaRios,
    cbm: () => st.capaCbm, corredores: () => st.capaCorr,
  };
  function aplicarVisibilidad() {
    if (!st.map) return;
    for (const [k, f] of Object.entries(capaDe)) {
      const capa = f();
      if (!capa) continue;
      // Las brechas candidatas son del modo «Restaurar brechas»: en «Rutas» se ocultan junto con su leyenda.
      const oculta = st.ocultas.has(k) || (k === 'candidatos' && st.rutas.activo);
      if (oculta) { if (st.map.hasLayer(capa)) st.map.removeLayer(capa); } else if (!st.map.hasLayer(capa)) capa.addTo(st.map);
    }
    $$('#rs-legend [data-capa]').forEach((b) => b.setAttribute('aria-pressed', String(!st.ocultas.has(b.dataset.capa))));
  }
  function clicParche(id) {
    if (st.rutas.activo) { rutasDesde(id); return; }
    if (st.unir === null) return;
    if (st.unir === true) { st.unir = id; $('#rs-hint').textContent = `Parche #${id} elegido. Ahora haga clic en el segundo parche.`; dibujar(); return; }
    if (st.unir === id) return;
    const c = R.masCercano(st.prep.get(st.unir), st.prep.get(id));
    const a = st.unir;
    st.unir = null;
    $('#rs-unir').classList.remove('on');
    $('#rs-hint').textContent = '';
    agregar({ a, b: id, d: c.d, linea: [c.a, c.b], tipo: 'franja' });
  }

  // ---------------------------------------------------------------- resultados
  function filaEscenario(s) {
    const extra = s === 'actual' ? [] : st.escenarios[s].map((x) => [x.a, x.b]);
    const r = R.analizar(st.areas, st.aristas.concat(extra), st.paisaje);
    // Sensibilidad: el mismo escenario con la red construida a cada umbral.
    const sens = Object.fromEntries(umbralesDisponibles().map((t) => [t, extra.length ? R.analizar(st.areas, aristasUmbral(t).concat(extra), st.paisaje).ec_ha : Math.sqrt(redUmbral(t).numerador)]));
    const cruzan = s === 'actual' ? 0 : st.escenarios[s].filter((x) => { const t = st.trazos.get(clave(x.a, x.b)); return t ? Boolean(t.sin_paso) : st.cruces.get(clave(x.a, x.b))?.problema; }).length;
    return { r, sens, cruzan, ef: s === 'actual' ? 1 : efectividadEscenario(s), ha: s === 'actual' ? 0 : haRestaurada(s), n: s === 'actual' ? 0 : st.escenarios[s].length };
  }
  const gananciaPct = (x, base) => (base.r.ec_ha ? ((x.r.ec_ha / base.r.ec_ha) ** 2 - 1) * 100 : 0);
  function lectura(nombre, base, x) {
    if (!x.n) return `<p class="rs-note">La propuesta ${nombre} aún no tiene franjas. Haga clic en una brecha roja o use «Unir dos parches».</p>`;
    const unidas = base.r.redes - x.r.redes;
    const iic = gananciaPct(x, base);
    const aviso = [];
    if (x.ef < 0.999) aviso.push(`Con los anchos elegidos, la efectividad supuesta de los enlaces es del ${number(x.ef * 100, 0)} %; la ganancia ajustada sería de ${number(iic * x.ef, 1)} %.`);
    if (x.cruzan) aviso.push(`${x.cruzan} enlace(s) cruzan agua o zonas construidas: revise si son viables.`);
    return `${aviso.length ? `<p class="rs-warn">${aviso.join(' ')}</p>` : ''}<p><b>Propuesta ${nombre}:</b> si ${x.n} enlace(s) propuesto(s) (${hectares(x.ha, 2)} hipotéticas) llegaran a existir como bosque, la red estructural ${unidas > 0 ? `uniría ${unidas + 1} redes en una (de ${base.r.redes} a ${x.r.redes} redes)` : 'no uniría redes distintas, pero acortaría caminos dentro de una red'}; la red principal pasaría de ${hectares(base.r.red_mayor_ha, 0)} a ${hectares(x.r.red_mayor_ha, 0)} de bosque conectado y el índice de conectividad integral (IIC) ${iic >= 0 ? 'aumentaría' : 'cambiaría'} un ${number(iic, 1)} %${x.ha > 0 ? ` (${number(iic / x.ha, 2)} % por hectárea restaurada)` : ''}.</p>`;
  }
  function resultados() {
    const base = filaEscenario('actual'), A = filaEscenario('A'), B = filaEscenario('B');
    const filas = [
      ['Redes de bosque separadas <button type="button" class="rs-i" data-def="red" aria-label="Qué significa">i</button>', (x) => number(x.r.redes, 0), (x) => delta(x.r.redes, base.r.redes, 0, '', 'bajo'), 'menos es mejor'],
      ['Parches aislados', (x) => number(x.r.aislados, 0), (x) => delta(x.r.aislados, base.r.aislados, 0, '', 'bajo'), 'menos es mejor'],
      ['Bosque en la red principal', (x) => hectares(x.r.red_mayor_ha, 0), (x) => delta(x.r.red_mayor_ha, base.r.red_mayor_ha, 0, ' ha'), 'más es mejor'],
      ['% del bosque en la red principal', (x) => pct(x.r.red_mayor_pct), (x) => delta(x.r.red_mayor_pct, base.r.red_mayor_pct, 1, ' pp'), 'más es mejor'],
      ['Conectividad integral (IIC, 0–1) <button type="button" class="rs-i" data-def="iic" aria-label="Qué significa">i</button>', (x) => number(x.r.iic, 4), (x) => (base.r.iic ? delta(gananciaPct(x, base), 0, Math.abs(gananciaPct(x, base)) >= 0.1 ? 1 : 2, ' %') : '—'), `normalizada por ${st.ampliada ? 'subcuenca + margen' : 'la subcuenca'}; no comparar entre subcuencas`],
      ['Conectividad equivalente (EC) <button type="button" class="rs-i" data-def="ec" aria-label="Qué significa">i</button>', (x) => hectares(x.r.ec_ha, 0), (x) => delta(x.r.ec_ha, base.r.ec_ha, 0, ' ha'), 'comparable entre subcuencas'],
      ['Ganancia ajustada por el ancho <button type="button" class="rs-i" data-def="efectividad" aria-label="Qué significa">i</button>', (x) => (x === base ? '—' : ''), (x) => `${gpct(gananciaPct(x, base) * x.ef)}<small>efectividad ${number(x.ef * 100, 0)} %</small>`, `ancho de referencia ${$('#rs-ref').value} m`],
      ...umbralesDisponibles().map((t) => [`Ganancia con umbral ${t >= 1000 ? `${t / 1000} km` : `${t} m`}`, (x) => (x === base ? '—' : ''), (x) => (base.sens[t] ? gpct(((x.sens[t] / base.sens[t]) ** 2 - 1) * 100) : '—'), `sensibilidad al umbral${t === st.umbral ? ' (umbral de análisis)' : ''}`]),
      ['Superficie hipotética de las franjas', (x) => hectares(x.ha, 2), () => '', 'largo × ancho elegido; no es un diseño'],
    ];
    const max = Math.max(base.r.iic, A.r.iic, B.r.iic) || 1;
    const X = st.esc === 'B' ? B : A;
    const abierto = st.detalleAbierto;
    $('#rs-results').innerHTML = `
      ${window.CHCP.procedencia(st.data, 'C', st.data.territorios[st.id], '<span>Red precalculada (tipo B) recalculada en su navegador</span>')}
      <div class="rs-res-head"><h2>Detalle de la propuesta ${st.esc}</h2><button class="btn btn-s" id="rs-export" type="button">Descargar franjas (GeoJSON)</button></div>
      <details class="rs-tecnico" id="rs-tecnico"${abierto ? ' open' : ''}><summary>Indicadores técnicos, propuestas A y B <button type="button" class="rs-i" data-def="escenario" aria-label="Qué significa">i</button> y alcance del simulador</summary>
      <table class="fi-table rs-table"><thead><tr><th>Indicador</th><th>Actual</th><th${st.esc === 'A' ? ' class="on"' : ''}>Propuesta A</th><th${st.esc === 'B' ? ' class="on"' : ''}>Propuesta B</th></tr></thead><tbody>
      ${filas.map(([n, v, d, h]) => `<tr><td>${n}<small>${h}</small></td><td>${v(base)}</td><td>${v(A)} ${A.n ? d(A) : ''}</td><td>${v(B)} ${B.n ? d(B) : ''}</td></tr>`).join('')}
      </tbody></table>
      ${umbralesDisponibles().length < UMBRALES.length ? `<p class="rs-note">La sensibilidad con umbral de 1 km y el margen exterior estarán disponibles ${window.CHCP.pendiente('tras')}.</p>` : ''}
      <div class="rs-bars">${[['Actual', base, '#90a4ae'], ['A', A, '#43a047'], ['B', B, '#1e88e5']].map(([n, x, c]) => `<div><span>IIC ${n}</span><i><b style="width:${x.r.iic / max * 100}%;background:${c}"></b></i></div>`).join('')}</div>
      ${lectura('A', base, A)}${lectura('B', base, B)}
      <div class="rs-niveles"><b>Qué mide y qué no mide este simulador</b><ul>
        <li><span class="ok">Sí</span> <b>Conexión matemática:</b> agrega un enlace entre dos parches en el grafo (umbral ${number(st.umbral, 0)} m, distancias en UTM 17N)${st.ampliada ? `, incluido el bosque hasta ${number(st.geo.red.margen_m, 0)} m fuera de la subcuenca, con cada parche completo aunque cruce la divisoria` : ''}.</li>
        <li><span class="ok">Sí</span> <b>Sensibilidad al umbral:</b> la ganancia se recalcula con ${umbralesDisponibles().map((t) => (t >= 1000 ? '1 km' : `${t} m`)).join(', ')}; una prioridad es robusta si se mantiene en todos.</li>
        <li><span class="mid">Supuesto</span> <b>Efectividad según el ancho:</b> un enlace más angosto que ${$('#rs-ref').value} m rinde en proporción a su ancho; es un supuesto para no favorecer franjas que serían casi todo borde.</li>
        <li><span class="ok">Sí</span> <b>Cambio estructural de la red:</b> redes, parches aislados e IIC recalculados con la misma fórmula del motor.</li>
        <li><span class="mid">Aproximado</span> <b>Superficie hipotética:</b> largo entre vértices × ancho elegido; no es un polígono de restauración ni considera tenencia, costos o viabilidad, y no se suma al hábitat.</li>
        <li><span class="no">No</span> <b>Conectividad ecológica potencial para especies:</b> requiere resistencias y distancias de dispersión justificadas.</li>
        <li><span class="no">No</span> <b>Conectividad funcional demostrada:</b> requiere evidencia de movimiento (telemetría, cámaras, genética).</li>
        <li><span class="no">No</span> <b>Restauración efectiva:</b> un enlace propuesto no es bosque restaurado.</li>
        <li><span class="mid">Base</span> <b>Bosque de partida:</b> categoría SINIA 2021 «Bosques y Otras Tierras Boscosas». Según el raster detallado 2021 de MiAMBIENTE, en la cuenca esa categoría incluye unas 7 845 ha de plantaciones y 2 793 ha de rastrojo además del bosque natural y secundario; las rutas al corredor las distinguen cuando la capa detallada está disponible. ${textoValidacion()}</li>
        <li><span class="mid">Supuesto</span> <b>Preferencia ribereña:</b> ${$('#rs-rios').checked ? `activa; ordena las sugerencias multiplicando su puntaje por (1 + ${PESO_RIBERA} × fracción ribereña). No cambia el IIC ni la EC de esta tabla.` : 'desactivada; las sugerencias se ordenan solo por ganancia de IIC por hectárea.'}</li></ul></div>
      </details>`;
    $('#rs-export').addEventListener('click', exportar);
    $('#rs-tecnico').addEventListener('toggle', (e) => { st.detalleAbierto = e.target.open; });
    resumen(base, X, B.n && A.n ? (st.esc === 'B' ? A : B) : null);
  }
  /** Banda de arriba del mapa: lo primero que se lee. Frase, cifras grandes y el siguiente paso hacia el corredor. */
  function resumen(base, x, otra) {
    if (!base) { base = filaEscenario('actual'); x = filaEscenario(st.esc); const o = filaEscenario(st.esc === 'B' ? 'A' : 'B'); otra = x.n && o.n ? o : null; }
    const siguiente = st.tarea === 'red' && x.n
      ? '<button class="btn rs-siguiente" type="button" id="rs-siguiente">Siguiente: llevar esta red al Corredor Mesoamericano</button>' : '';
    const comparar = otra ? `<p class="rs-comparar">Propuesta ${st.esc === 'B' ? 'A' : 'B'}: ${number(otra.r.redes, 0)} redes, conectividad +${gpct(gananciaPct(otra, base))}, ${hectares(otra.ha, 1)}. Cambie de propuesta en «Sus franjas» para verla en el mapa.</p>` : '';
    $('#rs-resumen').innerHTML = `<div class="rs-res-top"><span class="rs-res-et">Propuesta ${st.esc}${st.tarea === 'finca' ? ' en su finca' : ''}</span>${siguiente}</div>
      ${titular(base, x)}${kpis(base, x)}${comparar}
      <p class="rs-partida">Es un punto de partida, no un diseño final: ajústelo con lo que usted sabe del terreno (tenencia, uso, acceso). Puede quitar franjas, añadir otras con un clic en una línea roja o cambiar su ancho.</p>`;
    $('#rs-siguiente')?.addEventListener('click', () => { tarea('corredor'); document.getElementById('rs-map').scrollIntoView?.({ block: 'center' }); });
    animarKpis();
  }
  /** Una frase que responde «¿qué gano?» con las cifras del escenario activo. */
  function titular(base, x) {
    if (!x.n) return `<p class="rs-titular">Hoy el bosque de la subcuenca forma <b>${number(base.r.redes, 0)} ${base.r.redes === 1 ? 'red' : 'redes separadas'}</b> y la red principal reúne el <b>${pct(base.r.red_mayor_pct, 0)}</b> del bosque. ${st.tarea === 'corredor' ? 'Haga clic en un parche del mapa para ver sus rutas al corredor.' : 'Pulse «Sugerirme dónde restaurar» o haga clic en una línea roja del mapa.'}</p>`;
    const unidas = base.r.redes - x.r.redes, g = gananciaPct(x, base);
    return `<p class="rs-titular">Con <b>${x.n} franja${x.n > 1 ? 's' : ''}</b> (${hectares(x.ha, 1)}), ${unidas > 0 ? `<b>${unidas + 1} redes de bosque quedarían unidas en una</b>` : 'no se unirían redes distintas, pero se acortarían caminos dentro de una red'} y la conectividad del bosque subiría un <b>${gpct(g)}</b>${x.ef < 0.999 ? ` (${gpct(g * x.ef)} ajustada por el ancho)` : ''}.${x.cruzan ? ` <span class="rs-down">${x.cruzan} franja(s) cruzan agua o zona construida.</span>` : ''}</p>`;
  }
  /** Parche mayor de la red principal dentro de la subcuenca, con el escenario activo aplicado. */
  function parcheMayorRedPrincipal() {
    const r = R.analizar(st.areas, enlaces(st.esc), st.paisaje);
    const ids = [...st.objetivo].filter((id) => st.areas.has(id) && r.red.get(id) === 0);
    const pool = ids.length ? ids : [...st.objetivo].filter((id) => st.areas.has(id));
    return pool.length ? pool.reduce((a, b) => (st.areas.get(b) > st.areas.get(a) ? b : a)) : null;
  }
  /** Redes del estado actual (sin franjas) y superficie de bosque de cada una, para explicar cada franja. */
  function redesActuales() {
    if (st.redesBase?.aristas === st.aristas) return st.redesBase;
    const r = R.analizar(st.areas, st.aristas, st.paisaje), ha = new Map();
    for (const [id, red] of r.red) ha.set(red, (ha.get(red) || 0) + (st.areas.get(id) || 0));
    st.redesBase = { aristas: st.aristas, red: r.red, ha };
    return st.redesBase;
  }
  /** «Por qué aquí»: razones en palabras simples para una brecha o franja. */
  function porQue(c) {
    const b = redesActuales(), ra = b.red.get(c.a), rb = b.red.get(c.b), out = [];
    if (ra !== rb) {
      const [m, n] = [ra, rb].sort((x, y) => b.ha.get(y) - b.ha.get(x));
      out.push(m === 0 ? `suma <b>${hectares(b.ha.get(n), 0)}</b> de bosque aislado a la red principal` : `une dos redes de bosque de ${hectares(b.ha.get(m), 0)} y ${hectares(b.ha.get(n), 0)}`);
    } else out.push('acorta el camino entre dos partes de una misma red');
    const cr = st.cruces.get(clave(c.a, c.b)), tz = st.trazos.get(clave(c.a, c.b));
    if (tz && !tz.sin_paso) {
      out.push(`sigue el terreno: <b>${number(metros(c), 0)} m a restaurar</b>${tz.por_bosque_m > 0 ? ` y ${number(tz.por_bosque_m, 0)} m por bosque que ya existe` : ''}, en ${tz.tramos.filter((t) => t.fuera).length || 1} tramo${tz.tramos.filter((t) => t.fuera).length > 1 ? 's' : ''}`);
      if (tz.restaurar_m > 0) out.push(`lo que hay que restaurar es ${textoComposicion(tz.composicion, 0, '%', 2)} (SINIA 2021${st.cob?.detalle ? ' detallado' : ''})`);
      if (tz.rastrojo_m > 0) out.push(`${number(tz.rastrojo_m, 0)} m son rastrojo: la regeneración natural asistida suele ser la opción más barata`);
      if (tz.regenera2023_m > 0) out.push(`${number(tz.regenera2023_m, 0)} m ya aparecen como bosque en el mapa oficial 2023: posible regeneración, a confirmar en campo`);
      if (tz.agua_m > 0 || tz.construido_m > 0) out.push(`cruza ${[tz.agua_m > 0 && `${number(tz.agua_m, 0)} m de río`, tz.construido_m > 0 && `${number(tz.construido_m, 0)} m de camino o zona construida`].filter(Boolean).join(' y ')}: se atraviesa, no se restaura`);
      if (tz.bosque_no2023_m > 0) out.push(`<b class="rs-down">${number(tz.bosque_no2023_m, 0)} m del bosque que usa no aparecen en el mapa 2023: verificar</b>`);
    } else {
      out.push(`${number(c.d, 0)} m sin bosque en línea recta (el trazado sobre el terreno se calcula al cargar la cobertura)`);
      if (cr?.fuera_m > 0) out.push(`pasa por ${textoComposicion(cr.composicion, 0, '%', 2)} (cobertura 2021)`);
    }
    const rio = textoRio(c.rio || riberena(c, cr));
    if (rio) out.push(rio);
    const ev = c.robustez ? c : st.evaluados.find((e) => clave(e.a, e.b) === clave(c.a, c.b));
    if (ev?.robustez === 'robusta') out.push('sigue entre las mejores con 250 m, 500 m y 1 km de distancia');
    if (tz?.sin_paso) out.push('<b class="rs-down">no hay paso sin cruzar un lago o una zona urbana</b>');
    else if (!tz && cr?.problema) out.push(`<b class="rs-down">ojo: cruza ${esc(textoCruce(cr))}</b>`);
    return out;
  }
  /** Ruta al corredor desde el parche mayor de la red principal (con las franjas de la propuesta activa). */
  function rutasDeLaRedPrincipal() {
    const id = parcheMayorRedPrincipal();
    if (id != null) rutasDesde(id, { titulo: 'de la red principal', etiqueta: `<b>la red principal</b> (parche #${id})` });
  }
  /** Cifras grandes de la propuesta activa frente al estado actual, y del tramo hasta el corredor si ya se calculó. */
  function kpis(base, x) {
    const k = (id, titulo, v, d, suf, nota, mejora, def) => `<div class="rs-kpi${mejora ? ' mejora' : ''}"><span>${titulo}${def ? ` <button type="button" class="rs-i" data-def="${def}" aria-label="Qué significa">i</button>` : ''}</span><strong data-k="${id}" data-v="${v}" data-d="${d}" data-suf="${suf}">${number(v, d)}${suf}</strong><small>${nota}</small></div>`;
    const g = x.n ? gananciaPct(x, base) : 0;
    return `<div class="rs-kpis">
      ${k('redes', 'Redes de bosque separadas', x.r.redes, 0, '', x.n ? `hoy ${number(base.r.redes, 0)}` : 'estado actual', x.n && x.r.redes < base.r.redes, 'red')}
      ${k('principal', 'Bosque en la red principal', x.r.red_mayor_pct, 1, ' %', x.n ? `hoy ${pct(base.r.red_mayor_pct, 1)}` : hectares(base.r.red_mayor_ha, 0), x.n && x.r.red_mayor_pct > base.r.red_mayor_pct + 0.05, null)}
      ${k('iic', 'Mejora de la conectividad', g, Math.abs(g) >= 0.1 || !g ? 1 : 2, ' %', 'índice integral (IIC)', g > 0, 'iic')}
      ${k('ha', 'Superficie a restaurar', x.ha, x.ha >= 10 ? 0 : 1, ' ha', x.n ? `${x.n} franja${x.n > 1 ? 's' : ''}, hipotética${x.n > 1 ? 's' : ''}` : 'sin franjas', false, 'franja')}
      ${kpiRuta(k)}
    </div>`;
  }
  function kpiRuta(k) {
    const u = st.rutas.ultimo;
    if (!u || st.tarea === 'red') return '';
    const alc = u.rutas.filter((r) => r.alcanzable), dentro = alc.find((r) => r.dentro), mejor = alc.find((r) => !r.dentro);
    if (dentro) return `<div class="rs-kpi rs-kpi-ruta"><span>Hasta el Mesoamericano</span><strong>0 km</strong><small>ya dentro del tramo ${esc(dentro.tramo.nombre)}</small></div>`;
    if (!mejor) return '<div class="rs-kpi rs-kpi-ruta"><span>Hasta el Mesoamericano</span><strong>—</strong><small>sin ruta en el área evaluada</small></div>';
    const fuera = mejor.resumen.fuera_bosque_km, ancho = Number($('#rs-ancho').value || 100);
    if (fuera < 0.005) return `<div class="rs-kpi rs-kpi-ruta"><span>Hasta el Mesoamericano, fuera del bosque</span><strong>0 km</strong><small>la ruta de ${number(mejor.resumen.longitud_km, 1)} km al tramo ${esc(mejor.tramo.nombre)} va toda por bosque: conviene protegerla</small></div>`;
    return k('ruta', 'Hasta el Mesoamericano, fuera del bosque', fuera, fuera >= 1 ? 1 : 2, ' km', `unas ${hectares(fuera * 1000 * ancho / 10_000, 1)} con franjas de ${ancho} m; ruta de ${number(mejor.resumen.longitud_km, 1)} km al tramo ${esc(mejor.tramo.nombre)}`, false, null).replace('rs-kpi"', 'rs-kpi rs-kpi-ruta"');
  }
  /** Las cifras cuentan desde el valor anterior: el cambio se ve, no solo se lee. */
  function animarKpis() {
    const prev = st.kpiPrev || {};
    const nuevos = {};
    const quieto = matchMedia('(prefers-reduced-motion: reduce)').matches;
    $$('#rs-resumen [data-k]').forEach((el) => {
      const v = Number(el.dataset.v), d = Number(el.dataset.d), suf = el.dataset.suf, k = el.dataset.k;
      nuevos[k] = v;
      const v0 = prev[k];
      if (quieto || v0 == null || Math.abs(v0 - v) < 10 ** -d) return;
      const t0 = performance.now(), dur = 700;
      const paso = (t) => {
        const u = Math.min(1, (t - t0) / dur), e = 1 - (1 - u) ** 3;
        el.textContent = `${number(v0 + (v - v0) * e, d)}${suf}`;
        if (u < 1) requestAnimationFrame(paso);
      };
      requestAnimationFrame(paso);
    });
    st.kpiPrev = nuevos;
  }
  function lista() {
    const s = st.escenarios[st.esc];
    $('#rs-list').innerHTML = s.length ? s.map((x, i) => { const ef = efectividad(x.ancho); return `<li class="rs-franja"><span class="rs-num">${i + 1}</span><div><b>Franja ${i + 1}</b> <small>${number(metros(x), 0)} m a restaurar × ${x.ancho} m, ${hectares(haFranja(x), 2)}${ef < 0.999 ? `, efectividad ${number(ef * 100, 0)} %` : ''}, parches #${x.a} y #${x.b}</small><span class="rs-porque-t">Por qué aquí</span><ul class="rs-porque">${porQue(x).map((t) => `<li>${t}</li>`).join('')}</ul></div><button type="button" data-i="${i}" aria-label="Quitar la franja ${i + 1}">×</button></li>`; }).join('') + `<li class="rs-total"><span>Total</span><small>${hectares(haRestaurada(st.esc), 2)}</small></li>` : `<li class="rs-empty">Aún no hay franjas en la propuesta ${st.esc}.</li>`;
    $$('#rs-list [data-i]').forEach((b) => b.addEventListener('click', () => { st.escenarios[st.esc].splice(Number(b.dataset.i), 1); actualizar(); }));
  }
  function textoCruce(cr) {
    const partes = [];
    if (cr.agua_m >= cr.minimo_m) partes.push(`${number(cr.agua_m, 0)} m de agua`);
    if (cr.construido_m >= cr.minimo_m) partes.push(`${number(cr.construido_m, 0)} m de zona construida`);
    return partes.join(' y ');
  }
  function textoValidacion() {
    const v = st.validacion, oficial = '';
    if (!v) return `Su exactitud en la cuenca no se ha evaluado: la evaluación preliminar con imágenes satelitales se hizo sobre la señal de pérdida del geoportal, no sobre esta cobertura (ver Metodología).${oficial}`;
    if (v.estado === 'completa') return `Validación independiente completa (${v.interpretados} puntos).${oficial}`;
    return `Validación independiente ${v.estado === 'preliminar' ? 'preliminar' : 'sin interpretar'} (${v.interpretados} de ${v.total_puntos} puntos): su exactitud en la cuenca todavía no está evaluada.${oficial}`;
  }
  /** Evalúa cada candidato: ganancia exacta por umbral, efectividad, cruces y robustez. */
  function evaluar() {
    const ancho = Number($('#rs-ancho').value), ef = efectividad(ancho);
    const ts = umbralesDisponibles();
    const excluir = $('#rs-excluir').checked;
    const conRios = $('#rs-rios').checked;
    const soloFinca = filtroFinca();
    const ev = st.candidatos.map((c) => {
      const ha = haFranja(c, ancho);
      const ganancia = Object.fromEntries(ts.map((t) => { const red = redUmbral(t); const g = R.gananciaEnlace(red, c.a, c.b); return [t, g == null || !red.numerador ? null : g / red.numerador * 100]; }));
      const cr = st.cruces.get(clave(c.a, c.b));
      const rio = riberena(c, cr);
      const por_ha = ha > 0 && ganancia[st.umbral] != null ? ganancia[st.umbral] * ef / ha : 0;
      const peso = conRios ? 1 + PESO_RIBERA * rio.f : 1;
      return { ...c, ha, efectividad: ef, ganancia, cruce: cr, excluido: Boolean(excluir && (st.trazos.get(clave(c.a, c.b))?.sin_paso || (!st.trazos.has(clave(c.a, c.b)) && cr?.problema))), fuera_finca: soloFinca && !tocaFinca(c), rio, peso, por_ha, puntaje: por_ha * peso };
    });
    const validos = ev.filter((c) => !c.excluido && !c.fuera_finca);
    const top = Math.max(3, Math.min(10, Math.ceil(validos.length * 0.25)));
    for (const t of ts) {
      validos.filter((c) => c.ganancia[t] > 0).sort((x, y) => y.ganancia[t] / y.ha - x.ganancia[t] / x.ha).forEach((c, k) => { c.rango = c.rango || {}; c.rango[t] = k + 1; });
    }
    for (const c of validos) {
      const r = ts.map((t) => c.rango?.[t]);
      c.robustez = r.every((x) => x && x <= top) ? 'robusta' : r.some((x) => x && x <= top) ? 'depende del umbral' : 'baja';
    }
    st.evaluados = ev.sort((x, y) => y.puntaje - x.puntaje);
    return st.evaluados;
  }
  /** Relación de una brecha con ríos y quebradas: fracción ribereña f (0–1), nombre del cauce y metros de orilla sin bosque. */
  function riberena(c, cr) {
    const rios = st.rios?.features || [];
    const medio = [(c.linea[0][0] + c.linea[1][0]) / 2, (c.linea[0][1] + c.linea[1][1]) / 2];
    const cauce = rios.length ? rios.find((f) => R.cercaDeLineas(medio, [f], RADIO_RIO_M)) : null;
    const nombre = cauce ? (cauce.properties.nombre || '') : '';
    const t = st.trazos.get(clave(c.a, c.b));
    if (t && !t.sin_paso) {
      const orillaT = t.ribera_m >= (st.malla?.paso || 30) ? t.ribera_m : 0;
      return { f: t.restaurar_m > 0 ? Math.min(1, orillaT / t.restaurar_m) : 0, cerca: Boolean(cauce) || orillaT > 0, nombre, orilla_m: orillaT };
    }
    const orilla = cr && cr.ribera_m >= (cr.minimo_m || 30) ? cr.ribera_m : 0;
    let f = 0;
    if (st.cob?.ribera && cr) f = cr.fuera_m > 0 ? Math.min(1, orilla / cr.fuera_m) : 0;
    else if (cauce) f = 0.5; // sin la franja ribereña del IGNTG: solo la cercanía al cauce
    return { f, cerca: Boolean(cauce), nombre, orilla_m: orilla };
  }
  function textoRio(rio) {
    if (!rio || (!rio.cerca && !rio.orilla_m)) return '';
    const cauce = rio.nombre ? esc(rio.nombre) : 'un río o quebrada';
    return rio.orilla_m ? `restaura ${number(rio.orilla_m, 0)} m de orilla de ${cauce}` : `junto a ${cauce}`;
  }
  /** En la tarea «Trabajar con mi finca», las sugerencias pueden limitarse a brechas que tocan el polígono. */
  const filtroFinca = () => st.tarea === 'finca' && Boolean(mio.geo) && $('#rs-dentro').checked;
  function tocaFinca(c) {
    const tz = st.trazos.get(clave(c.a, c.b));
    if (tz?.linea?.length) return tz.linea.some(([lat, lon]) => R.puntoEnPoligono([lon, lat], mio.geo));
    const [[x0, y0], [x1, y1]] = c.linea;
    for (let k = 0; k <= 10; k += 1) if (R.puntoEnPoligono([x0 + (x1 - x0) * k / 10, y0 + (y1 - y0) * k / 10], mio.geo)) return true;
    return false;
  }
  function prioridades() {
    const ev = evaluar();
    const lista = ev.filter((c) => !c.excluido && !c.fuera_finca && c.por_ha > 0).slice(0, 6);
    const excluidos = ev.filter((c) => c.excluido).length;
    const corr = st.territory.corridors?.features || [];
    const conRios = $('#rs-rios').checked;
    const ts = umbralesDisponibles();
    const ef = efectividad(Number($('#rs-ancho').value));
    $('#rs-prior-nota').innerHTML = `<span>Las brechas que más mejoran la conectividad por cada hectárea restaurada${conRios ? ', con preferencia por las que siguen un río o quebrada' : ''}${filtroFinca() ? ', solo las que tocan su polígono' : ''}. Haga clic en una para añadirla.</span> <span class="rs-prior-tec">Ordenadas por ganancia de conectividad (IIC) por hectárea, ajustada por el ancho${ef < 0.999 ? ` (efectividad ${number(ef * 100, 0)} %: un ancho de ${$('#rs-ref').value} m rinde más por hectárea)` : ''}. Robusta <button type="button" class="rs-i" data-def="robusta" aria-label="Qué significa">i</button> = entre las primeras con ${ts.map((t) => (t >= 1000 ? '1 km' : `${t} m`)).join(', ')}.${excluidos ? ` ${excluidos} brecha(s) excluida(s) por cruzar agua o zonas construidas.` : ''}${conRios ? ` Preferencia ribereña activa: puntaje de orden × (1 + ${PESO_RIBERA} × fracción del tramo sin bosque que es orilla sin bosque); la ganancia mostrada no cambia.` : ''}${filtroFinca() ? ' Solo brechas que tocan su polígono.' : ''}${st.cob === null ? ' Comprobando cruces sobre agua…' : ''}</span>`;
    $('#rs-prior').innerHTML = lista.length ? lista.map((c) => {
      const medio = [(c.linea[0][0] + c.linea[1][0]) / 2, (c.linea[0][1] + c.linea[1][1]) / 2];
      const etiquetas = [];
      const enCorr = corr.find((f) => R.puntoEnPoligono(medio, f.geometry));
      if (enCorr) etiquetas.push(`corredor ${enCorr.properties.categoria_etiqueta || ''}`.trim());
      if (!st.objetivo.has(c.a) || !st.objetivo.has(c.b)) etiquetas.push('enlaza con el margen exterior');
      const rangos = ts.map((t) => `<span title="Puesto con umbral ${t} m">${t >= 1000 ? '1 km' : `${t} m`}: ${c.rango?.[t] ? `${c.rango[t]}º` : '—'}</span>`).join('');
      return `<li><button type="button" data-a="${c.a}" data-b="${c.b}"><b>#${c.a} ↔ #${c.b} <small>${number(metros(c), 0)} m a restaurar, ${hectares(c.ha, 2)}</small></b><span>Conectividad +${gpct(c.ganancia[st.umbral])}, ${number(c.por_ha, c.por_ha >= 0.1 ? 2 : 3)} % por ha${c.peso > 1.001 ? `, preferencia ribereña ×${number(c.peso, 2)}` : ''} <i class="rs-rob rs-rob-${c.robustez === 'robusta' ? 'ok' : c.robustez === 'baja' ? 'no' : 'mid'}">${c.robustez}</i></span><span class="rs-rangos">${rangos}</span><span class="rs-porque-c">${porQue(c).slice(0, 2).join('; ')}</span>${textoRio(c.rio) ? `<span class="rs-pista">${textoRio(c.rio)}</span>` : ''}${etiquetas.length ? `<em>${etiquetas.map(esc).join(', ')}</em>` : ''}</button></li>`;
    }).join('') : `<li class="rs-empty">${filtroFinca() ? 'Ninguna brecha candidata toca su polígono. Desmarque «Sugerir solo brechas que tocan mi polígono» para ver las de toda la subcuenca.' : 'No hay brechas candidatas válidas: el bosque ya forma una sola red, los parches están demasiado lejos o las brechas cruzan agua o zonas construidas.'}</li>`;
    $('#rs-sugerir').disabled = !lista.length || Boolean(st.trazando);
    $('#rs-sugerir').textContent = st.trazando ? 'Trazando las franjas sobre el terreno…' : 'Sugerirme dónde restaurar';
    if (!lista.length && filtroFinca()) $('#rs-sugerir-nota').innerHTML = 'Ninguna brecha de la red de la subcuenca toca su polígono. Los enlaces de menor costo entre sus polígonos y con el bosque principal están en la tabla bajo el mapa, con los metros que habría que restaurar.';
    $$('#rs-prior [data-a]').forEach((b) => b.addEventListener('click', () => {
      const c = st.candidatos.find((x) => x.a === Number(b.dataset.a) && x.b === Number(b.dataset.b));
      if (c) { agregar(c); st.map.fitBounds(L.latLngBounds(c.linea.map(([x, y]) => [y, x])).pad(2)); }
    }));
    $('#rs-plan').innerHTML = '';
  }
  /** Plan secuencial (voraz): cada paso considera la red ya modificada por los anteriores. */
  function plan() {
    const ancho = Number($('#rs-ancho').value);
    const pasos = pasosPlan();
    if (!pasos.length) { $('#rs-plan').innerHTML = '<p class="rs-note">No hay enlaces que mejoren la red.</p>'; return; }
    $('#rs-plan').innerHTML = `<ol class="rs-plan-l">${pasos.map((x) => `<li><b>#${x.a} ↔ #${x.b}</b><small>${number(x.d, 0)} m, +${gpct(x.ganancia_pct)} IIC, acumulado +${gpct(x.acumulado_pct)} con ${hectares(x.ha_acumuladas, 2)}</small></li>`).join('')}</ol>
      <p class="rs-note">Cada paso elige el mejor enlace dado lo ya restaurado, así que tiene en cuenta que dos enlaces pueden reforzarse o volverse redundantes. Es una heurística voraz: no garantiza la combinación óptima.${$('#rs-rios').checked ? ' Con la preferencia ribereña, el orden pondera la orilla restaurada; las ganancias mostradas son las de IIC sin ponderar.' : ''}</p>
      <button class="btn btn-s" type="button" id="rs-plan-usar">Usar este plan en la propuesta ${st.esc}</button>`;
    $('#rs-plan-usar').addEventListener('click', () => {
      st.escenarios[st.esc] = pasos.map((x) => ({ a: x.a, b: x.b, d: x.d, linea: x.linea, tipo: x.tipo, ancho }));
      actualizar();
    });
  }
  /** Plan voraz de hasta 8 enlaces con los mismos filtros y preferencias que las sugerencias. */
  function pasosPlan() {
    const ancho = Number($('#rs-ancho').value);
    const cand = (st.evaluados.length ? st.evaluados : evaluar()).filter((c) => !c.fuera_finca).map((c) => ({ ...c, efectividad: efectividad(ancho) }));
    return R.planVoraz(st.areas, st.aristas, cand, { pasos: 8 });
  }
  /** «Sugerirme dónde restaurar»: arma el plan y lo pone en el escenario activo, listo para editar. */
  function sugerir() {
    if (!st.areas) return;
    const ancho = Number($('#rs-ancho').value);
    // Se detiene cuando una franja más aportaría menos de la décima parte que la primera:
    // la sugerencia muestra dónde rinde la restauración, no gasta hectáreas en ganancias marginales.
    const todos = pasosPlan();
    const pasos = todos.filter((x) => x.ganancia_pct >= todos[0].ganancia_pct * CORTE_SUGERENCIA);
    const nota = $('#rs-sugerir-nota');
    if (!pasos.length) { nota.innerHTML = 'No hay franjas que mejoren la red con los criterios actuales.'; return; }
    st.escenarios[st.esc] = pasos.map((x) => ({ a: x.a, b: x.b, d: x.d, linea: x.linea, tipo: x.tipo, ancho }));
    actualizar();
    const ult = pasos[pasos.length - 1];
    const omitidas = todos.length - pasos.length;
    const conRio = pasos.filter((x) => x.rio?.f > 0 || x.rio?.cerca).length;
    nota.innerHTML = `Se añadieron <b>${pasos.length} franja${pasos.length > 1 ? 's' : ''}</b> (${hectares(ult.ha_acumuladas, 1)}) que suben la conectividad un <b>${gpct(ult.acumulado_pct)}</b>${conRio ? `; ${conRio === 1 ? 'una sigue' : `${conRio} siguen`} un río o quebrada` : ''}. ${omitidas ? ` Se omitieron ${omitidas} franja${omitidas > 1 ? 's' : ''} que aportarían menos de la décima parte que la primera (véalas en «Ver el plan de 8 enlaces paso a paso»).` : ''} Quite las que no le convengan con la × de la lista, o haga clic en otra línea roja para añadirla.`;
    const ll = pasos.flatMap((x) => x.linea.map(([lon, lat]) => [lat, lon]));
    if (ll.length) st.map.fitBounds(L.latLngBounds(ll).pad(0.25));
  }
  function actualizar() { dibujar(); lista(); resultados(); guardarHash(); }
  function exportar() {
    const features = ['A', 'B'].flatMap((s) => st.escenarios[s].map((x) => ({ type: 'Feature', properties: ((t) => ({ propuesta: s, parche_a: x.a, parche_b: x.b, distancia_recta_m: Math.round(x.d), recorrido_m: t?.total_m ?? null, a_restaurar_m: Math.round(metros(x)), por_bosque_existente_m: t?.por_bosque_m ?? null, orilla_m: t?.ribera_m ?? null, rastrojo_m: t?.rastrojo_m ?? null, bosque_en_2023_m: t?.regenera2023_m ?? null, ancho_m: x.ancho, superficie_ha: Number(haFranja(x).toFixed(3)), trazado: t?.linea ? 'menor costo de restauracion sobre la cobertura' : 'linea recta (sin cobertura)' }))(st.trazos.get(clave(x.a, x.b))), geometry: { type: 'LineString', coordinates: ((t) => (t?.linea?.length > 1 ? t.linea.map(([lat, lon]) => [lon, lat]) : x.linea))(st.trazos.get(clave(x.a, x.b))) } })));
    const blob = new Blob([JSON.stringify({ type: 'FeatureCollection', name: `restauracion_${st.id}`, features }, null, 1)], { type: 'application/geo+json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `escenarios_restauracion_${st.id}.geojson`; a.click(); URL.revokeObjectURL(a.href);
  }


  // ---------------------------------------------------------------- rutas al Corredor Mesoamericano
  // Tipo C: rutas de menor costo calculadas en el navegador sobre los rasters de cobertura
  // precalculados de toda la cuenca (ver rutas_corredor.js para el modelo de resistencia).
  const MAX_LADO_RUTAS = 1600;
  function cargarImagen(url) {
    return new Promise((ok, mal) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => mal(new Error(url)); im.src = url; });
  }
  async function bytes(url) {
    const im = await cargarImagen(url);
    const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight;
    const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(im, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const out = new Uint8Array(c.width * c.height);
    for (let i = 0; i < out.length; i += 1) out[i] = d[i * 4];
    return { v: out, w: c.width, h: c.height };
  }
  const tramosMeso = () => (st.territory.corridors?.features || []).filter((f) => f.properties.es_mesoamericano || /mesoamericano/i.test(f.properties.nombre || ''));
  const nombreTramo = (f) => String(f.properties.nombre || '').replace(/^Corredor biol[oó]gico mesoamericano\s*/i, '').replace(/^./, (c) => c.toUpperCase()) || 'Tramo';

  /**
   * Lee y combina las capas de cobertura de una malla precalculada (EPSG:3857): SINIA 2021
   * general y detallado, JRC 2025, ESRI 2024 y la banda ribereña del IGNTG remuestreada a la
   * misma malla. `clase` es la clasificación completa que usan los cruces, la composición y las rutas.
   */
  async function leerCapas(id, m) {
    const leer = (c) => (m.valores.includes(c) ? bytes(mapFile(id, `${c}.v.png`)).catch(() => null) : Promise.resolve(null));
    const hidro = Promise.all([
      fetch(window.CHCP.hidroFile('riparia_igntg.json')).then((r) => (r.ok ? r.json() : null)),
      bytes(window.CHCP.hidroFile('riparia_igntg.v.png')),
    ]).catch(() => [null, null]);
    const [sinia, jrc, esri, detalle, [metaRib, rib]] = await Promise.all([...['sinia_2021', 'jrc_2025', 'esri_2024', 'sinia_2021_detalle'].map(leer), hidro]);
    if (!sinia) throw new Error('No se pudo leer la cobertura SINIA 2021.');
    const w = sinia.w, h = sinia.h, ok = (x) => (x && x.w === w && x.h === h ? x.v : null);
    // La banda ribereña del IGNTG solo existe dentro de la cuenca; fuera queda sin ribera.
    const ribera = metaRib && rib ? RC.remuestrear(rib.v, metaRib.limites, rib.w, rib.h, m.limites, w, h) : null;
    const capas = { sinia: sinia.v, jrc: ok(jrc), esri: ok(esri), detalle: ok(detalle), ribera };
    const { clase } = RC.superficie(capas, w * h);
    return { m, w, h, ...capas, clase, metaRib, ribOriginal: rib };
  }

  let capasPromesa = null;
  /** Capas de la cuenca (malla de los mapas precalculados de la CHCP). */
  function capasCuenca() {
    if (capasPromesa) return capasPromesa;
    capasPromesa = (async () => {
      const m = st.data.territorios.chcp?.mapas;
      if (!m?.valores?.includes('sinia_2021')) throw new Error('La cuenca todavía no tiene los mapas de cobertura precalculados.');
      return leerCapas('chcp', m);
    })();
    capasPromesa.catch(() => { capasPromesa = null; });
    return capasPromesa;
  }

  let entornoPromesa = null;
  /**
   * Capas de la cuenca más su entorno (15 km alrededor, la extensión de los assets SINIA), para
   * que una ruta pueda salir de la cuenca y llegar al tramo del Corredor Mesoamericano más
   * cercano. Si el entorno todavía no está precalculado, se usan las capas de la cuenca.
   */
  function capasEntorno() {
    if (entornoPromesa) return entornoPromesa;
    entornoPromesa = (async () => {
      const m = await fetch(mapFile('entorno', 'meta.json')).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      if (!m?.valores?.includes('sinia_2021')) return { ...(await capasCuenca()), margen_m: 0 };
      try { return { ...(await leerCapas('entorno', m)), margen_m: m.margen_m || 0 }; } catch { return { ...(await capasCuenca()), margen_m: 0 }; }
    })();
    entornoPromesa.catch(() => { entornoPromesa = null; });
    return entornoPromesa;
  }

  // ---- composición: qué cobertura ocupa lo que corta un corredor
  const leyendaDetalle = () => new Map((st.data.leyendas_valores?.sinia_2021_detalle || []).map((x) => [x.codigo, x]));
  const NOMBRE_CLASE = { regeneracion: 'Regeneración o rastrojo', otras_tierras: 'Otras tierras (sin detalle de uso)', construido: 'Zona construida', agua: 'Agua', ribera_sin_bosque: 'Ribera sin bosque (sin detalle de uso)' };
  function etiquetaCodigo(cod) {
    const x = leyendaDetalle().get(Number(cod));
    if (!x) return null;
    // Verificadas: nombre oficial. El resto ya lleva en su etiqueta «Código N · …» y su estado.
    return x.verificada ? x.categoria : x.categoria || `Código ${x.codigo} (sin verificar)`;
  }
  /** Texto con las principales coberturas de una composición { código o clase: metros|km }. */
  function textoComposicion(comp, total, unidad = '%', max = 3) {
    const filas = Object.entries(comp).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
    if (!filas.length) return '';
    const suma = total || filas.reduce((t, [, v]) => t + v, 0);
    return filas.slice(0, max).map(([k, v]) => {
      const nombre = etiquetaCodigo(k) || NOMBRE_CLASE[k] || k;
      return unidad === 'km' ? `${esc(nombre)} ${number(v, v >= 1 ? 1 : 2)} km` : `${esc(nombre)} ${number(v / suma * 100, 0)} %`;
    }).join(', ') + (filas.length > max ? ', …' : '');
  }

  /** Agua, zona construida, ribera y composición de lo que no es bosque a lo largo de cada brecha. */
  async function calcularCruces() {
    if (st.cob === false) return;
    let c;
    try { c = await capasCuenca(); } catch (_) { st.cob = false; return; }
    const { m, w, h, clase, detalle, esri, ribera } = c;
    const aPix = P.transformador(m.limites, w, h), pix = m.tamano_pixel_m || 30;
    st.cob = { pix, construido: Boolean(esri || detalle), detalle: Boolean(detalle), ribera: Boolean(ribera) };
    const K = RC.C;
    const medir = (linea, d) => {
      const [p, q] = linea.map(([lon, lat]) => aPix(lon, lat));
      const n = Math.max(2, Math.ceil(d / (pix / 3))), paso = d / (n + 1);
      let agua = 0, cons = 0, rib = 0;
      const comp = {};
      for (let k = 0; k <= n; k += 1) {
        const x = Math.floor(p[0] + (q[0] - p[0]) * k / n), y = Math.floor(p[1] + (q[1] - p[1]) * k / n);
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const i = y * w + x, cl = clase[i];
        if (cl === K.agua) agua += 1; else if (cl === K.construido) cons += 1;
        if (cl === K.ribera_sin_bosque) rib += 1;
        if (RC.FUERA_BOSQUE.has(cl)) {
          const cod = detalle && detalle[i] !== 255 ? detalle[i] : RC.CLASES[cl];
          comp[cod] = (comp[cod] || 0) + paso;
        }
      }
      const r = { agua_m: agua * paso, construido_m: cons * paso, ribera_m: rib * paso, minimo_m: pix, composicion: comp };
      r.fuera_m = Object.values(comp).reduce((t, v) => t + v, 0);
      // Se marca cuando cruza al menos el equivalente a un píxel completo (evita bordes de orilla).
      r.problema = r.agua_m >= pix || r.construido_m >= pix;
      return r;
    };
    for (const x of st.candidatos) if (!st.cruces.has(clave(x.a, x.b))) st.cruces.set(clave(x.a, x.b), medir(x.linea, x.d));
    for (const s of ['A', 'B']) for (const x of st.escenarios[s]) if (!st.cruces.has(clave(x.a, x.b))) st.cruces.set(clave(x.a, x.b), medir(x.linea, x.d));
    await prepararMalla(c);
    for (const x of st.candidatos) trazoDe(x);
    for (const s of ['A', 'B']) for (const x of st.escenarios[s]) trazoDe(x);
  }

  // ---------------------------------------------------------------- franjas sobre el terreno
  /** Malla de costo de restauración de la cuenca, con la segunda revisión del mapa oficial 2023. */
  async function prepararMalla(c) {
    if (st.malla?.c === c) return;
    const { m, w, h } = c;
    let cmp = null;
    try {
      const [meta, img] = await Promise.all([
        fetch(window.CHCP.cobFile('comparacion/chcp.json')).then((r) => (r.ok ? r.json() : null)),
        bytes(window.CHCP.cobFile('mapas/chcp/bosque_2021_2023.v.png')),
      ]);
      if (meta?.limites && img) cmp = RC.remuestrear(img.v, meta.limites, img.w, img.h, m.limites, w, h);
    } catch (_) { cmp = null; }
    const Rm = 6378137, [[sur, oeste], [norte, este]] = m.limites;
    const merc = (lon, lat) => [Rm * lon * Math.PI / 180, Rm * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))];
    const [mx0, my0] = merc(oeste, sur), [mx1, my1] = merc(este, norte);
    const aLonLat = (px, py) => { const x = mx0 + px / w * (mx1 - mx0), y = my1 - py / h * (my1 - my0); return [x / Rm * 180 / Math.PI, (2 * Math.atan(Math.exp(y / Rm)) - Math.PI / 2) * 180 / Math.PI]; };
    st.malla = { c, w, h, paso: m.tamano_pixel_m || 42.6, aPix: P.transformador(m.limites, w, h), aLonLat, cmp, res: FR.costos(c.clase, cmp) };
    st.trazos = new Map();
  }
  /** Franja de menor costo de restauración entre los parches a y b, en una ventana alrededor de la brecha. */
  function trazoDe(x) {
    const k = clave(x.a, x.b);
    if (!st.malla || st.trazos.has(k)) return st.trazos.get(k) || null;
    const M = st.malla, pasoCel = M.paso;
    const [p, q] = x.linea.map(([lon, lat]) => M.aPix(lon, lat));
    const margen = Math.ceil(Math.max(600, 0.6 * x.d) / pasoCel);
    const x0 = Math.max(0, Math.floor(Math.min(p[0], q[0])) - margen), y0 = Math.max(0, Math.floor(Math.min(p[1], q[1])) - margen);
    const x1 = Math.min(M.w, Math.ceil(Math.max(p[0], q[0])) + margen + 1), y1 = Math.min(M.h, Math.ceil(Math.max(p[1], q[1])) + margen + 1);
    if (x1 - x0 < 2 || y1 - y0 < 2) { st.trazos.set(k, null); return null; }
    const ww = x1 - x0, hh = y1 - y0, vent = [x0, y0, x1, y1];
    const aW = (lon, lat) => { const [a, b] = M.aPix(lon, lat); return [a - x0, b - y0]; };
    const mascara = (id, punto) => {
      const f = featureParche(id);
      const mk = f ? RC.rasterizar(f, aW, ww, hh) : new Uint8Array(ww * hh);
      if (!mk.some(Boolean)) { const px = Math.floor(punto[0]) - x0, py = Math.floor(punto[1]) - y0; if (px >= 0 && py >= 0 && px < ww && py < hh) mk[py * ww + px] = 1; }
      return mk;
    };
    const mA = mascara(x.a, p), mB = mascara(x.b, q);
    const res = RC.recortar(M.res, M.w, vent), clase = RC.recortar(M.c.clase, M.w, vent);
    const cmp = RC.recortar(M.cmp, M.w, vent), det = RC.recortar(M.c.detalle, M.w, vent);
    // Las celdas de los dos parches cuestan lo mismo que el bosque, aunque la malla las clasifique distinto.
    for (let i = 0; i < res.length; i += 1) if (mA[i] || mB[i]) res[i] = Math.min(res[i], FR.COSTO.bosque);
    const ruta = FR.trazar(res, ww, hh, mA, mB, pasoCel);
    if (!ruta) { const t = { sin_paso: true }; st.trazos.set(k, t); return t; }
    const medida = FR.medir(ruta, clase, cmp, ww, pasoCel);
    if (!FR.viable(medida)) { const t = { sin_paso: true, agua_m: medida.agua_m, construido_m: medida.construido_m }; st.trazos.set(k, t); return t; }
    const malla = { w: ww, aLonLat: (px, py) => M.aLonLat(px + x0, py + y0) };
    const t = {
      ...medida,
      composicion: RC.composicion(ruta, clase, det, ww, pasoCel),
      linea: lineaRuta(malla, ruta),
      tramos: FR.tramos(ruta, clase).map((tr) => ({ fuera: tr.fuera, linea: lineaRuta(malla, tr.celdas) })),
      con2023: Boolean(cmp),
    };
    st.trazos.set(k, t);
    return t;
  }

  async function baseRutas() {
    if (st.rutas.base) return st.rutas.base;
    const { m, w: w0, h: h0, clase: claseCompleta, detalle, esri, ribera, margen_m: margen } = await capasEntorno();
    const f = Math.max(1, Math.ceil(Math.max(w0, h0) / MAX_LADO_RUTAS));
    const red = RC.reducirClases(claseCompleta, w0, h0, f), w = red.w, h = red.h, clase = red.v;
    const res = RC.resistencias(clase);
    const codigos = detalle ? RC.reducir(detalle, w0, h0, f).v : null;
    const aPix0 = P.transformador(m.limites, w0, h0);
    const aPixel = (lon, lat) => aPix0(lon, lat).map((v) => v / f);
    const [[sur, oeste], [norte, este]] = m.limites;
    const Rm = 6378137, merc = (lon, lat) => [Rm * lon * Math.PI / 180, Rm * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))];
    const [x0, y0] = merc(oeste, sur), [x1, y1] = merc(este, norte);
    const aLonLat = (px, py) => { const x = x0 + px * f / w0 * (x1 - x0), y = y1 - py * f / h0 * (y1 - y0); return [x / Rm * 180 / Math.PI, (2 * Math.atan(Math.exp(y / Rm)) - Math.PI / 2) * 180 / Math.PI]; };
    const paso = (m.tamano_pixel_m || 100) * f;
    const tramos = tramosMeso().map((feat) => {
      const celdas = RC.rasterizar(feat, aPixel, w, h);
      let n = 0; for (let i = 0; i < celdas.length; i += 1) n += celdas[i] && Number.isFinite(res[i]) ? 1 : 0;
      return { nombre: nombreTramo(feat), celdas, n, ...(n ? RC.costoAcumulado(res, w, h, celdas, paso) : {}) };
    });
    st.rutas.base = { w, h, f, paso, clase, res, codigos, aPixel, aLonLat, tramos, margen, construido: Boolean(esri || detalle), detalle: Boolean(detalle), ribera: Boolean(ribera) };
    return st.rutas.base;
  }

  function lineaRuta(b, ruta) {
    // Centros de celda, quitando los puntos intermedios de tramos rectos.
    const pts = ruta.map((i) => [i % b.w, Math.floor(i / b.w)]);
    const out = [];
    pts.forEach((p, k) => {
      if (k > 0 && k < pts.length - 1) {
        const a = pts[k - 1], c = pts[k + 1];
        if (p[0] - a[0] === c[0] - p[0] && p[1] - a[1] === c[1] - p[1]) return;
      }
      const [lon, lat] = b.aLonLat(p[0] + 0.5, p[1] + 0.5);
      out.push([lat, lon]);
    });
    return out;
  }

  function imagenFranja(b, mascara) {
    const c = document.createElement('canvas'); c.width = b.w; c.height = b.h;
    const ctx = c.getContext('2d'), img = ctx.createImageData(b.w, b.h);
    for (let i = 0; i < mascara.length; i += 1) if (mascara[i]) { img.data[i * 4] = 123; img.data[i * 4 + 1] = 31; img.data[i * 4 + 2] = 162; img.data[i * 4 + 3] = 95; }
    ctx.putImageData(img, 0, 0);
    const [o, n] = b.aLonLat(0, 0), [e, s] = b.aLonLat(b.w, b.h);
    return L.imageOverlay(c.toDataURL(), [[s, o], [n, e]], { className: 'rs-franja', interactive: false });
  }

  function limpiarRutas() {
    if (st.rutas.capa) st.map.removeLayer(st.rutas.capa);
    if (mio.capaEnlaces) { st.map.removeLayer(mio.capaEnlaces); mio.capaEnlaces = null; }
    st.rutas.capa = null; st.rutas.ultimo = null;
    $('#rs-rutas').innerHTML = ''; $('#rs-rutas').hidden = true;
    if (st.areas && st.geo) resumen();
  }

  async function rutasDesde(id, nombre = null) {
    const caja = $('#rs-rutas');
    caja.hidden = false;
    caja.innerHTML = '<p class="rs-note">Calculando rutas de menor costo hacia el Corredor Biológico Mesoamericano…</p>';
    await new Promise((r) => setTimeout(r, 30));
    let b;
    try { b = await baseRutas(); } catch (error) { caja.innerHTML = `<p class="rs-warn">${esc(error.message)}</p>`; return; }
    const feat = featureParche(id);
    let parche = RC.rasterizar(feat, b.aPixel, b.w, b.h);
    if (!parche.some((v, i) => v && Number.isFinite(b.res[i]))) {
      // Parche menor que una celda: se usa la celda de su primer vértice.
      const [lon, lat] = (feat.geometry.type === 'MultiPolygon' ? feat.geometry.coordinates[0][0][0] : feat.geometry.coordinates[0][0]);
      const [px, py] = b.aPixel(lon, lat).map(Math.floor);
      parche = new Uint8Array(b.w * b.h); if (px >= 0 && py >= 0 && px < b.w && py < b.h) parche[py * b.w + px] = 1;
    }
    await rutasDesdeMascara(parche, { id, titulo: nombre?.titulo || `del parche #${id}`, etiqueta: nombre?.etiqueta || `el parche <b>#${id}</b>`, area: st.areas.get(id) ?? feat.properties.area_ha });
  }

  /** Rutas desde una máscara de la malla de rutas (un parche o el polígono de la persona). */
  async function rutasDesdeMascara(parche, info) {
    const b = await baseRutas();
    const desdeParche = RC.costoAcumulado(b.res, b.w, b.h, parche, b.paso);
    const rutas = b.tramos.filter((t) => t.n).map((t) => {
      const dentro = t.celdas.some((v, i) => v && parche[i]);
      const ini = RC.mejorCelda(t.costo, parche);
      if (ini < 0 || !Number.isFinite(t.costo[ini])) return { tramo: t, alcanzable: false };
      const ruta = RC.trazar(t.previo, ini);
      return { tramo: t, alcanzable: true, dentro, ruta, optimo: t.costo[ini], resumen: RC.resumir(ruta, b.clase, b.w, b.paso),
        composicion: RC.composicion(ruta, b.clase, b.codigos, b.w, b.paso) };
    }).sort((x, y) => (x.alcanzable ? x.optimo : Infinity) - (y.alcanzable ? y.optimo : Infinity));
    if (!info.mio && mio.capaEnlaces) { st.map.removeLayer(mio.capaEnlaces); mio.capaEnlaces = null; mio.enlaces = null; }
    st.rutas.ultimo = { ...info, rutas, desdeParche };
    pintarRutas();
  }

  function pintarRutas() {
    const b = st.rutas.base, u = st.rutas.ultimo;
    if (!b || !u) return;
    if (st.rutas.capa) st.map.removeLayer(st.rutas.capa);
    const capas = [];
    const mejor = u.rutas.find((r) => r.alcanzable && !r.dentro);
    if (mejor) {
      const fr = RC.franja(u.desdeParche.costo, mejor.tramo.costo, mejor.optimo, st.rutas.tolerancia);
      capas.push(imagenFranja(b, fr.mascara));
    }
    const lineas = [];
    // Se dibujan de la última a la primera para que la ruta de menor costo quede encima.
    u.rutas.filter((r) => r.alcanzable && !r.dentro).map((r, k) => [r, k]).reverse().forEach(([r, k]) => {
      const ll = lineaRuta(b, r.ruta);
      lineas.push(...ll);
      const principal = k === 0;
      capas.push(L.polyline(ll, { color: '#fff', weight: principal ? 7 : 5, opacity: 0.9, interactive: false }));
      const linea = L.polyline(ll, { color: '#7b1fa2', weight: principal ? 4 : 3, dashArray: principal ? null : '8 6' });
      linea.bindTooltip(`Ruta ${principal ? 'de menor costo' : 'alternativa'} al tramo ${esc(r.tramo.nombre)}: ${number(r.resumen.longitud_km, 1)} km, ${number(r.resumen.fuera_bosque_km, 1)} km fuera del bosque`);
      capas.push(linea);
      capas.push(L.circleMarker(ll[ll.length - 1], { radius: 6, color: '#fff', weight: 2, fillColor: '#7b1fa2', fillOpacity: 1 }).bindTooltip(`Llega al Corredor Mesoamericano, tramo ${esc(r.tramo.nombre)}`));
    });
    st.rutas.capa = L.layerGroup(capas).addTo(st.map);
    aplicarVisibilidad();
    responderRutas();
    if (lineas.length && !u.encuadrado) { st.map.fitBounds(L.latLngBounds(lineas).extend(st.borde.getBounds()), { padding: [24, 24] }); u.encuadrado = true; }
    const filas = u.rutas.map((r, k) => {
      if (!r.alcanzable) return `<tr><td>${esc(r.tramo.nombre)}</td><td colspan="5">Sin ruta posible dentro del área evaluada.</td></tr>`;
      if (r.dentro) return `<tr><td>${esc(r.tramo.nombre)}</td><td colspan="5"><b>El parche ya está dentro de este tramo del corredor.</b></td></tr>`;
      const x = r.resumen, km = (v) => (v > 0 ? `${number(v, v >= 1 ? 1 : 2)} km` : '—');
      // Composición de lo que no es bosque: códigos SINIA 2021 detallados o, sin esa capa, la clase del modelo.
      const comp = r.composicion;
      const fila2 = [
        x.fuera_bosque_km > 0 ? `<b>Qué corta la ruta:</b> ${textoComposicion(comp, 0, 'km', 4)}` : '',
        b.ribera ? `<b>Por ribera:</b> ${km(x.km.bosque_ribera)} con bosque, ${km(x.km.ribera_sin_bosque)} sin bosque` : '',
        x.km.plantacion > 0 ? `<b>Por plantación:</b> ${km(x.km.plantacion)}` : '',
      ].filter(Boolean).join('<br>');
      return `<tr${k === 0 ? ' class="on"' : ''}><td>${esc(r.tramo.nombre)}${k === 0 ? '<small>menor costo</small>' : ''}</td><td>${number(x.longitud_km, 1)} km</td><td>${km(x.por_bosque_km)}</td><td><b>${km(x.fuera_bosque_km)}</b>${x.tramos_fuera_bosque ? `<small>en ${x.tramos_fuera_bosque} tramo${x.tramos_fuera_bosque > 1 ? 's' : ''}</small>` : ''}</td><td>${km(x.km.agua)}</td><td>${b.construido ? km(x.km.construido) : '<small>sin capa</small>'}</td></tr>${fila2 ? `<tr class="rs-sub${k === 0 ? ' on' : ''}"><td colspan="6">${fila2}</td></tr>` : ''}`;
    }).join('');
    const r = RC.RESISTENCIA;
    const sinTramos = !u.rutas.length;
    $('#rs-rutas').innerHTML = `${u.mio ? corredorCompleto(u) + tablaEnlacesMio() : ''}
      <div class="rs-res-head"><h2>Rutas ${esc(u.titulo)} al Corredor Biológico Mesoamericano</h2><button class="btn btn-s" type="button" id="rs-rutas-cerrar">Quitar rutas</button></div>
      ${window.CHCP.procedencia(st.data, 'C', st.data.territorios.chcp, '<span>Rutas de menor costo calculadas en su navegador</span>')}
      ${sinTramos ? `<p class="rs-warn">Ningún tramo del Corredor Mesoamericano cae dentro de la cuenca${b.margen ? ` ni a menos de ${number(b.margen / 1000, 0)} km de ella` : ''}.</p>` : `
      <table class="fi-table rs-table rs-rutas-t"><thead><tr><th>Tramo de destino</th><th>Longitud</th><th>Por bosque</th><th>Fuera del bosque<small>a restaurar</small></th><th>Sobre agua</th><th>Zona construida</th></tr></thead><tbody>${filas}</tbody></table>
      <p class="rs-note">La <b>zona morada clara</b> bajo la línea es la zona de rutas alternativas: el corredor podría ir por cualquier parte de ella con un costo parecido. Donde se estrecha, el paso es casi obligado.</p>
      <label class="rs-field rs-tol">Zona de rutas alternativas<select id="rs-tol">${[0.05, 0.1, 0.2].map((t) => `<option value="${t}"${t === st.rutas.tolerancia ? ' selected' : ''}>hasta ${t * 100} % más costosas que la mejor ruta</option>`).join('')}</select></label>`}
      <details class="rs-supuestos"><summary>Cómo se calculan y qué no dicen</summary>
        <ul>
          <li>Ruta de <b>menor costo</b> sobre la cobertura de toda la cuenca${b.margen ? ` y de ${number(b.margen / 1000, 0)} km a su alrededor` : ''} (SINIA 2021 general${b.detalle ? ' y detallada' : ''}, JRC 2025${b.ribera ? ', red hidrográfica del IGNTG' : ''}${b.construido && !b.detalle ? ', zonas construidas de ESRI 2024' : ''}), con celdas de unos ${number(b.paso, 0)} m.</li>
          <li>Resistencias supuestas: ${b.ribera ? `bosque de ribera ${r.bosque_ribera}, ` : ''}bosque ${r.bosque}, bosque degradado ${r.bosque_degradado}${b.detalle ? `, plantación ${r.plantacion}` : ''}, regeneración o rastrojo ${r.regeneracion}${b.ribera ? `, ribera sin bosque ${r.ribera_sin_bosque}` : ''}, otras tierras ${r.otras_tierras}${b.construido ? `, construido ${r.construido}` : ''}, agua ${r.agua}.${b.ribera ? ' La ribera es la franja de 50 m a cada lado de los cauces del IGNTG: la ruta tiende a seguir los ríos con bosque y, donde falta, a restaurar la orilla (la Ley 1 de 1994, art. 23, protege al menos 10 m a cada lado).' : ''}</li>
          <li>Los valores de resistencia son un supuesto del modelo, no una medición ni un dato de una especie concreta. Cambiarlos puede cambiar la ruta.</li>
          <li>La <b>franja morada</b> reúne las celdas por las que pasan rutas casi tan buenas como la mejor. Donde es ancha hay varias opciones; donde se estrecha, el paso es obligado.</li>
          <li>${b.margen ? `Se evalúa la cuenca y ${number(b.margen / 1000, 0)} km a su alrededor, para que la ruta pueda salir de la cuenca hacia el tramo más cercano. Donde llegan los mapas SINIA 2021 (unos 15 km) se usan ellos; más allá, la cobertura sale de JRC TMF 2025 y ESRI 2024. Fuera de la cuenca no hay banda ribereña del IGNTG.` : 'Solo se evalúa dentro de la cuenca.'} ${b.tramos.filter((t) => !t.n).map((t) => `El tramo ${esc(t.nombre)} queda fuera del área evaluada.`).join(' ')}${b.construido ? '' : ` Las zonas urbanas todavía no se distinguen de otras tierras; se incorporarán ${window.CHCP.pendiente()}.`}</li>
          <li>Es una ruta hipotética: no es un corredor oficial ni garantiza que la fauna la use. Antes de restaurar hay que verificar en campo, la tenencia de la tierra y el uso actual.</li>
        </ul>
        <p class="rs-note">Tramos del corredor: capa del Almanaque Azul de Panamá.</p>
      </details>`;
    $('#rs-rutas-cerrar').addEventListener('click', limpiarRutas);
    if (st.areas) resumen();
    $('#rs-tol')?.addEventListener('change', (e) => { st.rutas.tolerancia = Number(e.target.value); pintarRutas(); });
  }


  // ---------------------------------------------------------------- mi polígono
  // El polígono que la persona dibujó o subió en la Plataforma (o un KML/GeoJSON subido aquí):
  // rutas desde él al Corredor Mesoamericano y enlaces de menor costo entre sus partes y con
  // el bosque principal de su entorno. Se calcula en el navegador, sobre la malla fina de la
  // cobertura (sin reducir), en una ventana alrededor del polígono.
  const CLAVE_MIO = 'chcp-mi-geometria';
  const MARGEN_MIO_M = 3000;
  const mio = { geo: null, capa: null, enlaces: null, capaEnlaces: null };
  const BOSQUE_CL = new Set([RC.C.bosque, RC.C.bosque_degradado, RC.C.bosque_ribera]);
  function geoGuardada() {
    try { return JSON.parse(localStorage.getItem(CLAVE_MIO) || 'null')?.geo || null; } catch (_) { return null; }
  }
  const partesMio = () => P.poligonos(mio.geo).map((c) => ({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: c } }));
  function pintarMio() {
    if (mio.capa) st.map.removeLayer(mio.capa);
    mio.capa = null;
    $('#rs-mio-acciones').hidden = !mio.geo;
    if (!mio.geo) { $('#rs-mio-info').textContent = ''; return; }
    const partes = partesMio();
    mio.capa = L.layerGroup(partes.map((f, k) => L.geoJSON(f, { style: { color: '#8a6d00', weight: 2, fillColor: '#f2c94c', fillOpacity: 0.75 } })
      .bindTooltip(partes.length > 1 ? String(k + 1) : 'Mi polígono', { permanent: partes.length > 1, direction: 'center', className: 'rs-mio-n' }))).addTo(st.map);
    $('#rs-mio-info').textContent = `${partes.length > 1 ? `${partes.length} polígonos, ` : ''}${hectares(P.areaHa(mio.geo), 1)} en total.`;
  }
  function usarMio(geo, encuadrar = true) {
    const partes = P.poligonos(geo);
    if (!partes.length) { $('#rs-mio-info').textContent = 'No se encontró ningún polígono (use GeoJSON en WGS 84 o KML).'; return false; }
    mio.geo = partes.length === 1 ? { type: 'Polygon', coordinates: partes[0] } : { type: 'MultiPolygon', coordinates: partes };
    mio.enlaces = null;
    pintarMio();
    if (encuadrar && mio.capa) st.map.fitBounds(L.featureGroup(mio.capa.getLayers()).getBounds(), { padding: [40, 40], maxZoom: 15 });
    return true;
  }
  function quitarMio() {
    mio.geo = null; mio.enlaces = null;
    if (mio.capaEnlaces) st.map.removeLayer(mio.capaEnlaces);
    mio.capaEnlaces = null;
    pintarMio();
    if (st.rutas.ultimo?.mio) limpiarRutas();
  }
  /** Máscara de cada parte en una malla; una parte menor que una celda ocupa la celda de su centro. */
  function mascarasPartes(aPixel, w, h) {
    return partesMio().map((f) => {
      const m = RC.rasterizar(f, aPixel, w, h);
      if (!m.some(Boolean)) {
        const anillo = f.geometry.coordinates[0];
        const c = anillo.reduce((s, p) => [s[0] + p[0] / anillo.length, s[1] + p[1] / anillo.length], [0, 0]);
        const [px, py] = aPixel(c[0], c[1]).map(Math.floor);
        if (px >= 0 && py >= 0 && px < w && py < h) m[py * w + px] = 1;
      }
      return m;
    });
  }
  /** Mayor parche de bosque (8 vecinos) dentro de la ventana: el bosque principal del entorno. */
  function bosquePrincipal(clase, w, h) {
    const etiqueta = new Int32Array(w * h).fill(-1), pila = [];
    let mejor = -1, tam = 0, k = 0;
    for (let i = 0; i < clase.length; i += 1) {
      if (etiqueta[i] >= 0 || !BOSQUE_CL.has(clase[i])) continue;
      let n = 0; etiqueta[i] = k; pila.push(i);
      while (pila.length) {
        const j = pila.pop(); n += 1;
        const x = j % w, y = (j - x) / w;
        for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const q = ny * w + nx;
          if (etiqueta[q] < 0 && BOSQUE_CL.has(clase[q])) { etiqueta[q] = k; pila.push(q); }
        }
      }
      if (n > tam) { tam = n; mejor = k; }
      k += 1;
    }
    const m = new Uint8Array(w * h);
    for (let i = 0; i < m.length; i += 1) m[i] = etiqueta[i] === mejor ? 1 : 0;
    return { mascara: m, celdas: tam };
  }
  async function enlacesMio() {
    const E = await capasEntorno();
    const { m } = E, W = E.w, H = E.h;
    const aPix = P.transformador(m.limites, W, H);
    const paso = m.tamano_pixel_m || 100;
    const completas = mascarasPartes(aPix, W, H);
    const vent = RC.ventana(completas, W, H, Math.ceil(MARGEN_MIO_M / paso));
    if (!vent) return null;
    const [x0, y0, x1, y1] = vent, w = x1 - x0, h = y1 - y0;
    const clase = RC.recortar(E.clase, W, vent), codigos = RC.recortar(E.detalle, W, vent);
    const res = RC.resistencias(clase);
    const partes = completas.map((mk) => RC.recortar(mk, W, vent));
    const principal = bosquePrincipal(clase, w, h);
    // Toca el bosque principal si alguna celda de la parte está en él o junto a él (8 vecinos).
    const junto = (i) => { const x = i % w, y = (i - x) / w; for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) { const nx = x + dx, ny = y + dy; if (nx >= 0 && ny >= 0 && nx < w && ny < h && principal.mascara[ny * w + nx]) return true; } return false; };
    const tocan = partes.map((mk) => mk.some((v, i) => v && junto(i)));
    // Lo que queda dentro de los polígonos de la persona no se cuenta como tramo a restaurar.
    const claseMedida = clase.slice();
    partes.forEach((mk) => { for (let i = 0; i < mk.length; i += 1) if (mk[i]) claseMedida[i] = RC.C.bosque; });
    const r = RC.enlacesMinimos(res, w, h, [...partes, principal.mascara], paso);
    const [[sur, oeste], [norte, este]] = m.limites;
    const Rm = 6378137, merc = (lon, lat) => [Rm * lon * Math.PI / 180, Rm * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))];
    const [mx0, my0] = merc(oeste, sur), [mx1, my1] = merc(este, norte);
    const malla = { w, aLonLat: (px, py) => { const x = mx0 + (px + x0) / W * (mx1 - mx0), y = my1 - (py + y0) / H * (my1 - my0); return [x / Rm * 180 / Math.PI, (2 * Math.atan(Math.exp(y / Rm)) - Math.PI / 2) * 180 / Math.PI]; } };
    const n = partes.length;
    const enlaces = r.enlaces.map((e) => ({ ...e, resumen: RC.resumir(e.ruta, claseMedida, w, paso), composicion: RC.composicion(e.ruta, claseMedida, codigos, w, paso), linea: lineaRuta(malla, e.ruta) }));
    return { n, paso, enlaces, tocan, principal_ha: principal.celdas * paso * paso / 10_000, redes: r.redes, nombre: (k) => (k === n ? 'bosque principal' : `${n > 1 ? 'polígono ' : 'su polígono'}${n > 1 ? k + 1 : ''}`) };
  }
  async function analizarMio() {
    if (!mio.geo || !st.areas) return;
    if (st.tarea !== 'finca') tarea('finca');
    const caja = $('#rs-rutas');
    caja.hidden = false;
    caja.innerHTML = '<p class="rs-note">Calculando los enlaces entre sus polígonos y el bosque principal…</p>';
    await new Promise((ok) => setTimeout(ok, 30));
    try { mio.enlaces = await enlacesMio(); } catch (error) { mio.enlaces = null; caja.innerHTML = `<p class="rs-warn">${esc(error.message)}</p>`; return; }
    if (mio.capaEnlaces) st.map.removeLayer(mio.capaEnlaces);
    const capas = [];
    (mio.enlaces?.enlaces || []).forEach((e) => {
      if (e.linea.length < 2) return;
      const fuera = e.resumen.fuera_bosque_km;
      capas.push(L.polyline(e.linea, { color: '#fff', weight: 6, opacity: 0.9, interactive: false }));
      capas.push(L.polyline(e.linea, { color: fuera > 0 ? '#c8321e' : '#2e7d32', weight: 3.5, dashArray: '6 5' })
        .bindTooltip(`Enlace ${esc(mio.enlaces.nombre(e.i))} con ${esc(mio.enlaces.nombre(e.j))}: ${number(e.resumen.longitud_km, 2)} km, ${fuera > 0 ? `<b>${number(fuera, 2)} km fuera del bosque</b>` : 'todo por bosque'}`));
    });
    mio.capaEnlaces = L.layerGroup(capas).addTo(st.map);
    mio.capa?.eachLayer((l) => l.bringToFront());
    const b = await baseRutas();
    const union = mascarasPartes(b.aPixel, b.w, b.h).reduce((u, mk) => { for (let i = 0; i < u.length; i += 1) u[i] = u[i] || mk[i]; return u; }, new Uint8Array(b.w * b.h));
    await rutasDesdeMascara(union, { mio: true, titulo: 'de su polígono', etiqueta: '<b>su polígono</b>', area: P.areaHa(mio.geo) });
  }
  /** Su corredor de punta a punta: tramo 1 dentro de su área (unir sus polígonos con el bosque principal)
   *  y tramo 2 desde su área hasta el Corredor Mesoamericano. Suma lo que habría que restaurar. */
  function corredorCompleto(u) {
    const x = mio.enlaces;
    const ancho = Number($('#rs-ancho').value || 100);
    const haDe = (km) => km * 1000 * ancho / 10_000;
    const km = (v) => `${number(v, v >= 1 ? 1 : 2)} km`;
    const t1 = x ? x.enlaces.reduce((t, e) => t + e.resumen.fuera_bosque_km, 0) : null;
    const alc = u.rutas.filter((r) => r.alcanzable);
    const dentro = alc.find((r) => r.dentro), mejor = alc.find((r) => !r.dentro);
    const t2 = dentro ? 0 : mejor ? mejor.resumen.fuera_bosque_km : null;
    const paso = (n, titulo, cuerpo) => `<li><b>${n}. ${titulo}</b><span>${cuerpo}</span></li>`;
    const total = (t1 || 0) + (t2 || 0);
    return `<div class="rs-corredor"><h2>Su corredor hasta el Corredor Mesoamericano</h2><ol>
      ${paso(1, 'Dentro de su área', t1 == null ? 'Calculando…' : t1 > 0.004 ? `unir sus polígonos con el bosque principal pide <b>${km(t1)} fuera del bosque</b> (unas <b>${hectares(haDe(t1), 1)}</b> con franjas de ${ancho} m).` : 'sus polígonos ya se unen al bosque principal por bosque continuo: conviene protegerlo.')}
      ${paso(2, 'Hasta el Mesoamericano', dentro ? `su área ya está dentro del tramo <b>${esc(dentro.tramo.nombre)}</b>.` : mejor ? `la ruta de menor costo llega al tramo <b>${esc(mejor.tramo.nombre)}</b> en ${km(mejor.resumen.longitud_km)}; ${t2 > 0.004 ? `<b>${km(t2)}</b> van fuera del bosque (unas <b>${hectares(haDe(t2), 1)}</b>).` : 'todo el recorrido va por bosque.'}` : 'no hay ruta posible dentro del área evaluada.')}
    </ol><p class="rs-corredor-total">${total > 0.004 ? `En total habría que restaurar unos <b>${km(total)}</b>, cerca de <b>${hectares(haDe(total), 1)}</b> con franjas de ${ancho} m, para que su corredor llegue al Mesoamericano.` : 'Su corredor ya podría ir por bosque hasta el Mesoamericano: lo prioritario es proteger ese bosque.'} En el mapa, el tramo 1 son las líneas rojas entre sus polígonos y el tramo 2 la línea morada.</p></div>`;
  }
  function tablaEnlacesMio() {
    const x = mio.enlaces;
    if (!x) return '';
    const ancho = Number($('#rs-ancho').value || 100);
    const fuera = x.enlaces.reduce((t, e) => t + e.resumen.fuera_bosque_km, 0);
    const conFuera = x.enlaces.filter((e) => e.resumen.fuera_bosque_km > 0);
    const km = (v) => `${number(v, v >= 1 ? 1 : 2)} km`;
    const filas = x.enlaces.map((e) => `<tr${e.resumen.fuera_bosque_km > 0 ? ' class="on"' : ''}><td>${esc(x.nombre(e.i))} con ${esc(x.nombre(e.j))}</td><td>${km(e.resumen.longitud_km)}</td><td><b>${e.resumen.fuera_bosque_km > 0 ? km(e.resumen.fuera_bosque_km) : 'todo por bosque'}</b></td><td>${e.resumen.fuera_bosque_km > 0 ? textoComposicion(e.composicion, 0, 'km', 3) : ''}</td></tr>`).join('');
    // Partes ya unidas al bosque principal solo por enlaces que van por bosque.
    const padre = [...Array(x.n + 1).keys()];
    const raiz = (k) => { while (padre[k] !== k) k = padre[k]; return k; };
    x.enlaces.filter((e) => e.resumen.fuera_bosque_km < 0.005).forEach((e) => { padre[raiz(e.i)] = raiz(e.j); });
    const nUnidas = [...Array(x.n).keys()].filter((k) => x.tocan[k] || raiz(k) === raiz(x.n)).length;
    return `<h3 class="rs-sub">Tramo 1 en detalle: enlaces entre sus polígonos y el bosque principal</h3>
      <p class="rs-note">${x.n > 1 ? `<b>${nUnidas} de ${x.n}</b> polígonos ya están unidos por bosque continuo con` : nUnidas ? 'Su polígono ya está unido por bosque continuo con' : 'Su polígono no está unido por bosque continuo con'} el bosque principal de su entorno (${hectares(x.principal_ha, 0)} dentro de ${number(MARGEN_MIO_M / 1000, 0)} km alrededor). ${fuera > 0 ? `Para unir ${x.n > 1 ? 'todos en una sola red' : 'su polígono con ese bosque'} hacen falta <b>${km(fuera)} fuera del bosque</b> en ${conFuera.length} enlace${conFuera.length > 1 ? 's' : ''}: unas <b>${hectares(fuera * 1000 * ancho / 10_000, 1)}</b> con una franja de ${ancho} m (cambie el ancho en «Sus franjas»).` : 'Los enlaces de menor costo van todos por bosque: conviene protegerlo.'}</p>
      ${x.enlaces.length ? `<table class="fi-table rs-table rs-rutas-t"><thead><tr><th>Enlace</th><th>Longitud</th><th>Fuera del bosque<small>a restaurar</small></th><th>Qué corta</th></tr></thead><tbody>${filas}</tbody></table>` : ''}
      ${x.redes > 1 ? '<p class="rs-warn">Algunas partes no se pudieron unir dentro de la ventana evaluada (sin datos de cobertura o rodeadas de agua).</p>' : ''}
      <p class="rs-note">Enlaces de menor costo (árbol de expansión mínima) con las mismas resistencias que las rutas, sobre celdas de ${number(x.paso, 0)} m. Las líneas rojas cruzan tierra sin bosque; las verdes van por bosque.</p>`;
  }
  /** Abre el polígono: elige la subcuenca donde cae su centro (si tiene red), lo encuadra y calcula enlaces y rutas. */
  async function abrirMio(geo) {
    if (!usarMio(geo, false)) return;
    const anillo = P.poligonos(mio.geo)[0][0];
    const c = anillo.reduce((t, p) => [t[0] + p[0] / anillo.length, t[1] + p[1] / anillo.length], [0, 0]);
    const sub = st.territory.subbasins.features.find((f) => R.puntoEnPoligono(c, f.geometry));
    const t = sub && st.data.territorios[sub.properties.id];
    if (t && sub.properties.id !== st.id && !pendiente(t)) { st.escenarios = { A: [], B: [] }; await cargar(sub.properties.id); }
    if (mio.capa) st.map.fitBounds(L.featureGroup(mio.capa.getLayers()).getBounds(), { padding: [40, 40], maxZoom: 15 });
    $('#rs-dentro-l').hidden = false;
    $('#rs-hint').textContent = '';
    await analizarMio();
    if (st.areas) { prioridades(); actualizar(); }
  }
  $('#rs-mio-traer').addEventListener('click', () => { const g = geoGuardada(); if (g) { if (st.tarea !== 'finca') tarea('finca'); abrirMio(g); } });
  $('#rs-mio-file').addEventListener('change', async (e) => {
    const archivo = e.target.files[0]; if (!archivo) return;
    let geo = null;
    try { const texto = await archivo.text(); geo = /\.kml$/i.test(archivo.name) ? P.leerKml(texto) : JSON.parse(texto); } catch (_) { geo = null; }
    e.target.value = '';
    if (geo) abrirMio(geo); else $('#rs-mio-info').textContent = 'No se pudo leer el archivo (use GeoJSON en WGS 84 o KML).';
  });
  $('#rs-mio-calc').addEventListener('click', analizarMio);
  $('#rs-mio-quitar').addEventListener('click', () => { quitarMio(); $('#rs-dentro-l').hidden = true; if (st.areas) { prioridades(); actualizar(); } });
  $('#rs-mio-traer').disabled = !geoGuardada();


  // ---------------------------------------------------------------- capas de contexto
  // Cobertura y uso del suelo 2021 (SINIA detallado, colores oficiales) y franja ribereña IGNTG.
  const contexto = { cobertura: null, coberturaSub: null, coberturaSubId: null, ribera: null };
  function hexRgb(h) { const n = parseInt(String(h || '#999999').slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  function overlayDesde(valores, w, h, limites, colorDe, opacidad) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d'), img = ctx.createImageData(w, h);
    for (let i = 0; i < valores.length; i += 1) {
      const col = colorDe(valores[i]);
      if (!col) continue;
      img.data[i * 4] = col[0]; img.data[i * 4 + 1] = col[1]; img.data[i * 4 + 2] = col[2]; img.data[i * 4 + 3] = opacidad;
    }
    ctx.putImageData(img, 0, 0);
    const [[s0, o0], [n0, e0]] = limites;
    return L.imageOverlay(c.toDataURL(), [[s0, o0], [n0, e0]], { className: 'rs-franja', interactive: false });
  }
  /*
   * Cobertura y uso del suelo 2021. El bosque se pinta con la capa general de SINIA 2021, la misma
   * colección de la que salen los parches, para que bosque y parches coincidan; fuera del bosque
   * se muestran los usos del raster detallado (pasto, cultivos, poblados…). Dentro de la subcuenca
   * se superpone su propio raster, más fino que el de toda la cuenca.
   */
  function colorCobertura() {
    const general = (st.data.capas_mapa || []).find((x) => x.clave === 'sinia_2021');
    const colGeneral = new Map((general?.leyenda || []).map((x) => [x.valor, hexRgb(x.color)]));
    const ley = leyendaDetalle(), colDetalle = new Map([...ley].map(([k, x]) => [k, hexRgb(x.color)]));
    const bosque = colGeneral.get(1) || hexRgb('#237A4B');
    // s: SINIA general (1 bosque); d: SINIA detallado (255 sin dato)
    return { general, ley, bosque, color: (s, d) => (s === 1 ? bosque : d != null && d !== 255 ? (colDetalle.get(d) || [150, 150, 150]) : (colGeneral.get(s) || null)) };
  }
  function overlayCobertura(sinia, detalle, w, h, limites, color, opacidad) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d'), img = ctx.createImageData(w, h);
    for (let i = 0; i < w * h; i += 1) {
      const s = sinia[i];
      if (s === 255 || s === 0) continue;
      const col = color(s, detalle ? detalle[i] : null);
      if (!col) continue;
      img.data[i * 4] = col[0]; img.data[i * 4 + 1] = col[1]; img.data[i * 4 + 2] = col[2]; img.data[i * 4 + 3] = opacidad;
    }
    ctx.putImageData(img, 0, 0);
    const [[s0, o0], [n0, e0]] = limites;
    return L.imageOverlay(c.toDataURL(), [[s0, o0], [n0, e0]], { className: 'rs-cob', interactive: false, pane: 'rs-cobertura' });
  }
  async function coberturaSubcuenca(id, pal) {
    const m = st.data.territorios[id]?.mapas;
    if (!m?.valores?.includes('sinia_2021')) return null;
    const leer = (k) => (m.valores.includes(k) ? bytes(mapFile(id, `${k}.v.png`)).catch(() => null) : Promise.resolve(null));
    const [s, d] = await Promise.all([leer('sinia_2021'), leer('sinia_2021_detalle')]);
    if (!s) return null;
    return overlayCobertura(s.v, d && d.w === s.w && d.h === s.h ? d.v : null, s.w, s.h, m.limites, pal.color, 210);
  }
  async function alternarCobertura(activo) {
    const caja = $('#rs-cob-leyenda');
    const quitar = () => { [contexto.cobertura, contexto.coberturaSub].forEach((x) => x && st.map.hasLayer(x) && st.map.removeLayer(x)); };
    if (!activo) { quitar(); caja.innerHTML = ''; return; }
    caja.innerHTML = '<p class="rs-note">Cargando la cobertura…</p>';
    let c;
    try { c = await capasCuenca(); } catch (e) { caja.innerHTML = `<p class="rs-warn">${esc(e.message)}</p>`; return; }
    const pal = colorCobertura();
    if (!contexto.cobertura) contexto.cobertura = overlayCobertura(c.sinia, c.detalle, c.w, c.h, c.m.limites, pal.color, 150);
    if (contexto.coberturaSubId !== st.id) {
      if (contexto.coberturaSub && st.map.hasLayer(contexto.coberturaSub)) st.map.removeLayer(contexto.coberturaSub);
      contexto.coberturaSub = await coberturaSubcuenca(st.id, pal).catch(() => null);
      contexto.coberturaSubId = st.id;
    }
    if (!$('#rs-cob-chk').checked) return;
    contexto.cobertura.addTo(st.map);
    contexto.coberturaSub?.addTo(st.map);
    st.capas.contexto?.bringToFront?.();
    st.capas.parches?.bringToFront?.();
    st.capaRios?.bringToFront?.();
    // Superficies en la cuenca: el bosque, con la capa general; el resto, con los usos detallados.
    const pix2 = (c.m.tamano_pixel_m || 40) ** 2 / 10_000;
    let nBosque = 0;
    const usos = new Map();
    for (let i = 0; i < c.sinia.length; i += 1) {
      const s = c.sinia[i];
      if (s === 1) { nBosque += 1; continue; }
      if (s === 255 || s === 0) continue;
      const k = c.detalle && c.detalle[i] !== 255 ? `d${c.detalle[i]}` : `g${s}`;
      usos.set(k, (usos.get(k) || 0) + 1);
    }
    const etiqueta = (k) => (k[0] === 'd' ? (etiquetaCodigo(Number(k.slice(1))) || `Código ${k.slice(1)}`) : ((pal.general?.leyenda || []).find((x) => x.valor === Number(k.slice(1)))?.etiqueta || 'Sin clasificar'));
    const color = (k) => (k[0] === 'd' ? (pal.ley.get(Number(k.slice(1)))?.color || '#999') : ((pal.general?.leyenda || []).find((x) => x.valor === Number(k.slice(1)))?.color || '#999'));
    const verde = `rgb(${pal.bosque.join(',')})`;
    caja.innerHTML = `<ul class="rs-cob-l"><li><i style="background:${verde}"></i><b>Bosques y otras tierras boscosas</b><small>${hectares(nBosque * pix2, 0)}</small></li>${[...usos].sort((a, b) => b[1] - a[1]).map(([k, n]) => `<li><i style="background:${esc(color(k))}"></i>${esc(etiqueta(k))}<small>${hectares(n * pix2, 0)}</small></li>`).join('')}</ul>
      <p class="rs-note">Cobertura boscosa y uso del suelo 2021 (SINIA–MiAMBIENTE). El bosque es la misma capa de la que salen los parches; fuera del bosque se muestran los usos del mapa detallado. Superficies aproximadas en toda la cuenca, con píxeles de ${number(c.m.tamano_pixel_m || 40, 0)} m; dentro de la subcuenca el mapa se ve con más detalle.</p>`;
  }
  async function alternarRibera(activo) {
    if (!activo) { if (contexto.ribera) st.map.removeLayer(contexto.ribera); $('#rs-rib-nota').textContent = ''; return; }
    let c;
    try { c = await capasCuenca(); } catch (e) { $('#rs-rib-nota').textContent = e.message; return; }
    if (!c.ribOriginal) { $('#rs-rib-nota').textContent = 'No se pudo cargar la red hidrográfica.'; return; }
    const col = { 1: [8, 48, 107], 3: [33, 113, 181], 4: [107, 174, 214] };
    if (!contexto.ribera) contexto.ribera = overlayDesde(c.ribOriginal.v, c.ribOriginal.w, c.ribOriginal.h, c.metaRib.limites, (v) => col[v] || null, 200);
    contexto.ribera.addTo(st.map);
    $('#rs-rib-nota').textContent = `${c.metaRib.fuente}. Cauce y franja de 50 m a cada lado.`;
  }

  // ---------------------------------------------------------------- carga
  async function cargar(id) {
    st.id = id;
    st.kpiPrev = null;
    limpiarRutas();
    const t = st.data.territorios[id];
    $('#rs-select').value = id;
    $('#rs-results').innerHTML = '<p class="rs-note">Cargando la red de bosque…</p>';
    Object.values(st.capas).forEach((c) => c && st.map.removeLayer(c));
    st.capas = {};
    const feature = st.territory.subbasins.features.find((f) => f.properties.id === id);
    const borde = L.geoJSON(feature, { style: { color: '#fff', weight: 3, fill: false }, interactive: false }).addTo(st.map);
    if (st.borde) st.map.removeLayer(st.borde);
    st.borde = borde;
    st.map.fitBounds(borde.getBounds(), { padding: [20, 20] });
    try { st.geo = await api(`/api/v1/panel/geometry/${id}`); } catch (_) { st.geo = null; }
    if (!st.geo?.red?.aristas || !st.geo.parches?.features?.length) {
      st.areas = null; st.unir = null;
      $('#rs-unir').classList.remove('on'); $('#rs-unir').disabled = true; $('#rs-hint').textContent = '';
      st.rutas.activo = false; $('#rs-rutas-btn').classList.remove('on'); $('#rs-rutas-btn').disabled = true;
      const listas = disponibles().filter((x) => x.id !== id).slice(0, 8);
      $('#rs-results').innerHTML = `<p class="rs-warn"><b>${esc(t?.nombre || id)}</b> todavía no tiene su red de parches calculada, por eso no aparecen parches para unir. Se generará ${window.CHCP.pendiente()}. Mientras tanto puede revisar su <a href="${window.CHCP_STATIC ? 'ficha.html' : '/ficha'}?id=${encodeURIComponent(id)}">ficha técnica</a>.</p>${listas.length ? `<p class="rs-note">Subcuencas con la red ya disponible: ${listas.map((x) => `<button type="button" class="rs-ir" data-id="${esc(x.id)}">${esc(x.nombre)}</button>`).join(' ')}</p>` : ''}`;
      $$('#rs-results .rs-ir').forEach((b) => b.addEventListener('click', () => elegir(b.dataset.id)));
      $('#rs-prior').innerHTML = ''; $('#rs-list').innerHTML = '';
      return;
    }
    $('#rs-unir').disabled = false; $('#rs-rutas-btn').disabled = false;
    try { st.rios = await (await fetch(mapFile(id, 'rios.json'))).json(); } catch (_) { st.rios = null; }
    if (st.capaRios) st.map.removeLayer(st.capaRios);
    st.capaRios = st.rios ? L.geoJSON(st.rios, { style: { color: '#1f78b4', weight: 2, opacity: 0.9 }, onEachFeature: (f, l) => l.bindTooltip(esc(((f) => [f.properties.nombre || `${f.properties.tipo || 'Cauce'} sin nombre en la cartografía`, f.properties.nombre_alt && `(${f.properties.nombre_alt})`, f.properties.tributario_de && `(afluente del ${f.properties.tributario_de})`].filter(Boolean).join(' '))(f)), { sticky: true }) }).addTo(st.map) : null;
    aplicarVisibilidad();
    const red = st.geo.red;
    st.umbral = st.umbral || red.umbral_m || st.data.umbral_conectividad_m || 500;
    st.ampliada = red.version >= 2 && Array.isArray(red.nodos) && Array.isArray(red.aristas_ampliadas);
    if (typeof leyendaVisible === 'function') leyendaVisible();
    if (st.ampliada) {
      // Parches completos (aunque crucen la divisoria) y bosque del margen exterior.
      st.areas = new Map(red.nodos.map(([id, ha]) => [id, ha]));
      st.objetivo = new Set(red.nodos.filter((n) => n[2]).map((n) => n[0]));
      st.aristasDist = red.aristas_ampliadas;
      st.distMax = red.distancia_max_m || 1000;
      st.paisaje = red.area_paisaje_margen_ha || red.area_paisaje_ha || t.area_ha;
    } else {
      st.areas = new Map(st.geo.parches.features.map((f) => [f.properties.patch_id, f.properties.area_ha]));
      st.objetivo = new Set(st.areas.keys());
      st.aristasDist = red.aristas;
      st.distMax = st.umbral;
      st.paisaje = red.area_paisaje_ha || t.area_ha;
    }
    st.redes = new Map();
    const lat0 = feature ? L.geoJSON(feature).getBounds().getCenter().lat : 9.1;
    const todos = st.geo.parches.features.concat(st.geo.contexto?.features || []);
    st.prep = new Map(todos.filter((f) => st.areas.has(f.properties.patch_id)).map((f) => [f.properties.patch_id, R.preparar(f, lat0)]));
    st.cruces = new Map(); st.cob = null; st.trazos = new Map(); st.trazando = true;
    // Umbral de análisis: el elegido por la persona si está disponible; si no, el original (500 m).
    const opciones = umbralesDisponibles();
    $('#rs-umbral-sel').innerHTML = opciones.map((t) => `<option value="${t}">${t >= 1000 ? '1 km' : `${t} m`}${t === red.umbral_m ? ' (original)' : ''}</option>`).join('');
    if (!opciones.includes(st.umbral)) st.umbral = red.umbral_m || 500;
    $('#rs-umbral-sel').value = String(st.umbral);
    await construirRed(id, true);
    if ($('#rs-cob-chk').checked) alternarCobertura(true);
  }

  /** Red y candidatos para el umbral de análisis elegido. */
  async function construirRed(id, conHash) {
    $('#rs-umbral').textContent = `${number(st.umbral, 0)} m`;
    st.aristas = aristasUmbral(st.umbral);
    const base = R.analizar(st.areas, st.aristas, st.paisaje);
    const vistos = new Set();
    const motor = (st.geo.brechas?.features || []).map((f) => ({ a: f.properties.patch_id_origen, b: f.properties.patch_id_destino, d: f.properties.distancia_m, linea: ((c) => [c[0], c.at(-1)])(f.geometry.type === 'MultiLineString' ? f.geometry.coordinates.flat() : f.geometry.coordinates), tipo: 'brecha' }));
    const maxDist = Math.max(st.umbral * 4, 2000);
    const entreRedes = st.areas.size <= 2500 ? R.candidatosEntreRedes(st.prep, base.red, maxDist) : [];
    // Redes con el umbral más estricto: con el umbral de análisis esos enlaces acortan caminos dentro de la red.
    const estricto = st.umbral > UMBRALES[0] ? R.analizar(st.areas, aristasUmbral(UMBRALES[0]), st.paisaje) : base;
    const atajos = st.areas.size <= 2500 && estricto.redes > base.redes ? R.candidatosEntreRedes(st.prep, estricto.red, maxDist).map((c) => ({ ...c, tipo: 'atajo' })) : [];
    st.candidatos = [...motor, ...entreRedes, ...atajos].filter((c) => {
      if (!st.areas.has(c.a) || !st.areas.has(c.b)) return false;
      if (!st.objetivo.has(c.a) && !st.objetivo.has(c.b)) return false; // al menos un extremo en la subcuenca
      if (c.d <= st.umbral) return false; // ya están enlazados con este umbral
      const k = clave(c.a, c.b);
      if (vistos.has(k)) return false;
      vistos.add(k); return true;
    }).slice(0, 80);
    if (conHash) leerHash();
    prioridades();
    actualizar();
    st.trazando = true;
    await calcularCruces();
    st.trazando = false;
    if (st.id === id) { prioridades(); actualizar(); responderRestaurar(); rutasDelParcheMayor(); }
  }

  // ---------------------------------------------------------------- respuesta a la pregunta de la portada
  // «¿Dónde restaurar para reconectarlo?» y «¿Cómo conectar un bosque con el Corredor Mesoamericano?»:
  // una frase con las cifras de la subcuenca, la advertencia y los parámetros, como en la ficha.
  const PREGUNTA = new URLSearchParams(location.search).get('pregunta');
  function cajaRespuesta(titulo) {
    let caja = document.getElementById('rs-respuesta');
    if (!caja) { caja = document.createElement('section'); caja.id = 'rs-respuesta'; caja.className = 'rs-block fi-resp rs-resp'; $('#rs-paso1').after(caja); }
    caja.dataset.titulo = titulo;
    return caja;
  }
  function pintarRespuesta(caja, titulo, frases, aviso, param) {
    if (st.ejemplo && st.ejemplo === st.id) {
      const t = st.data.territorios[st.id];
      frases = [`<i>La cuenca completa es demasiado grande para simular parche por parche, así que se abrió como ejemplo ${esc(t?.nombre || '')}${PREGUNTA === 'restaurar' ? ', una subcuenca con redes de bosque separadas y brechas que se pueden cerrar' : ''}. Puede elegir otra subcuenca en la lista.</i>`, ...frases];
    }
    caja.innerHTML = `<div class="fi-resp-txt"><span class="fi-resp-q">Su pregunta</span><h2>${titulo}</h2>${frases.map((f) => `<p>${f}</p>`).join('')}
      <div class="fi-resp-aviso">${window.CHCP_ICON ? window.CHCP_ICON('warning', 18) : ''}<p>${aviso}</p></div><p class="fi-resp-param">${param}</p></div>`;
  }
  function responderRestaurar() {
    if (PREGUNTA !== 'restaurar' || !st.areas) return;
    const t = st.data.territorios[st.id], nombre = esc(t?.nombre || '');
    const base = R.analizar(st.areas, st.aristas, st.paisaje);
    const ev = (st.evaluados && st.evaluados.length ? st.evaluados : evaluar()).filter((c) => !c.excluido && c.por_ha > 0);
    const ancho = Number($('#rs-ancho').value);
    const pasos = ev.length ? R.planVoraz(st.areas, st.aristas, ev.map((c) => ({ ...c, efectividad: efectividad(ancho) })), { pasos: 8 }) : [];
    const ult = pasos[pasos.length - 1], top = ev[0];
    const frases = [`Dentro del límite de ${nombre}, sin contar los parches vecinos de fuera, el bosque oficial 2021 forma <b>${number(base.redes, 0)} ${base.redes === 1 ? 'red continua' : 'redes separadas'}</b> a ${number(st.umbral, 0)} m de distancia${ev.length ? `, y hay <b>${ev.length === 1 ? 'una brecha' : `${number(ev.length, 0)} brechas`}</b> que valdría la pena cerrar` : ''}.`];
    if (top) {
      frases.push(`La brecha que más mejora la conectividad por hectárea une los parches <b>#${top.a} y #${top.b}</b>: sigue el terreno con <b>${number(metros(top), 0)} m</b> a restaurar y necesita unas <b>${hectares(top.ha, 2)}</b> de franja de ${number(ancho, 0)} m.`);
      if (ult) frases.push(`${pasos.length === 1 ? 'Cerrarla' : `Un plan de <b>${number(pasos.length, 0)} franjas</b> (${hectares(ult.ha_acumuladas, 1)} en total)`} aumentaría la conectividad del bosque (IIC) en <b>${gpct(ult.acumulado_pct)}</b>. Las brechas aparecen en rojo en el mapa; «Sugerirme dónde restaurar» pone ${pasos.length > 1 ? 'ese plan' : 'esa franja'} en el mapa.`);
    } else frases.push(base.redes > 1 ? 'Aun así, no hay brechas cortas que convenga cerrar: las redes están más lejos que la distancia de análisis o las separan agua o zonas construidas. Las rutas al Corredor Mesoamericano pueden mostrar otras opciones.' : 'No hace falta cerrar brechas: el bosque ya forma una sola red. Conviene proteger los parches que la sostienen.');
    pintarRespuesta(cajaRespuesta('restaurar'), '¿Dónde restaurar para reconectar el bosque?', frases,
      'Es un escenario hipotético: mide la conectividad estructural del bosque, no cuántos animales pasarían. Antes de restaurar hay que verificar en campo, la tenencia de la tierra y el uso actual.',
      `Bosque oficial SINIA 2021 | distancia de ${number(st.umbral, 0)} m | franja de ${number(ancho, 0)} m | índice integral de conectividad (IIC)`);
  }
  function responderRutas() {
    if (PREGUNTA !== 'corredor') return;
    const u = st.rutas.ultimo, t = st.data.territorios[st.id], nombre = esc(t?.nombre || '');
    const caja = cajaRespuesta('corredor');
    if (!u) { pintarRespuesta(caja, '¿Cómo conectar un bosque con el Corredor Mesoamericano?', ['Calculando las rutas desde el parche de bosque más grande de la subcuenca…'], 'Las rutas son hipotéticas.', ''); return; }
    const alc = u.rutas.filter((r) => r.alcanzable);
    const dentro = alc.find((r) => r.dentro), mejor = alc.find((r) => !r.dentro);
    const frases = [];
    if (dentro) frases.push(`${u.etiqueta.replace(/^./, (c) => c.toUpperCase())} (${hectares(u.area)}) ya está dentro del tramo <b>${esc(dentro.tramo.nombre)}</b> del Corredor Biológico Mesoamericano.`);
    if (mejor) {
      const x = mejor.resumen;
      frases.push(`Desde ${u.etiqueta}${u.mio ? '' : ` de ${nombre}`} (${hectares(u.area)}), la ruta de menor costo llega al tramo <b>${esc(mejor.tramo.nombre)}</b> en <b>${number(x.longitud_km, 1)} km</b>: ${x.fuera_bosque_km >= 0.05 ? `${number(x.por_bosque_km, 1)} km van por bosque y <b>${number(x.fuera_bosque_km, 1)} km</b> están fuera del bosque, que serían los que habría que restaurar.` : 'todo el recorrido va por bosque, así que en ese trayecto no haría falta restaurar: conviene proteger el bosque por donde pasa.'}`);
      const otras = alc.filter((r) => !r.dentro && r !== mejor);
      if (otras.length) frases.push(`También hay ruta ${otras.map((r) => `al tramo ${esc(r.tramo.nombre)} (${number(r.resumen.longitud_km, 1)} km)`).join(' y ')}. Haga clic en otro parche del mapa para ver sus rutas.`);
    }
    if (!dentro && !mejor) frases.push(`No hay ruta posible desde ${u.etiqueta} hasta el Corredor Mesoamericano dentro del área evaluada.`);
    pintarRespuesta(caja, '¿Cómo conectar un bosque con el Corredor Mesoamericano?', frases,
      'Es una ruta hipotética de menor costo, calculada con resistencias supuestas para cada cobertura: no es un corredor oficial ni garantiza que la fauna la use. Antes de restaurar hay que verificar en campo.',
      'Cobertura SINIA 2021, JRC 2025 y ESRI 2024 | ríos del IGNTG | entorno de 25 km alrededor de la cuenca | tramos del corredor: Almanaque Azul');
  }
  /** Al llegar con la pregunta del corredor, las rutas se calculan solas desde el parche más grande. */
  function rutasDelParcheMayor() {
    if (PREGUNTA !== 'corredor' || !st.areas || !st.rutas.activo) return;
    const ids = [...(st.objetivo || st.areas.keys())].filter((id) => st.areas.has(id));
    if (!ids.length) return;
    const mayor = ids.reduce((a, b) => (st.areas.get(b) > st.areas.get(a) ? b : a));
    responderRutas();
    rutasDesde(mayor);
  }

  // ---------------------------------------------------------------- inicio
  try {
    [st.data, st.territory] = await Promise.all([api('/api/v1/panel/statistics'), api('/api/v1/territory'), window.CHCP.consultarActualizacion()]);
  } catch (error) {
    $('#rs-results').innerHTML = `<p class="rs-warn">No se pudieron cargar los datos: ${esc(error.message)}</p>`;
    return;
  }
  st.map = L.map('rs-map', { zoomControl: true });
  // La cobertura va bajo los parches, los ríos y las rutas (overlayPane tiene zIndex 400).
  st.map.createPane('rs-cobertura').style.zIndex = 350;
  { const raiz = document.getElementById('v-restauracion');
    window.CHCP.divisor({ panel: document.querySelector('.rs-side'), ancla: raiz, borde: 'derecho', clave: 'rs-side', min: 300, max: 700,
      aplicar: (w) => (w ? raiz.style.setProperty('--rs-side-w', `${w}px`) : raiz.style.removeProperty('--rs-side-w')), alCambiar: () => st.map.invalidateSize() });
    const mapa = document.getElementById('rs-map');
    window.CHCP.divisor({ panel: mapa, borde: 'inferior', clave: 'rs-map-h', min: 280, max: 1400,
      aplicar: (h) => { mapa.style.height = h ? `${h}px` : ''; }, alCambiar: () => st.map.invalidateSize() }); }
  window.CHCP.mapaBase(st.map, { defecto: 'satelite' });
  st.map.on('zoomend', () => { if (st.areas && st.geo) dibujar(); });
  const colorCorr = { Alta: '#1b5e20', Mediana: '#9ccc65', 'Media-baja': '#ffb74d' };
  st.capaCorr = L.geoJSON(st.territory.corridors, { style: (f) => ({ color: colorCorr[f.properties.categoria_etiqueta] || '#7fae00', weight: 1.2, fillColor: colorCorr[f.properties.categoria_etiqueta] || '#a1d303', fillOpacity: 0.12 }), onEachFeature: (f, l) => l.bindTooltip(`${f.properties.nombre}, conectividad ${f.properties.categoria_etiqueta} (Almanaque Azul)`) }).addTo(st.map);
  st.capaCbm = L.geoJSON({ type: 'FeatureCollection', features: tramosMeso() }, { style: { color: '#4a148c', weight: 1.6, fillColor: '#ce93d8', fillOpacity: 0.22 }, interactive: false }).addTo(st.map);
  // Leyenda: cada símbolo se dibuja con el mismo estilo que usa el mapa.
  const sim = (contenido, fondo) => `<svg class="rs-sym" viewBox="0 0 34 16" aria-hidden="true">${fondo ? `<rect width="34" height="16" rx="3" fill="${fondo}"/>` : ''}${contenido}</svg>`;
  const caja = (c, borde = '#0b3d17', op = 0.85) => `<rect x="4" y="2" width="26" height="12" rx="2" fill="${c}" fill-opacity="${op}" stroke="${borde}" stroke-width="1"/>`;
  const item = (simbolo, titulo, nota, capa) => `<li>${capa ? `<button type="button" class="rs-lg-btn" data-capa="${capa}" aria-pressed="true" title="Mostrar u ocultar en el mapa">` : ''}${simbolo}<span><b>${titulo}</b>${nota ? `<small>${nota}</small>` : ''}</span>${capa ? '</button>' : ''}</li>`;
  const otrasRedes = `<svg class="rs-sym" viewBox="0 0 34 16" aria-hidden="true">${PALETA.slice(1, 5).map((c, k) => `<rect x="${2 + k * 8}" y="2" width="7" height="12" rx="1.5" fill="${c}" fill-opacity="0.75"/>`).join('')}</svg>`;
  $('#rs-legend').innerHTML = `
    <div class="rs-lg-grupo"><h3>Bosque (SINIA 2021)</h3><ul>
      ${item(sim(caja(PALETA[0])), 'Red principal', 'el conjunto de parches conectados más grande', 'parches')}
      ${item(otrasRedes, 'Otras redes', 'cada color es una red separada de la principal', 'parches')}
      <li data-si="ampliada" hidden><button type="button" class="rs-lg-btn" data-capa="contexto" aria-pressed="true" title="Mostrar u ocultar en el mapa">${sim('<rect x="4" y="2" width="26" height="12" rx="2" fill="#1b7837" fill-opacity="0.3" stroke="#455a64" stroke-width="1" stroke-dasharray="3 2"/>')}<span><b>Bosque del margen exterior</b><small>hasta 1 km fuera de la subcuenca</small></span></button></li>
    </ul></div>
    <div class="rs-lg-grupo" data-modo="restaurar"><h3>Restauración</h3><ul>
      ${item(sim('<line x1="5" y1="8" x2="29" y2="8" stroke="#e53935" stroke-width="3" stroke-dasharray="5 4"/><circle cx="5" cy="8" r="3.2" fill="#e53935" stroke="#fff"/><circle cx="29" cy="8" r="3.2" fill="#e53935" stroke="#fff"/>'), 'Brecha candidata', 'haga clic para añadirla a su propuesta', 'candidatos')}
      ${item(sim('<line x1="5" y1="8" x2="29" y2="8" stroke="#78909c" stroke-width="3" stroke-dasharray="1.5 4"/><circle cx="5" cy="8" r="3.2" fill="#78909c" stroke="#fff"/><circle cx="29" cy="8" r="3.2" fill="#78909c" stroke="#fff"/>'), 'Brecha que cruza agua o zona construida', 'excluida de las prioridades', 'candidatos')}
      ${item(sim('<line x1="3" y1="8" x2="31" y2="8" stroke="#7cb342" stroke-width="8" stroke-linecap="round"/><line x1="3" y1="8" x2="31" y2="8" stroke="#fff" stroke-width="1.6" stroke-dasharray="4 3"/>'), 'Franja propuesta', 'sigue el terreno: gruesa donde hay que restaurar, punteada donde usa bosque que ya existe', 'restaurado')}
    </ul></div>
    <div class="rs-lg-grupo" data-modo="rutas" hidden><h3>Rutas al corredor</h3><ul>
      ${item(sim('<line x1="3" y1="8" x2="31" y2="8" stroke="#fff" stroke-width="6"/><line x1="3" y1="8" x2="31" y2="8" stroke="#7b1fa2" stroke-width="3.5"/>'), 'Ruta de menor costo', 'evita agua y zonas sin bosque', 'rutas')}
      ${item(sim('<line x1="3" y1="8" x2="31" y2="8" stroke="#fff" stroke-width="5"/><line x1="3" y1="8" x2="31" y2="8" stroke="#7b1fa2" stroke-width="2.6" stroke-dasharray="6 4"/>'), 'Ruta a otro tramo', 'una opción por cada tramo del corredor', 'rutas')}
      ${item(sim('<rect x="2" y="3" width="30" height="10" rx="2" fill="#7b1fa2" fill-opacity="0.38"/>'), 'Zona de rutas alternativas', 'el corredor podría ir por cualquier parte de esta zona con un costo parecido', 'rutas')}
      ${item(sim('<rect x="4" y="2" width="26" height="12" rx="2" fill="#f2c94c" fill-opacity="0.75" stroke="#8a6d00" stroke-width="1.4"/>'), 'Mi polígono', 'traído de la Plataforma o subido aquí')}
      ${item(sim('<line x1="3" y1="8" x2="31" y2="8" stroke="#fff" stroke-width="5"/><line x1="3" y1="8" x2="31" y2="8" stroke="#c8321e" stroke-width="3" stroke-dasharray="5 4"/>'), 'Enlace entre mis polígonos', 'rojo si cruza tierra sin bosque; verde si va por bosque')}
    </ul></div>
    <div class="rs-lg-grupo"><h3>Referencia</h3><ul>
      ${item(sim('<line x1="3" y1="8" x2="31" y2="8" stroke="#fff" stroke-width="3"/>', '#5b6b5e'), 'Límite de la subcuenca', '', 'borde')}
      ${item(sim('<path d="M3 11 C10 3, 18 13, 31 5" fill="none" stroke="#1f78b4" stroke-width="2.4"/>'), 'Ríos', 'IGNTG 2022; HydroSHEDS donde falta', 'rios')}
      ${item(sim('<rect x="3" y="2" width="28" height="12" rx="2" fill="#ce93d8" fill-opacity="0.45" stroke="#4a148c" stroke-width="1.4"/>'), 'Corredor Biológico Mesoamericano', '', 'cbm')}
      ${item(sim('<rect x="3" y="2" width="28" height="12" rx="2" fill="#9ccc65" fill-opacity="0.3" stroke="#7fae00" stroke-width="1.2"/>'), 'Otros corredores', 'Almanaque Azul; el tono indica su conectividad', 'corredores')}
    </ul></div>`;
  $('#rs-legend').insertAdjacentHTML('afterbegin', '<p class="rs-lg-ayuda">Haga clic en un elemento de la leyenda para mostrarlo u ocultarlo en el mapa.</p>');
  $('#rs-legend').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-capa]');
    if (!b) return;
    const k = b.dataset.capa;
    if (st.ocultas.has(k)) st.ocultas.delete(k); else st.ocultas.add(k);
    aplicarVisibilidad();
  });
  const subs = Object.values(st.data.territorios).filter((t) => t && t.id !== 'chcp').sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  // red_disponible indica si existe la red de parches precalculada de la subcuenca.
  const pendiente = (t) => (t.red_disponible === undefined ? (t.version_datos ?? 0) < 0 : !t.red_disponible);
  function disponibles() { return subs.filter((t) => !pendiente(t)); }
  function elegir(id) { st.escenarios = { A: [], B: [] }; history.replaceState(null, '', `${location.pathname}?id=${id}${PREGUNTA ? `&pregunta=${PREGUNTA}` : ''}`); cargar(id); }
  const opcion = (t) => `<option value="${t.id}">${esc(t.nombre)}${pendiente(t) ? ', pendiente' : ''}</option>`;
  const listas = disponibles(), faltan = subs.filter(pendiente);
  $('#rs-select').innerHTML = listas.length && faltan.length
    ? `<optgroup label="Con red de parches">${listas.map(opcion).join('')}</optgroup><optgroup label="Pendientes de cálculo">${faltan.map(opcion).join('')}</optgroup>`
    : subs.map(opcion).join('');
  $('#rs-select').addEventListener('change', (e) => elegir(e.target.value));
  $('#rs-copiar').addEventListener('click', () => {
    const otra = st.esc === 'A' ? 'B' : 'A';
    st.escenarios[otra] = st.escenarios[st.esc].map((x) => ({ ...x }));
    st.esc = otra;
    $$('#rs-scen button').forEach((x) => x.setAttribute('aria-selected', String(x.dataset.s === otra)));
    if (st.areas) actualizar();
  });
  $$('#rs-scen button').forEach((b) => b.addEventListener('click', () => {
    st.esc = b.dataset.s;
    $$('#rs-scen button').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    if (st.areas) actualizar();
  }));
  /** La leyenda muestra solo lo que se ve en el modo actual, para no saturar al usuario. */
  function leyendaVisible() {
    $$('#rs-legend [data-modo]').forEach((g) => { g.hidden = st.tarea === 'finca' ? false : g.dataset.modo !== (st.rutas.activo ? 'rutas' : 'restaurar'); });
    $$('#rs-legend [data-si="ampliada"]').forEach((x) => { x.hidden = !st.ampliada; });
  }
  // Dos modos excluyentes: restaurar brechas (clic en líneas o «Unir dos parches») y rutas al corredor.
  function modo(rutas) {
    st.rutas.activo = rutas;
    if (rutas) { st.unir = null; $('#rs-unir').classList.remove('on'); }
    $('#rs-hint').textContent = rutas ? 'La ruta sale de la red principal, con sus franjas ya puestas. Para cambiar el origen, haga clic en otro parche del mapa.' : '';
    leyendaVisible();
    if (st.areas) dibujar();
  }
  /** Tres tareas: cada una muestra solo los bloques que necesita (data-tareas) y fija el modo del mapa. */
  function tarea(t) {
    st.tarea = t;
    $$('.rs-tareas [data-tarea]').forEach((b) => { const on = b.dataset.tarea === t; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); });
    $$('#v-restauracion [data-tareas]').forEach((x) => { x.hidden = !x.dataset.tareas.split(' ').includes(t); });
    $('#rs-dentro-l').hidden = !(t === 'finca' && mio.geo);
    modo(t === 'corredor');
    if (t === 'finca' && !mio.geo) $('#rs-hint').textContent = 'Traiga su polígono de la Plataforma o suba un KML o GeoJSON.';
    if (t === 'corredor' && st.areas && !(st.rutas.ultimo && !st.rutas.ultimo.mio)) rutasDeLaRedPrincipal();
    if (st.areas) { prioridades(); actualizar(); }
  }
  $$('.rs-tareas [data-tarea]').forEach((b) => b.addEventListener('click', () => tarea(b.dataset.tarea)));
  // Definiciones breves de cada término (botones «i»). Un clic abre; otro clic, Escape o clic fuera cierra.
  const DEF = {
    red: '<b>Red de bosque:</b> parches de bosque separados por menos de la distancia de análisis (500 m por defecto). Cada color del mapa es una red; menos redes significa un bosque más unido.',
    brecha: '<b>Brecha:</b> el tramo sin bosque más corto entre dos parches de redes distintas. Cerrarla con una franja restaurada uniría las dos redes.',
    franja: '<b>Franja:</b> la restauración hipotética que une dos parches. No es una línea recta: sigue el camino de menor costo de restauración sobre la cobertura 2021. Aprovecha el bosque que ya existe, prefiere rastrojo y orillas sin bosque, evita pastos y cultivos cuando hay alternativa y nunca pasa por agua ni zonas construidas. Donde el mapa 2023 ya muestra bosque, restaurar cuesta menos. Su superficie es lo que falta restaurar × el ancho elegido.',
    ancho: '<b>Ancho de la franja:</b> más ancha tiene menos efecto de borde y funciona mejor como paso, pero necesita más hectáreas. Por debajo del ancho de referencia (100 m) se supone que rinde en proporción a su ancho.',
    iic: '<b>Índice integral de conectividad (IIC):</b> mide cuánto del bosque está al alcance de otro bosque a través de la red (Pascual-Hortal y Saura, 2006). Aquí importa cuánto sube en porcentaje, no su valor absoluto.',
    ec: '<b>Conectividad equivalente (EC):</b> el IIC expresado en hectáreas: el tamaño de un solo parche que daría la misma conectividad. Sirve para comparar subcuencas.',
    escenario: '<b>Propuestas A y B:</b> dos versiones de restauración para la misma subcuenca, para compararlas antes de decidir. Por ejemplo, A con la sugerencia del simulador y B con su propia versión (otras franjas, más anchas o solo las de orilla). El mapa muestra la propuesta activa; las cifras de arriba la comparan con la otra.',
    robusta: '<b>Robusta:</b> la brecha sigue entre las mejores con distancias de 250 m, 500 m y 1 km. Si solo destaca con una, el resultado depende de ese supuesto.',
    umbral: '<b>Distancia de análisis:</b> dos parches a menos de esta distancia se consideran conectados. 500 m es la del método original; 250 m y 1 km sirven para medir la sensibilidad.',
    efectividad: '<b>Ancho funcional de referencia:</b> ancho desde el cual se supone que un enlace funciona plenamente. Una franja más angosta rinde en proporción a su ancho, porque buena parte sería borde.',
    rios: '<b>Preferencia por ríos y quebradas:</b> entre brechas con beneficio parecido, sube en la lista las que restauran orilla sin bosque (franja de 50 m a cada lado del cauce, IGNTG). La vegetación de ribera protege el agua y sirve de paso, y la Ley 1 de 1994 (art. 23) protege al menos 10 m a cada lado. Solo cambia el orden; la mejora de conectividad mostrada no cambia.',
    dentro: '<b>Solo brechas que tocan mi polígono:</b> las sugerencias se limitan a franjas cuyo trazado pasa por su finca o polígono, para restaurar dentro de él. Desmárquelo para ver las de toda la subcuenca.',
  };
  const pop = $('#rs-pop');
  let popDe = null;
  function cerrarPop() { pop.hidden = true; if (popDe) popDe.setAttribute('aria-expanded', 'false'); popDe = null; }
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest('.rs-i');
    if (!b) { if (!ev.target.closest('#rs-pop')) cerrarPop(); return; }
    ev.preventDefault(); ev.stopPropagation();
    if (popDe === b) { cerrarPop(); return; }
    cerrarPop();
    pop.innerHTML = DEF[b.dataset.def] || '';
    pop.hidden = false;
    const r = b.getBoundingClientRect();
    const w = pop.offsetWidth, h = pop.offsetHeight;
    pop.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.left - 12))}px`;
    pop.style.top = `${r.bottom + 8 + h > window.innerHeight ? Math.max(8, r.top - h - 8) : r.bottom + 8}px`;
    b.setAttribute('aria-expanded', 'true'); popDe = b;
  }, true);
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && popDe) { const b = popDe; cerrarPop(); b.focus(); } });
  window.addEventListener('scroll', cerrarPop, true);
  tarea('red');
  $('#rs-sugerir').addEventListener('click', sugerir);
  $('#rs-rios').addEventListener('change', () => { if (st.areas) { prioridades(); resultados(); } });
  $('#rs-dentro').addEventListener('change', () => { if (st.areas) prioridades(); });
  $('#rs-unir').addEventListener('click', (e) => {
    if (st.rutas.activo) tarea('red');
    st.unir = st.unir === null ? true : null;
    e.currentTarget.classList.toggle('on', st.unir !== null);
    $('#rs-hint').textContent = st.unir ? 'Haga clic en el primer parche.' : '';
    if (st.areas) dibujar();
  });
  $('#rs-limpiar').addEventListener('click', () => { st.escenarios[st.esc] = []; if (st.areas) actualizar(); });
  $('#rs-ancho').addEventListener('change', () => { if (st.rutas.ultimo?.mio) pintarRutas(); if (st.areas) { prioridades(); actualizar(); responderRestaurar(); } });
  $('#rs-cob-chk').addEventListener('change', (e) => alternarCobertura(e.target.checked));
  $('#rs-rib-chk').addEventListener('change', (e) => alternarRibera(e.target.checked));
  $('#rs-umbral-sel').addEventListener('change', (e) => { if (!st.areas) return; st.umbral = Number(e.target.value); construirRed(st.id, false); });
  $('#rs-ref').addEventListener('change', () => { if (st.areas) { prioridades(); actualizar(); } });
  $('#rs-excluir').addEventListener('change', () => { if (st.areas) prioridades(); });
  $('#rs-plan-btn').addEventListener('click', () => { if (st.areas) plan(); });
  fetch(window.CHCP.valFile('indice.json')).then((r) => (r.ok ? r.json() : null)).then((j) => { st.validacion = (j?.mapas || []).find((x) => x.mapa === 'sinia_2021') || null; if (st.areas) actualizar(); }).catch(() => {});
  const parametros = new URLSearchParams(location.search), pedido = parametros.get('id');
  const conRed = listas.find((t) => (t.estructura_2021?.metricas_red?.numero_componentes || 0) > 1) || listas[0] || subs[0];
  // Desde la portada con «toda la cuenca»: la cuenca es muy grande para simular parche por parche, así
  // que se abre como ejemplo una subcuenca con varias redes de bosque separadas; se prueban de la más pequeña (carga rápido) a la más grande.
  const redesDe = (t) => t.estructura_2021?.metricas_red?.numero_componentes || 0;
  // Se prueban en orden hasta encontrar una con brechas que convenga cerrar, para que el ejemplo responda la pregunta.
  const candidatas = PREGUNTA === 'restaurar' ? listas.filter((t) => redesDe(t) > 1).sort((a, b) => a.area_ha - b.area_ha) : [];
  const conBrechas = () => (st.areas ? (st.evaluados && st.evaluados.length ? st.evaluados : evaluar()) : []).some((c) => !c.excluido && c.por_ha > 0);
  if (st.data.territorios[pedido]) await cargar(pedido);
  else if (PREGUNTA && candidatas.length) {
    for (const c of candidatas.slice(0, 10)) { st.ejemplo = c.id; await cargar(c.id); if (conBrechas()) break; }
  } else { st.ejemplo = PREGUNTA ? conRed.id : null; await cargar(conRed.id); }
  if (parametros.get('modo') === 'rutas' && !$('#rs-rutas-btn').disabled) { tarea('corredor'); rutasDelParcheMayor(); }
  if (parametros.get('poligono') === '1' && st.areas) { tarea('finca'); const g = geoGuardada(); if (g) await abrirMio(g); }

  // ---------------------------------------------------------------- recorrido guiado
  const PASOS = [
    { titulo: 'Qué hace el simulador', texto: '<p>Permite probar <b>dónde restaurar bosque</b> para volver a conectar parches aislados, y medir cuánto mejoraría la conectividad.</p><p>Todo lo que propone es <b>hipotético</b>: sirve para comparar opciones antes de ir a campo.</p>' },
    { sel: '#rs-paso1', titulo: 'Elija la subcuenca', texto: 'Las subcuencas marcadas como «pendientes» aún no tienen su red de bosque calculada.', prueba: 'elija otra subcuenca en la lista; el recorrido sigue solo.', accion: { sel: '#rs-select', evento: 'change' } },
    { sel: '#rs-map', titulo: 'El mapa', texto: '<p>Cada color es una <b>red de bosque</b>: parches lo bastante cerca para considerarse conectados. Las <b>líneas rojas discontinuas</b> son brechas que convendría cerrar; las grises cruzan agua o zonas urbanas.</p><p>En azul, los ríos del IGNTG.</p>' },
    { sel: '#rs-paso2', titulo: '¿Qué quiere lograr?', texto: '<b>Reconectar el bosque</b>: cerrar brechas entre redes de la subcuenca. <b>Llegar al Corredor Mesoamericano</b>: haga clic en un parche y verá por dónde conectaría. <b>Trabajar con mi finca</b>: traiga su polígono y vea cómo unirlo con el bosque.' },
    { sel: '#rs-accion', titulo: 'Sugerirme dónde restaurar', texto: 'Elige las franjas que más mejoran la conectividad por hectárea, una tras otra, y las pone en el mapa. Con la casilla de <b>ríos y quebradas</b>, entre opciones parecidas prefiere las que restauran orilla.', prueba: 'pulse «Sugerirme dónde restaurar».', accion: { sel: '#rs-sugerir', evento: 'click' } },
    { sel: '#rs-paso3', titulo: 'Sus franjas', texto: 'Cada franja lleva un número en el mapa y su <b>por qué aquí</b>. Quite las que no le convengan con la ×. Con <b>Propuesta A y B</b> puede comparar dos versiones, por ejemplo la sugerencia y la suya.' },
    { sel: '#rs-resumen', titulo: 'Resultados', texto: 'Encima del mapa, cuánto cambia: redes de bosque, bosque en la red principal, mejora de la conectividad y hectáreas. Debajo, en «Indicadores técnicos», la tabla completa (IIC, EC, sensibilidad al umbral, escenarios A y B) y lo que el simulador mide y no mide. Los botones <b>i</b> explican cada término.' },
    { sel: '.rs-capas', titulo: 'Capas de contexto', texto: 'Active la <b>cobertura y uso del suelo 2021</b> para ver qué hay en las brechas (pasto, cultivos, poblados…) o los <b>ríos y su franja ribereña</b>.', prueba: 'marque una de las dos casillas.', accion: { sel: '.rs-capas', evento: 'change' } },
    { titulo: 'Recuerde', texto: '<p>El simulador mide <b>conectividad estructural</b> (la disposición del bosque), no comprueba que la fauna se desplace. Antes de restaurar hay que verificar en campo, la tenencia de la tierra y el uso actual.</p>' },
  ];
  const recorrido = () => window.CHCP_TOUR?.iniciar(PASOS, { clave: 'simulador', textoFin: 'Entendido' });
  $('#rs-ayuda').addEventListener('click', recorrido);
  window.CHCP_TOUR?.invitar('simulador', 'Le explicamos el simulador en 1 minuto.', recorrido);
})();

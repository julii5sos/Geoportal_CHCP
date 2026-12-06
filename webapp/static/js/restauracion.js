/* Simulador de restauración para la conectividad estructural (escenarios A y B frente al actual).
   Todo se calcula en el navegador sobre la red precalculada de cada subcuenca. Un corredor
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
    // Corredores que siguen el terreno: trazado de menor costo de restauración por par de parches.
    malla: null, trazos: new Map(),
    // Tres tareas; lo esencial arriba y el detalle técnico en un desplegable, en una sola vista para todos.
    tarea: 'red', detalleAbierto: false, kpiPrev: null, asistente: false, minHa: 1,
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
  // referencia (por debajo, buena parte de el corredor es borde). Ver DECISIONES_METODOLOGICAS.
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
    st.planTodo = null;
    if (i >= 0) lista.splice(i, 1); else { lista.push({ ...item, ancho: Number($('#rs-ancho').value) }); trazoDe(item); }
    actualizar();
  }

  // ---------------------------------------------------------------- mapa
  function dibujar() {
    const map = st.map;
    Object.values(st.capas).forEach((c) => c && map.removeLayer(c));
    const r = R.analizar(st.areas, enlaces(st.esc), st.paisaje);
    st.redesVisibles = r.redes;
    // Verde según la distancia a la red principal (con las aristas a hasta 1 km y los corredores propuestos).
    const dist = R.distanciaAPrincipal(r.red, st.aristasDist);
    st.clasesRedes = new Set([...r.red.values()].map((x) => R.claseDistanciaRed(x, dist)));
    st.colorRed = new Map([...r.red].map(([id, x]) => [id, R.verdeRed(x, dist)]));  // también para el mapa de la ficha
    if (st.geo.contexto?.features?.length) {
      st.capas.contexto = L.geoJSON(st.geo.contexto, {
        style: (f) => { const red = r.red.get(f.properties.patch_id); return { color: st.unir?.has?.(f.properties.patch_id) ? '#f9a825' : '#455a64', weight: st.unir?.has?.(f.properties.patch_id) ? 4 : 0.8, dashArray: '3 3', fillColor: R.verdeRed(red ?? 0, dist), fillOpacity: 0.45 }; },
        onEachFeature: (f, l) => {
          l.bindTooltip(`Parche del margen exterior #${f.properties.patch_id}, ${hectares(f.properties.area_ha)}, fuera de la subcuenca, se usa como contexto de la red`);
          l.on('click', () => clicParche(f.properties.patch_id));
        },
      }).addTo(map);
    }
    st.capas.parches = L.geoJSON(st.geo.parches, {
      style: (f) => { const red = r.red.get(f.properties.patch_id); return { color: st.unir?.has?.(f.properties.patch_id) ? '#f9a825' : '#0b3d17', weight: st.unir?.has?.(f.properties.patch_id) ? 4 : 0.6, fillColor: R.verdeRed(red, dist), fillOpacity: (st.areas.get(f.properties.patch_id) || 0) < st.minHa ? 0.35 : red === 0 ? 0.85 : 0.7 }; },
      onEachFeature: (f, l) => {
        const total = st.areas.get(f.properties.patch_id);
        l.bindTooltip(`Parche #${f.properties.patch_id}, ${hectares(f.properties.area_ha)} en la subcuenca${total > f.properties.area_ha + 0.01 ? ` (${hectares(total)} en total: continúa fuera)` : ''}, red ${r.red.get(f.properties.patch_id) + 1}`);
        l.on('click', () => clicParche(f.properties.patch_id));
      },
    }).addTo(map);
    const activos = new Set(st.escenarios[st.esc].map((x) => `${Math.min(x.a, x.b)}-${Math.max(x.a, x.b)}`));
    st.capas.candidatos = L.layerGroup(st.candidatos.filter((c) => !activos.has(`${Math.min(c.a, c.b)}-${Math.max(c.a, c.b)}`) && !esPequena(c)).map((c) => {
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
      g.eachLayer((l) => { l.bindTooltip(`Opción del asistente: tramo sin bosque entre los parches #${c.a} y #${c.b}.${motivo}${corta} <br>Clic para añadirla a la propuesta ${st.esc}.`); l.on('click', () => agregar(c)); });
      return g;
    })).addTo(map);
    st.capas.restaurado = L.layerGroup(st.escenarios[st.esc].map((x) => {
      const tz = st.trazos.get(clave(x.a, x.b));
      // Línea de grosor fijo; el ancho real del corredor se indica en el tooltip y en la ficha.
      const mpp = 40075016.686 * Math.cos(map.getCenter().lat * Math.PI / 180) / 2 ** (map.getZoom() + 8);
      const ancho = Math.max(4, Math.min(48, x.ancho / mpp)) - 3;
      let g, medio;
      if (tz?.tramos?.length) {
        // Continua donde hay que restaurar; fina y punteada donde el corredor aprovecha bosque existente.
        g = L.layerGroup(tz.tramos.flatMap((tr) => (tr.linea.length < 2 ? [] : tr.fuera
          ? trazoCorredor(tr.linea, ancho + 3)
          : trazoPorBosque(tr.linea))));
        const largo = tz.tramos.filter((tr) => tr.fuera && tr.linea.length).sort((a, b) => b.linea.length - a.linea.length)[0] || tz.tramos[0];
        medio = largo.linea[Math.floor(largo.linea.length / 2)];
      } else {
        const ll = x.linea.map(([a, b]) => [b, a]);
        g = L.layerGroup(trazoCorredor(ll, ancho + 3));
        medio = [(ll[0][0] + ll[1][0]) / 2, (ll[0][1] + ll[1][1]) / 2];
      }
      const k = st.escenarios[st.esc].indexOf(x) + 1;
      g.addLayer(L.marker(medio, { icon: L.divIcon({ className: 'rs-num-mapa', html: String(k), iconSize: [24, 24] }), keyboard: false })
        .bindTooltip(`<b>Corredor ${k}: por qué aquí</b><br>${porQue(x).join('<br>')}`, { direction: 'top' }));
      g.eachLayer((l) => { if (l instanceof L.Marker) return; l.bindTooltip(`Corredor propuesto ${k}: ${number(metros(x), 0)} m a restaurar × ${x.ancho} m (${hectares(haFranja(x), 2)} hipotéticas), efectividad supuesta ${number(efectividad(x.ancho) * 100, 0)} %. Clic para quitar.`); l.on('click', () => agregar(x)); });
      return g;
    })).addTo(map);
    st.capas.plan = st.tarea === 'red' ? dibujarPlan(map) : null;
    // Los ríos van sobre los parches (se ven dentro del bosque) y bajo brechas y enlaces.
    if (st.capaRios) { st.capaRios.bringToFront(); st.capas.candidatos?.eachLayer?.((g) => g.eachLayer?.((l) => l.bringToFront?.())); st.capas.restaurado?.eachLayer?.((g) => g.eachLayer?.((l) => l.bringToFront?.())); }
    aplicarVisibilidad();
    leyendaVisible();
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
      const plan = Boolean(st.planTodo && st.planTodo.id === st.id && st.tarea === 'red');
      const oculta = st.ocultas.has(k) || (k === 'candidatos' && (st.rutas.activo || st.tarea !== 'red' || plan || !st.asistente)) || (k === 'restaurado' && (st.tarea === 'finca' || plan))
        // La ruta al corredor es de la tarea «Conectar con el Corredor Mesoamericano»: en las otras no se muestra.
        || (k === 'rutas' && st.tarea !== 'corredor');
      if (oculta) { if (st.map.hasLayer(capa)) st.map.removeLayer(capa); } else if (!st.map.hasLayer(capa)) capa.addTo(st.map);
    }
    $$('#rs-legend [data-capa]').forEach((b) => b.setAttribute('aria-pressed', String(!st.ocultas.has(b.dataset.capa))));
  }
  function clicParche(id) {
    if (st.rutas.activo) { rutasDesde(id); return; }
    if (!(st.unir instanceof Set)) return;
    const haP = st.areas.get(id) || 0;
    if (haP < st.minHa && !st.unir.has(id)) { $('#rs-hint').textContent = `El parche #${id} tiene ${hectares(haP, 2)}, menos del mínimo de ${st.minHa} ha que eligió en «Ajustes».`; return; }
    $('#rs-hint').textContent = '';
    // Elegir parches: un clic lo agrega, otro clic lo quita.
    if (st.unir.has(id)) st.unir.delete(id); else st.unir.add(id);
    pintarElegidos();
    dibujar();
  }
  const MAX_ELEGIDOS = 15, MAX_DIST_ELEGIDOS_M = 8000;
  function pintarElegidos() {
    const caja = $('#rs-elegidos');
    const sel = st.unir instanceof Set ? [...st.unir] : null;
    caja.hidden = !sel;
    if (!sel) return;
    const ha = sel.reduce((t, id) => t + (st.areas.get(id) || 0), 0);
    caja.innerHTML = sel.length
      ? `<p class="rs-note"><b>${sel.length} parche${sel.length > 1 ? 's' : ''} elegido${sel.length > 1 ? 's' : ''}</b> (${hectares(ha, 1)}): ${sel.map((id) => `#${id}`).join(', ')}. Toque otro parche para sumarlo o uno elegido para quitarlo.</p>
        <div class="rs-tools"><button class="btn btn-s rs-unir-ya" type="button" id="rs-unir-ya"${sel.length < 2 ? ' disabled' : ''}>Unir ${sel.length < 2 ? 'los elegidos' : `estos ${sel.length} parches`}</button><button class="rs-link" type="button" id="rs-elegir-limpiar">Empezar de nuevo</button></div>`
      : '<p class="rs-note">Toque en el mapa los parches de bosque que quiere unir (dos o más). El simulador traza los corredores que los unen con el mínimo de restauración, siguiendo el terreno.</p>';
    $('#rs-unir-ya')?.addEventListener('click', unirElegidos);
    $('#rs-elegir-limpiar')?.addEventListener('click', () => { st.unir = new Set(); pintarElegidos(); dibujar(); });
  }
  /**
   * Une los parches que eligió la persona: traza el corredor sobre el terreno entre cada par y elige,
   * con un árbol de expansión mínima, las que los unen todos con la menor superficie a restaurar.
   */
  function unirElegidos() {
    const sel = [...st.unir].filter((id) => st.prep.has(id)).slice(0, MAX_ELEGIDOS);
    if (sel.length < 2) return;
    const nota = $('#rs-elegidos .rs-note');
    const pares = [];
    for (let i = 0; i < sel.length; i += 1) for (let j = i + 1; j < sel.length; j += 1) {
      const c = R.masCercano(st.prep.get(sel[i]), st.prep.get(sel[j]));
      if (c.d > MAX_DIST_ELEGIDOS_M) continue;
      const item = { a: sel[i], b: sel[j], d: c.d, linea: [c.a, c.b], tipo: 'franja' };
      const t = trazoDe(item);
      if (t?.sin_paso) continue;
      pares.push({ item, peso: t ? Math.max(t.restaurar_m, st.malla?.paso || 0) + t.por_bosque_m * 0.02 : c.d });
    }
    pares.sort((x, y) => x.peso - y.peso);
    const padre = new Map(sel.map((id) => [id, id]));
    const raiz = (k) => { while (padre.get(k) !== k) k = padre.get(k); return k; };
    const elegidas = [];
    for (const p of pares) { const ra = raiz(p.item.a), rb = raiz(p.item.b); if (ra === rb) continue; padre.set(ra, rb); elegidas.push(p.item); }
    const grupos = new Set(sel.map(raiz)).size;
    // Si el trazado no tiene nada que restaurar, esos parches ya se tocan por bosque: no hace falta corredor.
    const yaUnidos = elegidas.filter((x) => { const t = st.trazos.get(clave(x.a, x.b)); return t && !t.sin_paso && t.restaurar_m < 1; });
    elegidas.splice(0, elegidas.length, ...elegidas.filter((x) => !yaUnidos.includes(x)));
    const ancho = Number($('#rs-ancho').value);
    const lista = st.escenarios[st.esc];
    st.planTodo = null;
    for (const x of elegidas) {
      if (lista.some((y) => clave(y.a, y.b) === clave(x.a, x.b))) continue;
      lista.push({ ...x, ancho });
    }
    st.unir = null;
    $('#rs-unir').classList.remove('on'); $('#rs-unir').setAttribute('aria-pressed', 'false');
    $('#rs-unir').textContent = 'Elegir en el mapa los parches que quiero unir';
    pintarElegidos();
    actualizar();
    const ha = elegidas.reduce((t, x) => t + haFranja({ ...x, ancho }), 0);
    $('#rs-elegir-nota').innerHTML = elegidas.length
      ? `${elegidas.length > 1 ? 'Se añadieron' : 'Se añadió'} <b>${elegidas.length} corredor${elegidas.length === 1 ? '' : 'es'}</b> (${hectares(ha, 1)}) para unir los ${sel.length} parches que eligió${yaUnidos.length ? `; ${yaUnidos.length === 1 ? 'un par ya se une' : `${yaUnidos.length} pares ya se unen`} por bosque continuo y solo hay que protegerlo` : ''}${grupos > 1 ? `; ${grupos - 1 === 1 ? 'uno no se pudo unir' : `${grupos - 1} no se pudieron unir`} (más de ${number(MAX_DIST_ELEGIDOS_M / 1000, 0)} km o separados por un lago o zona urbana)` : ''}. Cada corredor lleva su número y su «por qué aquí»; quite los que no le convengan con la ×.`
      : `No hace falta restaurar: los ${sel.length} parches que eligió ya se unen por bosque continuo${grupos > 1 ? ', salvo los que están a más de 8 km o separados por un lago o zona urbana' : ''}. Lo importante es proteger ese bosque.`;
    const ll = elegidas.flatMap((x) => (st.trazos.get(clave(x.a, x.b))?.linea || x.linea.map(([lon, lat]) => [lat, lon])));
    if (ll.length) st.map.fitBounds(L.latLngBounds(ll).pad(0.3));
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
    if (!x.n) return `<p class="rs-note">La propuesta ${nombre} aún no tiene corredores. Elija en el mapa los parches que quiere unir o pida ayuda al «Asistente de diseño».</p>`;
    const unidas = base.r.redes - x.r.redes;
    const iic = gananciaPct(x, base);
    const aviso = [];
    if (x.ef < 0.999) aviso.push(`Con los anchos elegidos, la efectividad supuesta de los enlaces es del ${number(x.ef * 100, 0)} %; la ganancia ajustada sería de ${number(iic * x.ef, 1)} %.`);
    if (x.cruzan) aviso.push(`${x.cruzan} enlace(s) cruzan agua o zonas construidas: revise si son viables.`);
    return `${aviso.length ? `<p class="rs-warn">${aviso.join(' ')}</p>` : ''}<p><b>Propuesta ${nombre}:</b> si ${x.n} enlace(s) propuesto(s) (${hectares(x.ha, 2)} hipotéticas) llegaran a existir como bosque, la red estructural ${unidas > 0 ? `uniría ${unidas + 1} redes en una (de ${base.r.redes} a ${x.r.redes} redes)` : 'no uniría redes distintas, pero acortaría caminos dentro de una red'}; la red principal pasaría de ${hectares(base.r.red_mayor_ha, 0)} a ${hectares(x.r.red_mayor_ha, 0)} de bosque conectado y el índice de conectividad integral (IIC) ${iic >= 0 ? 'aumentaría' : 'cambiaría'} un ${number(iic, 1)} %${x.ha > 0 ? ` (${number(iic / x.ha, 2)} % por hectárea restaurada)` : ''}.</p>`;
  }
  function resultados() {
    if (st.planTodo && st.planTodo.id === st.id && st.tarea === 'red') {
      $('#rs-results').innerHTML = `${window.CHCP.procedencia(st.data, 'C', st.data.territorios[st.id], '<span>Plan calculado en su navegador sobre la cobertura precalculada</span>')}${explicacionPlan()}`;
      $('#rs-plan-geojson').addEventListener('click', exportarPlan);
      window.CHCP_GRAF?.activarTooltips($('#rs-results'));
      resumenPlan();
      return;
    }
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
      ['Superficie hipotética de los corredores', (x) => hectares(x.ha, 2), () => '', 'largo × ancho elegido; no es un diseño'],
    ];
    const max = Math.max(base.r.iic, A.r.iic, B.r.iic) || 1;
    const X = st.esc === 'B' ? B : A;
    const abierto = st.detalleAbierto;
    $('#rs-results').innerHTML = `
      ${window.CHCP.procedencia(st.data, 'C', st.data.territorios[st.id], '<span>Red precalculada (tipo B) recalculada en su navegador</span>')}
      <div class="rs-res-head"><h2>Qué cambiaría con la propuesta ${st.esc}, explicado</h2><button class="btn btn-s" id="rs-export" type="button">Descargar corredores (GeoJSON)</button></div>
      ${explicacion(base, A, B)}
      <details class="rs-tecnico" id="rs-tecnico"${abierto ? ' open' : ''}><summary>Tabla técnica completa: IIC, EC, sensibilidad y propuestas A y B <button type="button" class="rs-i" data-def="escenario" aria-label="Qué significa">i</button> y alcance del simulador</summary>
      <table class="fi-table rs-table"><thead><tr><th>Indicador</th><th>Actual</th><th${st.esc === 'A' ? ' class="on"' : ''}>Propuesta A</th><th${st.esc === 'B' ? ' class="on"' : ''}>Propuesta B</th></tr></thead><tbody>
      ${filas.map(([n, v, d, h]) => `<tr><td>${n}<small>${h}</small></td><td>${v(base)}</td><td>${v(A)} ${A.n ? d(A) : ''}</td><td>${v(B)} ${B.n ? d(B) : ''}</td></tr>`).join('')}
      </tbody></table>
      ${umbralesDisponibles().length < UMBRALES.length ? `<p class="rs-note">La sensibilidad con umbral de 1 km y el margen exterior estarán disponibles ${window.CHCP.pendiente('tras')}.</p>` : ''}
      <div class="rs-bars">${[['Actual', base, '#90a4ae'], ['A', A, '#43a047'], ['B', B, '#1e88e5']].map(([n, x, c]) => `<div><span>IIC ${n}</span><i><b style="width:${x.r.iic / max * 100}%;background:${c}"></b></i></div>`).join('')}</div>
      ${lectura('A', base, A)}${lectura('B', base, B)}
      <div class="rs-niveles"><b>Qué mide y qué no mide este simulador</b><ul>
        <li><span class="ok">Sí</span> <b>Conexión matemática:</b> agrega un enlace entre dos parches en el grafo (umbral ${number(st.umbral, 0)} m, distancias en UTM 17N)${st.ampliada ? `, incluido el bosque hasta ${number(st.geo.red.margen_m, 0)} m fuera de la subcuenca, con cada parche completo aunque cruce la divisoria` : ''}.</li>
        <li><span class="ok">Sí</span> <b>Sensibilidad al umbral:</b> la ganancia se recalcula con ${umbralesDisponibles().map((t) => (t >= 1000 ? '1 km' : `${t} m`)).join(', ')}; una prioridad es robusta si se mantiene en todos.</li>
        <li><span class="mid">Supuesto</span> <b>Efectividad según el ancho:</b> un enlace más angosto que ${$('#rs-ref').value} m rinde en proporción a su ancho; es un supuesto para no favorecer corredores que serían casi todo borde.</li>
        <li><span class="ok">Sí</span> <b>Cambio estructural de la red:</b> redes, parches aislados e IIC recalculados con la misma fórmula del motor.</li>
        <li><span class="mid">Aproximado</span> <b>Superficie hipotética:</b> largo entre vértices × ancho elegido; no es un polígono de restauración ni considera tenencia, costos o viabilidad, y no se suma al hábitat.</li>
        <li><span class="no">No</span> <b>Conectividad ecológica potencial para especies:</b> requiere resistencias y distancias de dispersión justificadas.</li>
        <li><span class="no">No</span> <b>Conectividad funcional demostrada:</b> requiere evidencia de movimiento (telemetría, cámaras, genética).</li>
        <li><span class="no">No</span> <b>Restauración efectiva:</b> un enlace propuesto no es bosque restaurado.</li>
        <li><span class="mid">Base</span> <b>Bosque de partida:</b> categoría SINIA 2021 «Bosques y Otras Tierras Boscosas». Según el raster detallado 2021 de MiAMBIENTE, en la cuenca esa categoría incluye unas 7 845 ha de plantaciones y 2 793 ha de rastrojo además del bosque natural y secundario; las rutas al Corredor Mesoamericano las distinguen cuando la capa detallada está disponible. ${textoValidacion()}</li>
        <li><span class="mid">Supuesto</span> <b>Preferencia ribereña:</b> ${$('#rs-rios').checked ? `activa; ordena las sugerencias multiplicando su puntaje por (1 + ${PESO_RIBERA} × fracción ribereña). No cambia el IIC ni la EC de esta tabla.` : 'desactivada; las sugerencias se ordenan solo por ganancia de IIC por hectárea.'}</li></ul></div>
      </details>`;
    $('#rs-export').addEventListener('click', exportar);
    $('#rs-tecnico').addEventListener('toggle', (e) => { st.detalleAbierto = e.target.open; });
    window.CHCP_GRAF?.activarTooltips($('#rs-results'));
    resumen(base, X, B.n && A.n ? (st.esc === 'B' ? A : B) : null);
  }
  /** Banda de arriba del mapa: lo primero que se lee. Frase, cifras grandes y el siguiente paso hacia el corredor. */
  function resumen(base, x, otra) {
    if (st.tarea === 'finca' && mio.geo) { resumenFinca(); return; }
    if (st.planTodo && st.planTodo.id === st.id && st.tarea === 'red') { resumenPlan(); return; }
    if (!base) { base = filaEscenario('actual'); x = filaEscenario(st.esc); const o = filaEscenario(st.esc === 'B' ? 'A' : 'B'); otra = x.n && o.n ? o : null; }
    const siguiente = st.tarea === 'red' && x.n
      ? '<button class="btn rs-siguiente" type="button" id="rs-siguiente">Siguiente: llevar esta red al Corredor Mesoamericano</button>' : '';
    const comparar = otra ? `<p class="rs-comparar">Propuesta ${st.esc === 'B' ? 'A' : 'B'}: ${number(otra.r.redes, 0)} redes, conectividad +${gpct(gananciaPct(otra, base))}, ${hectares(otra.ha, 1)}. Cambie de propuesta en «Sus corredores» para verla en el mapa.</p>` : '';
    $('#rs-resumen').innerHTML = `<div class="rs-res-top"><span class="rs-res-et">${st.tarea === 'corredor' ? `Conectar con el Corredor Mesoamericano${x.n ? `, con los corredores de la propuesta ${st.esc}` : ''}` : `Propuesta ${st.esc}${st.tarea === 'finca' ? ' en su finca' : ''}`}</span><span class="rs-res-acc">${x.n ? botonFicha() : ''}${siguiente}</span></div>
      ${titular(base, x)}${kpis(base, x)}${comparar}
      <p class="rs-partida">Es un punto de partida, no un diseño final: ajústelo con lo que usted sabe del terreno (tenencia, uso, acceso). ${st.tarea === 'corredor'
    ? 'Haga clic en otro parche del mapa para cambiar el origen de la ruta, o cambie el ancho del corredor en «Ajustes». Para unir parches dentro de la subcuenca, elija «Reconectar el bosque».'
    : 'Puede quitar corredores, elegir más parches o cambiar el ancho en «Ajustes».'}</p>`;
    conectarFicha();
    $('#rs-siguiente')?.addEventListener('click', () => { tarea('corredor'); document.getElementById('rs-map').scrollIntoView?.({ block: 'center' }); });
    animarKpis();
  }
  // ---- Resultados explicados, al estilo de las tarjetas de GFW: pregunta, gráfica y lectura en palabras.
  const bloque = (titulo, frase, grafico, aviso, param) => `<div class="fi-resp-w rs-bloque"><h3>${titulo}</h3><p>${frase}</p>${grafico || ''}${aviso ? `<div class="fi-resp-aviso">${window.CHCP_ICON ? window.CHCP_ICON('warning', 18) : ''}<p>${aviso}</p></div>` : ''}${param ? `<p class="fi-resp-param">${param}</p>` : ''}</div>`;
  /** Las 6 coberturas mayores y el resto agrupado, para que la gráfica se lea de un vistazo. */
  function topCoberturas(filas, k = 6) {
    const o = [...filas].sort((a, b) => b.valor - a.valor);
    if (o.length <= k + 1) return o;
    const resto = o.slice(k);
    return [...o.slice(0, k), { etiqueta: `Otras ${resto.length} coberturas`, valor: resto.reduce((t, x) => t + x.valor, 0), color: '#cfd8dc' }];
  }
  /** Barras horizontales con valor propio (sin suponer hectáreas). */
  function barras(filas, fmt) {
    const max = Math.max(...filas.map((f) => Math.abs(f.v)), 1e-9);
    return `<div class="g-barras">${filas.map((f) => `<div class="g-fila" tabindex="0" data-tip="${esc(`<b>${fmt(f.v)}</b><br>${f.n}`)}"><span class="g-nombre"><i style="background:${f.c}"></i>${esc(f.n)}</span><span class="g-pista"><b style="width:${Math.max(Math.abs(f.v) / max * 100, f.v ? 1 : 0)}%;background:${f.c}"></b></span><span class="g-valor">${fmt(f.v)}</span></div>`).join('')}</div>`;
  }
  const COLOR_FUERA = { regeneracion: '#c5b358', otras_tierras: '#e7c58a', ribera_sin_bosque: '#6baed6', construido: '#9e9e9e', agua: '#4a90c2' };
  /** Qué hay que restaurar en los corredores de una propuesta: hectáreas por tipo de cobertura. */
  function composicionPropuesta(lista) {
    const ley = leyendaDetalle(), acc = new Map();
    let orilla = 0, rastrojo = 0, r2023 = 0, total = 0;
    for (const x of lista) {
      const t = st.trazos.get(clave(x.a, x.b));
      if (!t || t.sin_paso) continue;
      const suma = Object.values(t.composicion).reduce((a, b) => a + b, 0) || 1;
      for (const [k, km] of Object.entries(t.composicion)) {
        const haK = haFranja(x) * km / suma;
        const o = acc.get(k) || { etiqueta: etiquetaCodigo(k) || NOMBRE_CLASE[k] || k, color: ley.get(Number(k))?.color || COLOR_FUERA[k] || '#bdbdbd', valor: 0 };
        o.valor += haK; acc.set(k, o);
      }
      orilla += t.ribera_m; rastrojo += t.rastrojo_m; r2023 += t.regenera2023_m; total += t.restaurar_m;
    }
    return { filas: [...acc.values()], orilla, rastrojo, r2023, total };
  }
  function explicacion(base, A, B) {
    const G = window.CHCP_GRAF, t = st.data.territorios[st.id], nombre = esc(t?.nombre || 'la subcuenca');
    const X = st.esc === 'B' ? B : A, hay = A.n || B.n;
    const filasP = [['Hoy', base, '#90a4ae'], ['Propuesta A', A, '#43a047'], ['Propuesta B', B, '#1e88e5']].filter(([, x], k) => k === 0 || x.n);
    const out = [];
    // 1. Redes
    const unidas = base.r.redes - X.r.redes;
    out.push(bloque('¿En cuántas partes está dividido el bosque?',
      `Hoy el bosque de ${nombre} forma <b>${number(base.r.redes, 0)} ${base.r.redes === 1 ? 'red' : 'redes separadas'}</b>. Una red es un grupo de parches a menos de ${number(st.umbral, 0)} m entre sí, que funcionan como un solo bosque para la fauna y las semillas. ${X.n ? (unidas > 0 ? `Con la propuesta ${st.esc}, <b>${unidas + 1} redes quedarían unidas en una</b> y quedarían ${number(X.r.redes, 0)}.` : `La propuesta ${st.esc} no une redes distintas: acorta caminos dentro de una misma red.`) : 'Agregue corredores para ver cuántas se unirían.'} Menos redes es mejor.`,
      barras(filasP.map(([n, x, c]) => ({ n, v: x.r.redes, c })), (v) => `${number(v, 0)} ${v === 1 ? 'red' : 'redes'}`),
      '', `Bosque SINIA 2021 | parches a ${number(st.umbral, 0)} m o menos forman una red`));
    // 2. Bosque en la red principal
    const segs = filasP.map(([n, x]) => `<div class="rs-seg-fila"><span>${n}</span>${G ? G.segmentada([{ etiqueta: 'Red principal', valor: x.r.red_mayor_ha, color: '#145A32' }, { etiqueta: 'Otras redes y parches aislados', valor: Math.max(0, x.r.area_total_ha ?? (x.r.red_mayor_ha / Math.max(x.r.red_mayor_pct, 1e-9) * 100) - x.r.red_mayor_ha), color: '#D6F0A2' }]) : ''}<b>${pct(x.r.red_mayor_pct, 1)}</b></div>`).join('');
    const estado = (p) => (p >= 75 ? 'alta' : p >= 50 ? 'media' : 'baja');
    const dP = X.r.red_mayor_pct - base.r.red_mayor_pct;
    out.push(bloque('¿Cuánto del bosque está unido a la red principal?',
      `La red principal es el bloque de bosque conectado más grande: hoy reúne <b>${hectares(base.r.red_mayor_ha, 0)}</b>, el ${pct(base.r.red_mayor_pct, 1)} del bosque de la subcuenca. ${X.n ? (dP >= 0.05 ? `Con la propuesta ${st.esc} pasaría a <b>${pct(X.r.red_mayor_pct, 1)}</b> (${hectares(X.r.red_mayor_ha, 0)}).` : base.r.redes - X.r.redes > 0 ? `Con la propuesta ${st.esc} casi no cambia, porque las redes que se unen son pequeñas frente a la principal.` : `La propuesta ${st.esc} no cambia esta cifra: no une redes distintas, sino que acorta caminos dentro de la red (por eso sí mejora la conectividad).`) : ''} ${base.r.red_mayor_pct >= 95 ? 'Casi todo el bosque ya está unido: aquí restaurar sirve sobre todo para no dejar aislados los parches pequeños.' : 'Hay bastante bosque fuera de la red principal: unirlo es donde más se gana.'}`,
      `<div class="rs-segs"><div class="rs-seg-ley"><span><i style="background:#145A32"></i>Red principal</span><span><i style="background:#D6F0A2"></i>Otras redes y parches aislados</span></div>${segs}</div><p class="rs-note">Conectividad estructural <b>${estado(base.r.red_mayor_pct)}</b> hoy${X.n && estado(X.r.red_mayor_pct) !== estado(base.r.red_mayor_pct) ? ` y <b>${estado(X.r.red_mayor_pct)}</b> con la propuesta ${st.esc}` : ''}. Alta: 75 % o más del bosque en la red principal; media: 50 a 75 %; baja: menos de 50 %. Aquí se cuenta también el bosque del margen de 1 km.</p>`, '', ''));
    // 2b. ERI del terreno a restaurar (contexto, no cambia el orden)
    const eriX = X.n ? eriPropuesta(st.escenarios[st.esc]) : null;
    if (eriX != null) {
      out.push(bloque('¿Por qué terreno pasa la restauración? (resiliencia, ERI)',
        `El <b>${pct(eriX, 0)}</b> de la superficie a restaurar de la propuesta ${st.esc} está en zonas de ERI bajo o intermedio (menos de 50/100). ${eriX >= 20 ? 'Allí reforestar, además de unir bosque, ayuda a que el paisaje mantenga y recupere sus funciones.' : 'Casi toda la restauración pasa por terreno de resiliencia moderada o alta: el beneficio principal de esta propuesta es unir el bosque.'} Cada corredor indica su ERI en «por qué aquí». ${NOTA_ERI}`,
        '', '', ''));
    }
    // 3. Conectividad
    if (hay) {
      const ts = umbralesDisponibles();
      const filasG = filasP.slice(1).flatMap(([n, x, c]) => ts.map((u) => ({ n: `${n}, distancia ${u >= 1000 ? '1 km' : `${u} m`}`, v: base.sens[u] ? ((x.sens[u] / base.sens[u]) ** 2 - 1) * 100 : 0, c: u === st.umbral ? c : `${c}99` })));
      const gX = gananciaPct(X, base);
      const robusta = X.n && ts.every((u) => base.sens[u] && X.sens[u] > base.sens[u] + 1e-9);
      out.push(bloque('¿Cuánto mejora la conectividad?',
        `El índice integral de conectividad (IIC) mide cuánto del bosque está al alcance de otro bosque. Con la propuesta ${st.esc} subiría un <b>${gpct(gX)}</b>${X.ef < 0.999 ? ` (${gpct(gX * X.ef)} si se descuenta que los corredores angostos funcionan peor)` : ''}. ${gX < 0.5 ? 'Es una mejora pequeña porque el bosque ya está bastante conectado; aun así, cada parche que se une deja de estar aislado.' : 'Es una mejora apreciable para la subcuenca.'} ${robusta ? 'La mejora se mantiene si se cambia la distancia de análisis (250 m, 500 m o 1 km), así que no depende de ese supuesto.' : 'La mejora cambia según la distancia de análisis: tómela como orientativa.'}`,
        barras(filasG, (v) => `+${gpct(v)}`), '', `IIC (Pascual-Hortal y Saura, 2006) | barra intensa: distancia de análisis elegida (${number(st.umbral, 0)} m)`));
    }
    // 4. Qué hay que restaurar
    const lista = st.escenarios[st.esc];
    if (lista.length) {
      const c = composicionPropuesta(lista), haT = haRestaurada(st.esc);
      const top = [...c.filas].sort((a, b) => b.valor - a.valor)[0];
      out.push(bloque('¿Qué hay que restaurar y dónde conviene empezar?',
        `${lista.length === 1 ? 'El corredor suma' : `Los ${lista.length} corredores suman`} <b>${hectares(haT, 1)}</b> (${number(c.total / 1000, 1)} km de corredor de ${lista[0].ancho} m)${top ? `; la mayor parte es <b>${esc(top.etiqueta.toLowerCase())}</b>` : ''}. ${c.rastrojo > 0 ? `${number(c.rastrojo, 0)} m tienen vegetación en regeneración (rastrojo SINIA o regeneración JRC 2025), donde la regeneración natural asistida suele ser lo más barato: buen lugar para empezar. ` : ''}${c.orilla > 0 ? `${number(c.orilla, 0)} m son orilla de río o quebrada sin bosque, que además protege el agua (Ley 1 de 1994, art. 23). ` : ''}${c.r2023 > 0 ? `${number(c.r2023, 0)} m ya aparecen como bosque en el mapa oficial 2023: posible regeneración, a confirmar en campo.` : ''}`,
        G && c.filas.length ? G.barrasClases(topCoberturas(c.filas)) : '', 'Los corredores son hipotéticos: antes de restaurar hay que verificar la tenencia de la tierra, el uso actual y el acceso.', `SINIA 2021${st.cob?.detalle ? ' detallado' : ''} | mapa oficial 2023 como segunda revisión | corredores sobre el terreno`));
    }
    return `<div class="rs-explicado">${out.join('')}</div>`;
  }
  /** Una frase que responde «¿qué gano?» con las cifras del escenario activo. */
  function titular(base, x) {
    if (!x.n) return `<p class="rs-titular">Hoy el bosque de la subcuenca forma <b>${number(base.r.redes, 0)} ${base.r.redes === 1 ? 'red' : 'redes separadas'}</b> y la red principal reúne el <b>${pct(base.r.red_mayor_pct, 0)}</b> del bosque. ${st.tarea === 'corredor' ? 'Haga clic en un parche del mapa para ver sus rutas al Corredor Mesoamericano.' : 'Pulse «Sugerirme dónde restaurar» o haga clic en una línea roja del mapa.'}</p>`;
    const unidas = base.r.redes - x.r.redes, g = gananciaPct(x, base);
    return `<p class="rs-titular">Con <b>${x.n} corredor${x.n > 1 ? 'es' : ''}</b> (${hectares(x.ha, 1)}), ${unidas > 0 ? `<b>${unidas + 1} redes de bosque quedarían unidas en una</b>` : 'no se unirían redes distintas, pero se acortarían caminos dentro de una red'} y ${g < 0.005 ? 'la conectividad (IIC) casi no cambiaría, porque esos parches ya estaban dentro de la distancia de análisis: los corredores los unen físicamente' : `la conectividad del bosque subiría un <b>${gpct(g)}</b>`}${x.ef < 0.999 ? ` (${gpct(g * x.ef)} ajustada por el ancho)` : ''}.${x.cruzan ? ` <span class="rs-down">${x.cruzan} corredor(es) cruzan agua o zona construida.</span>` : ''}</p>`;
  }
  /** Parche mayor de la red principal dentro de la subcuenca, con el escenario activo aplicado. */
  function parcheMayorRedPrincipal() {
    const r = R.analizar(st.areas, enlaces(st.esc), st.paisaje);
    const ids = [...st.objetivo].filter((id) => st.areas.has(id) && r.red.get(id) === 0);
    const pool = ids.length ? ids : [...st.objetivo].filter((id) => st.areas.has(id));
    return pool.length ? pool.reduce((a, b) => (st.areas.get(b) > st.areas.get(a) ? b : a)) : null;
  }
  /** Redes del estado actual (sin corredores) y superficie de bosque de cada una, para explicar cada corredor. */
  function redesActuales() {
    if (st.redesBase?.aristas === st.aristas) return st.redesBase;
    const r = R.analizar(st.areas, st.aristas, st.paisaje), ha = new Map();
    for (const [id, red] of r.red) ha.set(red, (ha.get(red) || 0) + (st.areas.get(id) || 0));
    st.redesBase = { aristas: st.aristas, red: r.red, ha };
    return st.redesBase;
  }
  /**
   * Una opción une algo pequeño si la red de bosque que suma (la menor de las dos) no llega al mínimo
   * elegido. Se mide la red, no el parche del extremo: un parche diminuto puede ser la punta de una red grande.
   */
  function esPequena(c) {
    const b = redesActuales(), ra = b.red.get(c.a), rb = b.red.get(c.b);
    if (ra === rb) return Math.min(st.areas.get(c.a) || 0, st.areas.get(c.b) || 0) < st.minHa && Math.max(st.areas.get(c.a) || 0, st.areas.get(c.b) || 0) < st.minHa;
    return Math.min(b.ha.get(ra) || 0, b.ha.get(rb) || 0) < st.minHa;
  }
  /** «Por qué aquí»: razones en palabras simples para una brecha o corredor. */
  // ---------------------------------------------------------------- ERI a lo largo de los corredores
  // Valores del mapa ERI (ERI-2026.2, Malaperdas y Soler 2026) donde hay que restaurar. Es solo
  // contexto: no cambia el orden ni el puntaje de los corredores.
  const ERI_PASO = 0.004, ERI_BAJO = 0.5;
  const NOMBRE_ERI = { integridad_estructural: 'la integridad del dosel (árboles altos y densos)', conectividad: 'la conexión del bosque en red', estabilidad_topografica: 'la cobertura de las laderas', proximidad_riparia: 'la cercanía a ríos' };
  const claseEri = (v) => (v < 0.4 ? 'baja' : v < 0.5 ? 'intermedia' : v < 0.75 ? 'moderada' : 'alta');
  /** Muestras de ERI cada ~10 m sobre líneas [[lat, lon], …]. */
  function muestrasEri(lineas) {
    const im = st.eriImg;
    if (!im) return [];
    const out = [];
    for (const ln of lineas) for (let i = 1; i < ln.length; i += 1) {
      const [a, b] = [im.aPix(ln[i - 1][1], ln[i - 1][0]), im.aPix(ln[i][1], ln[i][0])];
      const pasos = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) * im.pixel / 10));
      for (let k = 0; k < pasos; k += 1) {
        const x = Math.floor(a[0] + (b[0] - a[0]) * k / pasos), y = Math.floor(a[1] + (b[1] - a[1]) * k / pasos);
        if (x < 0 || y < 0 || x >= im.w || y >= im.h) continue;
        const q = im.v[y * im.w + x];
        if (q !== 255) out.push(q * ERI_PASO);
      }
    }
    return out;
  }
  /** Tramos que hay que restaurar de un corredor (o la línea recta si aún no hay trazado). */
  const lineasRestaurar = (c, tz = st.trazos.get(clave(c.a, c.b))) => (tz && !tz.sin_paso && tz.tramos?.length
    ? tz.tramos.filter((tr) => tr.fuera && tr.linea.length > 1).map((tr) => tr.linea)
    : [c.linea.map(([lo, la]) => [la, lo])]);
  function eriCorredor(lineas) {
    const xs = muestrasEri(lineas);
    return xs.length ? { media: xs.reduce((t, v) => t + v, 0) / xs.length, bajo: xs.filter((v) => v < ERI_BAJO).length, n: xs.length } : null;
  }
  /** Frase para «por qué aquí». */
  function fraseEri(e) {
    if (!e) return '';
    const comp = st.data.territorios[st.id]?.eri?.componentes, debil = comp ? Object.entries(comp).filter(([k]) => k !== 'proximidad_riparia').sort((a, b) => a[1] - b[1])[0]?.[0] : null;
    const base = `pasa por terreno con ERI medio de <b>${number(e.media * 100, 0)}</b> (${claseEri(e.media)})`;
    return e.media < ERI_BAJO
      ? `${base}${debil ? `; en la subcuenca el componente más débil es ${NOMBRE_ERI[debil]}` : ''}: reforestar aquí también mejora la resiliencia`
      : `${base}: la resiliencia del terreno ya es aceptable; el beneficio principal de este corredor es la conexión`;
  }
  /** % de la restauración de una lista de corredores en zonas de ERI bajo o intermedio. */
  function eriPropuesta(lista) {
    let bajo = 0, n = 0;
    for (const c of lista) { const e = eriCorredor(c.lineas || lineasRestaurar(c)); if (e) { bajo += e.bajo; n += e.n; } }
    return n ? bajo / n * 100 : null;
  }
  const NOTA_ERI = 'El ERI es indicativo (Malaperdas y Soler, 2026) y no cambia el orden de los corredores.';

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
      if (tz.rastrojo_m > 0) out.push(`${number(tz.rastrojo_m, 0)} m tienen vegetación en regeneración (rastrojo SINIA o regeneración JRC 2025): la regeneración natural asistida suele ser la opción más barata`);
      if (tz.regenera2023_m > 0) out.push(`${number(tz.regenera2023_m, 0)} m ya aparecen como bosque en el mapa oficial 2023: posible regeneración, a confirmar en campo`);
      if (tz.agua_m > 0 || tz.construido_m > 0) out.push(`cruza ${[tz.agua_m > 0 && `${number(tz.agua_m, 0)} m de río`, tz.construido_m > 0 && `${number(tz.construido_m, 0)} m de camino o zona construida`].filter(Boolean).join(' y ')}: se atraviesa, no se restaura`);
      if (tz.pendiente30_m > 0) out.push(`${number(tz.pendiente30_m, 0)} m van por laderas de 30 % o más sin bosque: restaurarlas frena la erosión`);
      if (tz.bosque_no2023_m > 0) out.push(`<b class="rs-down">${number(tz.bosque_no2023_m, 0)} m del bosque que usa no aparecen en el mapa 2023: verificar</b>`);
    } else {
      out.push(`${number(c.d, 0)} m sin bosque en línea recta (el trazado sobre el terreno se calcula al cargar la cobertura)`);
      if (cr?.fuera_m > 0) out.push(`pasa por ${textoComposicion(cr.composicion, 0, '%', 2)} (cobertura 2021)`);
    }
    const rio = textoRio(c.rio || riberena(c, cr));
    if (rio) out.push(rio);
    const eriL = fraseEri(eriCorredor(lineasRestaurar(c, tz)));
    if (eriL) out.push(eriL);
    const ev = c.robustez ? c : st.evaluados.find((e) => clave(e.a, e.b) === clave(c.a, c.b));
    if (ev?.robustez === 'robusta') out.push('sigue entre las mejores con 250 m, 500 m y 1 km de distancia');
    if (tz?.sin_paso) out.push('<b class="rs-down">no hay paso sin cruzar un lago o una zona urbana</b>');
    else if (!tz && cr?.problema) out.push(`<b class="rs-down">ojo: cruza ${esc(textoCruce(cr))}</b>`);
    return out;
  }
  // ---------------------------------------------------------------- ficha resumen (imprimible)
  /** Mapa esquemático en SVG: límite, bosque, polígonos de la persona y corredores numerados. */
  function svgMapa({ limite, parches = [], poligonos = [], corredores = [], llegada = null, caja }) {
    const W = 640, H = 420;
    let [o, s0, e, n] = caja;
    const lat0 = (s0 + n) / 2, kx = Math.cos(lat0 * Math.PI / 180);
    const ancho = (e - o) * kx, alto = n - s0, esc0 = Math.min(W / ancho, H / alto) * 0.94;
    const dx = (W - ancho * esc0) / 2, dy = (H - alto * esc0) / 2;
    const X = (lon) => (dx + (lon - o) * kx * esc0).toFixed(1), Y = (lat) => (dy + (n - lat) * esc0).toFixed(1);
    const anillos = (g) => (g.type === 'Polygon' ? g.coordinates : g.type === 'MultiPolygon' ? g.coordinates.flat() : []);
    const d = (g) => anillos(g).map((r) => `M${r.map(([a, b]) => `${X(a)},${Y(b)}`).join('L')}Z`).join('');
    const linea = (ll) => `M${ll.map(([lat, lon]) => `${X(lon)},${Y(lat)}`).join('L')}`;
    return `<svg class="rs-ficha-mapa" viewBox="0 0 ${W} ${H}" role="img" aria-label="Mapa esquemático de la propuesta">
      <rect width="${W}" height="${H}" fill="#f7f5ee"/>
      ${parches.map((f) => `<path d="${d(f.geometry)}" fill="${st.colorRed?.get(f.properties.patch_id) || '#145A32'}" fill-opacity="0.85" stroke="#145A32" stroke-width="0.3"/>`).join('')}
      ${limite ? `<path d="${d(limite)}" fill="none" stroke="#37474f" stroke-width="1.6"/>` : ''}
      ${poligonos.map((g) => `<path d="${d(g)}" fill="#f2c94c" fill-opacity="0.8" stroke="#8a6d00" stroke-width="1.2"/>`).join('')}
      ${corredores.map((c) => `<path d="${linea(c.linea)}" fill="none" stroke="${c.color || COLOR_CORREDOR}" stroke-opacity="0.35" stroke-width="7" stroke-linejoin="round" stroke-linecap="round"/><path d="${linea(c.linea)}" fill="none" stroke="${!c.color || c.color === COLOR_CORREDOR ? '#e0b400' : c.color}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`).join('')}
      ${corredores.filter((c) => c.n).map((c) => { const p = c.linea[Math.floor(c.linea.length / 2)]; return `<circle cx="${X(p[1])}" cy="${Y(p[0])}" r="9" fill="#1b5e20" stroke="#fff" stroke-width="1.5"/><text x="${X(p[1])}" y="${Number(Y(p[0])) + 3.5}" text-anchor="middle" font-size="10" font-weight="700" fill="#fff">${c.n}</text>`; }).join('')}
      ${llegada ? `<circle cx="${X(llegada[1])}" cy="${Y(llegada[0])}" r="7" fill="#7b1fa2" stroke="#fff" stroke-width="2"/>` : ''}
    </svg>`;
  }
  // Corredor propuesto: banda amarilla con halo y línea central oscura, para que resalte sobre el satélite y el bosque.
  const COLOR_CORREDOR = '#ffe14d', COLOR_CORREDOR_CBM = '#b2ff59';
  function trazoCorredor(linea, grosor, color = COLOR_CORREDOR, interactivo = true) {
    // Línea fina y constante (3 px) con un halo suave, sin borde: el ancho real del corredor se lee en la ficha y en el tooltip.
    const o = (extra) => ({ lineJoin: 'round', lineCap: 'round', interactive: interactivo, ...extra });
    return [
      L.polyline(linea, o({ color, weight: 9, opacity: 0.25 })),
      L.polyline(linea, o({ color, weight: 3, opacity: 1 })),
    ];
  }
  // Tramo que ya va por bosque existente: punteado amarillo sobre sombra oscura.
  function trazoPorBosque(linea, color = COLOR_CORREDOR) {
    return [L.polyline(linea, { color, weight: 2, dashArray: '2 6', opacity: 1, lineCap: 'round' })];
  }
  const sinEtiquetas = (h) => String(h).replace(/<[^>]+>/g, '');
  function datosFicha(modo = '') {
    const t = st.data.territorios[st.id], nombre = t?.nombre || '';
    const feature = st.territory.subbasins.features.find((f) => f.properties.id === st.id);
    const ancho = Number($('#rs-ancho').value);
    const cajaDe = (coords) => { const xs = coords.map((c) => c[0]), ys = coords.map((c) => c[1]); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; };
    const cajaSub = feature ? cajaDe(P.poligonos(feature.geometry).flat(2)) : null;
    if (modo === 'rutas' && st.rutas.ultimo && st.rutas.base) return datosFichaRutas(nombre, feature, ancho, cajaDe);
    const supuestos = [`corredores de ${ancho} m de ancho`, `parches unidos si están a menos de ${number(st.umbral, 0)} m`, `parches de al menos ${st.minHa} ha`];
    if (st.tarea === 'finca' && (mio.enlaces || mio.cbm)) {
      const lista = franjasMio();
      const m = lista.reduce((a, f) => a + f.t.restaurar_m, 0);
      const cs = lista.map((f, k) => ({ n: k + 1, linea: f.t.linea, color: f.tipo === 'cbm' ? COLOR_CORREDOR_CBM : COLOR_CORREDOR }));
      const coords = [...P.poligonos(mio.geo).flat(2), ...cs.flatMap((c) => c.linea.map(([la, lo]) => [lo, la]))];
      return {
        titulo: `Corredor de ${mio.enlaces?.n > 1 ? `sus ${mio.enlaces.n} fincas` : 'su finca'}`, lugar: nombre,
        cifras: [['Fincas unidas hoy al bosque principal', `${mio.enlaces ? unidasPorBosque(mio.enlaces) : 0} de ${mio.enlaces?.n || 1}`], ['Corredores propuestos', number(lista.length, 0)], ['Largo a restaurar', `${number(m / 1000, 2)} km`], ['Superficie a restaurar', hectares(m * ancho / 10_000, 1)]],
        filas: lista.map((f, k) => [k + 1, f.titulo, `${number(f.t.restaurar_m, 0)} m`, hectares(f.t.restaurar_m * ancho / 10_000, 2), [...razonesTrazo(f.t, mio.enlaces?.con2023).slice(1, 4), fraseEri(eriCorredor((f.t.tramos || []).filter((tr) => tr.fuera && tr.linea.length > 1).map((tr) => tr.linea)))].filter(Boolean).map(sinEtiquetas).join('; ')]),
        mapa: svgMapa({ poligonos: P.poligonos(mio.geo).map((c) => ({ type: 'Polygon', coordinates: c })), corredores: cs, llegada: mio.cbm?.linea?.at(-1), parches: st.geo?.parches?.features || [], caja: (() => { const c = cajaDe(coords); const px = (c[2] - c[0]) * 0.08 || 0.005, py = (c[3] - c[1]) * 0.08 || 0.005; return [c[0] - px, c[1] - py, c[2] + px, c[3] + py]; })() }),
        supuestos: [`corredores de ${ancho} m de ancho`, ...(st.eriImg ? ['el ERI es indicativo (Malaperdas y Soler, 2026) y no cambia el orden de los corredores'] : [])], lectura: 'Los corredores siguen el terreno: aprovechan el bosque existente, prefieren rastrojo y orillas sin bosque y evitan pastos y cultivos cuando hay alternativa.',
      };
    }
    if (st.planTodo && st.planTodo.id === st.id) {
      const p = st.planTodo, top = p.enlaces.slice(0, 15);
      const ha = p.enlaces.reduce((a, e) => a + e.ha, 0);
      return {
        titulo: 'Plan de referencia: unir todos los parches', lugar: nombre,
        cifras: [['Parches a unir', `${number(p.remanentes, 0)} (${hectares(p.remanentes_ha, 0)})`], ['Corredores', number(p.enlaces.length, 0)], ['Superficie a restaurar', hectares(ha, 0)], ['Red principal: hoy, con prioridad 1, con todos', `${hectares(p.principal[0], 0)}, ${hectares(p.principal[1], 0)}, ${hectares(p.principal[3], 0)}`]],
        filas: top.map((e) => [e.n, `Prioridad ${e.prioridad}`, `${number(e.restaurar_m, 0)} m`, hectares(e.ha, 2), razonesPlan(e).slice(0, 3).map(sinEtiquetas).join('; ')]),
        mapa: svgMapa({ limite: feature?.geometry, parches: st.geo?.parches?.features || [], corredores: p.enlaces.map((e) => ({ n: e.n <= 15 ? e.n : 0, linea: e.linea, color: COLOR_PRIOR[e.prioridad] })), caja: cajaSub }),
        supuestos: [`corredores de ${p.ancho} m`, `parches de al menos ${p.min} ha`], lectura: 'Plan de referencia de lo que costaría unir todo; en la práctica se elige qué parches unir.',
      };
    }
    const base = filaEscenario('actual'), x = filaEscenario(st.esc), lista = st.escenarios[st.esc];
    return {
      titulo: `Propuesta ${st.esc}`, lugar: nombre,
      cifras: [['Redes de bosque separadas', `${number(base.r.redes, 0)} hoy, ${number(x.r.redes, 0)} con la propuesta`], ['Bosque en la red principal', `${pct(base.r.red_mayor_pct, 1)} hoy, ${pct(x.r.red_mayor_pct, 1)} con la propuesta`], ['Mejora de la conectividad (IIC)', gpct(gananciaPct(x, base))], ['Corredores y superficie a restaurar', `${number(lista.length, 0)}, ${hectares(x.ha, 1)}`]],
      filas: lista.map((y, k) => [k + 1, `Parches #${y.a} y #${y.b}`, `${number(metros(y), 0)} m`, hectares(haFranja(y), 2), [...porQue(y).slice(0, 3), fraseEri(eriCorredor(lineasRestaurar(y)))].filter(Boolean).map(sinEtiquetas).join('; ')]),
      mapa: svgMapa({ limite: feature?.geometry, parches: st.geo?.parches?.features || [], corredores: lista.map((y, k) => ({ n: k + 1, linea: st.trazos.get(clave(y.a, y.b))?.linea || y.linea.map(([lo, la]) => [la, lo]) })), caja: cajaSub }),
      supuestos: [...supuestos, ...(eriPropuesta(lista) != null ? [`${pct(eriPropuesta(lista), 0)} de la superficie a restaurar en zonas de ERI bajo o intermedio (el ERI es indicativo, Malaperdas y Soler 2026, y no cambia el orden de los corredores)`] : [])], lectura: 'Los corredores siguen el terreno: aprovechan el bosque existente, prefieren rastrojo y orillas sin bosque y evitan pastos y cultivos cuando hay alternativa.',
    };
  }
  /** Ficha de las rutas de menor costo hacia el Corredor Biológico Mesoamericano. */
  function datosFichaRutas(nombre, feature, ancho, cajaDe) {
    const b = st.rutas.base, u = st.rutas.ultimo, R = RC.RESISTENCIA;
    const ok = u.rutas.filter((r) => r.alcanzable && !r.dentro), dentro = u.rutas.find((r) => r.dentro), mejor = ok[0];
    const km = (v) => (v > 0 ? `${number(v, v >= 1 ? 1 : 2)} km` : '0 km');
    const cs = ok.map((r, k) => ({ n: k + 1, linea: lineaRuta(b, r.ruta), color: k === 0 ? COLOR_CORREDOR : '#9e9e9e' })).reverse();
    // Encuadre: la subcuenca y la ruta de menor costo; las demás pueden salir del cuadro.
    const coords = [...(feature ? P.poligonos(feature.geometry).flat(2) : []), ...(cs.length ? cs[cs.length - 1].linea.map(([la, lo]) => [lo, la]) : [])];
    const caja = (() => { const c = cajaDe(coords); const px = (c[2] - c[0]) * 0.06 || 0.005, py = (c[3] - c[1]) * 0.06 || 0.005; return [c[0] - px, c[1] - py, c[2] + px, c[3] + py]; })();
    const x = mejor?.resumen;
    return {
      titulo: `Rutas ${sinEtiquetas(u.titulo)} al Corredor Biológico Mesoamericano`, lugar: nombre,
      cifras: dentro ? [['Tramo del corredor', dentro.tramo.nombre], ['Situación', 'Ya está dentro de este tramo']] : mejor ? [
        ['Tramo de destino (menor costo)', mejor.tramo.nombre], ['Longitud de la ruta', km(x.longitud_km)],
        ['Por bosque que ya existe', km(x.por_bosque_km)],
        ['Fuera del bosque, a restaurar', `${km(x.fuera_bosque_km)}, ${hectares(x.fuera_bosque_km * 1000 * ancho / 10_000, 1)} con ${ancho} m de ancho`],
      ] : [['Resultado', 'Sin ruta posible dentro del área evaluada']],
      cabecera: ['N.º', 'Tramo de destino', 'Longitud', 'Fuera del bosque', 'Qué corta la ruta'],
      filas: ok.map((r, k) => [k + 1, `${r.tramo.nombre}${k === 0 ? ' (menor costo)' : ''}`, km(r.resumen.longitud_km), km(r.resumen.fuera_bosque_km),
        r.resumen.fuera_bosque_km > 0 ? sinEtiquetas(textoComposicion(r.composicion, 0, 'km', 4)) : 'Todo por bosque']),
      mapa: svgMapa({ limite: feature?.geometry, parches: st.geo?.parches?.features || [], corredores: cs, llegada: cs.length ? cs[cs.length - 1].linea.at(-1) : null, caja }),
      sinTarjetas: true,
      supuestos: [`ruta de menor costo sobre celdas de unos ${number(b.paso, 0)} m`,
        `resistencias supuestas: bosque ${R.bosque}${b.ribera ? `, bosque de ribera ${R.bosque_ribera}` : ''}, bosque degradado ${R.bosque_degradado}${b.detalle ? `, plantación ${R.plantacion}` : ''}, rastrojo ${R.regeneracion}${b.ribera ? `, ribera sin bosque ${R.ribera_sin_bosque}` : ''}, otras tierras ${R.otras_tierras}${b.construido ? `, construido ${R.construido}` : ''}, agua ${R.agua}`,
        'el costo es la resistencia acumulada (resistencia × distancia), como en Linkage Mapper; no es dinero',
        `superficie = largo fuera del bosque × ${ancho} m de ancho`],
      lectura: 'La línea amarilla es la ruta de menor costo: aprovecha el bosque y los ríos con bosque aunque dé más vueltas, y evita pastos, zonas construidas y lagos. Las líneas grises van a los demás tramos; el mapa se centra en la subcuenca y la ruta principal.',
    };
  }
  /** Las mismas tarjetas explicadas (pregunta, gráfica y lectura) que se ven en pantalla. */
  function tarjetasParaFicha() {
    const fuente = st.tarea === 'finca' ? document.querySelector('#rs-rutas .rs-explicado') : document.querySelector('#rs-results .rs-explicado');
    if (!fuente) return '';
    const copia = fuente.cloneNode(true);
    copia.querySelectorAll('.rs-i, button').forEach((b) => b.remove());
    copia.querySelectorAll('[data-tip]').forEach((x) => x.removeAttribute('tabindex'));
    return `<h3 class="rs-ficha-h">Resultados explicados</h3>${copia.outerHTML}`;
  }
  /** Anexo para técnicos: la tabla completa de indicadores (IIC, EC, sensibilidad, propuestas A y B). */
  function tablaTecnicaParaFicha() {
    if (st.tarea !== 'red' || (st.planTodo && st.planTodo.id === st.id)) return '';
    const tabla = document.querySelector('#rs-tecnico table.rs-table');
    if (!tabla) return '';
    const copia = tabla.cloneNode(true);
    copia.querySelectorAll('.rs-i, button').forEach((b) => b.remove());
    return `<details class="rs-ficha-anexo" open><summary><b>Anexo técnico: indicadores completos</b></summary>${copia.outerHTML}</details>`;
  }
  function abrirFicha(modo = '') {
    const f = datosFicha(typeof modo === 'string' ? modo : '');
    let m = document.getElementById('rs-ficha');
    if (!m) { m = document.createElement('div'); m.id = 'rs-ficha'; m.className = 'rs-ficha-fondo'; m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); document.body.appendChild(m); }
    const hoy = new Date().toLocaleDateString('es-PA', { year: 'numeric', month: 'long', day: 'numeric' });
    m.innerHTML = `<article class="rs-ficha" aria-labelledby="rs-ficha-t">
      <header><p class="rs-ficha-k">Ficha resumen del Simulador de restauración, Geoportal CHCP</p><h2 id="rs-ficha-t">${esc(f.titulo)}</h2><p>${esc(f.lugar)} | ${hoy}</p></header>
      <div class="rs-ficha-cuerpo">${f.mapa}<dl class="rs-ficha-cifras">${f.cifras.map(([a, b]) => `<div><dt>${esc(a)}</dt><dd>${esc(b)}</dd></div>`).join('')}</dl></div>
      <p class="rs-ficha-lectura">${esc(f.lectura)}</p>
      ${f.sinTarjetas ? '' : tarjetasParaFicha()}
      ${f.filas.length ? `<table class="fi-table"><thead><tr>${(f.cabecera || ['N.º', 'Une', 'A restaurar', 'Superficie', 'Por qué aquí']).map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${f.filas.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>` : '<p>Aún no hay corredores propuestos.</p>'}
      ${f.sinTarjetas ? '' : tablaTecnicaParaFicha()}
      <p class="rs-ficha-sup"><b>Supuestos:</b> ${esc(f.supuestos.join('; '))}. <b>Fuentes:</b> cobertura SINIA 2021 (MiAMBIENTE), mapa oficial 2023 como segunda revisión, hidrografía IGNTG, JRC 2025, tramos del Corredor Mesoamericano del Almanaque Azul.</p>
      <p class="rs-ficha-aviso">Es un escenario hipotético y un punto de partida para el diseño: mide la conectividad estructural del bosque, no el paso de fauna. Antes de restaurar hay que verificar en campo la tenencia de la tierra, el uso actual y el acceso.</p>
      <footer class="rs-ficha-botones"><button class="btn" type="button" id="rs-ficha-imprimir">Imprimir o guardar en PDF</button><button class="btn btn-s" type="button" id="rs-ficha-cerrar">Cerrar</button></footer>
    </article>`;
    m.hidden = false;
    const cerrar = () => { m.hidden = true; document.body.classList.remove('rs-imprimiendo'); $('#rs-ficha-btn')?.focus(); };
    $('#rs-ficha-cerrar').addEventListener('click', cerrar);
    m.addEventListener('click', (e) => { if (e.target === m) cerrar(); });
    m.addEventListener('keydown', (e) => { if (e.key === 'Escape') cerrar(); });
    $('#rs-ficha-imprimir').addEventListener('click', () => { document.body.classList.add('rs-imprimiendo'); window.print(); });
    window.addEventListener('afterprint', () => document.body.classList.remove('rs-imprimiendo'), { once: true });
    $('#rs-ficha-imprimir').focus();
  }
  const botonFicha = () => '<button class="btn btn-s rs-ficha-btn" type="button" id="rs-ficha-btn">Ficha resumen</button>';
  function conectarFicha() { $('#rs-ficha-btn')?.addEventListener('click', abrirFicha); }

  /** Banda de arriba en la tarea de la finca: el corredor de punta a punta en cifras. */
  function resumenFinca() {
    const x = mio.enlaces, c = mio.cbm, ancho = anchoMio();
    if (!x && !c) {
      if (mio.analizado) { $('#rs-resumen').innerHTML = '<div class="rs-res-top"><span class="rs-res-et">Corredor de sus fincas</span></div><p class="rs-titular">Su polígono está fuera del área con cobertura del simulador (la cuenca y 25 km alrededor), así que no se pueden trazar corredores. Revise que el archivo sea el correcto.</p>'; return; }
      $('#rs-resumen').innerHTML = `<div class="rs-res-top"><span class="rs-res-et">Corredor de sus fincas</span></div><p class="rs-titular">Pulse «Diseñar el corredor de mis fincas» para trazar los corredores que unen el bosque de sus fincas entre sí y hasta el Corredor Mesoamericano.</p>`;
      return;
    }
    const dentroM = (x?.enlaces || []).reduce((t, e) => t + e.restaurar_m, 0);
    const enFincas = (x?.enlaces || []).reduce((t, e) => t + (e.en_fincas_m || 0), 0);
    const cbmM = c && !c.dentro ? c.restaurar_m || 0 : 0;
    const ha = (m) => m * ancho / 10_000;
    const k = (id, titulo, v, d, suf, nota, clase = '') => `<div class="rs-kpi ${clase}"><span>${titulo}</span><strong data-k="${id}" data-v="${v}" data-d="${d}" data-suf="${suf}">${number(v, d)}${suf}</strong><small>${nota}</small></div>`;
    const n = x?.n || P.poligonos(mio.geo).length;
    $('#rs-resumen').innerHTML = `<div class="rs-res-top"><span class="rs-res-et">Corredor de ${n > 1 ? `sus ${n} fincas` : 'su finca'}</span><span class="rs-res-acc">${botonFicha()}</span></div>
      <p class="rs-titular">Para unir ${x && unidasPorBosque(x) === n ? 'el resto del' : 'el'} bosque de ${n > 1 ? 'sus fincas entre sí y' : 'su finca'} con el bosque principal${c && !c.dentro ? ` y llevarlo hasta el tramo <b>${esc(c.tramo)}</b> del Corredor Mesoamericano` : ''} habría que restaurar unos <b>${number((dentroM + cbmM) / 1000, 1)} km</b>: <b>${hectares(ha(dentroM + cbmM), 1)}</b> con corredores de ${ancho} m.${c?.dentro ? ` Sus fincas ya tocan el tramo <b>${esc(c.tramo)}</b> del corredor.` : ''}</p>
      <div class="rs-kpis">
        ${k('unidas', 'Fincas unidas hoy al bosque principal', x ? unidasPorBosque(x) : 0, 0, '', `de ${n}, por bosque continuo`)}
        ${k('dentro', n > 1 ? 'Unir sus fincas y el bosque principal' : 'Unir su finca con el bosque principal', dentroM / 1000, dentroM >= 1000 ? 1 : 2, ' km', `${hectares(ha(dentroM), 1)}; ${number(enFincas / 1000, enFincas >= 1000 ? 1 : 2)} km dentro de sus fincas`, 'mejora')}
        ${k('cbm', 'Hasta el Mesoamericano', cbmM / 1000, cbmM >= 1000 ? 1 : 2, ' km', c ? (c.dentro ? 'ya dentro del Corredor Mesoamericano' : `${hectares(ha(cbmM), 1)}; ruta de ${number(c.total_m / 1000, 1)} km`) : 'sin ruta en el área evaluada', 'rs-kpi-ruta')}
        ${k('total', 'Total a restaurar', ha(dentroM + cbmM), 1, ' ha', `${franjasMio().length} corredor${franjasMio().length === 1 ? '' : 'es'} de ${ancho} m`)}
      </div>
      <p class="rs-partida">Es un punto de partida para su diseño: verifique en campo la tenencia, el uso actual y el acceso. Los corredores siguen el terreno; los números del mapa explican por qué van por ahí.</p>`;
    conectarFicha();
    animarKpis();
  }
  /** Ruta al corredor desde el parche mayor de la red principal (con los corredores de la propuesta activa). */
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
      ${st.tarea === 'corredor' && !x.n ? '' : k('iic', 'Mejora de la conectividad', g, Math.abs(g) >= 0.1 || !g ? 1 : 2, ' %', 'índice integral (IIC)', g > 0, 'iic')}
      ${st.tarea === 'corredor' && !x.n ? '' : k('ha', 'Superficie a restaurar', x.ha, x.ha >= 10 ? 0 : 1, ' ha', x.n ? `${x.n} corredor${x.n > 1 ? 'es' : ''}, hipotético${x.n > 1 ? 's' : ''}` : 'sin corredores', false, 'franja')}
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
    return k('ruta', 'Hasta el Mesoamericano, fuera del bosque', fuera, fuera >= 1 ? 1 : 2, ' km', `unas ${hectares(fuera * 1000 * ancho / 10_000, 1)} con corredores de ${ancho} m; ruta de ${number(mejor.resumen.longitud_km, 1)} km al tramo ${esc(mejor.tramo.nombre)}`, false, null).replace('rs-kpi"', 'rs-kpi rs-kpi-ruta"');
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
    $('#rs-list').innerHTML = s.length ? s.map((x, i) => { const ef = efectividad(x.ancho); return `<li class="rs-franja"><span class="rs-num">${i + 1}</span><div><b>Corredor ${i + 1}</b> <small>${number(metros(x), 0)} m a restaurar × ${x.ancho} m, ${hectares(haFranja(x), 2)}${ef < 0.999 ? `, efectividad ${number(ef * 100, 0)} %` : ''}, parches #${x.a} y #${x.b}</small><span class="rs-porque-t">Por qué aquí</span><ul class="rs-porque">${porQue(x).map((t) => `<li>${t}</li>`).join('')}</ul></div><button type="button" data-i="${i}" aria-label="Quitar el corredor ${i + 1}">×</button></li>`; }).join('') + `<li class="rs-total"><span>Total</span><small>${hectares(haRestaurada(st.esc), 2)}</small></li>` : `<li class="rs-empty">Aún no hay corredores en la propuesta ${st.esc}.</li>`;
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
      const pequeno = esPequena(c);
      return { ...c, pequeno, ha, efectividad: ef, ganancia, cruce: cr, excluido: Boolean(excluir && (st.trazos.get(clave(c.a, c.b))?.sin_paso || (!st.trazos.has(clave(c.a, c.b)) && cr?.problema))), fuera_finca: soloFinca && !tocaFinca(c), rio, peso, por_ha, puntaje: por_ha * peso };
    });
    const validos = ev.filter((c) => !c.excluido && !c.fuera_finca && !c.pequeno);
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
  const filtroFinca = () => false;
  function tocaFinca(c) {
    const tz = st.trazos.get(clave(c.a, c.b));
    if (tz?.linea?.length) return tz.linea.some(([lat, lon]) => R.puntoEnPoligono([lon, lat], mio.geo));
    const [[x0, y0], [x1, y1]] = c.linea;
    for (let k = 0; k <= 10; k += 1) if (R.puntoEnPoligono([x0 + (x1 - x0) * k / 10, y0 + (y1 - y0) * k / 10], mio.geo)) return true;
    return false;
  }
  function prioridades() {
    const ev = evaluar();
    const lista = ev.filter((c) => !c.excluido && !c.fuera_finca && !c.pequeno && c.por_ha > 0).slice(0, 6);
    const excluidos = ev.filter((c) => c.excluido).length;
    const corr = st.territory.corridors?.features || [];
    const conRios = $('#rs-rios').checked;
    const ts = umbralesDisponibles();
    const ef = efectividad(Number($('#rs-ancho').value));
    $('#rs-prior-nota').innerHTML = `<span>Los tramos sin bosque que más mejoran la conectividad por cada hectárea restaurada${conRios ? ', con preferencia por las que siguen un río o quebrada' : ''}${filtroFinca() ? ', solo las que tocan su polígono' : ''}. Haga clic en uno para añadirlo.</span> <span class="rs-prior-tec">Ordenadas por ganancia de conectividad (IIC) por hectárea, ajustada por el ancho${ef < 0.999 ? ` (efectividad ${number(ef * 100, 0)} %: un ancho de ${$('#rs-ref').value} m rinde más por hectárea)` : ''}. Robusta <button type="button" class="rs-i" data-def="robusta" aria-label="Qué significa">i</button> = entre las primeras con ${ts.map((t) => (t >= 1000 ? '1 km' : `${t} m`)).join(', ')}.${excluidos ? ` ${excluidos} opción(es) excluida(s) por cruzar agua o zonas construidas.` : ''}${conRios ? ` Preferencia ribereña activa: puntaje de orden × (1 + ${PESO_RIBERA} × fracción del tramo sin bosque que es orilla sin bosque); la ganancia mostrada no cambia.` : ''}${filtroFinca() ? ' Solo opciones que tocan su polígono.' : ''}${st.cob === null ? ' Comprobando cruces sobre agua…' : ''}</span>`;
    $('#rs-prior').innerHTML = lista.length ? lista.map((c) => {
      const medio = [(c.linea[0][0] + c.linea[1][0]) / 2, (c.linea[0][1] + c.linea[1][1]) / 2];
      const etiquetas = [];
      const enCorr = corr.find((f) => R.puntoEnPoligono(medio, f.geometry));
      if (enCorr) etiquetas.push(`corredor ${enCorr.properties.categoria_etiqueta || ''}`.trim());
      if (!st.objetivo.has(c.a) || !st.objetivo.has(c.b)) etiquetas.push('enlaza con el margen exterior');
      const rangos = ts.map((t) => `<span title="Puesto con umbral ${t} m">${t >= 1000 ? '1 km' : `${t} m`}: ${c.rango?.[t] ? `${c.rango[t]}º` : '—'}</span>`).join('');
      return `<li><button type="button" data-a="${c.a}" data-b="${c.b}"><b>#${c.a} ↔ #${c.b} <small>${number(metros(c), 0)} m a restaurar, ${hectares(c.ha, 2)}</small></b><span>Conectividad +${gpct(c.ganancia[st.umbral])}, ${number(c.por_ha, c.por_ha >= 0.1 ? 2 : 3)} % por ha${c.peso > 1.001 ? `, preferencia ribereña ×${number(c.peso, 2)}` : ''} <i class="rs-rob rs-rob-${c.robustez === 'robusta' ? 'ok' : c.robustez === 'baja' ? 'no' : 'mid'}">${c.robustez}</i></span><span class="rs-rangos">${rangos}</span><span class="rs-porque-c">${porQue(c).slice(0, 2).join('; ')}</span>${textoRio(c.rio) ? `<span class="rs-pista">${textoRio(c.rio)}</span>` : ''}${etiquetas.length ? `<em>${etiquetas.map(esc).join(', ')}</em>` : ''}</button></li>`;
    }).join('') : `<li class="rs-empty">${filtroFinca() ? 'Ninguna opción toca su polígono. Desmarque «Sugerir solo brechas que tocan mi polígono» para ver las de toda la subcuenca.' : (ev.some((c) => c.pequeno && !c.excluido && c.por_ha > 0) ? `Con parches de al menos ${st.minHa} ha no hay tramos sin bosque que valga la pena cerrar: los que hay unen parches más pequeños. Baje el mínimo en «Ajustes» para verlos.` : 'El asistente no encontró opciones: el bosque ya forma una sola red, los parches están demasiado lejos o los tramos cruzan agua o zonas construidas.')}</li>`;
    if (st.tarea !== 'finca') {
      $('#rs-sugerir').disabled = !lista.length || Boolean(st.trazando);
      $('#rs-sugerir').textContent = st.trazando ? 'Trazando los corredores sobre el terreno…' : 'Sugerirme dónde restaurar';
    }
    if (false) $('#rs-sugerir-nota').innerHTML = 'Ninguna brecha de la red de la subcuenca toca su polígono. Los enlaces de menor costo entre sus polígonos y con el bosque principal están en la tabla bajo el mapa, con los metros que habría que restaurar.';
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
    const cand = (st.evaluados.length ? st.evaluados : evaluar()).filter((c) => !c.fuera_finca && !c.pequeno).map((c) => ({ ...c, efectividad: efectividad(ancho) }));
    return R.planVoraz(st.areas, st.aristas, cand, { pasos: 8 });
  }
  /** «Sugerirme dónde restaurar»: arma el plan y lo pone en el escenario activo, listo para editar. */
  function sugerir() {
    if (!st.areas) return;
    const ancho = Number($('#rs-ancho').value);
    // Se detiene cuando un corredor más aportaría menos de la décima parte que el primero:
    // la sugerencia muestra dónde rinde la restauración, no gasta hectáreas en ganancias marginales.
    const todos = pasosPlan();
    const pasos = todos.filter((x) => x.ganancia_pct >= todos[0].ganancia_pct * CORTE_SUGERENCIA);
    const nota = $('#rs-sugerir-nota');
    if (!pasos.length) { nota.innerHTML = 'No hay corredores que mejoren la red con los criterios actuales.'; return; }
    st.escenarios[st.esc] = pasos.map((x) => ({ a: x.a, b: x.b, d: x.d, linea: x.linea, tipo: x.tipo, ancho }));
    actualizar();
    const ult = pasos[pasos.length - 1];
    const omitidas = todos.length - pasos.length;
    const conRio = pasos.filter((x) => x.rio?.f > 0 || x.rio?.cerca).length;
    nota.innerHTML = `${pasos.length > 1 ? 'Se añadieron' : 'Se añadió'} <b>${pasos.length} corredor${pasos.length > 1 ? 'es' : ''}</b> (${hectares(ult.ha_acumuladas, 1)}) ${pasos.length > 1 ? 'que suben' : 'que sube'} la conectividad un <b>${gpct(ult.acumulado_pct)}</b>${conRio ? `; ${conRio === 1 ? 'uno sigue' : `${conRio} siguen`} un río o quebrada` : ''}. ${omitidas ? ` Se omitieron ${omitidas} corredor${omitidas > 1 ? 'es' : ''} que aportarían menos de la décima parte que el primero (véalas en «Ver el plan de 8 enlaces paso a paso»).` : ''} Quite los que no le convengan con la × de la lista, o haga clic en otra línea roja para añadirla.`;
    const ll = pasos.flatMap((x) => x.linea.map(([lon, lat]) => [lat, lon]));
    if (ll.length) st.map.fitBounds(L.latLngBounds(ll).pad(0.25));
  }
  function actualizar() { dibujar(); lista(); resultados(); guardarHash(); if (st.claveOn) calcularClave(); }

  // ---------------------------------------------------------------- parches clave a conservar
  // Parches cuya pérdida más bajaría la conectividad (dIIC, Saura y Rubio 2010), en la red de hoy más
  // los corredores de la propuesta activa: son los que hay que conservar para que los corredores sirvan.
  const COLOR_CLAVE = '#00e5ff';
  async function calcularClave() {
    if (!st.areas) return;
    const caja = $('#rs-clave');
    caja.innerHTML = '<p class="rs-note">Calculando qué parches sostienen la red…</p>';
    await new Promise((ok) => setTimeout(ok, 30));
    const red = R.preparar_red(st.areas, enlaces(st.esc));
    const porArea = (a, b) => st.areas.get(b) - st.areas.get(a);
    const obj = [...st.objetivo].filter((id) => (st.areas.get(id) || 0) >= st.minHa);
    const art = R.puentes(red.vecinos);
    const extremos = new Set(st.escenarios[st.esc].flatMap((x) => [x.a, x.b]));
    // Candidatos: los más grandes, los puentes, los de mayor índice de conector (precalculado) y los extremos de los corredores.
    const conector = new Map(st.geo.parches.features.map((f) => [f.properties.patch_id, f.properties.indice_conector || 0]));
    const cand = [...new Set([...obj.filter((i) => art.has(i)).sort(porArea).slice(0, 25), ...obj.slice().sort(porArea).slice(0, 25),
      ...obj.slice().sort((a, b) => (conector.get(b) || 0) - (conector.get(a) || 0)).slice(0, 25), ...[...extremos].filter((i) => st.objetivo.has(i))])];
    const res = R.parchesClave(red, cand);
    // Tres grupos: los que sostienen la red (mayor dIIC), los de paso (mayor parte «conector») y donde se apoyan los corredores.
    const sosten = res.filter((x) => x.diic >= 0.5).slice(0, 3).map((x) => ({ ...x, grupo: 'sosten' }));
    const usados = new Set(sosten.map((x) => x.id));
    const paso = res.filter((x) => !usados.has(x.id) && x.conector >= 0.1).sort((a, b) => b.conector - a.conector).slice(0, 5).map((x) => ({ ...x, grupo: 'paso' }));
    paso.forEach((x) => usados.add(x.id));
    const anclas = res.filter((x) => !usados.has(x.id) && extremos.has(x.id)).slice(0, 6).map((x) => ({ ...x, grupo: 'ancla' }));
    st.clave = { lista: [...sosten, ...paso, ...anclas], extremos, n: st.escenarios[st.esc].length };
    pintarClave();
  }
  function quitarClave() { if (st.capaClave) { st.map.removeLayer(st.capaClave); st.capaClave = null; } }
  function pintarClave() {
    quitarClave();
    const caja = $('#rs-clave'), c = st.clave;
    if (!st.claveOn || !c) return;
    const capas = [];
    c.lista.forEach((x, k) => {
      const f = featureParche(x.id);
      if (!f) return;
      const g = L.geoJSON(f, { style: { color: '#0b2a5c', weight: 6, opacity: 0.7, fill: false }, interactive: false });
      const borde = L.geoJSON(f, { style: { color: COLOR_CLAVE, weight: 3, opacity: 1, fillColor: COLOR_CLAVE, fillOpacity: 0.12 } })
        .bindTooltip(`<b>Parche clave ${k + 1}</b>: si se pierde, la conectividad baja ${gpct(x.diic)}.`, { sticky: true });
      capas.push(g, borde, L.marker(borde.getBounds().getCenter(), { icon: L.divIcon({ className: 'rs-clave-mapa', html: String(k + 1), iconSize: [22, 22] }), keyboard: false, interactive: false }));
    });
    st.capaClave = L.layerGroup(capas).addTo(st.map);
    const conProp = c.n ? ` con los ${c.n === 1 ? 'corredor' : `${c.n} corredores`} de la propuesta ${st.esc}` : '';
    caja.innerHTML = `<p class="rs-note">Son los parches cuya pérdida más bajaría la conectividad de la red de ${number(st.umbral, 0)} m${conProp}. Conservarlos es lo que mantiene unidos los corredores, y cuesta menos que restaurar. Se miden con el dIIC: cuánto baja el índice integral de conectividad (IIC) si el parche desaparece. <button type="button" class="rs-i" data-def="clave" aria-label="Qué significa">i</button></p>`
      + (c.lista.length ? ['sosten', 'paso', 'ancla'].map((grupo) => {
        const items = c.lista.map((x, k) => ({ x, k })).filter(({ x }) => x.grupo === grupo);
        if (!items.length) return '';
        const titulo = { sosten: 'Sostienen la red', paso: 'Parches de paso', ancla: `Donde se apoyan los corredores de la propuesta ${st.esc}` }[grupo];
        const nota = { sosten: 'Los que más conectividad aportan, sobre todo por su tamaño.', paso: 'Parches que unen a otros: su valor está en servir de paso, no en su tamaño.', ancla: 'Parches a los que llega un corredor: si se pierden, el corredor deja de unir.' }[grupo];
        return `<h3 class="rs-clave-t">${titulo}</h3><p class="rs-note">${nota}</p><ol class="rs-clave-lista">${items.map(({ x, k }) => {
          const notas = [];
          if (x.puente && x.partes > 1) notas.push(`Es un puente: sin él, su red quedaría partida en ${number(x.partes, 0)}.`);
          if (grupo === 'paso') notas.push(`Como paso aporta ${gpct(x.conector)} de la conectividad.`);
          if (grupo !== 'ancla' && c.extremos.has(x.id)) notas.push(`Un corredor de la propuesta ${st.esc} llega a este parche.`);
          return `<li value="${k + 1}"><button type="button" class="rs-link" data-clave="${x.id}"><b>Parche #${x.id}</b></button>, ${hectares(st.areas.get(x.id), 1)}. Si se pierde, la conectividad baja <b>${gpct(x.diic)}</b>.${notas.length ? ` <small>${notas.join(' ')}</small>` : ''}</li>`;
        }).join('')}</ol>`;
      }).join('') : '<p class="rs-note">Ningún parche sostiene más del 0.5 % de la conectividad: la red no depende de uno solo.</p>');
    caja.querySelectorAll('[data-clave]').forEach((b) => b.addEventListener('click', () => { const f = featureParche(Number(b.dataset.clave)); if (f) st.map.fitBounds(L.geoJSON(f).getBounds().pad(0.6)); }));
  }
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
   * Capas de la cuenca más su entorno (25 km alrededor; SINIA llega a unos 15 km y más allá JRC y ESRI), para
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
    // Verificadas: nombre oficial. Las demás (no aparecen a escala nativa en la cuenca) se leen
    // por su nombre, con el aviso corto, sin el «Código N ·» de la leyenda.
    if (x.verificada) return x.categoria;
    const nombre = String(x.categoria || '').replace(/^Código \d+ · /, '').replace(/\s*\(.*sin verificar en la cuenca\)$/, '');
    return nombre ? `${nombre} (clase sin verificar en la cuenca)` : `Código ${x.codigo} (sin verificar)`;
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

  // ---------------------------------------------------------------- corredores sobre el terreno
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
    // Pendiente de la cuenca (misma malla), si ya se calculó con «solo-capa-pendiente».
    let pend = null;
    if (m.valores?.includes('pendiente')) { try { const im = await bytes(mapFile('chcp', 'pendiente.v.png')); if (im.w === w && im.h === h) pend = im.v; } catch (_) { pend = null; } }
    st.malla = { c, w, h, paso: m.tamano_pixel_m || 42.6, aPix: P.transformador(m.limites, w, h), aLonLat, cmp, pend, res: FR.costos(c.clase, cmp, pend) };
    st.trazos = new Map();
  }
  // ---------------------------------------------------------------- plan completo: unir todos los remanentes
  // Cómo lo haría un técnico de restauración con estos datos:
  //  1. Proteger todo el bosque que queda, en especial el de galería (franja riparia con bosque).
  //  2. Unir TODOS los remanentes de ≥ 0.5 ha con el mínimo de restauración (árbol de expansión
  //     mínima sobre el costo de restauración, como Linkage Mapper), siguiendo el terreno: rastrojo,
  //     orillas sin bosque y laderas empinadas primero; pasto y cultivo solo si no hay alternativa.
  //  3. Ordenar los corredores por cuánto bosque dejan de aislar por hectárea restaurada.
  const MIN_REMANENTE_HA = 0.5, MARGEN_PLAN_M = 1000;
  async function riparia(id) {
    const m = st.data.territorios[id]?.mapas;
    if (!m?.valores?.includes('riparia')) return null;
    try {
      const im = await bytes(mapFile(id, 'riparia.v.png'));
      const n = [0, 0, 0, 0, 0];
      for (const v of im.v) if (v >= 1 && v <= 4) n[v] += 1;
      const ha = ((m.tamano_pixel_m || 10) ** 2) / 10_000;
      return { galeria_ha: n[1] * ha, sin_llano_ha: n[2] * ha, sin_empinado_ha: n[3] * ha, cauce_ha: n[4] * ha, franja_m: 50 };
    } catch (_) { return null; }
  }
  async function planTodos() {
    const c = await capasCuenca();
    await prepararMalla(c);
    const M = st.malla, paso = M.paso, haCelda = paso * paso / 10_000;
    const feature = st.territory.subbasins.features.find((f) => f.properties.id === st.id);
    const xy = P.poligonos(feature.geometry).flat(2).map(([lon, lat]) => M.aPix(lon, lat));
    const mg = Math.ceil(MARGEN_PLAN_M / paso);
    const x0 = Math.max(0, Math.floor(Math.min(...xy.map((p) => p[0]))) - mg), y0 = Math.max(0, Math.floor(Math.min(...xy.map((p) => p[1]))) - mg);
    const x1 = Math.min(M.w, Math.ceil(Math.max(...xy.map((p) => p[0]))) + mg + 1), y1 = Math.min(M.h, Math.ceil(Math.max(...xy.map((p) => p[1]))) + mg + 1);
    const vent = [x0, y0, x1, y1], w = x1 - x0, h = y1 - y0;
    const aW = (lon, lat) => { const [a, b] = M.aPix(lon, lat); return [a - x0, b - y0]; };
    const clase = RC.recortar(M.c.clase, M.w, vent), res = RC.recortar(M.res, M.w, vent);
    const cmp = RC.recortar(M.cmp, M.w, vent), pend = RC.recortar(M.pend, M.w, vent), det = RC.recortar(M.c.detalle, M.w, vent);
    const dentro = RC.rasterizar(feature, aW, w, h);
    const { etiqueta: comp, tam } = componentesBosque(clase, w, h);
    const tocaSub = new Uint8Array(tam.length);
    for (let i = 0; i < comp.length; i += 1) if (comp[i] >= 0 && dentro[i]) tocaSub[comp[i]] = 1;
    const ids = [], idDe = new Int32Array(tam.length).fill(-1);
    let pequenos = 0, pequenosHa = 0;
    tam.forEach((n, k) => {
      if (!tocaSub[k]) return;
      if (n * haCelda >= st.minHa) { idDe[k] = ids.length; ids.push(k); } else { pequenos += 1; pequenosHa += n * haCelda; }
    });
    const etiqueta = new Int32Array(w * h).fill(-1);
    for (let i = 0; i < comp.length; i += 1) if (comp[i] >= 0 && idDe[comp[i]] >= 0) etiqueta[i] = idDe[comp[i]];
    const haRem = ids.map((k) => tam[k] * haCelda);
    const r = FR.unirTodos(res, w, h, etiqueta, ids.length, paso);
    const malla = { w, aLonLat: (px, py) => M.aLonLat(px + x0, py + y0) };
    let enlaces = r.enlaces.map((e) => ({ ...e, ...medirTrazo(e.ruta, clase, cmp, det, w, paso, malla, pend) }));
    const inviables = enlaces.filter((e) => !e.viable).length;
    enlaces = enlaces.filter((e) => e.viable);
    // Bosque que cada corredor deja de aislar: el lado menor del árbol al quitarla.
    const vec = ids.map(() => []);
    enlaces.forEach((e, k) => { vec[e.a].push([e.b, k]); vec[e.b].push([e.a, k]); });
    const visto = new Int32Array(ids.length).fill(-1), sub = new Float64Array(ids.length), arbol = new Float64Array(ids.length);
    for (let r0 = 0; r0 < ids.length; r0 += 1) {
      if (visto[r0] >= 0) continue;
      const orden = [], pila = [[r0, -1]];
      visto[r0] = r0;
      const padreE = new Map();
      while (pila.length) { const [u, pe] = pila.pop(); orden.push(u); padreE.set(u, pe); for (const [v, k] of vec[u]) if (visto[v] < 0) { visto[v] = r0; pila.push([v, k]); } }
      for (let k = orden.length - 1; k >= 0; k -= 1) { const u = orden[k]; sub[u] += haRem[u]; const pe = padreE.get(u); if (pe >= 0) { const e = enlaces[pe]; const padre = e.a === u ? e.b : e.a; sub[padre] += sub[u]; } }
      const total = orden.reduce((t, u) => t + haRem[u], 0);
      orden.forEach((u) => { arbol[u] = total; });
      for (const u of orden) { const pe = padreE.get(u); if (pe >= 0) enlaces[pe].une_ha = Math.min(sub[u], total - sub[u]); }
    }
    const ancho = Number($('#rs-ancho').value || 100);
    enlaces.forEach((e) => { e.ha = Math.max(e.restaurar_m, paso) * ancho / 10_000; e.razon = (e.une_ha || 0) / e.ha; });
    enlaces.sort((a, b) => b.razon - a.razon);
    const tercio = Math.ceil(enlaces.length / 3);
    enlaces.forEach((e, k) => { e.prioridad = k < tercio ? 1 : k < 2 * tercio ? 2 : 3; e.n = k + 1; });
    const grupos = new Set(); for (let u = 0; u < ids.length; u += 1) grupos.add(visto[u]);
    // Bosque de la red principal al restaurar por etapas (solo prioridad 1, 1 y 2, todas).
    const principal = [0, 1, 2, 3].map((q) => {
      const pa = Int32Array.from({ length: ids.length }, (_, k) => k);
      const rz = (k) => { while (pa[k] !== k) { pa[k] = pa[pa[k]]; k = pa[k]; } return k; };
      enlaces.filter((e) => e.prioridad <= q).forEach((e) => { pa[rz(e.a)] = rz(e.b); });
      const suma = new Map(); haRem.forEach((v, k) => { const r0 = rz(k); suma.set(r0, (suma.get(r0) || 0) + v); });
      return Math.max(0, ...suma.values());
    });
    return {
      id: st.id, min: st.minHa, ancho, paso, remanentes: ids.length, remanentes_ha: haRem.reduce((a, b) => a + b, 0), tamanos: haRem,
      pequenos, pequenos_ha: pequenosHa, enlaces, inviables, grupos_final: grupos.size, grupos_hoy: ids.length,
      riparia: await riparia(st.id), con_pendiente: Boolean(pend), con2023: Boolean(cmp), principal,
    };
  }
  // Prioridad del plan completo: amarillo, naranja y verde claro, con borde oscuro para que resalten sobre el satélite.
  const COLOR_PRIOR = { 1: '#ffe14d', 2: '#ff9f43', 3: '#c5e1a5' };
  async function activarPlanTodos() {
    if (!st.areas) return;
    const boton = $('#rs-todos');
    boton.disabled = true; boton.textContent = 'Uniendo todos los remanentes sobre el terreno…';
    await new Promise((ok) => setTimeout(ok, 30));
    try { st.planTodo = await planTodos(); } catch (error) { st.planTodo = null; $('#rs-sugerir-nota').textContent = `No se pudo calcular el plan: ${error.message}`; }
    boton.disabled = false; boton.textContent = 'Plan completo: unir todos los remanentes';
    if (!st.planTodo) return;
    if (!$('#rs-rib-chk').checked) { $('#rs-rib-chk').checked = true; alternarRibera(true); }
    actualizar();
    st.map.fitBounds(st.borde.getBounds(), { padding: [20, 20] });
  }
  function dibujarPlan(map) {
    const p = st.planTodo;
    if (!p || p.id !== st.id) return null;
    const mpp = 40075016.686 * Math.cos(map.getCenter().lat * Math.PI / 180) / 2 ** (map.getZoom() + 8);
    const grosor = Math.max(3, Math.min(40, p.ancho / mpp));
    const capas = [];
    for (const e of [...p.enlaces].reverse()) {
      const color = COLOR_PRIOR[e.prioridad];
      e.tramos.forEach((tr) => {
        if (tr.linea.length < 2) return;
        if (tr.fuera) { const [halo, cuerpo] = trazoCorredor(tr.linea, grosor, color); halo.options.interactive = false; capas.push(halo, cuerpo.bindTooltip(`<b>Corredor ${e.n}, prioridad ${e.prioridad}</b><br>${razonesPlan(e).join('<br>')}`, { sticky: true })); }
        else capas.push(...trazoPorBosque(tr.linea, color).map((l) => { l.options.interactive = false; return l; }));
      });
      if (e.n <= 15) {
        const largo = e.tramos.filter((tr) => tr.fuera && tr.linea.length).sort((a, b) => b.linea.length - a.linea.length)[0];
        const medio = largo?.linea[Math.floor(largo.linea.length / 2)];
        if (medio) capas.push(L.marker(medio, { icon: L.divIcon({ className: 'rs-num-mapa', html: String(e.n), iconSize: [24, 24] }), keyboard: false }).bindTooltip(`<b>Corredor ${e.n}, prioridad ${e.prioridad}</b><br>${razonesPlan(e).join('<br>')}`, { direction: 'top' }));
      }
    }
    return L.layerGroup(capas).addTo(map);
  }
  function razonesPlan(e) {
    const out = [`deja de aislar <b>${hectares(e.une_ha || 0, 1)}</b> de bosque`, ...razonesTrazo(e, st.planTodo?.con2023)];
    return out;
  }
  /** Banda de arriba con el plan completo. */
  function resumenPlan() {
    const p = st.planTodo, ancho = p.ancho;
    const m = p.enlaces.reduce((t, e) => t + e.restaurar_m, 0), ha = p.enlaces.reduce((t, e) => t + e.ha, 0);
    const p1 = p.enlaces.filter((e) => e.prioridad === 1), ha1 = p1.reduce((t, e) => t + e.ha, 0);
    const rib = p.enlaces.reduce((t, e) => t + e.ribera_m, 0), emp = p.enlaces.reduce((t, e) => t + (e.pendiente30_m || 0), 0);
    const k = (id, titulo, v, d, suf, nota, cl = '') => `<div class="rs-kpi ${cl}"><span>${titulo}</span><strong data-k="${id}" data-v="${v}" data-d="${d}" data-suf="${suf}">${number(v, d)}${suf}</strong><small>${nota}</small></div>`;
    $('#rs-resumen').innerHTML = `<div class="rs-res-top"><span class="rs-res-et">Plan de referencia: unir todos los parches</span><span class="rs-res-acc">${botonFicha()}<button class="btn btn-s" type="button" id="rs-plan-salir">Volver a mis propuestas</button></span></div>
      <p class="rs-titular">Para unir los <b>${number(p.remanentes, 0)} remanentes</b> de bosque de la subcuenca (${hectares(p.remanentes_ha, 0)}) en ${p.grupos_final === 1 ? '<b>una sola red</b>' : `<b>${number(p.grupos_final, 0)} redes</b>`} harían falta <b>${number(p.enlaces.length, 0)} corredores</b> sobre el terreno: <b>${number(m / 1000, 1)} km</b>, unas <b>${hectares(ha, 0)}</b> con corredores de ${ancho} m. Con solo los de prioridad 1 (${hectares(ha1, 0)}), la red principal pasaría de ${hectares(p.principal[0], 0)} a <b>${hectares(p.principal[1], 0)}</b>.</p>
      <div class="rs-kpis">
        ${k('rem', 'Remanentes a unir', p.remanentes, 0, '', `${hectares(p.remanentes_ha, 0)}; ${number(p.pequenos, 0)} más de menos de ${p.min} ha`)}
        ${k('ha', 'Superficie a restaurar', ha, 0, ' ha', `${number(p.enlaces.length, 0)} corredores; ${hectares(ha1, 0)} en prioridad 1`, 'mejora')}
        ${k('rib', 'Por orillas sin bosque', rib / 1000, 1, ' km', 'restaura bosque de galería (Ley 1 de 1994, art. 23)', 'rs-kpi-ruta')}
        ${k('emp', 'Por laderas de 30 % o más', emp / 1000, 1, ' km', p.con_pendiente ? 'frena la erosión' : 'pendiente aún sin calcular')}
      </div>
      <p class="rs-partida">Es un punto de partida para el diseño, no un plan de obra: verifique en campo la tenencia, el uso actual y el acceso. Los corredores siguen el terreno; pase el cursor sobre una para ver por qué va por ahí.</p>`;
    $('#rs-plan-salir').addEventListener('click', () => { st.planTodo = null; actualizar(); });
    conectarFicha();
    animarKpis();
  }
  /** Tarjetas del plan completo: pregunta, gráfica y lectura. */
  function explicacionPlan() {
    const p = st.planTodo, G = window.CHCP_GRAF, nombre = esc(st.data.territorios[st.id]?.nombre || '');
    const cortes = [p.min, ...[5, 50, 500].filter((v) => v > p.min)];
    const clases = cortes.map((a, k) => [a, cortes[k + 1] ?? Infinity, cortes[k + 1] ? `${number(a, 0)} a ${number(cortes[k + 1], 0)} ha` : `${number(a, 0)} ha o más`]);
    const filasT = clases.map(([a, b, n], k) => { const xs = p.tamanos.filter((v) => v >= a && v < b); return { etiqueta: `${n} (${xs.length})`, valor: xs.reduce((t, v) => t + v, 0), color: ['#c7e9c0', '#74c476', '#31a354', '#006d2c'][k + 4 - clases.length] }; });
    const comp = (() => { const ley = leyendaDetalle(), acc = new Map(); for (const e of p.enlaces) { const suma = Object.values(e.composicion).reduce((a, b) => a + b, 0) || 1; for (const [k, km] of Object.entries(e.composicion)) { const o = acc.get(k) || { etiqueta: etiquetaCodigo(k) || NOMBRE_CLASE[k] || k, color: ley.get(Number(k))?.color || COLOR_FUERA[k] || '#bdbdbd', valor: 0 }; o.valor += e.ha * km / suma; acc.set(k, o); } } return [...acc.values()]; })();
    const top = [...comp].sort((a, b) => b.valor - a.valor)[0];
    const rast = p.enlaces.reduce((t, e) => t + e.rastrojo_m, 0), r23 = p.enlaces.reduce((t, e) => t + e.regenera2023_m, 0);
    const rib = p.enlaces.reduce((t, e) => t + e.ribera_m, 0), emp = p.enlaces.reduce((t, e) => t + (e.pendiente30_m || 0), 0);
    const porP = [1, 2, 3].map((q) => { const xs = p.enlaces.filter((e) => e.prioridad === q); return { q, n: xs.length, ha: xs.reduce((t, e) => t + e.ha, 0), une: xs.reduce((t, e) => t + (e.une_ha || 0), 0) }; });
    const R0 = p.riparia;
    const out = [];
    out.push(bloque('¿Cuánto bosque queda y en cuántos pedazos?',
      `${nombre} tiene <b>${number(p.remanentes, 0)} remanentes</b> de bosque de al menos ${p.min} ha, que suman ${hectares(p.remanentes_ha, 0)}. Además hay ${number(p.pequenos, 0)} manchas de menos de ${p.min} ha (${hectares(p.pequenos_ha, 1)}): no se cuentan como remanentes, pero sirven de paso para la fauna y como fuente de semillas, y los corredores las aprovechan. Todo ese bosque es lo primero que hay que <b>proteger</b>. A ${number(st.umbral, 0)} m de distancia, esos remanentes ya funcionan como ${number(R.analizar(st.areas, st.aristas, st.paisaje).redes, 0)} red(es) para especies que cruzan claros cortos; unirlos físicamente crea corredores continuos para las que no salen del bosque.`,
      G ? G.barrasClases(filasT) : '', '', 'Bosque SINIA 2021 | remanentes de 8 vecinos en la malla de la cuenca (unos 43 m)'));
    out.push(bloque('¿Cuánto hay que restaurar para unirlos todos?',
      `Unir todos los remanentes con el mínimo de restauración pide ${number(p.enlaces.length, 0)} corredores (${hectares(p.enlaces.reduce((t, e) => t + e.ha, 0), 0)} con ${p.ancho} m de ancho)${top ? `; la mayor parte es <b>${esc(top.etiqueta.toLowerCase())}</b>` : ''}. ${rast > 0 ? `${number(rast / 1000, 1)} km tienen vegetación en regeneración (rastrojo SINIA o regeneración JRC 2025), donde la regeneración natural asistida suele ser lo más barato. ` : ''}${r23 > 0 ? `${number(r23 / 1000, 1)} km ya aparecen como bosque en el mapa oficial 2023: posible regeneración, a confirmar en campo. ` : ''}${p.inviables ? `${p.inviables} unión(es) no se proponen porque cruzarían un lago o una zona urbana.` : ''}`,
      G && comp.length ? G.barrasClases(topCoberturas(comp)) : '', '', `SINIA 2021${st.cob?.detalle ? ' detallado' : ''} | mapa oficial 2023 como segunda revisión | árbol de expansión mínima sobre el costo de restauración`));
    out.push(bloque('¿Y los bosques de galería y las orillas?',
      `${R0 ? `En la franja de 50 m a cada lado de los cauces, <b>${hectares(R0.galeria_ha, 0)} tienen bosque de galería</b>: hay que mantenerlo, porque protege el agua y es el corredor natural de la subcuenca. Les faltan bosque a ${hectares(R0.sin_llano_ha + R0.sin_empinado_ha, 0)}, de las cuales <b>${hectares(R0.sin_empinado_ha, 0)} están en pendiente de 30 % o más</b>, donde la erosión es mayor. ` : ''}Los corredores del plan pasan ${number(rib / 1000, 1)} km por orillas sin bosque: el costo de restauración las prefiere porque unen bosque y cumplen la protección de riberas (Ley 1 de 1994, art. 23: al menos el ancho del cauce y nunca menos de 10 m por lado).`,
      R0 && G ? G.barrasClases([{ etiqueta: 'Con bosque de galería (mantener)', valor: R0.galeria_ha, color: '#2e7d32' }, { etiqueta: 'Sin bosque, pendiente < 30 %', valor: R0.sin_llano_ha, color: '#f4a261' }, { etiqueta: 'Sin bosque, pendiente ≥ 30 %', valor: R0.sin_empinado_ha, color: '#c62828' }]) : '',
      '', 'Franja riparia de 50 m (cauces de ≥ 1 km² de drenaje, MERIT Hydro) | pendiente Copernicus DEM GLO-30 | bosque SINIA 2021'));
    out.push(bloque('¿Por dónde empezar? Bosque en la red principal por etapas',
      `Los corredores se ordenan por cuánto bosque dejan de aislar por hectárea restaurada. Hoy el remanente más grande tiene ${hectares(p.principal[0], 0)}. Con las <b>${number(porP[0].n, 0)} corredores de prioridad 1</b> (${hectares(porP[0].ha, 0)}) la red principal llegaría a <b>${hectares(p.principal[1], 0)}</b>; sumando la prioridad 2, a ${hectares(p.principal[2], 0)}; con todas, a ${hectares(p.principal[3], 0)}. La prioridad 3 es la que menos bosque une por hectárea: se puede dejar para el final. ${p.con_pendiente ? `${number(emp / 1000, 1)} km del plan van por laderas de 30 % o más sin bosque, que conviene restaurar pronto por la erosión.` : 'La pendiente de toda la subcuenca aún no está calculada (corrida «solo-capa-pendiente»); por ahora solo se conoce en el corredor de los ríos.'}`,
      barras([{ n: 'Hoy (remanente mayor)', v: p.principal[0], c: '#90a4ae' }, ...porP.map((x, k) => ({ n: `${k === 0 ? 'Con prioridad 1' : k === 1 ? 'Con prioridad 1 y 2' : 'Con todas'} (+${hectares(porP.slice(0, k + 1).reduce((t, y) => t + y.ha, 0), 0)} a restaurar)`, v: p.principal[k + 1], c: COLOR_PRIOR[x.q] }))], (v) => hectares(v, 0)),
      'Los corredores son hipotéticos: antes de restaurar hay que verificar la tenencia de la tierra, el uso actual y el acceso.', ''));
    return `<div class="rs-res-head"><h2>Plan completo para ${nombre}, explicado</h2><button class="btn btn-s" id="rs-plan-geojson" type="button">Descargar plan (GeoJSON)</button></div><div class="rs-explicado">${out.join('')}</div>
      <details class="rs-supuestos"><summary>Cómo se calcula</summary><ul>
        <li>Remanentes: parches de bosque SINIA 2021 de al menos ${p.min} ha que tocan la subcuenca, en la malla de la cuenca (${number(p.paso, 0)} m), con 1 km de margen exterior.</li>
        <li>Costo de restauración por celda: bosque 0.02, bosque degradado 0.3, orilla sin bosque 0.8, plantación 0.8, rastrojo 1, pasto o cultivo 2.5, camino 40, agua 60; ×0.4 donde el mapa 2023 ya muestra bosque; ×0.7 en laderas de 30 a 50 % y ×0.6 desde 50 % sin bosque (si la pendiente está calculada).</li>
        <li>Unión: costo acumulado desde todos los remanentes a la vez y árbol de expansión mínima entre las zonas que se tocan (el mismo principio de Linkage Mapper). No se proponen uniones que crucen más de 150 m de agua o 100 m de zona construida.</li>
        <li>Prioridad: bosque que deja de estar aislado (el lado menor del árbol al quitar el corredor) por hectárea a restaurar, en tercios.</li></ul></details>`;
  }
  function exportarPlan() {
    const p = st.planTodo;
    const features = p.enlaces.map((e) => ({ type: 'Feature', properties: { corredor: e.n, prioridad: e.prioridad, deja_de_aislar_ha: Number((e.une_ha || 0).toFixed(2)), a_restaurar_m: e.restaurar_m, por_bosque_existente_m: e.por_bosque_m, orilla_m: e.ribera_m, ladera_30pct_m: e.pendiente30_m || 0, rastrojo_m: e.rastrojo_m, bosque_en_2023_m: e.regenera2023_m, ancho_m: p.ancho, superficie_ha: Number(e.ha.toFixed(3)) }, geometry: { type: 'LineString', coordinates: e.linea.map(([lat, lon]) => [lon, lat]) } }));
    const blob = new Blob([JSON.stringify({ type: 'FeatureCollection', name: `plan_remanentes_${p.id}`, features }, null, 1)], { type: 'application/geo+json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `plan_remanentes_${p.id}.geojson`; a.click(); URL.revokeObjectURL(a.href);
  }

  /** Corredor de menor costo de restauración entre los parches a y b, en una ventana alrededor de la brecha. */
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
    const cmp = RC.recortar(M.cmp, M.w, vent), det = RC.recortar(M.c.detalle, M.w, vent), pendW = RC.recortar(M.pend, M.w, vent);
    // Las celdas de los dos parches cuestan lo mismo que el bosque, aunque la malla las clasifique distinto.
    for (let i = 0; i < res.length; i += 1) if (mA[i] || mB[i]) res[i] = Math.min(res[i], FR.COSTO.bosque);
    const ruta = FR.trazar(res, ww, hh, mA, mB, pasoCel);
    if (!ruta) { const t = { sin_paso: true }; st.trazos.set(k, t); return t; }
    const medida = FR.medir(ruta, clase, cmp, ww, pasoCel, pendW);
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
    for (let i = 0; i < mascara.length; i += 1) if (mascara[i]) { img.data[i * 4] = 0; img.data[i * 4 + 1] = 229; img.data[i * 4 + 2] = 255; img.data[i * 4 + 3] = 140; }
    ctx.putImageData(img, 0, 0);
    const [o, n] = b.aLonLat(0, 0), [e, s] = b.aLonLat(b.w, b.h);
    return L.imageOverlay(c.toDataURL(), [[s, o], [n, e]], { className: 'rs-franja', interactive: false });
  }

  function limpiarRutas() {
    if (st.rutas.capa) st.map.removeLayer(st.rutas.capa);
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
    st.rutas.ultimo = { ...info, rutas, desdeParche };
    pintarRutas();
  }

  function pintarRutas() {
    const b = st.rutas.base, u = st.rutas.ultimo;
    let zona = null;
    if (!b || !u) return;
    if (st.rutas.capa) st.map.removeLayer(st.rutas.capa);
    const capas = [];
    const mejor = u.rutas.find((r) => r.alcanzable && !r.dentro);
    if (mejor) {
      const fr = RC.franja(u.desdeParche.costo, mejor.tramo.costo, mejor.optimo, st.rutas.tolerancia);
      capas.push(imagenFranja(b, fr.mascara));
      // Tamaño de la zona, para que se note qué cambia al elegir otro porcentaje.
      const ha = fr.celdas * b.paso * b.paso / 10_000, largo = Math.max(mejor.resumen.longitud_km * 1000, b.paso);
      let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
      for (let i = 0; i < fr.mascara.length; i += 1) if (fr.mascara[i]) { const x = i % b.w, y = (i - x) / b.w; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      const [o, n] = b.aLonLat(x0, y0), [e, s] = b.aLonLat(x1 + 1, y1 + 1);
      zona = { ha, ancho: ha * 10_000 / largo, angosta: ha * 10_000 / largo < 2.5 * b.paso, limites: x1 >= 0 ? L.latLngBounds([s, o], [n, e]) : null };
    }
    const lineas = [];
    // Se dibujan de la última a la primera para que la ruta de menor costo quede encima.
    u.rutas.filter((r) => r.alcanzable && !r.dentro).map((r, k) => [r, k]).reverse().forEach(([r, k]) => {
      const ll = lineaRuta(b, r.ruta);
      lineas.push(...ll);
      const principal = k === 0;
      // Misma línea amarilla que los corredores propuestos; las alternativas, punteadas.
      if (principal) capas.push(L.polyline(ll, { color: COLOR_CORREDOR, weight: 9, opacity: 0.25, interactive: false, lineJoin: 'round' }));
      const linea = L.polyline(ll, { color: COLOR_CORREDOR, weight: principal ? 3 : 2, dashArray: principal ? null : '8 6', lineJoin: 'round' });
      linea.bindTooltip(`Ruta ${principal ? 'de menor costo' : 'alternativa'} al tramo ${esc(r.tramo.nombre)}: ${number(r.resumen.longitud_km, 1)} km, ${number(r.resumen.fuera_bosque_km, 1)} km fuera del bosque`);
      capas.push(linea);
      capas.push(L.circleMarker(ll[ll.length - 1], { radius: 6, color: '#fff', weight: 2, fillColor: '#7b1fa2', fillOpacity: 1 }).bindTooltip(`Llega al Corredor Mesoamericano, tramo ${esc(r.tramo.nombre)}`));
    });
    st.rutas.capa = L.layerGroup(capas).addTo(st.map);
    aplicarVisibilidad();
    responderRutas();
    // Encuadre: la subcuenca y la ruta de menor costo con su zona (las rutas a tramos lejanos pueden salir del cuadro).
    // Al cambiar el porcentaje se vuelve a encuadrar la zona, para que se vea qué cambió.
    if (zona?.limites && (!u.encuadrado || u.tolerancia !== st.rutas.tolerancia)) {
      st.map.fitBounds(zona.limites.extend(st.borde.getBounds()), { padding: [24, 24] }); u.encuadrado = true;
    } else if (lineas.length && !u.encuadrado) { st.map.fitBounds(L.latLngBounds(lineas).extend(st.borde.getBounds()), { padding: [24, 24] }); u.encuadrado = true; }
    u.tolerancia = st.rutas.tolerancia;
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
    $('#rs-rutas').innerHTML = `
      <div class="rs-res-head"><h2>Rutas ${esc(u.titulo)} al Corredor Biológico Mesoamericano</h2><span class="rs-res-acc">${sinTramos ? '' : '<button class="btn btn-s" type="button" id="rs-rutas-ficha">Ficha resumen</button>'}<button class="btn btn-s" type="button" id="rs-rutas-cerrar">Quitar rutas</button></span></div>
      ${window.CHCP.procedencia(st.data, 'C', st.data.territorios.chcp, '<span>Rutas de menor costo calculadas en su navegador</span>')}
      ${sinTramos ? `<p class="rs-warn">Ningún tramo del Corredor Mesoamericano cae dentro de la cuenca${b.margen ? ` ni a menos de ${number(b.margen / 1000, 0)} km de ella` : ''}.</p>` : `
      <table class="fi-table rs-table rs-rutas-t"><thead><tr><th>Tramo de destino</th><th>Longitud</th><th>Por bosque</th><th>Fuera del bosque<small>a restaurar</small></th><th>Sobre agua</th><th>Zona construida</th></tr></thead><tbody>${filas}</tbody></table>
      <p class="rs-note">La <b>zona celeste</b> bajo la línea es la zona de rutas alternativas: la ruta podría ir por cualquier parte de ella con un costo parecido <button type="button" class="rs-i" data-def="costo" aria-label="Qué significa costo">i</button>. Donde se estrecha, el paso es casi obligado.</p>
      <label class="rs-field rs-tol">Zona de rutas alternativas<select id="rs-tol">${[0.05, 0.1, 0.2].map((t) => `<option value="${t}"${t === st.rutas.tolerancia ? ' selected' : ''}>hasta ${t * 100} % más costosas que la mejor ruta</option>`).join('')}</select></label>
      ${zona ? `<p class="rs-note" id="rs-tol-res">Con ${number(st.rutas.tolerancia * 100, 0)} %, la zona ocupa <b>${hectares(zona.ha, 0)}</b>: unos ${number(zona.ancho, 0)} m de ancho medio a lo largo de la ruta.${zona.angosta ? ' Es casi tan angosta como la propia ruta: no hay otros caminos casi tan buenos y el paso es prácticamente obligado, por eso cambiar el porcentaje apenas se nota en el mapa.' : ' Al subir el porcentaje la zona se ensancha: aparecen caminos algo más costosos que también servirían.'}</p>` : ''}`}
      <details class="rs-supuestos"><summary>Cómo se calculan y qué no dicen</summary>
        <ul>
          <li>Ruta de <b>menor costo</b> sobre la cobertura de toda la cuenca${b.margen ? ` y de ${number(b.margen / 1000, 0)} km a su alrededor` : ''} (SINIA 2021 general${b.detalle ? ' y detallada' : ''}, JRC 2025${b.ribera ? ', red hidrográfica del IGNTG' : ''}${b.construido && !b.detalle ? ', zonas construidas de ESRI 2024' : ''}), con celdas de unos ${number(b.paso, 0)} m.</li>
          <li>Resistencias supuestas: ${b.ribera ? `bosque de ribera ${r.bosque_ribera}, ` : ''}bosque ${r.bosque}, bosque degradado ${r.bosque_degradado}${b.detalle ? `, plantación ${r.plantacion}` : ''}, regeneración o rastrojo ${r.regeneracion}${b.ribera ? `, ribera sin bosque ${r.ribera_sin_bosque}` : ''}, otras tierras ${r.otras_tierras}${b.construido ? `, construido ${r.construido}` : ''}, agua ${r.agua}.${b.ribera ? ' La ribera es la franja de 50 m a cada lado de los cauces del IGNTG: la ruta tiende a seguir los ríos con bosque y, donde falta, a restaurar la orilla (la Ley 1 de 1994, art. 23, protege al menos 10 m a cada lado).' : ''}</li>
          <li>Los valores de resistencia son un supuesto del modelo, no una medición ni un dato de una especie concreta. Cambiarlos puede cambiar la ruta.</li>
          <li>La <b>zona celeste</b> reúne las celdas por las que pasan rutas casi tan buenas como la mejor. Donde es ancha hay varias opciones; donde se estrecha, el paso es obligado.</li>
          <li>${b.margen ? `Se evalúa la cuenca y ${number(b.margen / 1000, 0)} km a su alrededor, para que la ruta pueda salir de la cuenca hacia el tramo más cercano. Donde llegan los mapas SINIA 2021 (unos 15 km) se usan ellos; más allá, la cobertura sale de JRC TMF 2025 y ESRI 2024. Fuera de la cuenca no hay banda ribereña del IGNTG.` : 'Solo se evalúa dentro de la cuenca.'} ${b.tramos.filter((t) => !t.n).map((t) => `El tramo ${esc(t.nombre)} queda fuera del área evaluada.`).join(' ')}${b.construido ? '' : ` Las zonas urbanas todavía no se distinguen de otras tierras; se incorporarán ${window.CHCP.pendiente()}.`}</li>
          <li>Es una ruta hipotética: no es un corredor oficial ni garantiza que la fauna la use. Antes de restaurar hay que verificar en campo, la tenencia de la tierra y el uso actual.</li>
        </ul>
        <p class="rs-note">Tramos del corredor: capa del Almanaque Azul de Panamá.</p>
      </details>`;
    $('#rs-rutas-cerrar').addEventListener('click', limpiarRutas);
    $('#rs-rutas-ficha')?.addEventListener('click', () => abrirFicha('rutas'));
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
    $('#rs-mio-disenar').disabled = !mio.geo;
    if (!mio.geo) { $('#rs-mio-info').textContent = ''; return; }
    const partes = partesMio();
    mio.capa = L.layerGroup(partes.map((f, k) => L.geoJSON(f, { style: { color: '#8a6d00', weight: 2, fillColor: '#f2c94c', fillOpacity: 0.75 } })
      .bindTooltip(partes.length > 1 ? String(k + 1) : 'Mi polígono', { permanent: partes.length > 1, direction: 'center', className: 'rs-mio-n' }))).addTo(st.map);
    if (typeof leyendaVisible === 'function' && document.querySelector('#rs-legend li')) leyendaVisible();
    $('#rs-mio-info').textContent = `${partes.length > 1 ? `${partes.length} polígonos, ` : ''}${hectares(P.areaHa(mio.geo), P.areaHa(mio.geo) < 1 ? 2 : 1)} en total.`;
  }
  function usarMio(geo, encuadrar = true) {
    const partes = P.poligonos(geo);
    if (!partes.length) { $('#rs-mio-info').textContent = 'No se encontró ningún polígono: el archivo debe tener áreas (no solo puntos o líneas), en GeoJSON WGS 84 o KML.'; return false; }
    const coords = partes.flat(2);
    if (coords.some(([lon, lat]) => !(Math.abs(lon) <= 180 && Math.abs(lat) <= 90))) { $('#rs-mio-info').textContent = 'Las coordenadas no están en grados (WGS 84). Exporte el archivo en EPSG:4326 o use KML.'; return false; }
    mio.geo = partes.length === 1 ? { type: 'Polygon', coordinates: partes[0] } : { type: 'MultiPolygon', coordinates: partes };
    mio.enlaces = null; mio.cbm = null; mio.analizado = false;
    pintarMio();
    if (encuadrar && mio.capa) st.map.fitBounds(L.featureGroup(mio.capa.getLayers()).getBounds(), { padding: [40, 40], maxZoom: 15 });
    return true;
  }
  function quitarMio() {
    mio.geo = null; mio.enlaces = null; mio.cbm = null;
    $('#rs-rutas').innerHTML = ''; $('#rs-rutas').hidden = true;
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
  // ---- 2023 como segunda revisión, remuestreado a cualquier malla
  let c2023Promesa = null;
  function cargar2023() {
    if (!c2023Promesa) c2023Promesa = Promise.all([
      fetch(window.CHCP.cobFile('comparacion/chcp.json')).then((r) => (r.ok ? r.json() : null)),
      bytes(window.CHCP.cobFile('mapas/chcp/bosque_2021_2023.v.png')),
    ]).then(([meta, img]) => (meta?.limites && img ? { meta, img } : null)).catch(() => null);
    return c2023Promesa;
  }
  /** Pendiente de la cuenca remuestreada a otra malla (null si aún no se calculó). */
  let pendPromesa = null;
  async function pendienteEn(limites, w, h) {
    const m = st.data.territorios.chcp?.mapas;
    if (!m?.valores?.includes('pendiente')) return null;
    if (!pendPromesa) pendPromesa = bytes(mapFile('chcp', 'pendiente.v.png')).catch(() => null);
    const im = await pendPromesa;
    return im ? RC.remuestrear(im.v, m.limites, im.w, im.h, limites, w, h) : null;
  }
  const cmpEn = (c23, limites, w, h) => (c23 ? RC.remuestrear(c23.img.v, c23.meta.limites, c23.img.w, c23.img.h, limites, w, h) : null);
  const nombreParte = (n) => (k) => (k === n ? 'el bosque principal' : n > 1 ? `la finca ${k + 1}` : 'su finca');
  /** Mide un trazado de restauración y lo prepara para dibujar. */
  function medirTrazo(ruta, clase, cmp, codigos, w, paso, malla, pend) {
    const medida = FR.medir(ruta, clase, cmp, w, paso, pend);
    return { ...medida, viable: FR.viable(medida), composicion: RC.composicion(ruta, clase, codigos, w, paso),
      linea: lineaRuta(malla, ruta), tramos: FR.tramos(ruta, clase).map((tr) => ({ fuera: tr.fuera, linea: lineaRuta(malla, tr.celdas) })) };
  }
  /** Parches de bosque (8 vecinos) de la ventana: etiqueta por celda y número de celdas de cada uno. */
  function componentesBosque(clase, w, h) {
    const etiqueta = new Int32Array(w * h).fill(-1), tam = [], pila = [];
    for (let i = 0; i < clase.length; i += 1) {
      if (etiqueta[i] >= 0 || !BOSQUE_CL.has(clase[i])) continue;
      const k = tam.length; let n = 0; etiqueta[i] = k; pila.push(i);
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
      tam.push(n);
    }
    return { etiqueta, tam };
  }
  const MIN_PARCHE_FINCA_HA = 0.5, MAX_NODOS_FINCA = 40;
  /**
   * Tramo 1, dentro del área: une el bosque de sus fincas entre sí y con el bosque principal del entorno.
   * Nodos: cada parche de bosque que toca una finca (≥ 0.5 ha), cada finca sin bosque y el bosque
   * principal. Corredores: árbol de expansión mínima con el costo de restauración, sin descontar nada
   * dentro de las fincas, porque ahí es donde el propietario puede restaurar.
   */
  async function enlacesMio() {
    const [E, c23] = await Promise.all([capasEntorno(), cargar2023()]);
    const { m } = E, W = E.w, H = E.h;
    const aPix = P.transformador(m.limites, W, H);
    const paso = m.tamano_pixel_m || 100;
    const completas = mascarasPartes(aPix, W, H);
    const vent = RC.ventana(completas, W, H, Math.ceil(MARGEN_MIO_M / paso));
    if (!vent) return null;
    const [x0, y0, x1, y1] = vent, w = x1 - x0, h = y1 - y0;
    const clase = RC.recortar(E.clase, W, vent), codigos = RC.recortar(E.detalle, W, vent);
    const partes = completas.map((mk) => RC.recortar(mk, W, vent));
    const fincaDe = new Int16Array(w * h).fill(-1);
    partes.forEach((mk, k) => { for (let i = 0; i < mk.length; i += 1) if (mk[i] && fincaDe[i] < 0) fincaDe[i] = k; });
    const { etiqueta, tam } = componentesBosque(clase, w, h);
    const principalId = tam.reduce((b, v, k) => (v > (tam[b] ?? -1) ? k : b), -1);
    const haCelda = paso * paso / 10_000;
    // Parches de bosque que tocan cada finca.
    const tocaFinca = new Map();
    for (let i = 0; i < etiqueta.length; i += 1) {
      const e = etiqueta[i];
      if (e < 0 || fincaDe[i] < 0) continue;
      if (!tocaFinca.has(e)) tocaFinca.set(e, new Set());
      tocaFinca.get(e).add(fincaDe[i]);
    }
    const tocan = partes.map((_, k) => Boolean(tocaFinca.get(principalId)?.has(k)));
    const parches = [...tocaFinca.keys()].filter((e) => e !== principalId && tam[e] * haCelda >= MIN_PARCHE_FINCA_HA)
      .sort((a, b) => tam[b] - tam[a]).slice(0, MAX_NODOS_FINCA);
    const nodos = parches.map((e) => {
      const mk = new Uint8Array(w * h);
      for (let i = 0; i < etiqueta.length; i += 1) if (etiqueta[i] === e) mk[i] = 1;
      const fincas = [...tocaFinca.get(e)].sort((a, b) => a - b);
      return { mk, ha: tam[e] * haCelda, fincas, tipo: 'bosque' };
    });
    // Fincas sin bosque propio (ni el principal ni un parche): la finca misma es el nodo.
    partes.forEach((mk, k) => {
      if (tocan[k] || nodos.some((nd) => nd.fincas.includes(k))) return;
      nodos.push({ mk, ha: 0, fincas: [k], tipo: 'finca' });
    });
    const principal = new Uint8Array(w * h);
    if (principalId >= 0) for (let i = 0; i < etiqueta.length; i += 1) if (etiqueta[i] === principalId) principal[i] = 1;
    const [[sur, oeste], [norte, este]] = m.limites;
    const Rm = 6378137, merc = (lon, lat) => [Rm * lon * Math.PI / 180, Rm * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))];
    const [mx0, my0] = merc(oeste, sur), [mx1, my1] = merc(este, norte);
    const aLL = (px, py) => { const x = mx0 + (px + x0) / W * (mx1 - mx0), y = my1 - (py + y0) / H * (my1 - my0); return [x / Rm * 180 / Math.PI, (2 * Math.atan(Math.exp(y / Rm)) - Math.PI / 2) * 180 / Math.PI]; };
    const [oV, nV] = aLL(0, 0), [eV, sV] = aLL(w, h);
    const cmp = cmpEn(c23, [[sV, oV], [nV, eV]], w, h);
    const pendW = await pendienteEn([[sV, oV], [nV, eV]], w, h);
    const res = FR.costos(clase, cmp, pendW);
    const n = partes.length;
    const fincaTxt = (ks) => (n === 1 ? 'su finca' : ks.length === 1 ? `la finca ${ks[0] + 1}` : `las fincas ${ks.map((k) => k + 1).join(', ').replace(/, (\d+)$/, ' y $1')}`);
    const nombre = (k) => {
      if (k === nodos.length) return 'el bosque principal';
      const nd = nodos[k];
      return nd.tipo === 'finca' ? `${fincaTxt(nd.fincas)} (sin bosque propio)` : `el parche de bosque de ${hectares(nd.ha, 1)} en ${fincaTxt(nd.fincas)}`;
    };
    if (!nodos.length) return { n, paso, enlaces: [], tocan, principal_ha: principalId >= 0 ? tam[principalId] * haCelda : 0, redes: 1, con2023: Boolean(cmp), nombre, nodos: 0 };
    const r = RC.enlacesMinimos(res, w, h, [...nodos.map((nd) => nd.mk), principal], paso);
    const malla = { w, aLonLat: aLL };
    const enlaces = r.enlaces.map((e) => {
      const t = medirTrazo(e.ruta, clase, cmp, codigos, w, paso, malla, pendW);
      // Qué parte de lo que hay que restaurar cae dentro de sus fincas.
      let dentro = 0;
      for (let k = 1; k < e.ruta.length; k += 1) {
        const b = e.ruta[k];
        if (!RC.FUERA_BOSQUE.has(clase[b]) || clase[b] === RC.C.agua || clase[b] === RC.C.construido || fincaDe[b] < 0) continue;
        const a = e.ruta[k - 1];
        dentro += (a % w) !== (b % w) && Math.floor(a / w) !== Math.floor(b / w) ? paso * Math.SQRT2 : paso;
      }
      return { ...e, ...t, en_fincas_m: Math.round(dentro) };
    });
    return { n, paso, enlaces, tocan, principal_ha: principalId >= 0 ? tam[principalId] * haCelda : 0, redes: r.redes, con2023: Boolean(cmp), nombre, nodos: nodos.length };
  }
  /** Tramo 2: corredor de menor costo de restauración desde las fincas hasta el tramo más cercano del Corredor Mesoamericano. */
  async function rutaMioAlCorredor() {
    const [b, c23] = await Promise.all([baseRutas(), cargar2023()]);
    if (!b.resRest) {
      const [o, n] = b.aLonLat(0, 0), [e, s] = b.aLonLat(b.w, b.h);
      b.cmp = cmpEn(c23, [[s, o], [n, e]], b.w, b.h);
      b.pend = await pendienteEn([[s, o], [n, e]], b.w, b.h);
      b.resRest = FR.costos(b.clase, b.cmp, b.pend);
    }
    const union = mascarasPartes(b.aPixel, b.w, b.h).reduce((u, mk) => { for (let i = 0; i < u.length; i += 1) u[i] = u[i] || mk[i]; return u; }, new Uint8Array(b.w * b.h));
    const clase = b.clase.slice();
    for (let i = 0; i < union.length; i += 1) if (union[i]) clase[i] = RC.C.bosque;
    const tramos = b.tramos.filter((t) => t.n);
    const dentro = tramos.find((t) => t.celdas.some((v, i) => v && union[i]));
    if (dentro) return { dentro: true, tramo: dentro.nombre };
    const { costo, previo } = RC.costoAcumulado(b.resRest, b.w, b.h, union, b.paso);
    let mejor = null;
    for (const t of tramos) { const c = RC.mejorCelda(costo, t.celdas); if (c >= 0 && Number.isFinite(costo[c]) && (!mejor || costo[c] < mejor.costo)) mejor = { t, c, costo: costo[c] }; }
    if (!mejor) return null;
    const ruta = RC.trazar(previo, mejor.c);
    return { tramo: mejor.t.nombre, paso: b.paso, ...medirTrazo(ruta, clase, b.cmp, b.codigos, b.w, b.paso, b, b.pend) };
  }
  /** Diseño completo: corredores dentro del área y hasta el Mesoamericano, en el mapa y en el panel. */
  async function analizarMio() {
    if (!mio.geo) return;
    if (st.tarea !== 'finca') tarea('finca');
    limpiarRutas();
    const caja = $('#rs-rutas');
    caja.hidden = false;
    caja.innerHTML = '<p class="rs-note">Trazando los corredores sobre el terreno: entre sus fincas, con el bosque principal y hasta el Corredor Mesoamericano…</p>';
    $('#rs-mio-disenar').disabled = true; $('#rs-mio-disenar').textContent = 'Trazando los corredores sobre el terreno…';
    await new Promise((ok) => setTimeout(ok, 30));
    try { [mio.enlaces, mio.cbm] = await Promise.all([enlacesMio(), rutaMioAlCorredor()]); } catch (error) { mio.enlaces = null; mio.cbm = null; caja.innerHTML = `<p class="rs-warn">${esc(error.message)}</p>`; }
    mio.analizado = true;
    $('#rs-mio-disenar').disabled = false; $('#rs-mio-disenar').textContent = 'Diseñar el corredor de mis fincas';
    pintarDisenoMio();
    // Encuadre en las fincas y los corredores de su área; la ruta larga al corredor se ve al alejar el mapa.
    const caja2 = mio.capa ? L.featureGroup(mio.capa.getLayers()).getBounds() : null;
    (mio.enlaces?.enlaces || []).forEach((e) => e.linea.forEach((p) => caja2?.extend(p)));
    if (caja2?.isValid()) st.map.fitBounds(caja2.pad(0.15), { maxZoom: 16 });
  }
  /** Corredores de la finca numeradas en orden: primero las de dentro del área, al final la que llega al corredor. */
  function franjasMio() {
    const out = [];
    const x = mio.enlaces;
    if (x) x.enlaces.filter((e) => e.restaurar_m > 0).sort((a, b) => b.restaurar_m - a.restaurar_m).forEach((e) => out.push({ tipo: 'dentro', titulo: `Une ${x.nombre(e.j)} con ${x.nombre(e.i)}`, t: e }));
    if (mio.cbm && !mio.cbm.dentro && mio.cbm.restaurar_m > 0) out.push({ tipo: 'cbm', titulo: `Lleva sus fincas hasta el tramo ${mio.cbm.tramo} del Corredor Mesoamericano`, t: mio.cbm });
    return out;
  }
  /** Razones en palabras simples para un trazado (dentro de la finca o hasta el corredor). */
  function razonesTrazo(t, con2023) {
    const out = [`sigue el terreno: <b>${number(t.restaurar_m, 0)} m a restaurar</b>${t.por_bosque_m > 0 ? ` y ${number(t.por_bosque_m, 0)} m por bosque que ya existe (solo protegerlo)` : ''}`];
    if (t.en_fincas_m != null && t.restaurar_m > 0) out.push(t.en_fincas_m >= t.restaurar_m - 1 ? 'todo lo que hay que restaurar está dentro de sus fincas' : t.en_fincas_m > 0 ? `${number(t.en_fincas_m, 0)} m dentro de sus fincas y ${number(t.restaurar_m - t.en_fincas_m, 0)} m en terrenos vecinos` : 'lo que hay que restaurar está en terrenos vecinos, fuera de sus fincas');
    if (t.restaurar_m > 0) out.push(`lo que hay que restaurar es ${textoComposicion(t.composicion, 0, '%', 3)} (SINIA 2021)`);
    if (t.rastrojo_m > 0) out.push(`${number(t.rastrojo_m, 0)} m tienen vegetación en regeneración (rastrojo SINIA o regeneración JRC 2025): la regeneración natural asistida suele ser lo más barato`);
    if (t.ribera_m > 0) out.push(`${number(t.ribera_m, 0)} m son orilla de río o quebrada sin bosque (Ley 1 de 1994, art. 23)`);
    if (t.pendiente30_m > 0) out.push(`${number(t.pendiente30_m, 0)} m van por laderas de 30 % o más sin bosque: restaurarlas frena la erosión`);
    if (con2023 && t.regenera2023_m > 0) out.push(`${number(t.regenera2023_m, 0)} m ya aparecen como bosque en el mapa oficial 2023: posible regeneración, a confirmar en campo`);
    if (t.agua_m > 0 || t.construido_m > 0) out.push(`cruza ${[t.agua_m > 0 && `${number(t.agua_m, 0)} m de río`, t.construido_m > 0 && `${number(t.construido_m, 0)} m de camino o zona construida`].filter(Boolean).join(' y ')}: se atraviesa, no se restaura`);
    if (con2023 && t.bosque_no2023_m > 0) out.push(`<b class="rs-down">${number(t.bosque_no2023_m, 0)} m del bosque que usa no aparecen en el mapa 2023: verificar</b>`);
    if (!t.viable) out.push('<b class="rs-down">cruza un lago o una zona urbana: revisar si es posible</b>');
    return out;
  }
  function anchoMio() { return Number($('#rs-ancho-mio')?.value || $('#rs-ancho').value || 100); }
  function pintarDisenoMio() {
    if (mio.capaEnlaces) st.map.removeLayer(mio.capaEnlaces);
    mio.capaEnlaces = null;
    const caja = $('#rs-rutas');
    if (!mio.geo || (!mio.enlaces && !mio.cbm)) {
      if (mio.geo) { caja.hidden = false; caja.innerHTML = '<p class="rs-warn">Su polígono está fuera del área con cobertura del simulador (la cuenca y 25 km alrededor), así que no se pueden trazar corredores.</p>'; }
      resumenFinca(); return;
    }
    const ancho = anchoMio();
    const mpp = 40075016.686 * Math.cos(st.map.getCenter().lat * Math.PI / 180) / 2 ** (st.map.getZoom() + 8);
    const grosor = Math.max(4, Math.min(48, ancho / mpp));
    const capas = [];
    const dibujarT = (t, k, color) => {
      t.tramos.forEach((tr) => {
        if (tr.linea.length < 2) return;
        if (tr.fuera) capas.push(...trazoCorredor(tr.linea, grosor, color));
        else capas.push(...trazoPorBosque(tr.linea, color));
      });
    };
    const lista = franjasMio();
    lista.forEach((f, k) => {
      dibujarT(f.t, k, f.tipo === 'cbm' ? COLOR_CORREDOR_CBM : COLOR_CORREDOR);
      const largo = f.t.tramos.filter((tr) => tr.fuera && tr.linea.length).sort((a, b) => b.linea.length - a.linea.length)[0] || f.t.tramos[0];
      const medio = largo?.linea[Math.floor(largo.linea.length / 2)];
      if (medio) capas.push(L.marker(medio, { icon: L.divIcon({ className: `rs-num-mapa${f.tipo === 'cbm' ? ' rs-num-cbm' : ''}`, html: String(k + 1), iconSize: [24, 24] }), keyboard: false })
        .bindTooltip(`<b>Corredor ${k + 1}: ${esc(f.titulo)}</b><br>${razonesTrazo(f.t, mio.enlaces?.con2023).join('<br>')}`, { direction: 'top' }));
    });
    // Tramos que ya van por bosque (sin nada que restaurar): solo se marcan punteados.
    (mio.enlaces?.enlaces || []).filter((e) => e.restaurar_m <= 0).forEach((e) => dibujarT(e, -1, COLOR_CORREDOR));
    if (mio.cbm?.linea?.length) {
      const finCbm = mio.cbm.linea[mio.cbm.linea.length - 1];
      capas.push(L.circleMarker(finCbm, { radius: 7, color: '#fff', weight: 2, fillColor: '#7b1fa2', fillOpacity: 1 }).bindTooltip(`Llega al Corredor Mesoamericano, tramo ${esc(mio.cbm.tramo)}`));
    }
    mio.capaEnlaces = L.layerGroup(capas).addTo(st.map);
    mio.capa?.eachLayer((l) => l.bringToFront());
    caja.hidden = false;
    caja.innerHTML = panelDisenoMio(lista, ancho);
    $('#rs-ancho-mio')?.addEventListener('change', () => pintarDisenoMio());
    $('#rs-mio-geojson')?.addEventListener('click', exportarMio);
    window.CHCP_GRAF?.activarTooltips(caja);
    leyendaVisible();
    resumenFinca();
  }
  function panelDisenoMio(lista, ancho) {
    const x = mio.enlaces, c = mio.cbm;
    const km = (v) => `${number(v / 1000, v >= 1000 ? 1 : 2)} km`;
    const dentroM = (x?.enlaces || []).reduce((t, e) => t + e.restaurar_m, 0);
    const cbmM = c && !c.dentro ? c.restaurar_m || 0 : 0;
    const unidas = x ? unidasPorBosque(x) : 0;
    const filas = lista.map((f, k) => `<li class="rs-franja"><span class="rs-num${f.tipo === 'cbm' ? ' rs-num-cbm' : ''}">${k + 1}</span><div><b>${esc(f.titulo)}</b> <small>${km(f.t.restaurar_m)} a restaurar × ${ancho} m = ${hectares(f.t.restaurar_m * ancho / 10_000, 1)}</small><span class="rs-porque-t">Por qué por aquí</span><ul class="rs-porque">${razonesTrazo(f.t, x?.con2023).map((r) => `<li>${r}</li>`).join('')}</ul></div></li>`).join('');
    return `<div class="rs-res-head"><h2>El corredor de sus fincas, uno por uno</h2><button class="btn btn-s" id="rs-mio-geojson" type="button">Descargar corredores (GeoJSON)</button></div>
      <p class="rs-titular">${x && x.n > 1 ? `De sus ${x.n} fincas, ${unidas === 0 ? 'ninguna se une todavía' : unidas === 1 ? '<b>1</b> ya se une hoy' : `<b>${unidas}</b> ya se unen hoy`} por bosque continuo con el bosque principal.` : unidas ? 'Su finca ya se une hoy por bosque continuo con el bosque principal.' : 'Su finca todavía no se une por bosque continuo con el bosque principal.'} ${c?.dentro ? `Ya toca el tramo <b>${esc(c.tramo)}</b> del Corredor Mesoamericano.` : ''} Para ${unidas === (x?.n || 1) ? 'unir el resto de su bosque' : 'unir su bosque'}${x && x.n > 1 ? ' entre sí y' : ''} con el bosque principal${c && !c.dentro ? ' y llevarlo hasta el Corredor Mesoamericano' : ''} habría que restaurar <b>${km(dentroM + cbmM)}</b>, unas <b>${hectares((dentroM + cbmM) * ancho / 10_000, 1)}</b> con corredores de
        <label class="rs-ancho-mio">ancho <select id="rs-ancho-mio">${[30, 60, 100, 150, 200].map((v) => `<option value="${v}"${v === ancho ? ' selected' : ''}>${v} m</option>`).join('')}</select></label>.</p>
      ${graficasFinca(lista, ancho)}
      ${x && x.redes > 1 ? '<p class="rs-warn">Parte del bosque de sus fincas no se pudo unir dentro de la zona evaluada (3 km alrededor): lo separan agua o zonas sin datos de cobertura.</p>' : ''}
      ${lista.length ? `<ul class="rs-list rs-list-mio">${filas}</ul>` : '<p class="rs-note">No hace falta restaurar: sus fincas ya se unen por bosque entre sí y con el Corredor Mesoamericano. Lo prioritario es proteger ese bosque.</p>'}
      <details class="rs-supuestos"><summary>Cómo se trazan</summary><ul>
        <li>Cada corredor es el camino de <b>menor costo de restauración</b> sobre la cobertura SINIA 2021 (detallada donde existe), la ribera del IGNTG y JRC 2025: aprovecha el bosque que ya existe, prefiere rastrojo y orillas sin bosque, evita pasto y cultivo cuando hay alternativa, cruza ríos angostos y caminos pero no lagos ni zonas urbanas.</li>
        <li>Dentro del área: corredores que unen sus fincas entre sí y con el bosque principal de ${number(MARGEN_MIO_M / 1000, 0)} km alrededor (árbol de expansión mínima), con celdas de ${number(x?.paso || 0, 0)} m.</li>
        <li>Hasta el corredor: el corredor de menor costo desde cualquiera de sus fincas hasta el tramo más cercano del Corredor Mesoamericano (Almanaque Azul), con celdas de ${number(c?.paso || 0, 0)} m.</li>
        <li>${x?.con2023 ? 'Segunda revisión con el mapa oficial 2023: lo que ya figura como bosque en 2023 cuesta menos de restaurar y se informa como posible regeneración a confirmar en campo.' : 'El mapa 2023 no estaba disponible para esta zona.'}</li>
        <li>Es un punto de partida para su diseño: verifique en campo la tenencia, el uso actual y el acceso.</li></ul></details>`;
  }
  /** Gráficas del corredor de la finca: qué hay que restaurar y dónde cae (dentro de sus fincas o en terrenos vecinos). */
  function graficasFinca(lista, ancho) {
    const G = window.CHCP_GRAF;
    if (!G || !lista.length) return '';
    const ley = leyendaDetalle(), acc = new Map();
    let rastrojo = 0, orilla = 0, r2023 = 0, enF = 0, vec = 0, cbm = 0;
    for (const f of lista) {
      const t = f.t, suma = Object.values(t.composicion).reduce((a, b) => a + b, 0) || 1;
      for (const [k, km] of Object.entries(t.composicion)) {
        const o = acc.get(k) || { etiqueta: etiquetaCodigo(k) || NOMBRE_CLASE[k] || k, color: ley.get(Number(k))?.color || COLOR_FUERA[k] || '#bdbdbd', valor: 0 };
        o.valor += t.restaurar_m * ancho / 10_000 * km / suma; acc.set(k, o);
      }
      rastrojo += t.rastrojo_m; orilla += t.ribera_m; r2023 += t.regenera2023_m;
      if (f.tipo === 'cbm') cbm += t.restaurar_m; else { enF += t.en_fincas_m || 0; vec += t.restaurar_m - (t.en_fincas_m || 0); }
    }
    const filas = [...acc.values()], top = [...filas].sort((a, b) => b.valor - a.valor)[0];
    const haM = (m) => m * ancho / 10_000;
    const b1 = bloque('¿Qué hay que restaurar?',
      `${top ? `La mayor parte de los corredores pasa por <b>${esc(top.etiqueta.toLowerCase())}</b>. ` : ''}${rastrojo > 0 ? `${number(rastrojo, 0)} m tienen vegetación en regeneración (rastrojo SINIA o regeneración JRC 2025): ahí la regeneración natural asistida suele ser lo más barato, buen lugar para empezar. ` : ''}${orilla > 0 ? `${number(orilla, 0)} m son orilla de río o quebrada sin bosque, que además protege el agua (Ley 1 de 1994, art. 23). ` : ''}${r2023 > 0 ? `${number(r2023, 0)} m ya aparecen como bosque en el mapa oficial 2023: posible regeneración, a confirmar en campo.` : ''}`,
      G.barrasClases(topCoberturas(filas)), '', `SINIA 2021 | corredores de ${ancho} m | mapa oficial 2023 como segunda revisión`);
    const b2 = bloque('¿Dónde cae lo que hay que restaurar?',
      `${enF >= 1 ? `<b>${hectares(haM(enF), 1)}</b> quedan dentro de sus fincas, donde usted puede actuar directamente.` : 'Nada de lo que hay que restaurar cae dentro de sus fincas: el bosque de sus fincas ya llega a sus límites.'} ${vec > 0 ? `<b>${hectares(haM(vec), 1)}</b> están en terrenos vecinos, para unir su bosque con el bosque principal: habría que acordarlo con los vecinos. ` : ''}${cbm > 0 ? `<b>${hectares(haM(cbm), 1)}</b> son el tramo hasta el Corredor Mesoamericano, un trabajo de paisaje con otros propietarios e instituciones.` : ''}`,
      `<div class="rs-segs"><div class="rs-seg-fila"><span>Total</span>${G.segmentada([{ etiqueta: 'Dentro de sus fincas', valor: haM(enF), color: '#c9a227' }, { etiqueta: 'Terrenos vecinos', valor: haM(vec), color: '#7cb342' }, { etiqueta: 'Hasta el Mesoamericano', valor: haM(cbm), color: '#9c6fc4' }])}<b>${hectares(haM(enF + vec + cbm), 1)}</b></div><div class="rs-seg-ley"><span><i style="background:#c9a227"></i>Dentro de sus fincas</span><span><i style="background:#7cb342"></i>Terrenos vecinos</span><span><i style="background:#9c6fc4"></i>Hasta el Mesoamericano</span></div></div>`, '', '');
    return `<div class="rs-explicado">${b1}${b2}</div>`;
  }
  /** Fincas unidas hoy al bosque principal por bosque continuo (enlaces sin nada que restaurar). */
  function unidasPorBosque(x) {
    return x.tocan.filter(Boolean).length;
  }
  function exportarMio() {
    const ancho = anchoMio();
    const features = franjasMio().map((f, k) => ({ type: 'Feature', properties: { corredor: k + 1, que_une: f.titulo, a_restaurar_m: f.t.restaurar_m, por_bosque_existente_m: f.t.por_bosque_m, orilla_m: f.t.ribera_m, rastrojo_m: f.t.rastrojo_m, bosque_en_2023_m: f.t.regenera2023_m, ancho_m: ancho, superficie_ha: Number((f.t.restaurar_m * ancho / 10_000).toFixed(3)), trazado: 'menor costo de restauracion sobre la cobertura' }, geometry: { type: 'LineString', coordinates: f.t.linea.map(([lat, lon]) => [lon, lat]) } }));
    const blob = new Blob([JSON.stringify({ type: 'FeatureCollection', name: 'corredor_de_mis_fincas', features }, null, 1)], { type: 'application/geo+json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'corredor_de_mis_fincas.geojson'; a.click(); URL.revokeObjectURL(a.href);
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
  $('#rs-mio-calc')?.addEventListener('click', analizarMio);
  $('#rs-mio-quitar').addEventListener('click', () => { quitarMio(); if (st.areas) { prioridades(); actualizar(); } });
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
    st.planTodo = null;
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
    // Mapa ERI de la subcuenca (solo ERI-2026.2), para dar contexto a los corredores.
    st.eriImg = null;
    const mE = t?.mapas;
    if (mE?.valores?.includes('eri') && t?.eri?.metodo === 'ERI-2026.2' && mE.limites) {
      bytes(mapFile(id, 'eri.v.png')).then((im) => {
        if (st.id !== id) return;
        st.eriImg = { ...im, aPix: P.transformador(mE.limites, im.w, im.h), pixel: mE.tamano_pixel_m || 10 };
        if (st.areas) actualizar();
      }).catch(() => {});
    }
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
    if ($('#rs-umbral')) $('#rs-umbral').textContent = `${number(st.umbral, 0)} m`;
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
      frases = [`<i>La cuenca completa es demasiado grande para simular parche por parche, así que se abrió como ejemplo ${esc(t?.nombre || '')}${PREGUNTA === 'restaurar' ? ', una subcuenca con redes de bosque separadas y tramos sin bosque que se pueden cerrar' : ''}. Puede elegir otra subcuenca en la lista.</i>`, ...frases];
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
    const frases = [`Dentro del límite de ${nombre}, sin contar los parches vecinos de fuera, el bosque oficial 2021 forma <b>${number(base.redes, 0)} ${base.redes === 1 ? 'red continua' : 'redes separadas'}</b> a ${number(st.umbral, 0)} m de distancia${ev.length ? `, y hay <b>${ev.length === 1 ? 'un tramo sin bosque' : `${number(ev.length, 0)} tramos sin bosque`}</b> que valdría la pena cerrar` : ''}.`];
    if (top) {
      frases.push(`La brecha que más mejora la conectividad por hectárea une los parches <b>#${top.a} y #${top.b}</b>: sigue el terreno con <b>${number(metros(top), 0)} m</b> a restaurar y necesita unas <b>${hectares(top.ha, 2)}</b> de corredor de ${number(ancho, 0)} m.`);
      if (ult) frases.push(`${pasos.length === 1 ? 'Cerrarla' : `Un plan de <b>${number(pasos.length, 0)} corredores</b> (${hectares(ult.ha_acumuladas, 1)} en total)`} aumentaría la conectividad del bosque (IIC) en <b>${gpct(ult.acumulado_pct)}</b>. Abra el «Asistente de diseño» y «Sugerirme dónde restaurar» pone ${pasos.length > 1 ? 'ese plan' : 'ese corredor'} en el mapa.`);
    } else frases.push(base.redes > 1 ? 'Aun así, no hay tramos sin bosque cortos que convenga cerrar: las redes están más lejos que la distancia de análisis o las separan agua o zonas construidas. Las rutas al Corredor Mesoamericano pueden mostrar otras opciones.' : 'No hace falta restaurar: el bosque ya forma una sola red. Conviene proteger los parches que la sostienen.');
    pintarRespuesta(cajaRespuesta('restaurar'), '¿Dónde restaurar para reconectar el bosque?', frases,
      'Es un escenario hipotético: mide la conectividad estructural del bosque, no cuántos animales pasarían. Antes de restaurar hay que verificar en campo, la tenencia de la tierra y el uso actual.',
      `Bosque oficial SINIA 2021 | distancia de ${number(st.umbral, 0)} m | corredor de ${number(ancho, 0)} m | índice integral de conectividad (IIC)`);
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
  st.map.on('zoomend', () => { if (st.tarea === 'finca') { if (mio.enlaces || mio.cbm) pintarDisenoMio(); } else if (st.areas && st.geo) dibujar(); });
  const colorCorr = { Alta: '#1b5e20', Mediana: '#9ccc65', 'Media-baja': '#ffb74d' };
  st.capaCorr = L.geoJSON(st.territory.corridors, { style: (f) => ({ color: colorCorr[f.properties.categoria_etiqueta] || '#7fae00', weight: 1.2, fillColor: colorCorr[f.properties.categoria_etiqueta] || '#a1d303', fillOpacity: 0.12 }), onEachFeature: (f, l) => l.bindTooltip(`${f.properties.nombre}, conectividad ${f.properties.categoria_etiqueta} (Almanaque Azul)`) }).addTo(st.map);
  st.capaCbm = L.geoJSON({ type: 'FeatureCollection', features: tramosMeso() }, { style: { color: '#4a148c', weight: 1.6, fillColor: '#ce93d8', fillOpacity: 0.22 }, interactive: false }).addTo(st.map);
  // Leyenda: cada símbolo se dibuja con el mismo estilo que usa el mapa.
  const sim = (contenido, fondo) => `<svg class="rs-sym" viewBox="0 0 34 16" aria-hidden="true">${fondo ? `<rect width="34" height="16" rx="3" fill="${fondo}"/>` : ''}${contenido}</svg>`;
  const caja = (c, borde = '#0b3d17', op = 0.85) => `<rect x="4" y="2" width="26" height="12" rx="2" fill="${c}" fill-opacity="${op}" stroke="${borde}" stroke-width="1"/>`;
  const item = (simbolo, titulo, nota, capa) => `<li>${capa ? `<button type="button" class="rs-lg-btn" data-capa="${capa}" aria-pressed="true" title="Mostrar u ocultar en el mapa">` : ''}${simbolo}<span><b>${titulo}</b>${nota ? `<small>${nota}</small>` : ''}</span>${capa ? '</button>' : ''}</li>`;
  const marcar = (clave, html) => html.replace('<li>', `<li data-si="${clave}">`);
  const otrasRedes = `<svg class="rs-sym" viewBox="0 0 34 16" aria-hidden="true">${R.VERDES_RED.slice(1).map((c, k) => `<rect x="${3 + k * 15}" y="2" width="13" height="12" rx="1.5" fill="${c}" fill-opacity="0.85" stroke="#3F9337" stroke-width="0.6"/>`).join('')}</svg>`;
  $('#rs-legend').innerHTML = `
    <div class="rs-lg-grupo"><h3>Bosque (SINIA 2021)</h3><ul>
      ${item(sim(caja(R.VERDES_RED[0])), 'Red principal', 'el conjunto de parches conectados más grande', 'parches')}
      ${marcar('otras', item(otrasRedes, 'Otras redes, más claras cuanto más lejos', 'separadas de la principal: verde medio a 500 m o menos; verde claro, más lejos', 'parches'))}
      <li data-si="ampliada" hidden><button type="button" class="rs-lg-btn" data-capa="contexto" aria-pressed="true" title="Mostrar u ocultar en el mapa">${sim('<rect x="4" y="2" width="26" height="12" rx="2" fill="#1b7837" fill-opacity="0.3" stroke="#455a64" stroke-width="1" stroke-dasharray="3 2"/>')}<span><b>Bosque del margen exterior</b><small>hasta 1 km fuera de la subcuenca</small></span></button></li>
    </ul></div>
    <div class="rs-lg-grupo" data-modo="restaurar"><h3>Restauración</h3><ul>
      ${marcar('brechas', item(sim('<line x1="5" y1="8" x2="29" y2="8" stroke="#e53935" stroke-width="3" stroke-dasharray="5 4"/><circle cx="5" cy="8" r="3.2" fill="#e53935" stroke="#fff"/><circle cx="29" cy="8" r="3.2" fill="#e53935" stroke="#fff"/>'), 'Opción del asistente', 'tramo sin bosque que convendría cerrar; haga clic para añadirlo a su propuesta', 'candidatos'))}
      ${marcar('brechas', item(sim('<line x1="5" y1="8" x2="29" y2="8" stroke="#78909c" stroke-width="3" stroke-dasharray="1.5 4"/><circle cx="5" cy="8" r="3.2" fill="#78909c" stroke="#fff"/><circle cx="29" cy="8" r="3.2" fill="#78909c" stroke="#fff"/>'), 'Opción que cruza agua o zona construida', 'excluida de las prioridades', 'candidatos'))}
      ${item(sim('<line x1="5" y1="8" x2="29" y2="8" stroke="#ffe14d" stroke-opacity="0.4" stroke-width="9" stroke-linecap="round"/><line x1="5" y1="8" x2="29" y2="8" stroke="#e0b400" stroke-width="3" stroke-linecap="round"/>'), 'Corredor propuesto', 'sigue el terreno: continua donde hay que restaurar, punteada donde usa bosque que ya existe', 'restaurado')}
      <li data-si="clave" hidden>${sim('<rect x="4" y="2" width="26" height="12" rx="3" fill="#00e5ff" fill-opacity="0.15" stroke="#0b2a5c" stroke-width="4" stroke-opacity="0.7"/><rect x="4" y="2" width="26" height="12" rx="3" fill="none" stroke="#00e5ff" stroke-width="2"/>')}<span><b>Parche clave a conservar</b><small>su pérdida es la que más bajaría la conectividad</small></span></li>
      <li data-si="finca" hidden>${sim('<circle cx="17" cy="8" r="5.5" fill="#7b1fa2" stroke="#fff" stroke-width="2"/>')}<span><b>Llegada al Corredor Mesoamericano</b><small>donde el corredor de sus fincas toca el corredor</small></span></li>
    </ul></div>
    <div class="rs-lg-grupo" data-modo="rutas" hidden><h3>Rutas al corredor</h3><ul>
      ${item(sim('<line x1="5" y1="8" x2="29" y2="8" stroke="#ffe14d" stroke-opacity="0.4" stroke-width="9" stroke-linecap="round"/><line x1="5" y1="8" x2="29" y2="8" stroke="#e0b400" stroke-width="3" stroke-linecap="round"/>'), 'Ruta de menor costo', 'evita agua y zonas sin bosque', 'rutas')}
      ${item(sim('<line x1="3" y1="8" x2="31" y2="8" stroke="#e0b400" stroke-width="2" stroke-dasharray="6 4"/>'), 'Ruta a otro tramo', 'una opción por cada tramo del corredor', 'rutas')}
      ${item(sim('<rect x="2" y="3" width="30" height="10" rx="2" fill="#00e5ff" fill-opacity="0.55"/>'), 'Zona de rutas alternativas', 'la ruta podría ir por cualquier parte de esta zona con un costo parecido', 'rutas')}
    </ul></div>
    <div class="rs-lg-grupo"><h3>Referencia</h3><ul>
      ${item(sim('<line x1="3" y1="8" x2="31" y2="8" stroke="#fff" stroke-width="3"/>', '#5b6b5e'), 'Límite de la subcuenca', '', 'borde')}
      ${marcar('mipoligono', item(sim('<rect x="4" y="2" width="26" height="12" rx="2" fill="#f2c94c" fill-opacity="0.75" stroke="#8a6d00" stroke-width="1.4"/>'), 'Mi polígono', 'traído de la Plataforma o subido aquí'))}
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
    $$('#rs-legend [data-modo]').forEach((g) => { g.hidden = g.dataset.modo !== (st.rutas.activo ? 'rutas' : 'restaurar'); });
    // Solo lo que de verdad se ve en el mapa.
    const contexto = st.ampliada && (st.geo?.contexto?.features?.length || 0) > 0;
    $$('#rs-legend [data-si="ampliada"]').forEach((x) => { x.hidden = !contexto || st.tarea === 'finca'; });
    $$('#rs-legend [data-si="otras"]').forEach((x) => { x.hidden = !(st.redesVisibles > 1); });
    $$('#rs-legend [data-si="brechas"]').forEach((x) => { x.hidden = st.tarea !== 'red' || !st.asistente || !st.candidatos.length; });
    $$('#rs-legend [data-si="mipoligono"]').forEach((x) => { x.hidden = !mio.geo; });
    $$('#rs-legend [data-si="clave"]').forEach((x) => { x.hidden = !(st.claveOn && st.tarea === 'red'); });
    $$('#rs-legend [data-si="finca"]').forEach((x) => { x.hidden = !(st.tarea === 'finca' && mio.cbm && !mio.cbm.dentro); });
  }
  // Dos modos excluyentes: restaurar brechas (clic en líneas o parches elegidos) y rutas al corredor.
  function modo(rutas) {
    st.rutas.activo = rutas;
    if (rutas) { st.unir = null; $('#rs-unir').classList.remove('on'); }
    $('#rs-hint').textContent = rutas ? 'La ruta sale de la red principal, con los corredores que ya haya puesto. Para cambiar el origen, haga clic en otro parche del mapa.' : '';
    leyendaVisible();
    if (st.areas) dibujar();
  }
  /** Tres tareas: cada una muestra solo los bloques que necesita (data-tareas) y fija el modo del mapa. */
  function tarea(t) {
    st.tarea = t;
    $$('.rs-tareas [data-tarea]').forEach((b) => { const on = b.dataset.tarea === t; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); });
    $$('#v-restauracion [data-tareas]').forEach((x) => { x.hidden = !x.dataset.tareas.split(' ').includes(t); });
    $('#rs-rios-l').hidden = t === 'finca';
    $('#rs-todos').hidden = t !== 'red';
    if (t !== 'red' && st.unir) { st.unir = null; $('#rs-unir').classList.remove('on'); $('#rs-unir').textContent = 'Elegir en el mapa los parches que quiero unir'; pintarElegidos(); }
    if (t === 'red') $('#rs-rutas').hidden = true;
    if (t === 'corredor') $('#rs-rutas').hidden = !st.rutas.ultimo;
    $$('#rs-ajustes [data-solo="red"]').forEach((x) => { x.hidden = t !== 'red'; });
    modo(t === 'corredor');
    if (t === 'finca' && !mio.geo) $('#rs-hint').textContent = 'Traiga su polígono de la Plataforma o suba un KML o GeoJSON.';
    if (t === 'corredor' && st.areas && !(st.rutas.ultimo && !st.rutas.ultimo.mio)) rutasDeLaRedPrincipal();
    if (t === 'finca') { limpiarRutas(); if (mio.enlaces || mio.cbm) pintarDisenoMio(); }
    else if (mio.capaEnlaces) { st.map.removeLayer(mio.capaEnlaces); mio.capaEnlaces = null; }
    if (st.areas) { prioridades(); actualizar(); }
  }
  $$('.rs-tareas [data-tarea]').forEach((b) => b.addEventListener('click', () => tarea(b.dataset.tarea)));
  // Definiciones breves de cada término (botones «i»). Un clic abre; otro clic, Escape o clic fuera cierra.
  const DEF = {
    costo: '<b>Costo:</b> no es dinero. Es la <b>resistencia acumulada</b> del método de rutas de menor costo que usa Linkage Mapper (McRae y Kavanagh, 2011). Cada celda tiene una resistencia según su cobertura (bosque de ribera 0,5; bosque 1; bosque degradado 2; plantación 3; rastrojo 5; orilla sin bosque 10; pasto o cultivo 25; zona construida 100; agua 1 000), y el costo de una ruta es la suma de resistencia × distancia. «Costo parecido» quiere decir hasta 5, 10 o 20 % más que la mejor ruta, según el selector. Las resistencias son un supuesto del modelo, no una medición ni un dato de una especie.',
    red: '<b>Red de bosque:</b> parches de bosque separados por menos de la distancia de análisis (500 m por defecto). Cada color del mapa es una red; menos redes significa un bosque más unido.',
    brecha: '<b>Opción del asistente:</b> el tramo sin bosque más corto entre dos parches de redes distintas. Restaurarlo con un corredor uniría las dos redes.',
    corredor: '<b>Corredor:</b> la restauración hipotética que une dos parches. No es una línea recta: sigue el camino de menor costo de restauración sobre la cobertura 2021. Aprovecha el bosque que ya existe, prefiere rastrojo y orillas sin bosque, evita pastos y cultivos cuando hay alternativa y nunca pasa por agua ni zonas construidas. Donde el mapa 2023 ya muestra bosque, restaurar cuesta menos. Su superficie es lo que falta restaurar × el ancho elegido.',
    ancho: '<b>Ancho de el corredor:</b> más ancha tiene menos efecto de borde y funciona mejor como paso, pero necesita más hectáreas. Por debajo del ancho de referencia (100 m) se supone que rinde en proporción a su ancho.',
    iic: '<b>Índice integral de conectividad (IIC):</b> mide cuánto del bosque está al alcance de otro bosque a través de la red (Pascual-Hortal y Saura, 2006). Aquí importa cuánto sube en porcentaje, no su valor absoluto.',
    ec: '<b>Conectividad equivalente (EC):</b> el IIC expresado en hectáreas: el tamaño de un solo parche que daría la misma conectividad. Sirve para comparar subcuencas.',
    escenario: '<b>Propuestas A y B:</b> dos versiones de restauración para la misma subcuenca, para compararlas antes de decidir. Por ejemplo, A con la sugerencia del simulador y B con su propia versión (otros corredores, más anchas o solo las de orilla). El mapa muestra la propuesta activa; las cifras de arriba la comparan con la otra.',
    robusta: '<b>Robusta:</b> la brecha sigue entre las mejores con distancias de 250 m, 500 m y 1 km. Si solo destaca con una, el resultado depende de ese supuesto.',
    umbral: '<b>Parches unidos si están a menos de:</b> para muchas especies, dos parches separados por un claro corto funcionan como un solo bosque. 500 m es la distancia del método original; 250 m es más exigente y 1 km más permisivo.',
    efectividad: '<b>Ancho funcional de referencia:</b> ancho desde el cual se supone que un enlace funciona plenamente. Un corredor más angosta rinde en proporción a su ancho, porque buena parte sería borde.',
    clave: '<b>Parches clave (dIIC):</b> para cada parche se calcula cuánto bajaría el índice integral de conectividad (IIC) si desapareciera (Pascual-Hortal y Saura, 2006; Saura y Rubio, 2010). Esa pérdida tiene dos partes: lo que aporta el parche por su tamaño y lo que sostiene como paso entre otros parches. Se evalúan los parches más grandes, los puentes de la red y los extremos de los corredores de la propuesta. Es conectividad estructural: no mide el movimiento de una especie concreta.',
    rios: '<b>Preferencia por ríos y quebradas:</b> entre opciones con beneficio parecido, sube en la lista las que restauran orilla sin bosque (franja de 50 m a cada lado del cauce, IGNTG). La vegetación de ribera protege el agua y sirve de paso, y la Ley 1 de 1994 (art. 23) protege al menos 10 m a cada lado. Solo cambia el orden; la mejora de conectividad mostrada no cambia.',
    minimo: '<b>Unir parches de al menos:</b> los parches más pequeños se siguen viendo y protegiendo, pero no se pueden elegir y el simulador no los une. Súbalo para concentrarse en los parches que importan.',
    dentro: '<b>Solo brechas que tocan mi polígono:</b> las sugerencias se limitan a corredores cuyo trazado pasa por su finca o polígono, para restaurar dentro de él. Desmárquelo para ver las de toda la subcuenca.',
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
  $('#rs-sugerir').addEventListener('click', () => { st.planTodo = null; sugerir(); });
  $('#rs-mio-disenar').addEventListener('click', analizarMio);
  // Asistente de diseño: muestra las opciones automáticas (líneas rojas) solo cuando se pide.
  $('#rs-asistente-btn').addEventListener('click', (e) => {
    st.asistente = !st.asistente;
    $('#rs-asistente').hidden = !st.asistente;
    e.currentTarget.setAttribute('aria-expanded', String(st.asistente));
    e.currentTarget.classList.toggle('on', st.asistente);
    e.currentTarget.textContent = st.asistente ? 'Cerrar el asistente de diseño' : 'Asistente de diseño: que el simulador proponga';
    if (st.asistente && st.unir) $('#rs-unir').click();
    aplicarVisibilidad(); leyendaVisible();
  });
  $('#rs-min').addEventListener('change', (e) => {
    st.minHa = Number(e.target.value);
    if (st.unir instanceof Set) { [...st.unir].forEach((id) => { if ((st.areas.get(id) || 0) < st.minHa) st.unir.delete(id); }); pintarElegidos(); }
    if (st.planTodo) st.planTodo = null;
    if (st.areas) { prioridades(); actualizar(); }
  });
  $('#rs-todos').addEventListener('click', activarPlanTodos);
  $('#rs-clave-btn').addEventListener('click', (e) => {
    st.claveOn = !st.claveOn;
    $('#rs-clave').hidden = !st.claveOn;
    e.currentTarget.setAttribute('aria-expanded', String(st.claveOn));
    e.currentTarget.classList.toggle('on', st.claveOn);
    e.currentTarget.textContent = st.claveOn ? 'Ocultar los parches clave' : 'Parches clave a conservar';
    if (st.claveOn) calcularClave(); else quitarClave();
    leyendaVisible();
  });
  $('#rs-rios').addEventListener('change', () => { if (st.areas) { prioridades(); resultados(); } });
  $('#rs-unir').addEventListener('click', (e) => {
    if (st.tarea !== 'red') tarea('red');
    st.unir = st.unir instanceof Set ? null : new Set();
    const on = st.unir instanceof Set;
    e.currentTarget.classList.toggle('on', on); e.currentTarget.setAttribute('aria-pressed', String(on));
    e.currentTarget.textContent = on ? 'Terminar de elegir' : 'Elegir en el mapa los parches que quiero unir';
    if (on && st.planTodo) { st.planTodo = null; actualizar(); }
    pintarElegidos();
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
    { titulo: 'Qué hace el simulador', texto: '<p>Le ayuda a decidir <b>dónde restaurar bosque</b> para unir los parches que usted elija y llevarlos hasta el Corredor Mesoamericano.</p><p>Todo lo que propone es <b>hipotético</b>: es un punto de partida antes de ir a campo.</p>' },
    { sel: '#rs-paso1', titulo: 'Elija la subcuenca', texto: 'Las marcadas como «pendientes» aún no tienen su red de bosque calculada.', prueba: 'elija otra subcuenca en la lista; el recorrido sigue solo.', accion: { sel: '#rs-select', evento: 'change' } },
    { sel: '#rs-paso2', titulo: '¿Qué quiere lograr?', texto: '<b>Reconectar el bosque</b> de la subcuenca, <b>conectar con el Corredor Mesoamericano</b> o <b>trabajar con su finca</b>.' },
    { sel: '#rs-ajustes', titulo: 'Ajustes', texto: 'Desde qué tamaño se unen los parches, el ancho de cada corredor y a qué distancia dos parches se consideran unidos. Los botones <b>i</b> explican cada uno.' },
    { sel: '#rs-accion', titulo: 'Elija los parches', texto: 'Pulse <b>Elegir en el mapa los parches que quiero unir</b>, toque los parches y luego <b>Unir</b>: el simulador traza los corredores sobre el terreno. Si quiere ayuda, abra el <b>Asistente de diseño</b>.' },
    { sel: '#rs-paso3', titulo: 'Sus corredores', texto: 'Cada corredor lleva su número y su <b>por qué aquí</b>. Quite los que no le convengan con la ×. Con <b>Propuesta A y B</b> puede comparar dos versiones.' },
    { sel: '#rs-resumen', titulo: 'Resultados', texto: 'Encima del mapa, cuánto cambia. Con <b>Ficha resumen</b> obtiene una hoja para imprimir o guardar en PDF.' },
    { titulo: 'Recuerde', texto: '<p>El simulador mide <b>conectividad estructural</b> (la disposición del bosque), no comprueba que la fauna se desplace. Antes de restaurar hay que verificar en campo la tenencia de la tierra y el uso actual.</p>' },
  ];
  // El recorrido muestra solo los pasos de lo que se ve en la tarea elegida.
  const PASO_RUTAS = { sel: '#rs-rutas', titulo: 'Rutas al corredor', texto: 'La ruta de <b>menor costo</b> desde la red principal hasta cada tramo del Corredor Mesoamericano, con lo que habría que restaurar. Haga clic en otro parche del mapa para cambiar el origen. La <b>zona celeste</b> muestra otras rutas casi tan buenas, y <b>Ficha resumen</b> da una hoja para imprimir o guardar en PDF.' };
  const visible = (sel) => { const e = document.querySelector(sel); return Boolean(e && !e.closest('[hidden]') && e.getClientRects().length); };
  const pasosVisibles = () => {
    const lista = PASOS.filter((p) => !p.sel || visible(p.sel)).map((p) => (st.tarea === 'corredor' && p.sel === '#rs-ajustes'
      ? { ...p, texto: 'Aquí solo cuenta el <b>ancho de cada corredor</b>: con él se calculan las hectáreas que habría que restaurar fuera del bosque. El botón <b>i</b> lo explica.' }
      : st.tarea === 'corredor' && p.sel === '#rs-resumen' ? { ...p, texto: 'Encima del mapa, cuánto falta para llegar al Corredor Mesoamericano: los kilómetros fuera del bosque y las hectáreas con el ancho elegido.' } : p));
    if (st.tarea === 'corredor' && visible(PASO_RUTAS.sel)) lista.splice(lista.length - 1, 0, PASO_RUTAS);
    return lista;
  };
  const recorrido = () => window.CHCP_TOUR?.iniciar(pasosVisibles(), { clave: 'simulador', textoFin: 'Entendido' });
  $('#rs-ayuda').addEventListener('click', recorrido);
  window.CHCP_TOUR?.invitar('simulador', 'Le explicamos el simulador en 1 minuto.', recorrido);
})();

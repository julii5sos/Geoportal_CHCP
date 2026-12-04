/* Lectura de la fragmentación y la conectividad de un territorio, compartida por la Plataforma,
   la ficha técnica y su resumen en PDF: una sola fuente para las cifras, las clases y los textos.
   Usa solo resultados ya calculados por el motor (estructura_2021 y los parches de la subcuenca). */
(function (raiz) {
  'use strict';
  const COLOR_PRIORIDAD = { Alta: '#1b5e20', Media: '#66bb6a', Baja: '#c5e1a5' };
  const CLASES_TAMANO = [[0, 1, 'Menos de 1 ha'], [1, 5, '1 a 5 ha'], [5, 50, '5 a 50 ha'], [50, 500, '50 a 500 ha'], [500, Infinity, '500 ha o más']];
  const COLOR_TAMANO = ['#e5f5e0', '#c7e9c0', '#74c476', '#31a354', '#006d2c'];
  // Índice conector del motor (chcp/nucleo/bosque_conectividad.py): grado 40 %, intermediación 30 %,
  // área 20 %, fuerza 10 %; prioridad alta desde el percentil 75, media desde el 50.
  const EXPLICA_INDICE = 'Cada parche recibe un índice conector que combina cuántas conexiones tiene (40 %), cuánto sirve de paso entre otros parches (30 %), su tamaño (20 %) y la fuerza de sus conexiones (10 %). El 25 % de parches con el índice más alto tiene prioridad alta, el siguiente 25 % media y el resto baja.';
  // Cortes del método original del proyecto (75 % y 50 %), medidos sobre la superficie de bosque.
  const REGLA_CLASE = 'Alta: 75 % o más del bosque en la red principal; media: 50 a 75 %; baja: menos de 50 %.';

  const pctRed = (r) => (r?.porcentaje_nodos_componente_mayor ?? (r ? r.tamano_componente_mayor / Math.max(r.numero_nodos, 1) * 100 : 0));
  /**
   * Porcentaje del bosque del territorio que está en la red principal (por superficie, no por número
   * de parches: un parche diminuto aislado no debe pesar como uno grande). Usa la red precalculada
   * (aristas hasta 1 km) y la distancia u; la red principal es la que reúne más bosque del territorio.
   */
  function pctBosqueRed(geo, u, minHa = 0) {
    const red = geo?.red, feats = geo?.parches?.features || [];
    if (!red || !feats.length) return null;
    const aristas = red.aristas_ampliadas || red.aristas || [];
    const ids = new Set([...(red.nodos || []).map((n) => n[0]), ...feats.map((f) => f.properties.patch_id)]);
    const padre = new Map([...ids].map((i) => [i, i]));
    const raiz = (x) => { while (padre.get(x) !== x) { padre.set(x, padre.get(padre.get(x))); x = padre.get(x); } return x; };
    const area = new Map((red.nodos || []).map((n) => [n[0], n[1]]));
    const uu = u || red.umbral_m || 500;
    for (const [a, b, d] of aristas) {
      if (!padre.has(a) || !padre.has(b) || (d != null && d > uu) || (area.get(a) ?? Infinity) < minHa || (area.get(b) ?? Infinity) < minHa) continue;
      const ra = raiz(a), rb = raiz(b);
      if (ra !== rb) padre.set(ra, rb);
    }
    const porRed = new Map();
    let total = 0;
    for (const f of feats) {
      const ha = f.properties.area_ha || 0;
      if (ha <= 0 || (area.get(f.properties.patch_id) ?? ha) < minHa) continue;
      const r = raiz(f.properties.patch_id);
      porRed.set(r, (porRed.get(r) || 0) + ha);
      total += ha;
    }
    return total > 0 ? Math.max(...porRed.values()) / total * 100 : null;
  }
  /** Conectividad estructural alta, media o baja según el % del bosque en la red principal (cortes 75 % y 50 %). */
  function clasificacion(r, geo = null, u = null) {
    const pb = pctBosqueRed(geo, u || r?.umbral_m);
    const p = pb ?? pctRed(r);
    const base = pb == null ? 'parches' : 'bosque';
    return p >= 75 ? { nivel: 'alta', color: '#1b5e20', pct: p, base } : p >= 50 ? { nivel: 'media', color: '#e08214', pct: p, base } : { nivel: 'baja', color: '#c8321e', pct: p, base };
  }
  /** Frase: «el X % del bosque está en la red principal» (o de los parches, si no hay geometría). */
  const fraseRed = (cl, pct) => `el ${pct(cl.pct, 1)} ${cl.base === 'bosque' ? 'del bosque' : 'de los parches'} está en la red principal`;
  /** Bosque por clase de tamaño de parche. */
  function porTamano(areas) {
    return CLASES_TAMANO.map(([a, b, n], k) => { const xs = areas.filter((v) => v >= a && v < b); return { etiqueta: n, n: xs.length, ha: xs.reduce((t, v) => t + v, 0), color: COLOR_TAMANO[k] }; });
  }
  /** Parches y hectáreas por prioridad de conectividad. */
  function porPrioridad(features) {
    return ['Alta', 'Media', 'Baja'].map((k) => { const fs = features.filter((f) => f.properties.prioridad_conectividad === k); return { k, n: fs.length, ha: fs.reduce((t, f) => t + f.properties.area_ha, 0), color: COLOR_PRIORIDAD[k] }; });
  }
  /** Mensajes clave para decidir, con las cifras del territorio. `f`: { number, hectares, pct }. */
  function mensajes(e, prio, enlaceSim, f) {
    const r = e.metricas_red, mp = e.metricas_paisaje || {}, dii = mp.diic_principales || [];
    const ref = mp.area_nucleo?.por_profundidad?.find((y) => y.profundidad_m === 100);
    const [alta, media, baja] = prio || [];
    return [
      alta?.n ? `<b>Conservar primero</b> los ${f.number(alta.n, 0)} parches de prioridad alta (${f.hectares(alta.ha, 0)}): son los que más sostienen la red.` : '',
      media?.n ? `<b>Usar como soporte</b> los ${f.number(media.n, 0)} parches de prioridad media: sirven de paso entre los grandes.` : '',
      baja?.n ? `<b>Reconocer el valor</b> de los ${f.number(baja.n, 0)} parches de prioridad baja: refugio y fuente de semillas, aunque aporten poco a la red.` : '',
      dii.some((d) => d.es_puente) ? `<b>Proteger los puentes</b> (${dii.filter((d) => d.es_puente).slice(0, 4).map((d) => `#${d.parche_id}`).join(', ')}): perderlos partiría la red.` : '',
      enlaceSim ? (r.numero_componentes > 1 ? `<b>Reconectar</b> los ${f.number(r.numero_componentes - 1, 0)} grupos separados: el <a href="${enlaceSim}">Simulador de restauración</a> traza los corredores sobre el terreno.` : `<b>Unir los parches que elija</b> con el <a href="${enlaceSim}">Simulador de restauración</a>, que traza los corredores sobre el terreno.`) : '',
      ref && ref.porcentaje_bosque_nucleo < 40 ? `<b>Ensanchar los bordes:</b> solo el ${f.pct(ref.porcentaje_bosque_nucleo, 0)} del bosque es interior; restaurar alrededor de los parches grandes aumenta el hábitat de interior.` : '',
    ].filter(Boolean);
  }
  /** Anexo técnico: métricas con su código equivalente de landscapemetrics. Filas [métrica, código, valor, unidad, lectura]. */
  function anexo(e, f) {
    const c = e.metricas_clase, r = e.metricas_red, mp = e.metricas_paisaje || {}, u = r.umbral_m || 500;
    const ref = mp.area_nucleo?.por_profundidad?.find((y) => y.profundidad_m === 100);
    return [
      ['Número de parches', 'np', f.number(c.numero_parches, 0), 'parches', 'Fragmentos de bosque'],
      ['Área total de bosque', 'ca', f.number(c.area_total_bosque_ha, 1), 'ha', 'Superficie con bosque'],
      ['Porcentaje de bosque', 'pland', f.number(c.porcentaje_paisaje_bosque, 2), '%', 'Proporción del territorio con bosque'],
      ['Densidad de parches', 'pd', f.number(c.densidad_parches_por_100ha, 2), 'parches/100 ha', 'Más alta, más dividido'],
      ['Densidad de borde', 'ed', f.number(c.densidad_borde_m_ha, 2), 'm/ha', 'Exposición al efecto de borde'],
      ['Índice del parche mayor', 'lpi', f.number(c.indice_parche_mayor_pct, 2), '%', 'Peso del parche más grande'],
      ['Área media de parche', 'area_mn', f.number(c.area_media_parche_ha, 2), 'ha', 'Tamaño medio'],
      ['Área mediana de parche', 'area_md', f.number(c.area_mediana_parche_ha, 2), 'ha', 'Tamaño típico'],
      ['Desviación del área', 'area_sd', f.number(c.desviacion_area_parche_ha, 2), 'ha', 'Variabilidad del tamaño'],
      ['Índice de forma medio', 'shape_mn', f.number(c.indice_forma_medio, 2), 'sin unidad', 'Más alto, más irregular'],
      ...(ref ? [['Bosque interior (100 m)', 'cpland', f.number(ref.porcentaje_bosque_nucleo, 1), '% del bosque', 'Hábitat lejos del borde']] : []),
      ...(mp.enn_medio_m != null ? [['Distancia al vecino más cercano', 'enn_mn', f.number(mp.enn_medio_m, 1), 'm', 'Separación media entre parches']] : []),
      ...(mp.cohesion != null ? [['Cohesión', 'cohesion', f.number(mp.cohesion, 2), '0–100', 'Qué tan continuo es el bosque']] : []),
      ...(mp.iic != null ? [['Conectividad integral', 'IIC', f.number(mp.iic, 4), '0–1', `Con ${f.number(u, 0)} m de distancia`]] : []),
      ['Grupos de parches', 'componentes', f.number(r.numero_componentes, 0), 'redes', `A ${f.number(u, 0)} m`],
      ['Conexiones', 'aristas', f.number(r.numero_aristas, 0), 'pares', `Parches a menos de ${f.number(u, 0)} m`],
    ];
  }
  /** Número de conexiones de cada parche a partir de las aristas de la red (a menos del umbral). */
  function grados(red) {
    const g = new Map(), u = red?.umbral_m || 500;
    for (const [a, b, d] of red?.aristas || []) { if (d != null && d > u) continue; g.set(a, (g.get(a) || 0) + 1); g.set(b, (g.get(b) || 0) + 1); }
    return g;
  }
  /** CSV de métricas por parche. */
  function csvParches(features, red, diic) {
    const g = grados(red), clave = new Map((diic || []).map((d) => [d.parche_id, d.es_puente ? 'puente' : 'gran_habitat']));
    const filas = features.map((f) => { const q = f.properties; return [q.patch_id, q.area_ha, q.prioridad_conectividad, q.indice_conector, q.componente, g.get(q.patch_id) || 0, clave.get(q.patch_id) || '', q.continua_fuera_area || ''].join(','); });
    return ['patch_id,area_ha,prioridad_conectividad,indice_conector,grupo,conexiones,funcion_clave,continua_fuera_area', ...filas].join('\n');
  }
  function descargar(texto, nombre) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([texto], { type: 'text/csv' })); a.download = nombre; a.click(); URL.revokeObjectURL(a.href);
  }

  const api = { COLOR_PRIORIDAD, CLASES_TAMANO, COLOR_TAMANO, EXPLICA_INDICE, REGLA_CLASE, pctRed, pctBosqueRed, fraseRed, clasificacion, porTamano, porPrioridad, mensajes, anexo, grados, csvParches, descargar };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else raiz.CHCP_FRAG = api;
})(typeof window !== 'undefined' ? window : globalThis);

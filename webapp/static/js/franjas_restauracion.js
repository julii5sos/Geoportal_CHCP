/* Trazado de franjas de restauración que siguen el terreno (no líneas rectas).
   Entre dos parches de bosque, la franja es el camino de menor COSTO DE RESTAURACIÓN sobre la
   malla de cobertura de la cuenca: aprovecha el bosque que ya existe, prefiere el rastrojo
   (regeneración natural asistida) y las orillas sin bosque, evita pastos y cultivos cuando hay
   una alternativa razonable y solo cruza ríos angostos o caminos (no lagos ni zonas urbanas).
   El mapa oficial 2023 sirve de segunda revisión: donde una celda sin bosque en 2021 aparece
   como bosque en 2023, restaurarla debería costar menos (posible regeneración, a verificar en
   campo). Costos relativos documentados en docs/DECISIONES_METODOLOGICAS.md; son un supuesto de
   diseño, no un costo económico medido. */
(function (raiz) {
  const RC = raiz.CHCP_RUTAS || (typeof require !== 'undefined' ? require('./rutas_corredor.js') : null);
  const C = RC.C;
  // Costo relativo de restaurar (o de atravesar) una celda de cada clase.
  const COSTO = {
    bosque: 0.02, bosque_ribera: 0.02, bosque_degradado: 0.3, plantacion: 0.8,
    regeneracion: 1, ribera_sin_bosque: 0.8, otras_tierras: 2.5,
    construido: 40, agua: 60, sin_dato: Infinity,
  };
  // Una franja puede cruzar un río angosto o un camino (no se restauran, solo se atraviesan), pero no
  // un lago ni una zona urbana: más de estos metros de agua o de construido la hacen inviable.
  const MAX_AGUA_M = 150, MAX_CONSTRUIDO_M = 100;
  // Segunda revisión con los mapas oficiales 2021 y 2023 (código 1 «Bosques y otras tierras boscosas»):
  // 1 bosque en ambos, 2 solo en 2021, 3 solo en 2023, 0 ninguno, 255 sin dato.
  const C2023 = { ambos: 1, solo2021: 2, solo2023: 3 };
  const FACTOR_REGENERA_2023 = 0.4;
  const FUERA = RC.FUERA_BOSQUE;

  /** Superficie de costo de restauración para toda la malla. */
  function costos(clase, cmp) {
    const res = new Float32Array(clase.length);
    for (let i = 0; i < clase.length; i += 1) {
      let c = COSTO[RC.CLASES[clase[i]]];
      if (c === undefined) c = Infinity;
      if (cmp && Number.isFinite(c)) {
        if (FUERA.has(clase[i]) && cmp[i] === C2023.solo2023) c *= FACTOR_REGENERA_2023;
        else if (!FUERA.has(clase[i]) && cmp[i] === C2023.solo2021) c = Math.max(c, 0.5);
      }
      res[i] = c;
    }
    return res;
  }

  /**
   * Traza la franja entre dos máscaras (mismo tamaño w × h, ventana ya recortada).
   * Devuelve la ruta (índices de celda) y su resumen, o null si no hay paso.
   */
  function trazar(res, w, h, mascaraA, mascaraB, paso) {
    if (!mascaraA.some(Boolean) || !mascaraB.some(Boolean)) return null;
    const { costo, previo } = RC.costoAcumulado(res, w, h, mascaraA, paso);
    const fin = RC.mejorCelda(costo, mascaraB);
    if (fin < 0 || !Number.isFinite(costo[fin])) return null;
    return RC.trazar(previo, fin);
  }

  /** Metros de la ruta por tipo, contando cada paso en la celda de llegada. */
  function medir(ruta, clase, cmp, w, paso) {
    const r = { total_m: 0, restaurar_m: 0, agua_m: 0, construido_m: 0, ribera_m: 0, rastrojo_m: 0, otras_m: 0, por_bosque_m: 0, regenera2023_m: 0, bosque_no2023_m: 0, tramos: 0 };
    let fueraPrev = false;
    for (let k = 1; k < ruta.length; k += 1) {
      const a = ruta[k - 1], b = ruta[k];
      const d = ((a % w) !== (b % w) && Math.floor(a / w) !== Math.floor(b / w)) ? paso * Math.SQRT2 : paso;
      r.total_m += d;
      if (clase[b] === C.agua || clase[b] === C.construido) {
        if (clase[b] === C.agua) r.agua_m += d; else r.construido_m += d;
        fueraPrev = false;
        continue;
      }
      const fuera = FUERA.has(clase[b]);
      if (fuera) {
        r.restaurar_m += d;
        if (clase[b] === C.ribera_sin_bosque) r.ribera_m += d;
        else if (clase[b] === C.regeneracion) r.rastrojo_m += d;
        else if (clase[b] === C.otras_tierras) r.otras_m += d;
        if (cmp && cmp[b] === C2023.solo2023) r.regenera2023_m += d;
        if (!fueraPrev) r.tramos += 1;
      } else {
        r.por_bosque_m += d;
        if (cmp && cmp[b] === C2023.solo2021) r.bosque_no2023_m += d;
      }
      fueraPrev = fuera;
    }
    for (const k of Object.keys(r)) if (k !== 'tramos') r[k] = Math.round(r[k]);
    return r;
  }

  /** La franja es viable si no cruza más agua ni zona construida que los máximos. */
  const viable = (m) => m.agua_m <= MAX_AGUA_M && m.construido_m <= MAX_CONSTRUIDO_M;

  /** Parte la ruta en tramos continuos fuera y dentro del bosque (para dibujarlos distinto). */
  function tramos(ruta, clase) {
    const out = [];
    for (let k = 0; k < ruta.length; k += 1) {
      const fuera = FUERA.has(clase[ruta[k]]);
      const ult = out[out.length - 1];
      if (ult && ult.fuera === fuera) ult.celdas.push(ruta[k]);
      else out.push({ fuera, celdas: ult ? [ult.celdas[ult.celdas.length - 1], ruta[k]] : [ruta[k]] });
    }
    return out;
  }

  const api = { COSTO, C2023, FACTOR_REGENERA_2023, MAX_AGUA_M, MAX_CONSTRUIDO_M, costos, trazar, medir, viable, tramos };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else raiz.CHCP_FRANJAS = api;
})(typeof window !== 'undefined' ? window : globalThis);

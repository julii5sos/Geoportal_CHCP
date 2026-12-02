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
  // Pendiente (Copernicus DEM GLO-30), clases 1 < 15 %, 2 15–30 %, 3 30–50 %, 4 ≥ 50 %. Una ladera
  // empinada sin bosque es prioritaria para restaurar (control de erosión, aptitud forestal): su
  // costo de orden baja. Es un criterio técnico, no legal (la Ley 1 de 1994 no fija pendientes).
  const FACTOR_PENDIENTE = { 3: 0.7, 4: 0.6 };
  const FUERA = RC.FUERA_BOSQUE;

  /** Superficie de costo de restauración para toda la malla. */
  function costos(clase, cmp, pend) {
    const res = new Float32Array(clase.length);
    for (let i = 0; i < clase.length; i += 1) {
      let c = COSTO[RC.CLASES[clase[i]]];
      if (c === undefined) c = Infinity;
      if (cmp && Number.isFinite(c)) {
        if (FUERA.has(clase[i]) && cmp[i] === C2023.solo2023) c *= FACTOR_REGENERA_2023;
        else if (!FUERA.has(clase[i]) && cmp[i] === C2023.solo2021) c = Math.max(c, 0.5);
      }
      if (pend && Number.isFinite(c) && FUERA.has(clase[i]) && FACTOR_PENDIENTE[pend[i]]) c *= FACTOR_PENDIENTE[pend[i]];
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
  function medir(ruta, clase, cmp, w, paso, pend) {
    const r = { total_m: 0, restaurar_m: 0, agua_m: 0, construido_m: 0, pendiente30_m: 0, ribera_m: 0, rastrojo_m: 0, otras_m: 0, por_bosque_m: 0, regenera2023_m: 0, bosque_no2023_m: 0, tramos: 0 };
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
        if (pend && (pend[b] === 3 || pend[b] === 4)) r.pendiente30_m += d;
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

  /**
   * Une TODOS los remanentes con el mínimo de restauración (como Linkage Mapper): costo acumulado
   * desde todos los parches a la vez, cada celda queda asignada al parche más barato de alcanzar;
   * donde dos zonas se tocan hay un enlace candidato y el árbol de expansión mínima (Kruskal)
   * elige los que unen todo al menor costo. `etiqueta`: id de parche por celda (-1 fuera de parches).
   */
  function unirTodos(res, w, h, etiqueta, nParches, paso) {
    const n = w * h, costo = new Float64Array(n).fill(Infinity), previo = new Int32Array(n).fill(-1), origen = new Int32Array(n).fill(-1);
    // Montículo binario simple (costo, celda).
    const hc = [], hi = [];
    const push = (c, i) => { hc.push(c); hi.push(i); let k = hc.length - 1; while (k > 0) { const p = (k - 1) >> 1; if (hc[p] <= hc[k]) break; [hc[p], hc[k]] = [hc[k], hc[p]]; [hi[p], hi[k]] = [hi[k], hi[p]]; k = p; } };
    const pop = () => { const c = hc[0], i = hi[0], lc = hc.pop(), li = hi.pop(); if (hc.length) { hc[0] = lc; hi[0] = li; let k = 0; for (;;) { const l = 2 * k + 1, r = l + 1; let m = k; if (l < hc.length && hc[l] < hc[m]) m = l; if (r < hc.length && hc[r] < hc[m]) m = r; if (m === k) break; [hc[m], hc[k]] = [hc[k], hc[m]]; [hi[m], hi[k]] = [hi[k], hi[m]]; k = m; } } return [c, i]; };
    for (let i = 0; i < n; i += 1) if (etiqueta[i] >= 0 && Number.isFinite(res[i])) { costo[i] = 0; origen[i] = etiqueta[i]; push(0, i); }
    const DX = [1, -1, 0, 0, 1, 1, -1, -1], DY = [0, 0, 1, -1, 1, -1, 1, -1], diag = paso * Math.SQRT2;
    while (hc.length) {
      const [c, i] = pop();
      if (c > costo[i]) continue;
      const x = i % w, y = (i - x) / w;
      for (let d = 0; d < 8; d += 1) {
        const nx = x + DX[d], ny = y + DY[d];
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const j = ny * w + nx;
        if (!Number.isFinite(res[j]) || etiqueta[j] >= 0) continue;
        const nc = c + (res[i] + res[j]) / 2 * (d < 4 ? paso : diag);
        if (nc < costo[j]) { costo[j] = nc; previo[j] = i; origen[j] = origen[i]; push(nc, j); }
      }
    }
    // Enlaces candidatos: el par de celdas vecinas más barato entre cada par de zonas.
    const mejor = new Map();
    for (let i = 0; i < n; i += 1) {
      const a = origen[i];
      if (a < 0) continue;
      const x = i % w, y = (i - x) / w;
      for (let d = 0; d < 4; d += 1) {
        const nx = x + [1, 0, 1, -1][d], ny = y + [0, 1, 1, 1][d];
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const j = ny * w + nx, b = origen[j];
        if (b < 0 || b === a) continue;
        const c = costo[i] + costo[j] + (res[i] + res[j]) / 2 * (d === 0 || d === 1 ? paso : diag);
        const k = a < b ? a * nParches + b : b * nParches + a;
        const m = mejor.get(k);
        if (!m || c < m.c) mejor.set(k, { a, b, i, j, c });
      }
    }
    const pares = [...mejor.values()].sort((p, q) => p.c - q.c);
    const padre = Int32Array.from({ length: nParches }, (_, k) => k);
    const raiz = (k) => { while (padre[k] !== k) { padre[k] = padre[padre[k]]; k = padre[k]; } return k; };
    const camino = (i) => { const r = []; for (let k = i; k >= 0; k = previo[k]) r.push(k); return r; };
    const enlaces = [];
    for (const p of pares) {
      const ra = raiz(p.a), rb = raiz(p.b);
      if (ra === rb) continue;
      padre[ra] = rb;
      enlaces.push({ a: p.a, b: p.b, costo: p.c, ruta: [...camino(p.i).reverse(), ...camino(p.j)] });
    }
    const grupos = new Set(); for (let k = 0; k < nParches; k += 1) grupos.add(raiz(k));
    return { enlaces, grupos: grupos.size };
  }

  const api = { COSTO, C2023, FACTOR_REGENERA_2023, FACTOR_PENDIENTE, MAX_AGUA_M, MAX_CONSTRUIDO_M, costos, trazar, medir, viable, tramos, unirTodos };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else raiz.CHCP_FRANJAS = api;
})(typeof window !== 'undefined' ? window : globalThis);

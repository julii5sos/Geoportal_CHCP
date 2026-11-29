/* Animación de una capa año por año (JRC, Hansen, ESRI o NDVI) para ver y descargar en GIF.
   Usa los mapas por año ya precalculados; no llama a Earth Engine. Cada cuadro lleva la fuente,
   el año, la leyenda y una línea de alcance, para que la animación se entienda fuera del sitio.
   Sin comparación entre capas: una capa por animación. */
(() => {
  const ALCANCE = {
    jrc: 'Estado de cada año según JRC TMF (Landsat). Superficie de mapa, sin verificación de campo.',
    hansen: 'Pérdida de cobertura arbórea según Hansen GFC; incluye cosecha de plantaciones. Superficie de mapa.',
    esri: 'Mapa anual independiente: parte del cambio entre años es variación de la clasificación, no cambio real.',
    ndvi: 'Mediana anual sin nubes (máscara SCL); donde faltó imagen se usó el año anterior.',
  };
  const ORDEN = ['jrc', 'hansen', 'esri', 'ndvi'];
  const sinAcentos = (x) => String(x).normalize('NFD').replace(/[̀-ͯ]/g, '');
  const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));

  // ---------------------------------------------------------------- codificador GIF89a (LZW)
  function codificarGif(w, h, paleta, cuadros, demoras) {
    const bits = Math.max(2, Math.ceil(Math.log2(paleta.length)));
    const tam = 1 << bits;
    const out = [];
    const b = (...x) => x.forEach((v) => out.push(v & 255));
    const u16 = (v) => b(v, v >> 8);
    'GIF89a'.split('').forEach((c) => b(c.charCodeAt(0)));
    u16(w); u16(h); b(0xf0 | (bits - 1), 0, 0);
    for (let i = 0; i < tam; i += 1) { const c = paleta[i] || [0, 0, 0]; b(c[0], c[1], c[2]); }
    b(0x21, 0xff, 11); 'NETSCAPE2.0'.split('').forEach((c) => b(c.charCodeAt(0))); b(3, 1); u16(0); b(0);
    cuadros.forEach((idx, k) => {
      b(0x21, 0xf9, 4, 0); u16(demoras[k]); b(0, 0);
      b(0x2c); u16(0); u16(0); u16(w); u16(h); b(0);
      b(bits);
      const datos = lzw(idx, bits);
      for (let i = 0; i < datos.length; i += 255) { const n = Math.min(255, datos.length - i); b(n); for (let j = 0; j < n; j += 1) out.push(datos[i + j]); }
      b(0);
    });
    b(0x3b);
    return new Uint8Array(out);
  }
  function lzw(idx, minBits) {
    const clear = 1 << minBits, fin = clear + 1;
    const out = [];
    let acc = 0, nAcc = 0, tamCod = minBits + 1, sig = fin + 1;
    let dic = new Map();
    const emit = (c) => { acc |= c << nAcc; nAcc += tamCod; while (nAcc >= 8) { out.push(acc & 255); acc >>>= 8; nAcc -= 8; } };
    emit(clear);
    let pre = idx[0];
    for (let i = 1; i < idx.length; i += 1) {
      const k = idx[i], clave = pre * 4096 + k, c = dic.get(clave);
      if (c !== undefined) { pre = c; continue; }
      emit(pre);
      if (sig < 4096) {
        dic.set(clave, sig); sig += 1;
        if (sig > (1 << tamCod) && tamCod < 12) tamCod += 1;
      } else {
        emit(clear); dic = new Map(); sig = fin + 1; tamCod = minBits + 1;
      }
      pre = k;
    }
    emit(pre); emit(fin);
    if (nAcc > 0) out.push(acc & 255);
    return out;
  }
  // Índices de paleta para un cuadro RGBA: color más cercano (con caché por color).
  function indexar(rgba, paleta) {
    const cache = new Map(), n = rgba.length / 4, idx = new Uint8Array(n);
    for (let i = 0; i < n; i += 1) {
      const r = rgba[i * 4], g = rgba[i * 4 + 1], bl = rgba[i * 4 + 2], key = (r << 16) | (g << 8) | bl;
      let c = cache.get(key);
      if (c === undefined) {
        let mejor = 1e9; c = 0;
        for (let p = 0; p < paleta.length; p += 1) { const q = paleta[p], d = (q[0] - r) ** 2 + (q[1] - g) ** 2 + (q[2] - bl) ** 2; if (d < mejor) { mejor = d; c = p; } }
        cache.set(key, c);
      }
      idx[i] = c;
    }
    return idx;
  }

  // ---------------------------------------------------------------- composición de cada cuadro
  const ANCHO = 1000, MAPA = 700, CAB = 78, PIE = 70;
  function lut(info, prod, anio, inicio) {
    const t = new Array(256).fill(null);
    info.clases.forEach((c) => {
      if (prod === 'hansen' && (c.valor < inicio - 2000 || c.valor > anio - 2000)) return;
      t[c.valor] = hex(c.color);
    });
    return t;
  }
  function envolver(ctx, texto, x, y, ancho, alto) {
    const palabras = texto.split(' '); let linea = '', yy = y;
    palabras.forEach((p) => { const prueba = linea ? `${linea} ${p}` : p; if (ctx.measureText(prueba).width > ancho && linea) { ctx.fillText(linea, x, yy); linea = p; yy += alto; } else linea = prueba; });
    if (linea) ctx.fillText(linea, x, yy);
    return yy + alto;
  }
  function cuadro(o, anio) {
    const { info, prod, datos, meta, inicio, nombre, contorno, presentes } = o;
    const esc = Math.min(MAPA / meta.dimensiones[0], MAPA / meta.dimensiones[1]);
    const mw = Math.round(meta.dimensiones[0] * esc), mh = Math.round(meta.dimensiones[1] * esc);
    const alto = CAB + Math.max(mh, 420) + PIE;
    const c = document.createElement('canvas'); c.width = ANCHO; c.height = alto;
    const x = c.getContext('2d'); x.fillStyle = '#ffffff'; x.fillRect(0, 0, ANCHO, alto);
    // mapa
    const raster = document.createElement('canvas'); raster.width = meta.dimensiones[0]; raster.height = meta.dimensiones[1];
    const rc = raster.getContext('2d'), img = rc.createImageData(raster.width, raster.height), d = img.data, t = lut(info, prod, anio, inicio);
    const v = datos[prod === 'hansen' ? 'hansen' : anio];
    if (v) for (let i = 0; i < v.length; i += 1) { const k = t[v[i]]; if (k) { const j = i * 4; d[j] = k[0]; d[j + 1] = k[1]; d[j + 2] = k[2]; d[j + 3] = 255; } }
    rc.putImageData(img, 0, 0);
    x.imageSmoothingEnabled = false;
    // Fuera del área, gris claro; dentro, blanco: así la clase blanca («Otra cobertura») no se confunde con el fondo.
    x.fillStyle = '#eef1f4'; x.fillRect(20, CAB, mw, mh);
    if (contorno) {
      x.fillStyle = '#ffffff'; x.beginPath();
      contorno.forEach((anillo) => anillo.forEach(([px, py], k) => { const X = 20 + px * esc, Y = CAB + py * esc; k ? x.lineTo(X, Y) : x.moveTo(X, Y); }));
      x.fill('evenodd');
    }
    x.drawImage(raster, 20, CAB, mw, mh);
    if (contorno) {
      x.strokeStyle = '#222222'; x.lineWidth = 1.5; x.beginPath();
      contorno.forEach((anillo) => anillo.forEach(([px, py], k) => { const X = 20 + px * esc, Y = CAB + py * esc; k ? x.lineTo(X, Y) : x.moveTo(X, Y); }));
      x.stroke();
    }
    // cabecera
    x.fillStyle = '#1a1a1a'; x.font = 'bold 24px sans-serif'; x.fillText(info.nombre.replace(/ · /g, ' (') + (info.nombre.includes(' · ') ? ')' : ''), 20, 34);
    x.font = '17px sans-serif'; x.fillStyle = '#555555'; x.fillText(nombre, 20, 60);
    x.font = 'bold 46px sans-serif'; x.fillStyle = '#1a1a1a'; x.textAlign = 'right'; x.fillText(String(anio), ANCHO - 20, 56); x.textAlign = 'left';
    // leyenda
    const lx = 20 + MAPA + 24; let ly = CAB + 6;
    x.font = 'bold 15px sans-serif'; x.fillStyle = '#1a1a1a';
    if (prod === 'hansen') {
      x.fillText(`Pérdida acumulada ${inicio}–${anio}`, lx, ly + 12); ly += 30;
      const col = (a) => (info.clases.find((cl) => cl.valor === a - 2000) || {}).color || '#ff0000';
      const g = x.createLinearGradient(lx, 0, lx + 200, 0); g.addColorStop(0, col(inicio)); g.addColorStop(1, col(anio));
      x.fillStyle = g; x.fillRect(lx, ly, 200, 16); ly += 34;
      x.fillStyle = '#555555'; x.font = '14px sans-serif'; x.fillText(String(inicio), lx, ly); x.textAlign = 'right'; x.fillText(String(anio), lx + 200, ly); x.textAlign = 'left'; ly += 14;
    } else {
      x.fillText('Leyenda', lx, ly + 12); ly += 28;
      x.font = '14px sans-serif';
      info.clases.filter((cl) => presentes.has(cl.valor)).forEach((cl) => {
        x.fillStyle = cl.color; x.fillRect(lx, ly, 18, 18); x.strokeStyle = '#999999'; x.lineWidth = 1; x.strokeRect(lx + 0.5, ly + 0.5, 17, 17);
        x.fillStyle = '#1a1a1a'; ly = envolver(x, cl.etiqueta, lx + 28, ly + 14, ANCHO - lx - 48, 18) + 8 - 14;
      });
    }
    ly += 24; x.font = '13px sans-serif'; x.fillStyle = '#555555';
    envolver(x, ALCANCE[prod], lx, ly, ANCHO - lx - 20, 18);
    // pie
    x.fillStyle = '#555555'; x.font = '13px sans-serif';
    const yp = alto - PIE + 24;
    envolver(x, `Fuente: ${info.fuente}. Geoportal CHCP, preevaluación por evidencia satelital que orienta la verificación de campo.`, 20, yp, ANCHO - 40, 18);
    return x.getImageData(0, 0, ANCHO, alto);
  }
  function paletaDe(info) {
    const base = ['#ffffff', '#eef1f4', '#1a1a1a', '#222222', '#555555', '#999999', '#cccccc', '#e6e6e6', '#888888', '#333333', '#444444', '#bbbbbb', '#777777', '#666666', '#f2f2f2', '#dddddd', '#aaaaaa'];
    const extra = info.clases.map((c) => c.color);
    // degradado de Hansen y mezclas de borde de texto
    for (let i = 0; i <= 24; i += 1) extra.push(`#ff${Math.round(255 - i * 255 / 24).toString(16).padStart(2, '0')}00`);
    return [...new Set([...base, ...extra].map((c) => c.toLowerCase()))].slice(0, 256).map(hex);
  }

  // ---------------------------------------------------------------- polígono dibujado
  // Los mapas por año están en mallas Web Mercator, una por subcuenca. Para un polígono se arma
  // una malla nueva sobre su rectángulo, se toma el valor del mapa de la subcuenca que cubre cada
  // celda (vecino más cercano) y se deja fuera todo lo que no está dentro del polígono.
  const POLI = '__poligono__';
  const R = 6378137;
  const merc = (lon, lat) => [R * lon * Math.PI / 180, R * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))];
  const lonlat = (x, y) => [x / R * 180 / Math.PI, (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * 180 / Math.PI];
  function mallaPoligono(geo, fuentes) {
    const [o, sur, e, n] = window.CHCP_POLIGONO.caja(geo);
    const [x0, y0] = merc(o, sur), [x1, y1] = merc(e, n);
    const lado = Math.max(x1 - x0, y1 - y0) * 1.04;
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, ancho = (x1 - x0) * 1.04, alto = (y1 - y0) * 1.04;
    let px = Math.min(...fuentes.map((f) => f.meta.tamano_pixel_m || 30)) / Math.cos((sur + n) / 2 * Math.PI / 180);
    px = Math.max(px, lado / 900);
    const w = Math.max(1, Math.round(ancho / px)), h = Math.max(1, Math.round(alto / px));
    const [o2, s2] = lonlat(cx - w * px / 2, cy - h * px / 2), [e2, n2] = lonlat(cx + w * px / 2, cy + h * px / 2);
    return { limites: [[s2, o2], [n2, e2]], dimensiones: [w, h], tamano_pixel_m: px };
  }
  function rasterizarMascara(anillos, meta) {
    const [w, h] = meta.dimensiones, c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d', { willReadFrequently: true }), tr = window.CHCP_POLIGONO.transformador(meta.limites, w, h);
    x.fillStyle = '#fff'; x.beginPath();
    anillos.forEach((an) => an.forEach(([lon, lat], k) => { const [X, Y] = tr(lon, lat); k ? x.lineTo(X, Y) : x.moveTo(X, Y); }));
    x.fill('evenodd');
    const d = x.getImageData(0, 0, w, h).data, m = new Uint8Array(w * h);
    for (let i = 0; i < m.length; i += 1) m[i] = d[i * 4 + 3] > 127 ? 1 : 0;
    return m;
  }
  function componer(capas, meta, mascara) {
    const [w, h] = meta.dimensiones, [[s, o], [n, e]] = meta.limites;
    const [X0, Y0] = merc(o, s), [X1, Y1] = merc(e, n), out = new Uint8Array(w * h);
    const fuentes = capas.map((c) => { const [[cs, co], [cn, ce]] = c.meta.limites, [a0, b0] = merc(co, cs), [a1, b1] = merc(ce, cn); return { ...c, a0, b0, a1, b1, cw: c.meta.dimensiones[0], ch: c.meta.dimensiones[1] }; });
    for (let j = 0; j < h; j += 1) {
      const my = Y1 - (j + 0.5) / h * (Y1 - Y0);
      for (let i = 0; i < w; i += 1) {
        const k = j * w + i; if (!mascara[k]) continue;
        const mx = X0 + (i + 0.5) / w * (X1 - X0);
        for (const f of fuentes) {
          const ci = Math.floor((mx - f.a0) / (f.a1 - f.a0) * f.cw), cj = Math.floor((f.b1 - my) / (f.b1 - f.b0) * f.ch);
          if (ci < 0 || cj < 0 || ci >= f.cw || cj >= f.ch) continue;
          const v = f.v[cj * f.cw + ci]; if (v) { out[k] = v; break; }
        }
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- diálogo
  function abrir(cfg) {
    const { series, territorios, idInicial, prodInicial, bytes, serieFile, contornoDe, esc } = cfg;
    const prods = ORDEN.filter((p) => series.productos?.[p]);
    const ids = Object.keys(series.territorios || {}).filter((id) => prods.some((p) => series.territorios[id].mapas?.[p]));
    ids.sort((a, b) => (a === 'chcp' ? -1 : b === 'chcp' ? 1 : (territorios[a] || '').localeCompare(territorios[b] || '', 'es')));
    const poli = cfg.poligono && cfg.poligono.ids?.length ? cfg.poligono : null;
    if (poli) { ids.unshift(POLI); territorios[POLI] = 'Mi polígono'; }
    const fuentesPoli = (prod) => { const con = poli.ids.filter((x) => series.territorios[x]?.mapas?.[prod]); return con.length ? con : (series.territorios.chcp?.mapas?.[prod] ? ['chcp'] : []); };
    const hayCapa = (id, prod) => (id === POLI ? fuentesPoli(prod).length > 0 : !!series.territorios[id]?.mapas?.[prod]);
    const fondo = document.createElement('div'); fondo.className = 'an-fondo';
    fondo.innerHTML = `<div class="an-caja" role="dialog" aria-modal="true" aria-labelledby="an-t">
      <div class="an-cab"><h2 id="an-t">Animación por años</h2><button type="button" class="an-x" aria-label="Cerrar">×</button></div>
      <p class="an-nota">Una capa por animación, con los mapas ya calculados. Elija el área, la capa y los años; luego descargue el GIF para usarlo en una presentación.</p>
      <div class="an-form">
        <label>Área<select id="an-id">${ids.map((id) => `<option value="${esc(id)}">${esc(territorios[id] || id)}</option>`).join('')}</select></label>
        <label>Capa<select id="an-prod">${prods.map((p) => `<option value="${p}">${esc(series.productos[p].corto)}</option>`).join('')}</select></label>
        <label>Desde<select id="an-ini"></select></label>
        <label>Hasta<select id="an-fin"></select></label>
      </div>
      <div class="an-vista"><canvas id="an-canvas" aria-label="Vista previa de la animación"></canvas><p class="an-estado" id="an-estado" role="status"></p></div>
      <div class="an-acciones"><button type="button" class="btn btn-sm" id="an-ver">Ver animación</button><button type="button" class="btn btn-sm btn-d" id="an-bajar" disabled>Descargar GIF</button></div>
    </div>`;
    document.body.appendChild(fondo);
    const $ = (s) => fondo.querySelector(s);
    let timer = null, cuadros = [], anios = [], prodActual = null, idActual = null;
    const cerrar = () => { clearInterval(timer); fondo.remove(); document.removeEventListener('keydown', tecla); };
    const tecla = (e) => { if (e.key === 'Escape') cerrar(); };
    document.addEventListener('keydown', tecla);
    $('.an-x').addEventListener('click', cerrar);
    fondo.addEventListener('click', (e) => { if (e.target === fondo) cerrar(); });
    $('#an-id').value = poli && idInicial === POLI ? POLI : ids.includes(idInicial) ? idInicial : ids[0];
    $('#an-prod').value = prods.includes(prodInicial) ? prodInicial : prods[0];
    function rangos() {
      const id = $('#an-id').value, prod = $('#an-prod').value, info = series.productos[prod];
      const hay = hayCapa(id, prod);
      const op = info.anios.map((a) => `<option>${a}</option>`).join('');
      $('#an-ini').innerHTML = op; $('#an-fin').innerHTML = op;
      $('#an-ini').value = info.anios[0]; $('#an-fin').value = info.anios[info.anios.length - 1];
      $('#an-estado').textContent = hay ? '' : 'Esta capa aún no tiene mapas por año para esta área.';
      $('#an-ver').disabled = !hay; $('#an-bajar').disabled = true; clearInterval(timer); cuadros = [];
      $('#an-bajar').textContent = 'Descargar GIF';
    }
    $('#an-id').addEventListener('change', rangos);
    $('#an-prod').addEventListener('change', rangos);
    ['#an-ini', '#an-fin'].forEach((s) => $(s).addEventListener('change', () => { $('#an-bajar').disabled = true; cuadros = []; clearInterval(timer); }));
    rangos();
    async function preparar() {
      const id = $('#an-id').value, prod = $('#an-prod').value, info = series.productos[prod];
      let ini = Number($('#an-ini').value), fin = Number($('#an-fin').value);
      if (ini > fin) [ini, fin] = [fin, ini];
      anios = info.anios.filter((a) => a >= ini && a <= fin);
      $('#an-estado').textContent = 'Preparando los mapas…'; $('#an-ver').disabled = true; $('#an-bajar').disabled = true;
      const datos = {}, presentes = new Set();
      const archivo = (a) => (prod === 'hansen' ? 'hansen.v.png' : `${prod}_${a}.v.png`);
      let meta, anillos;
      if (id === POLI) {
        const fuentes = fuentesPoli(prod).map((x) => ({ id: x, meta: series.territorios[x].mapas[prod] }));
        meta = mallaPoligono(poli.geo, fuentes);
        anillos = window.CHCP_POLIGONO.poligonos(poli.geo).flat();
        const mascara = rasterizarMascara(anillos, meta);
        for (const a of (prod === 'hansen' ? ['hansen'] : anios)) {
          const capas = [];
          for (const f of fuentes) { try { capas.push({ meta: f.meta, v: (await bytes(serieFile(`mapas/${f.id}/${archivo(a)}`))).v }); } catch (_) { /* sin mapa */ } }
          if (!capas.length) continue;
          const v = componer(capas, meta, mascara); datos[a] = v; v.forEach((x) => presentes.add(x));
        }
      } else {
        meta = series.territorios[id].mapas[prod];
        anillos = contornoDe(id);
        for (const a of (prod === 'hansen' ? ['hansen'] : anios)) {
          try { const b = await bytes(serieFile(`mapas/${id}/${archivo(a)}`)); datos[a] = b.v; b.v.forEach((v) => presentes.add(v)); } catch (_) { /* año sin mapa */ }
        }
      }
      presentes.delete(0);
      const tr = window.CHCP_POLIGONO.transformador(meta.limites, meta.dimensiones[0], meta.dimensiones[1]);
      const contorno = anillos.map((anillo) => anillo.map(([lon, lat]) => tr(lon, lat)));
      const o = { info, prod, datos, meta, inicio: ini, nombre: territorios[id] || id, contorno, presentes };
      cuadros = anios.filter((a) => prod === 'hansen' || datos[a]).map((a) => ({ anio: a, img: cuadro(o, a) }));
      prodActual = prod; idActual = id;
      $('#an-ver').disabled = false;
      if (!cuadros.length) { $('#an-estado').textContent = 'No hay mapas para esos años.'; return; }
      $('#an-estado').textContent = cuadros.length === 1 ? 'Un solo año: se descarga como imagen.' : `${cuadros.length} años, de ${cuadros[0].anio} a ${cuadros[cuadros.length - 1].anio}.`;
      $('#an-bajar').disabled = false;
      $('#an-bajar').textContent = cuadros.length === 1 ? 'Descargar imagen (PNG)' : 'Descargar GIF';
      const cv = $('#an-canvas'); cv.width = cuadros[0].img.width; cv.height = cuadros[0].img.height;
      const ctx = cv.getContext('2d'); let i = 0;
      clearInterval(timer);
      const pintar = () => { ctx.putImageData(cuadros[i].img, 0, 0); i = (i + 1) % cuadros.length; };
      pintar(); if (cuadros.length > 1) timer = setInterval(pintar, 800);
    }
    $('#an-ver').addEventListener('click', preparar);
    $('#an-bajar').addEventListener('click', () => {
      if (!cuadros.length) return;
      const info = series.productos[prodActual];
      const nombre = `${info.corto.split(' ')[0]}_${sinAcentos(idActual === POLI ? 'Mi_poligono' : (territorios[idActual] || idActual)).replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')}_${cuadros[0].anio}${cuadros.length > 1 ? `-${cuadros[cuadros.length - 1].anio}` : ''}`;
      const guardar = (blob, ext) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${nombre}.${ext}`; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); };
      if (cuadros.length === 1) { const cv = document.createElement('canvas'); cv.width = cuadros[0].img.width; cv.height = cuadros[0].img.height; cv.getContext('2d').putImageData(cuadros[0].img, 0, 0); cv.toBlob((b) => guardar(b, 'png')); return; }
      $('#an-estado').textContent = 'Creando el GIF…';
      setTimeout(() => {
        const paleta = paletaDe(info), { width: w, height: h } = cuadros[0].img;
        const idx = cuadros.map((q) => indexar(q.img.data, paleta));
        const demoras = cuadros.map((_, k) => (k === cuadros.length - 1 ? 250 : 80));
        guardar(new Blob([codificarGif(w, h, paleta, idx, demoras)], { type: 'image/gif' }), 'gif');
        $('#an-estado').textContent = `GIF listo: ${nombre}.gif`;
      }, 30);
    });
  }
  window.CHCP_ANIMACION = { abrir, codificarGif };
})();

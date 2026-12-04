"""ERI-2026.2: conectividad de red, ríos oficiales y sensibilidad de los pesos.

Componentes que se calculan aquí, sin Earth Engine, sobre la malla de mapas de cada territorio
(EPSG:3857, la misma de los PNG de la ficha):

- Conectividad (25 %): como el índice CONNECT de Malaperdas y Soler (2026), mide enlaces entre
  parches y no cantidad de bosque. Se usa la red de parches del bosque oficial SINIA 2021 que el
  geoportal ya calcula para la fragmentación (parches unidos si están a ≤ 500 m). Cada píxel de
  bosque recibe la proporción del bosque del paisaje que se alcanza desde su parche sin saltar
  más de esa distancia (superficie de su red / superficie de todos los parches). Fuera del bosque
  el valor de la red más cercana decae linealmente hasta 0 a la distancia umbral.
- Proximidad riparia (20 %): distancia a los cauces de la hidrografía oficial del IGNTG
  (1:25 000; HydroSHEDS donde falta), 1 junto al cauce y 0 a 1 km o más.

La integridad estructural y la estabilidad topográfica siguen en Earth Engine (eri_gee.py).
También se calculan el índice CONNECT por subcuenca y la sensibilidad del ERI a sus pesos.
"""

from __future__ import annotations

import math
from typing import Any, Iterable

from chcp.nucleo.eri_indicativo import PESOS_ERI, clasificar_eri

METODO_ERI = "ERI-2026.2"
UMBRAL_RED_ERI_M = 500.0
DISTANCIA_RIPARIA_ERI_M = 1_000.0
VARIACION_PESOS = 0.10  # ± 10 % de cada peso en el análisis de sensibilidad
RADIO_TIERRA = 6_378_137.0


# ---------------------------------------------------------------------------
# Malla
# ---------------------------------------------------------------------------
def _merc(lon: float, lat: float) -> tuple[float, float]:
    return (RADIO_TIERRA * math.radians(lon),
            RADIO_TIERRA * math.log(math.tan(math.pi / 4 + math.radians(lat) / 2)))


def malla_desde_mapas(mapas: dict[str, Any]) -> dict[str, Any]:
    """Malla EPSG:3857 de los mapas ya guardados (``limites`` [[sur, oeste], [norte, este]] y
    ``dimensiones`` [ancho, alto]): el ERI nuevo queda alineado píxel a píxel con las demás capas."""
    (s, o), (n, e) = mapas["limites"]
    ancho, alto = mapas["dimensiones"]
    x0, y0 = _merc(o, s)
    x1, y1 = _merc(e, n)
    escala_x, escala_y = (x1 - x0) / ancho, (y1 - y0) / alto
    factor = math.cos(math.radians((s + n) / 2))
    return {
        "x0": x0, "y1": y1, "escala_x": escala_x, "escala_y": escala_y, "ancho": ancho, "alto": alto,
        "pixel_m": (escala_x + escala_y) / 2 * factor,
        "grid": {"dimensions": {"width": ancho, "height": alto},
                 "affineTransform": {"scaleX": escala_x, "shearX": 0, "translateX": x0,
                                     "shearY": 0, "scaleY": -escala_y, "translateY": y1},
                 "crsCode": "EPSG:3857"},
    }


def _a_pixel(m: dict[str, Any], lon: float, lat: float) -> tuple[float, float]:
    x, y = _merc(lon, lat)
    return (x - m["x0"]) / m["escala_x"], (m["y1"] - y) / m["escala_y"]


def _anillos(geometria: dict[str, Any]) -> Iterable[list]:
    """Polígonos como listas de anillos (el primero exterior)."""
    t = geometria.get("type")
    if t == "Polygon":
        yield geometria["coordinates"]
    elif t == "MultiPolygon":
        yield from geometria["coordinates"]
    elif t == "GeometryCollection":
        for g in geometria.get("geometries", []):
            yield from _anillos(g)


def _lineas(geometria: dict[str, Any]) -> Iterable[list]:
    t = geometria.get("type")
    if t == "LineString":
        yield geometria["coordinates"]
    elif t == "MultiLineString":
        yield from geometria["coordinates"]
    elif t == "GeometryCollection":
        for g in geometria.get("geometries", []):
            yield from _lineas(g)


def rasterizar_poligonos(m: dict[str, Any], features: list[dict[str, Any]], valores: list[float]):
    """Pinta cada polígono con su valor (los huecos quedan sin pintar). Sin polígono = NaN.
    Si dos polígonos se solapan queda el valor mayor."""
    import numpy as np
    from PIL import Image, ImageDraw

    salida = np.full((m["alto"], m["ancho"]), np.nan)
    orden = sorted(range(len(features)), key=lambda i: valores[i])  # el mayor se pinta al final
    for i in orden:
        anillos = [[_a_pixel(m, x, y) for x, y, *_ in anillo]
                   for poligono in _anillos(features[i].get("geometry") or {})
                   for anillo in poligono if len(anillo) >= 3]
        if not anillos:
            continue
        xs = [p[0] for p in anillos[0]] + [p[0] for a in anillos for p in a]
        ys = [p[1] for a in anillos for p in a]
        c0, f0 = max(0, int(math.floor(min(xs))) - 1), max(0, int(math.floor(min(ys))) - 1)
        c1, f1 = min(m["ancho"], int(math.ceil(max(xs))) + 2), min(m["alto"], int(math.ceil(max(ys))) + 2)
        if c1 <= c0 or f1 <= f0:
            continue
        # Lienzo del tamaño del parche: dibujar sobre la malla completa por cada parche es lento.
        lienzo = Image.new("1", (c1 - c0, f1 - f0), 0)
        dibujo = ImageDraw.Draw(lienzo)
        for poligono in _anillos(features[i].get("geometry") or {}):
            for k, anillo in enumerate(poligono):
                if len(anillo) < 3:
                    continue
                pts = [(px - c0, py - f0) for px, py in (_a_pixel(m, x, y) for x, y, *_ in anillo)]
                dibujo.polygon(pts, fill=0 if k else 1)
        sel = np.asarray(lienzo, dtype=bool)
        if sel.any():
            bloque = salida[f0:f1, c0:c1]
            bloque[sel] = valores[i]
    return salida


def rasterizar_lineas(m: dict[str, Any], features: list[dict[str, Any]]):
    import numpy as np
    from PIL import Image, ImageDraw

    lienzo = Image.new("1", (m["ancho"], m["alto"]), 0)
    dibujo = ImageDraw.Draw(lienzo)
    for f in features:
        for linea in _lineas(f.get("geometry") or {}):
            pts = [_a_pixel(m, x, y) for x, y, *_ in linea]
            if len(pts) >= 2:
                dibujo.line(pts, fill=1, width=1)
            elif pts:
                dibujo.point(pts, fill=1)
    return np.asarray(lienzo, dtype=bool)


# ---------------------------------------------------------------------------
# Red de parches
# ---------------------------------------------------------------------------
def redes_de_parches(nodos: list[list], aristas: list[list], umbral_m: float = UMBRAL_RED_ERI_M) -> dict[int, float]:
    """Proporción del bosque del paisaje que alcanza cada parche por la red (≤ umbral).

    ``nodos``: [id, ha, en_territorio]; ``aristas``: [a, b, distancia_m]. Devuelve {id: 0–1}."""
    padre = {n[0]: n[0] for n in nodos}

    def raiz(x):
        while padre[x] != x:
            padre[x] = padre[padre[x]]
            x = padre[x]
        return x

    for a, b, *d in aristas:
        if a in padre and b in padre and (not d or d[0] is None or d[0] <= umbral_m):
            ra, rb = raiz(a), raiz(b)
            if ra != rb:
                padre[ra] = rb
    area = {n[0]: float(n[1] or 0) for n in nodos}
    total = sum(area.values())
    por_red: dict[int, float] = {}
    for i, ha in area.items():
        r = raiz(i)
        por_red[r] = por_red.get(r, 0.0) + ha
    return {i: (por_red[raiz(i)] / total if total > 0 else 0.0) for i in area}


def indice_connect(nodos: list[list], aristas: list[list], umbral_m: float = UMBRAL_RED_ERI_M) -> dict[str, Any] | None:
    """Índice CONNECT (McGarigal et al.): % de pares de parches del territorio unidos a ≤ umbral."""
    dentro = {n[0] for n in nodos if (n[2] if len(n) > 2 else 1)}
    n = len(dentro)
    if n < 2:
        return None
    uniones = sum(1 for a, b, *d in aristas if a in dentro and b in dentro and a != b
                  and (not d or d[0] is None or d[0] <= umbral_m))
    return {"valor_pct": round(100 * uniones / (n * (n - 1) / 2), 2), "parches": n, "uniones": uniones,
            "umbral_m": umbral_m}


def conectividad_red(m: dict[str, Any], parches: list[dict[str, Any]], valor_red: dict[int, float],
                     umbral_m: float = UMBRAL_RED_ERI_M):
    """Componente de conectividad en la malla (0–1)."""
    import numpy as np
    from scipy import ndimage

    feats = [f for f in parches if f.get("properties", {}).get("patch_id") in valor_red]
    vals = [valor_red[f["properties"]["patch_id"]] for f in feats]
    bosque = rasterizar_poligonos(m, feats, vals)
    hay = np.isfinite(bosque)
    if not hay.any():
        return np.zeros((m["alto"], m["ancho"]))
    distancia, (fi, co) = ndimage.distance_transform_edt(~hay, return_indices=True)
    cercano = bosque[fi, co]
    decae = np.clip(1 - distancia * m["pixel_m"] / umbral_m, 0, 1)
    return np.where(hay, bosque, cercano * decae)


def proximidad_riparia(m: dict[str, Any], cauces: list[dict[str, Any]], distancia_m: float = DISTANCIA_RIPARIA_ERI_M):
    import numpy as np
    from scipy import ndimage

    linea = rasterizar_lineas(m, cauces)
    if not linea.any():
        return np.zeros((m["alto"], m["ancho"]))
    d = ndimage.distance_transform_edt(~linea) * m["pixel_m"]
    return np.clip(1 - d / distancia_m, 0, 1)


# ---------------------------------------------------------------------------
# Combinación, resumen y sensibilidad
# ---------------------------------------------------------------------------
def combinar(componentes: dict[str, Any], pesos: dict[str, float] = PESOS_ERI):
    import numpy as np

    eri = sum(np.clip(componentes[k], 0, 1) * p for k, p in pesos.items())
    return np.clip(eri, 0, 1)


def pesos_variados(variacion: float = VARIACION_PESOS) -> list[tuple[str, int, dict[str, float]]]:
    """Cada peso sube o baja ``variacion`` (relativo) y los demás se reajustan en proporción para
    que sigan sumando 1."""
    salida = []
    for clave, peso in PESOS_ERI.items():
        for signo in (1, -1):
            nuevo = peso * (1 + signo * variacion)
            resto = 1 - peso
            pesos = {k: (nuevo if k == clave else v * (1 - nuevo) / resto) for k, v in PESOS_ERI.items()}
            salida.append((clave, signo, pesos))
    return salida


def sensibilidad(medias: dict[str, float], variacion: float = VARIACION_PESOS) -> dict[str, Any]:
    """Cómo cambian el ERI medio y su clase si cada peso varía ± ``variacion``. Exacto para la
    media porque el ERI es una suma ponderada."""
    base = sum(medias[k] * p for k, p in PESOS_ERI.items())
    clase_base = clasificar_eri(base)["etiqueta"]
    valores, clases = [], set()
    for _, _, pesos in pesos_variados(variacion):
        v = sum(medias[k] * p for k, p in pesos.items())
        valores.append(v)
        clases.add(clasificar_eri(v)["etiqueta"])
    return {"variacion_pesos": variacion, "minimo": round(min(valores), 4), "maximo": round(max(valores), 4),
            "clases": sorted(clases | {clase_base}), "estable": clases <= {clase_base}}

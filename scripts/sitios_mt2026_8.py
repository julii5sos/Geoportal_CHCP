"""Sitios de verificación de campo con MT-2026.8, sin Earth Engine.

Lee la capa precalculada ``data/mapas/<id>/ventana_2026_8.v.png`` (bits: 1 bosque de 2020,
2 señal JRC, 4 señal Hansen, 8 corroborada por ESRI o NDVI) y busca las manchas de bosque de 2020
con señal JRC o Hansen (8 vecinos). De cada mancha de 0.5 ha o más guarda un punto **dentro** de
ella (el píxel más cercano a su centro, para que la visita llegue a la pérdida y no a un claro
vecino), su superficie y cuántas evidencias coinciden en ella (JRC, Hansen y Sentinel-2, de 1 a 3).

Orden: más evidencias primero y, dentro de cada nivel, más superficie (``ordenar_sitios``).
Guarda el resultado en ``data/preevaluacion_mt2026_8.json`` (``territorios.<id>.sitios``); la web
los usa en lugar de los sitios de MT-2026.7 cuando MT-2026.8 está activa.

    python scripts/sitios_mt2026_8.py
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

RAIZ = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(RAIZ))

from chcp.gee.mapas_ficha import SIN_VALOR, ordenar_sitios  # noqa: E402

DATOS = RAIZ / "data" / "estadisticas_territoriales.json"
MT8 = RAIZ / "data" / "preevaluacion_mt2026_8.json"
DIR_MAPAS = RAIZ / "data" / "mapas"
R = 6_378_137.0


def _a_lonlat(px: float, py: float, limites, ancho: int, alto: int) -> tuple[float, float]:
    """Centro del píxel (px, py) de una malla EPSG:3857 con límites [[s, o], [n, e]] → lon, lat."""
    (s, o), (n, e) = limites
    x0, x1 = R * math.radians(o), R * math.radians(e)
    y0 = R * math.log(math.tan(math.pi / 4 + math.radians(s) / 2))
    y1 = R * math.log(math.tan(math.pi / 4 + math.radians(n) / 2))
    x = x0 + (px + 0.5) / ancho * (x1 - x0)
    y = y1 - (py + 0.5) / alto * (y1 - y0)
    return math.degrees(x / R), math.degrees(2 * math.atan(math.exp(y / R)) - math.pi / 2)


def sitios_de_capa(bits: np.ndarray, limites, pixel_m: float, territorio: str, maximo: int = 12,
                   area_min_ha: float = 0.5) -> list[dict]:
    """Sitios a partir de la matriz de bits de la capa (255 = fuera del territorio)."""
    valido = bits != SIN_VALOR
    b = np.where(valido, bits, 0).astype(np.int32)
    nucleo = ((b & 1) > 0) & ((b & 6) > 0)
    etiquetas, n = ndimage.label(nucleo, structure=np.ones((3, 3), dtype=bool))
    if n == 0:
        return []
    ha_pixel = pixel_m ** 2 / 10_000
    tam = np.bincount(etiquetas.ravel(), minlength=n + 1)
    grandes = np.nonzero(tam * ha_pixel >= area_min_ha)[0]
    grandes = grandes[grandes > 0]
    if not len(grandes):
        return []
    # Evidencias por mancha: JRC, Hansen y corroboración, cada una presente en algún píxel.
    jrc = ndimage.maximum((b & 2) > 0, etiquetas, grandes)
    hansen = ndimage.maximum((b & 4) > 0, etiquetas, grandes)
    corr = ndimage.maximum((b & 8) > 0, etiquetas, grandes)
    centros = ndimage.center_of_mass(nucleo, etiquetas, grandes)
    alto, ancho = bits.shape
    candidatos = []
    for k, etq in enumerate(grandes):
        cy, cx = centros[k]
        # Píxel de la mancha más cercano a su centro (dentro de una ventana alrededor del centro).
        r = 1
        while True:
            y0, y1 = max(0, int(cy) - r), min(alto, int(cy) + r + 1)
            x0, x1 = max(0, int(cx) - r), min(ancho, int(cx) + r + 1)
            ys, xs = np.nonzero(etiquetas[y0:y1, x0:x1] == etq)
            if len(ys) or (y0 == 0 and x0 == 0 and y1 == alto and x1 == ancho):
                break
            r *= 2
        d = (ys + y0 - cy) ** 2 + (xs + x0 - cx) ** 2
        i = int(np.argmin(d))
        lon, lat = _a_lonlat(xs[i] + x0, ys[i] + y0, limites, ancho, alto)
        candidatos.append({"area_ha": float(tam[etq] * ha_pixel), "centro": [lon, lat],
                           "fuentes": int(jrc[k]) + int(hansen[k]) + int(corr[k])})
    return ordenar_sitios(candidatos, territorio, maximo, area_min_ha)


def main() -> int:
    datos = json.loads(DATOS.read_text(encoding="utf-8"))["territorios"]
    mt8 = json.loads(MT8.read_text(encoding="utf-8"))
    hechos = 0
    for tid, r in (mt8.get("territorios") or {}).items():
        mapas = (datos.get(tid) or {}).get("mapas") or {}
        ruta = DIR_MAPAS / tid / "ventana_2026_8.v.png"
        if tid == "chcp" or "ventana_2026_8" not in (mapas.get("valores") or []) or not ruta.exists():
            continue
        bits = np.asarray(Image.open(ruta).convert("L"))
        r["sitios"] = sitios_de_capa(bits, mapas["limites"], mapas["tamano_pixel_m"], tid)
        hechos += 1
        print(f"{r.get('nombre', tid)}: {len(r['sitios'])} sitios", flush=True)
    MT8.write_text(json.dumps(mt8, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{hechos} territorios con sitios MT-2026.8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

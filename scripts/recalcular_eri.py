"""Recalcula SOLO el ERI (ERI-2026.2) de la CHCP y sus 53 subcuencas.

Qué cambia respecto de ERI-2026.1 (Malaperdas y Soler, 2026, mismos pesos):
1. Clases del artículo: baja < 0,40; intermedia 0,40–0,50; moderada 0,50–0,75; alta ≥ 0,75.
2. Conectividad de red: parches del bosque oficial SINIA 2021 unidos a ≤ 500 m (la misma red de
   la fragmentación y del simulador), en lugar de la proporción de bosque Dynamic World.
3. Bosque base SINIA 2021 para la conectividad (coherente con la fragmentación).
4. Proximidad riparia a los cauces del IGNTG (HydroSHEDS donde falta), en lugar de MERIT Hydro.
5. Sensibilidad: cómo cambian el valor y la clase si cada peso varía ± 10 %. Más el índice
   CONNECT por subcuenca, que es la métrica del artículo.

Qué NO toca: escribe únicamente ``territorios[*].eri``, los metadatos ERI de ``mapas`` y los
archivos ``data/mapas/<id>/eri.png`` y ``eri.v.png``. No cambia la preevaluación, la prioridad
de visita, la fragmentación, las demás capas ni la fecha de cálculo de los indicadores.

Reanudable: se salta los territorios que ya tienen ERI-2026.2 (``--rehacer`` los repite).
Uso: python scripts/recalcular_eri.py [--limite N] [--solo s25,s41] [--rehacer]
"""
from __future__ import annotations

import argparse
import json
import math
import sys
import time
from datetime import date
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(RAIZ))

from chcp.nucleo.eri_indicativo import CLASES_ERI, PESOS_ERI, construir_resultado_eri  # noqa: E402
from chcp.nucleo.eri_red import (  # noqa: E402
    DISTANCIA_RIPARIA_ERI_M, METODO_ERI, UMBRAL_RED_ERI_M, combinar, conectividad_red, indice_connect,
    malla_desde_mapas, proximidad_riparia, rasterizar_poligonos, redes_de_parches, sensibilidad,
)

DATOS = RAIZ / "data" / "estadisticas_territoriales.json"
DIR_MAPAS = RAIZ / "data" / "mapas"
DIR_GEOMETRIAS = RAIZ / "data" / "subcuencas"
RIOS_IGNTG = RAIZ / "data" / "hidrografia" / "rios_igntg_chcp.geojson"
PIXEL_EE_M = 30.0  # integridad y estabilidad: Dynamic World 10 m, GEDI 30 m, DEM 30 m


def _leer(ruta: Path):
    return json.loads(ruta.read_text(encoding="utf-8"))


def _guardar(datos: dict) -> None:
    """Escribe el JSON sin tocar ``generado`` (la fecha de los indicadores no cambia)."""
    temporal = DATOS.with_suffix(".eri.tmp")
    temporal.write_text(json.dumps(datos, ensure_ascii=False, indent=1), encoding="utf-8")
    temporal.replace(DATOS)


def _territorios() -> list[dict]:
    from chcp.territorio.territorio_local import coleccion_cuenca, coleccion_subcuencas

    lista = [{"id": f["properties"]["id"], "nombre": f["properties"]["nombre"], "geometria": f["geometry"]}
             for f in coleccion_subcuencas()["features"]]
    cuenca = coleccion_cuenca()["features"][0]
    lista.append({"id": "chcp", "nombre": "Cuenca Hidrográfica del Canal de Panamá", "geometria": cuenca["geometry"]})
    return lista


def _red_de(ident: str) -> tuple[list, dict, dict | None]:
    """Parches (con los del margen), valor de red de cada uno y CONNECT del territorio."""
    d = _leer(DIR_GEOMETRIAS / f"{ident}.json")
    parches = (d.get("parches") or {}).get("features", []) + (d.get("contexto") or {}).get("features", [])
    red = d.get("red") or {}
    if red.get("nodos"):
        nodos, aristas = red["nodos"], red.get("aristas_ampliadas") or red.get("aristas") or []
    else:
        nodos = [[f["properties"]["patch_id"], f["properties"].get("area_ha", 0), 1] for f in parches]
        aristas = red.get("aristas") or []
    return parches, redes_de_parches(nodos, aristas), indice_connect(nodos, aristas)


def _cauces(ident: str, base: list) -> list:
    """Cauces IGNTG de la cuenca; donde la subcuenca no los tiene, los de su rios.json (HydroSHEDS)."""
    ruta = DIR_MAPAS / ident / "rios.json"
    if ruta.exists():
        r = _leer(ruta)
        if "IGNTG" not in str(r.get("fuente", "")):
            return base + r.get("features", [])
    return base


def _componentes_ee(geometria: dict, m: dict, ee) -> dict:
    """Integridad y estabilidad en una malla de ≈ 30 m, llevadas a la malla de mapas."""
    import numpy as np
    from scipy import ndimage

    from chcp.gee.eri_gee import imagenes_satelite_eri
    from chcp.gee.mapas_ficha import SIN_DATO, descargar_valores

    k = max(1, round(PIXEL_EE_M / m["pixel_m"]))
    hc, wc = math.ceil(m["alto"] / k), math.ceil(m["ancho"] / k)
    a = m["grid"]["affineTransform"]
    grueso = {"grid": {"dimensions": {"width": wc, "height": hc}, "crsCode": "EPSG:3857",
                       "affineTransform": {**a, "scaleX": a["scaleX"] * k, "scaleY": a["scaleY"] * k}}}
    g = ee.Geometry(geometria, proj="EPSG:4326", geodesic=False)
    imagenes = imagenes_satelite_eri(g.buffer(200), ee)
    filas = np.minimum(np.arange(m["alto"]) // k, hc - 1)
    cols = np.minimum(np.arange(m["ancho"]) // k, wc - 1)
    salida = {}
    for clave, imagen in imagenes.items():
        v = np.asarray(descargar_valores(imagen, g.buffer(200), grueso, ee), dtype="float64")
        v[(v == SIN_DATO) | ~np.isfinite(v)] = np.nan
        if np.isnan(v).any() and np.isfinite(v).any():  # bordes: vecino válido más cercano
            idx = ndimage.distance_transform_edt(np.isnan(v), return_distances=False, return_indices=True)
            v = v[tuple(idx)]
        salida[clave] = v[np.ix_(filas, cols)]
    return salida


def calcular(t: dict, registro: dict, cauces_base: list, ee, redes_cache: dict) -> dict:
    import numpy as np

    from chcp.gee.mapas_ficha import CAPAS_POR_CLAVE, CODIFICACION_VALORES, codificar, colorear, png, png_gris

    mapas = registro.get("mapas") or {}
    if not mapas.get("limites") or not mapas.get("dimensiones"):
        raise RuntimeError("el territorio no tiene malla de mapas")
    m = malla_desde_mapas(mapas)
    dentro = np.isfinite(rasterizar_poligonos(m, [{"geometry": t["geometria"]}], [1.0]))
    if not dentro.any():
        raise RuntimeError("el límite no cae en la malla")

    # Red de parches SINIA: la de la subcuenca; para la cuenca, la de cada subcuenca a la vez.
    ids = [t["id"]] if t["id"] != "chcp" else [x for x in redes_cache]
    parches, valores, connect = [], {}, None
    for i in ids:
        if i not in redes_cache:
            redes_cache[i] = _red_de(i)
        p, v, c = redes_cache[i]
        clave = lambda pid, i=i: f"{i}:{pid}"  # noqa: E731 — los id de parche se repiten entre subcuencas
        parches += [{**f, "properties": {**f["properties"], "patch_id": clave(f["properties"]["patch_id"])}} for f in p]
        valores.update({clave(pid): x for pid, x in v.items()})
        if t["id"] != "chcp":
            connect = c

    comp = _componentes_ee(t["geometria"], m, ee)
    comp["conectividad"] = conectividad_red(m, parches, valores)
    comp["proximidad_riparia"] = proximidad_riparia(m, _cauces(t["id"], cauces_base))
    eri = np.where(dentro, combinar(comp), np.nan)

    destino = DIR_MAPAS / t["id"]
    (destino / "eri.png").write_bytes(png(colorear(eri, CAPAS_POR_CLAVE["eri"])))
    (destino / "eri.v.png").write_bytes(png_gris(codificar(eri, CODIFICACION_VALORES["eri"])))

    medias = {k: float(np.nanmean(np.where(dentro, comp[k], np.nan))) for k in PESOS_ERI}
    pixel_ha = m["pixel_m"] ** 2 / 10_000
    resumen = dict(medias)
    for c in CLASES_ERI:
        resumen[f"eri_{c['clave']}_ha"] = float(((eri >= c["minimo"]) & (eri < c["maximo"])).sum() * pixel_ha)
    r = construir_resultado_eri(resumen)
    r.update({
        "metodo": METODO_ERI, "procesado": date.today().isoformat(), "anio_referencia": 2024,
        "referencia": "Malaperdas y Soler (2026), Urban Resilience and Sustainability 4(2): 111–128",
        "fuentes": ["Dynamic World 2024", "GEDI (Potapov et al., 2021)", "Copernicus DEM GLO-30",
                    "SINIA 2021 (MiAMBIENTE)", "IGNTG 2022"],
        "umbral_red_m": UMBRAL_RED_ERI_M, "distancia_riparia_m": DISTANCIA_RIPARIA_ERI_M,
        "connect": connect, "sensibilidad": sensibilidad(medias),
    })
    return r


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--limite", type=int, default=0)
    ap.add_argument("--solo", default="", help="ids separados por comas")
    ap.add_argument("--rehacer", action="store_true")
    args = ap.parse_args()

    datos = _leer(DATOS)
    territorios = [t for t in _territorios() if t["id"] in datos["territorios"]]
    if args.solo:
        quiero = set(args.solo.split(","))
        territorios = [t for t in territorios if t["id"] in quiero]
    hecho = lambda t: (datos["territorios"][t["id"]].get("eri") or {}).get("metodo") == METODO_ERI  # noqa: E731
    pendientes = [t for t in territorios if args.rehacer or not hecho(t)]
    if args.limite:
        pendientes = pendientes[: args.limite]
    print(f"ERI {METODO_ERI}: {len(pendientes)} territorios pendientes.", flush=True)
    if not pendientes:
        return 0

    from webapp.service import _initialize_ee
    import ee

    _initialize_ee()
    ee.data.setDeadline(10 * 60 * 1000)
    cauces_base = _leer(RIOS_IGNTG)["features"]
    redes_cache = {t["id"]: _red_de(t["id"]) for t in _territorios() if t["id"] != "chcp"} if any(
        t["id"] == "chcp" for t in pendientes) else {}
    from chcp.gee.mapas_ficha import CAPAS_POR_CLAVE

    errores = 0
    for n, t in enumerate(pendientes, 1):
        inicio = time.time()
        registro = datos["territorios"][t["id"]]
        try:
            registro["eri"] = calcular(t, registro, cauces_base, ee, redes_cache)
            mapas = registro.setdefault("mapas", {})
            mapas["capas"] = sorted(set(mapas.get("capas") or []) | {"eri"})
            mapas["valores"] = sorted(set(mapas.get("valores") or []) | {"eri"})
            for k in ("eri_pendiente", "eri_origen", "eri_tamano_pixel_m", "eri_estado"):
                mapas.pop(k, None)
            (mapas.get("errores") or {}).pop("eri", None)
            mapas["eri_metodo"] = METODO_ERI
            e = registro["eri"]
            print(f"[{n}/{len(pendientes)}] {t['nombre']}: ERI {e['valor']:.3f} ({e['clase']}) · {time.time() - inicio:.0f} s", flush=True)
        except Exception as exc:  # noqa: BLE001 — un territorio fallido no detiene los demás
            errores += 1
            print(f"[{n}/{len(pendientes)}] {t['nombre']}: ERROR {type(exc).__name__}: {exc}", flush=True)
            continue
        # La leyenda del mapa ERI (clases nuevas) también va en el JSON.
        datos["capas_mapa"] = [CAPAS_POR_CLAVE["eri"] if c.get("clave") == "eri" else c for c in datos.get("capas_mapa") or []]
        _guardar(datos)
    return 1 if errores == len(pendientes) else 0


if __name__ == "__main__":
    raise SystemExit(main())

"""Precalcula los indicadores del Panel de monitoreo para la CHCP y sus 53 subcuencas.

Usa exactamente los mismos motores que la plataforma web (preevaluación
MT-2026.7, estructura oficial 2021, corredores y coberturas SINIA de tres
categorías) y guarda un resumen compacto en ``data/estadisticas_territoriales.json``.
El panel lee ese archivo y no vuelve a llamar a Earth Engine al navegar.

Es reanudable: cada territorio se guarda al terminar y, si se interrumpe, la
siguiente ejecución continúa donde quedó. Use ``--rehacer`` para recalcular todo.

    python scripts/precalcular_panel.py                 # todo (20–60 min)
    python scripts/precalcular_panel.py --limite 3      # prueba rápida
    python scripts/precalcular_panel.py --sin-estructura
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import sys
import time
import traceback
from datetime import datetime
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
if str(RAIZ) not in sys.path:
    sys.path.insert(0, str(RAIZ))

os.environ.setdefault("GEE_PROJECT_ID", "geoportal-513817")

from chcp.nucleo.metodologia_indice import METODOLOGIA_VERSION  # noqa: E402
from chcp.nucleo.procesamiento import metadatos_ejecucion  # noqa: E402
from chcp.territorio.territorio_local import coleccion_subcuencas  # noqa: E402
from webapp.models import (  # noqa: E402
    AreaSelection, EcologicalEvaluationRequest, IntegratedEvaluationRequest, SiniaCoverageRequest,
)
from webapp.service import (  # noqa: E402
    _initialize_ee, resolve_area, run_ecological_evaluation, run_integrated_evaluation, run_sinia_coverages,
)
from chcp.gee.mapas_ficha import CAPAS, CODIFICACION_VALORES, calcular_riparia, generar_mapas, rios_principales, sitios_verificacion  # noqa: E402
import ee  # noqa: E402

from chcp.gee.gee_config import desactivar_teselas  # noqa: E402

desactivar_teselas(ee)  # el precálculo solo necesita números, no capas de mapa

SALIDA = RAIZ / "data" / "estadisticas_territoriales.json"
DIR_GEOMETRIAS = RAIZ / "data" / "subcuencas"
DIR_MAPAS = RAIZ / "data" / "mapas"
# Versión del contenido del archivo: si cambia, se recalcula todo aunque no se use --rehacer.
VERSION_DATOS = 4  # 3: distancias en UTM 17N y métricas completas del índice; 4: red ampliada del simulador y capa esri_2024
CLASES_JRC = ("tmf_estable", "tmf_degradacion", "tmf_deforestacion", "tmf_recuperacion",
              "tmf_agua", "tmf_otra_cobertura")


class TiempoAgotado(BaseException):
    """Un territorio superó su tiempo máximo: se registra como error y se sigue con el siguiente.

    Hereda de BaseException para que los ``except Exception`` de los cálculos complementarios
    (ríos, sitios, franja riparia, ERI) no lo absorban."""


def _limite_tiempo(segundos: int) -> None:
    """Programa (o cancela con 0) una alarma que interrumpe el territorio en curso.

    Evita que un solo territorio bloqueado consuma las 6 horas de GitHub Actions, como ocurrió
    el 2026-11-23 (una subcuenca pequeña quedó 5 h sin avanzar)."""
    if not hasattr(signal, "SIGALRM"):
        return
    def _alarma(_senal, _marco):
        raise TiempoAgotado(f"más de {segundos // 60} min en este territorio")
    signal.signal(signal.SIGALRM, _alarma)
    signal.alarm(max(int(segundos), 0))


def _territorios() -> list[dict]:
    lista = [{"id": "chcp", "nombre": "Cuenca Hidrográfica del Canal de Panamá", "grupo": "Cuenca",
              "area": {"mode": "basin"}}]
    for feature in coleccion_subcuencas()["features"]:
        p = feature["properties"]
        lista.append({"id": p["id"], "nombre": p["nombre"], "grupo": p.get("grupo", "Subcuencas"),
                      "area": {"mode": "subbasin", "subbasin": p["nombre"]}})
    return lista


def _compactar_estructura(estructura: dict | None) -> dict | None:
    if not estructura:
        return None
    clase = estructura.get("metricas_clase") or {}
    red = estructura.get("metricas_red") or {}
    corredor = estructura.get("conexion_corredor") or {}
    campos_conector = ("patch_id", "area_ha", "indice_conector", "prioridad_conectividad", "grado", "componente")
    return {
        "metricas_clase": {k: v for k, v in clase.items() if isinstance(v, (int, float, str, type(None)))},
        "metricas_red": {k: v for k, v in red.items() if isinstance(v, (int, float, str, type(None)))},
        "metricas_paisaje": estructura.get("metricas_paisaje"),
        "top_conectores": [{k: c.get(k) for k in campos_conector} for c in (estructura.get("top_conectores") or [])[:5]],
        "brechas_potenciales": len((estructura.get("conexiones_potenciales_geojson") or {}).get("features", [])),
        "conecta_corredor": corredor.get("conecta"),
        "corredor_nombre": corredor.get("corredor_nombre"),
    }


def _redondear(coordenadas, decimales: int = 5):
    if isinstance(coordenadas, (int, float)):
        return round(coordenadas, decimales)
    return [_redondear(c, decimales) for c in coordenadas]


def _geometria_redondeada(geometria: dict | None) -> dict | None:
    """Redondea una geometría GeoJSON, incluidas las GeometryCollection que a veces devuelve
    Earth Engine al recortar parches (no tienen ``coordinates`` sino ``geometries``)."""
    if not geometria:
        return None
    if geometria.get("type") == "GeometryCollection":
        partes = [g for g in (_geometria_redondeada(x) for x in geometria.get("geometries") or []) if g]
        poligonos = [g for g in partes if g["type"] in ("Polygon", "MultiPolygon")]
        if poligonos:
            # Solo interesa la superficie: los puntos o líneas sueltos que deja el recorte no tienen área.
            coords = []
            for g in poligonos:
                coords.extend([g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"])
            return {"type": "MultiPolygon", "coordinates": coords}
        return {"type": "GeometryCollection", "geometries": partes} if partes else None
    if "coordinates" not in geometria:
        return None
    return {"type": geometria["type"], "coordinates": _redondear(geometria["coordinates"])}


def _guardar_geometrias(identificador: str, estructura: dict | None) -> None:
    """Parches, brechas y ruta al corredor de la subcuenca para los mapas de la ficha."""
    if not estructura:
        return
    campos = ("patch_id", "area_ha", "area_contexto_ha", "indice_conector", "prioridad_conectividad", "componente",
              "esta_aislado", "continua_fuera_area")
    def limpiar(coleccion, propiedades=None):
        salida = []
        for f in (coleccion or {}).get("features", []):
            props = f.get("properties") or {}
            geometria = _geometria_redondeada(f.get("geometry"))
            if geometria is None:
                continue
            salida.append({"type": "Feature",
                           "properties": {k: props.get(k) for k in propiedades} if propiedades else props,
                           "geometry": geometria})
        return {"type": "FeatureCollection", "features": salida}
    DIR_GEOMETRIAS.mkdir(parents=True, exist_ok=True)
    datos = {
        "parches": limpiar(estructura.get("parches_geojson"), campos),
        "conexiones": limpiar(estructura.get("conexiones_geojson")),
        "brechas": limpiar(estructura.get("conexiones_potenciales_geojson")),
        "ruta_corredor": limpiar(estructura.get("ruta_corredor_geojson")),
        "red": {k: v for k, v in (estructura.get("red_simulacion") or {}).items() if k != "contexto_geojson"} or None,
        "contexto": limpiar((estructura.get("red_simulacion") or {}).get("contexto_geojson")),
    }
    (DIR_GEOMETRIAS / f"{identificador}.json").write_text(json.dumps(datos, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def _compactar_eri(eri: dict | None) -> dict | None:
    if not eri:
        return None
    return {k: eri.get(k) for k in ("valor", "clase", "color", "lectura", "componentes", "componente_limitante_etiqueta",
                                    "distribucion_clases", "pesos", "anio_referencia", "fuentes", "metodo", "procesado",
                                    "referencia", "umbral_red_m", "distancia_riparia_m", "connect", "sensibilidad")
            if k in eri or k in ("valor", "clase")}


CAMPOS_SINIA = ("year", "name", "classified_ha", "forest_ha", "forest_pct", "unclassified_or_nodata_ha", "classes")


def _compactar_sinia(p: dict) -> dict:
    return {k: p[k] for k in CAMPOS_SINIA}


def agregar_productos_sinia(guardados: list[dict], nuevos: list[dict]) -> list[dict]:
    """Suma productos SINIA a los guardados (sin cambiar estos), ordenados por año."""
    por_anio = {p["year"]: p for p in guardados}
    for p in nuevos:
        por_anio.setdefault(p["year"], _compactar_sinia(p))
    return [por_anio[a] for a in sorted(por_anio)]


# Códigos de la leyenda SINIA 2021 detallada que no aparecen a escala nativa en la cuenca: si un
# mapa los tiene, viene de leer el ráster por promedio de pirámides (antes de la lectura por moda).
def _codigos_sin_verificar(clave_leyenda: str) -> set[int]:
    from chcp.catalogos.leyendas_sinia import leyenda
    return {f["codigo"] for f in leyenda(clave_leyenda) if not str(f.get("estado", "")).startswith("verificada")}


def capa_con_artefactos(ident: str, capa: str) -> bool:
    if capa != "sinia_2021_detalle":
        return False
    ruta = DIR_MAPAS / ident / f"{capa}.v.png"
    if not ruta.exists():
        return False
    import numpy as np
    from PIL import Image
    a = np.asarray(Image.open(ruta))
    a = a[..., 0] if a.ndim == 3 else a
    return bool(np.isin(a, list(_codigos_sin_verificar("2021_detallado"))).any())


def _compactar(territorio: dict, evaluacion: dict, estructura: dict | None, corredores: dict, sinia: dict,
               eri: dict | None = None) -> dict:
    m = evaluacion["metrics"]
    visita = evaluacion.get("visit_priority") or {}
    return {
        "id": territorio["id"],
        "nombre": territorio["nombre"],
        "grupo": territorio["grupo"],
        "area_ha": m.get("area_ha"),
        "preevaluacion": {
            "puntaje": evaluacion["score"],
            "puntaje_maximo": evaluacion["maximum_score"],
            "prioridad": evaluacion["priority"],
            "senales": evaluacion["signals"],
            "aportes": evaluacion["contributions"],
            "consistencia": (evaluacion.get("consistency") or {}).get("nivel"),
            "fuentes_deterioro": (evaluacion.get("consistency") or {}).get("fuentes_deterioro", []),
            "prioridad_visita": visita.get("prioridad_visita"),
            "puntaje_visita": visita.get("puntaje_integrado"),
            "combinacion_territorial": visita.get("combinacion_territorial"),
            "lectura_integrada": visita.get("lectura_integrada"),
        },
        # Todas las métricas del evaluador (superficies válidas por fuente incluidas) para auditar señales.
        "metricas_indice": {k: (round(v, 6) if isinstance(v, float) else v) for k, v in m.items() if isinstance(v, (int, float))},
        "procesado": datetime.now().isoformat(timespec="seconds"),
        "jrc_ha": {k: m.get(k) for k in CLASES_JRC},
        "hansen_post_2020_ha": m.get("hansen_post"),
        "esri": {k: m.get(k) for k in ("esri_salida", "esri_ganancia", "esri_estable", "esri_arboles_final")},
        "ndvi": {k: m.get(k) for k in ("ndvi_inicial_medio", "ndvi_final_medio", "ndvi_delta_medio", "ndvi_disminucion")},
        "gedi_altura_m": m.get("gedi_altura"),
        "serie_anual": evaluacion.get("annual_series", []),
        "sinia": [
            _compactar_sinia(p)
            for p in sinia["products"]
        ],
        "corredores": {
            "area_ha": corredores.get("area_en_corredores_ha"),
            "porcentaje": corredores.get("porcentaje_aoi_en_corredores"),
            "intersecta_mesoamericano": corredores.get("intersecta_mesoamericano"),
            "distancia_mas_cercano_m": corredores.get("distancia_corredor_mas_cercano_m"),
            "lista": [
                {"nombre": c.get("nombre"), "categoria": c.get("categoria_etiqueta") or c.get("categoria"),
                 "interseccion_ha": c.get("interseccion_ha")}
                for c in corredores.get("corredores", [])
            ],
        },
        "estructura_2021": _compactar_estructura(estructura),
        "eri": _compactar_eri(eri),
        "periodos": evaluacion.get("periods"),
    }


def _rios_territorio(geometria, *, ee_module=None):
    """Ríos del IGNTG recortados al territorio; HydroSHEDS solo si el IGNTG no tiene cauces allí."""
    from chcp.territorio import hidrografia

    if hidrografia.disponible():
        rios = hidrografia.rios_igntg(geometria)
        if rios["features"]:
            return rios, hidrografia.FUENTE_RIOS
    return rios_principales(geometria, ee_module=ee_module or ee), "HydroSHEDS · drenaje ≥ 10 km²"


UMBRAL_MALLA_FINA_M = 10.5


def _malla_gruesa(mapas: dict | None) -> bool:
    """La subcuenca aún tiene la malla anterior de 900 píxeles por lado con píxel de más de 10.5 m."""
    m = mapas or {}
    return (m.get("tamano_pixel_m") or 0) > UMBRAL_MALLA_FINA_M and max(m.get("dimensiones") or [0]) <= 901


def _malla(territorio: dict, registro_mapas: dict | None = None) -> dict:
    """Parámetros de la malla de mapas: la cuenca, 2400 píxeles por lado; cada subcuenca, píxel de
    10 m (≈ 16 m en las dos más grandes). Si se pasa el registro de mapas y el territorio aún tiene la malla gruesa anterior,
    se conserva esa (para rehacer capas sueltas sin descuadrar las demás)."""
    from chcp.gee.mapas_ficha import MAX_PIXELES_CUENCA, MAX_PIXELES_LADO, TAMANO_OBJETIVO_SUBCUENCA_M
    if territorio["id"] == "chcp":
        return {"max_pixeles": MAX_PIXELES_CUENCA}
    # Rehacer capas sueltas: se reproduce la malla que el territorio ya tiene. Toda malla de hasta
    # 900 píxeles por lado salió de la regla anterior (lado mayor / 900, mínimo 10 m), también las de
    # subcuencas que ya estaban cerca de 10 m y no se migraron (p. ej., 10.1 m con 900 × 749).
    if registro_mapas and max(registro_mapas.get("dimensiones") or [0]) <= MAX_PIXELES_LADO + 1:
        return {"max_pixeles": MAX_PIXELES_LADO}
    return {"objetivo_m": TAMANO_OBJETIVO_SUBCUENCA_M}


def remuestrear_imagen(arr, lim_o, lim_d, forma_d: tuple[int, int], vacio=0):
    """Vecino más cercano entre dos mallas EPSG:3857 ([[s, o], [n, e]]); sirve para matrices
    2D (códigos) y 3D (RGBA). Fuera de la malla de origen queda ``vacio``."""
    import math
    import numpy as np
    R = 6_378_137.0
    mx = lambda lon: R * math.radians(lon)  # noqa: E731
    my = lambda lat: R * math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))  # noqa: E731
    (s_o, o_o), (n_o, e_o) = lim_o
    (s_d, o_d), (n_d, e_d) = lim_d
    h_o, w_o = arr.shape[:2]
    h_d, w_d = forma_d
    xs = mx(o_d) + (np.arange(w_d) + 0.5) * (mx(e_d) - mx(o_d)) / w_d
    ys = my(n_d) - (np.arange(h_d) + 0.5) * (my(n_d) - my(s_d)) / h_d
    col = np.floor((xs - mx(o_o)) / ((mx(e_o) - mx(o_o)) / w_o)).astype(int)
    fila = np.floor((my(n_o) - ys) / ((my(n_o) - my(s_o)) / h_o)).astype(int)
    sub = arr[np.clip(fila, 0, h_o - 1)][:, np.clip(col, 0, w_o - 1)].copy()
    fuera = ~(((fila >= 0) & (fila < h_o))[:, None] & ((col >= 0) & (col < w_o))[None, :])
    sub[fuera] = vacio
    return sub


def _ajustar_eri(destino: Path, mapas_previos: dict, mapas_nuevos: dict) -> None:
    """Lleva la imagen ERI existente a la malla nueva (vecino más cercano), sin volver a
    calcularla: es la capa más lenta de Earth Engine y su píxel no limita el análisis de polígonos."""
    import numpy as np
    from PIL import Image
    from chcp.gee.mapas_ficha import SIN_VALOR
    forma = (mapas_nuevos["dimensiones"][1], mapas_nuevos["dimensiones"][0])
    for nombre, vacio in (("eri.v.png", SIN_VALOR), ("eri.png", 0)):
        ruta = destino / nombre
        if not ruta.exists():
            continue
        with Image.open(ruta) as im:
            modo = "L" if nombre.endswith(".v.png") else "RGBA"
            arr = np.asarray(im.convert(modo))
        nuevo = remuestrear_imagen(arr, mapas_previos["limites"], mapas_nuevos["limites"], forma, vacio)
        Image.fromarray(nuevo, modo).save(ruta, format="PNG", optimize=True)


def _mapas_y_riparia(territorio: dict, registro: dict, sin_eri: bool = False) -> None:
    """Mapas temáticos PNG, ríos principales y franjas riparias (complementarios).

    Con ``sin_eri`` se omite solo la imagen del mapa ERI (el valor y la clase ERI del territorio
    se calculan igual). Es la capa más lenta: en noviembre de 2026 tardaba 25–30 min por
    subcuenca y terminaba con «Connection aborted»; se genera aparte con --solo-mapa-eri."""
    # El mapa ERI ya no se genera aquí (lo hace scripts/recalcular_eri.py): se conserva el existente.
    sin_eri = True
    geometria, _ = resolve_area(AreaSelection(**territorio["area"]))
    destino = DIR_MAPAS / territorio["id"]
    from chcp.gee.mapas_ficha import MAX_PIXELES_CUENCA, MAX_PIXELES_LADO
    t0 = time.time()
    paso = lambda nombre: print(f"    {nombre} ({time.time() - t0:.0f} s)", flush=True)  # noqa: E731
    paso("mapas…")
    from chcp.gee.mapas_ficha import CAPAS_SOLO_VALOR

    # En las subcuencas el ERI no va en la malla fina (sería muy lento): se conserva el existente
    # ajustado a la malla nueva, o se calcula aparte en la malla gruesa (_solo_mapa_eri).
    eri_aparte = territorio["id"] != "chcp"
    claves = [c["clave"] for c in CAPAS if not ((sin_eri or eri_aparte) and c["clave"] == "eri")] + list(CAPAS_SOLO_VALOR)
    previos = registro.get("mapas") or {}
    registro["mapas"] = generar_mapas(geometria, destino, ee_module=ee, capas=claves, **_malla(territorio))
    if eri_aparte and not sin_eri:
        paso("mapa ERI (malla gruesa)…")
        registro["mapas"]["eri_estado"] = _solo_mapa_eri(territorio, registro)
    elif sin_eri or eri_aparte:
        # Si ya había imagen ERI, se ajusta a la malla nueva en vez de dejarla pendiente.
        if "eri" in (previos.get("capas") or []) and previos.get("limites") and (destino / "eri.png").exists():
            if previos.get("dimensiones") != registro["mapas"]["dimensiones"]:
                _ajustar_eri(destino, previos, registro["mapas"])
            registro["mapas"]["capas"] = sorted(set(registro["mapas"]["capas"]) | {"eri"}, key=[c["clave"] for c in CAPAS].index)
            if "eri" in (previos.get("valores") or []):
                registro["mapas"]["valores"] = list(dict.fromkeys([*registro["mapas"]["valores"], "eri"]))
            for k in ("eri_origen", "eri_tamano_pixel_m"):
                if k in previos:
                    registro["mapas"][k] = previos[k]
            if previos.get("dimensiones") != registro["mapas"]["dimensiones"]:
                registro["mapas"].setdefault("eri_tamano_pixel_m", previos.get("tamano_pixel_m"))
        else:
            registro["mapas"]["eri_pendiente"] = True
    paso("ríos…")
    try:
        rios, fuente = _rios_territorio(geometria)
        (destino / "rios.json").write_text(json.dumps(
            {"type": "FeatureCollection", "fuente": fuente, "features": [
                {**f, "geometry": _geometria_redondeada(f.get("geometry"))}
                for f in rios["features"] if _geometria_redondeada(f.get("geometry"))]}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        registro["mapas"]["rios"] = len(rios["features"])
        registro["mapas"]["rios_fuente"] = fuente
    except Exception as exc:
        registro["mapas"]["rios"] = None
        print(f"    ríos: {exc}")
    if territorio["id"] != "chcp":
        paso("sitios de verificación…")
        try:
            registro["sitios"] = sitios_verificacion(geometria, territorio["id"], ee_module=ee)
        except Exception as exc:
            registro["sitios"] = []
            print(f"    sitios: {exc}")
    paso("franja riparia…")
    try:
        registro["riparia"] = calcular_riparia(geometria, ee_module=ee, area_ha=registro.get("area_ha"))
    except Exception as exc:
        registro["riparia"] = {"error": f"{type(exc).__name__}: {exc}"[:300]}
        print(f"    riparia: {exc}")


ERI_PIXEL_M = 30.0


def _eri_pendiente(mapas: dict | None) -> bool:
    """Sin imagen ERI propia, o recortada de la cuenca, o más gruesa que ERI_PIXEL_M (+1 m)."""
    m = mapas or {}
    if "eri" not in (m.get("capas") or []) or m.get("eri_origen") == "cuenca":
        return True
    return (m.get("eri_tamano_pixel_m") or m.get("tamano_pixel_m") or 0) > ERI_PIXEL_M + 1


def _solo_mapa_eri(territorio: dict, registro: dict) -> str:
    """Genera solo la imagen ERI y la añade a los mapas ya guardados del territorio."""
    from chcp.gee.mapas_ficha import MAX_PIXELES_CUENCA, MAX_PIXELES_LADO

    geometria, _ = resolve_area(AreaSelection(**territorio["area"]))
    mapas = registro.setdefault("mapas", {})
    # El ERI se calcula a ERI_PIXEL_M (≈ 30 m: su insumo más grueso, MERIT Hydro, es de 90 m, así
    # que más fino no aporta y multiplica el tiempo) y se lleva a la malla del territorio por
    # vecino más cercano. La cuenca completa conserva su malla propia.
    destino = DIR_MAPAS / territorio["id"]
    malla_eri = {"max_pixeles": MAX_PIXELES_CUENCA} if territorio["id"] == "chcp" else {"objetivo_m": ERI_PIXEL_M}
    nuevo = generar_mapas(geometria, destino, ee_module=ee, capas=["eri"], **malla_eri)
    errores = mapas.setdefault("errores", {})
    if "eri" in nuevo["capas"] and mapas.get("dimensiones") and mapas.get("dimensiones") != nuevo["dimensiones"]:
        _ajustar_eri(destino, nuevo, mapas)
        mapas["eri_tamano_pixel_m"] = nuevo["tamano_pixel_m"]
        nuevo["_ajustado"] = True
    if "eri" in nuevo["capas"]:
        mapas["capas"] = sorted(set(mapas.get("capas") or []) | {"eri"}, key=[c["clave"] for c in CAPAS].index)
        if "eri" in nuevo["valores"]:
            mapas["valores"] = list(dict.fromkeys([*(mapas.get("valores") or []), "eri"]))
        errores.pop("eri", None)
        mapas.pop("eri_pendiente", None)
        mapas.pop("eri_origen", None)  # ya no es el recorte del mapa de la cuenca
        if not nuevo.get("_ajustado"):
            mapas.pop("eri_tamano_pixel_m", None)
        return "listo"
    errores["eri"] = nuevo["errores"].get("eri", "sin resultado")
    return f"ERROR {errores['eri']}"


def _mapas_finos(territorio: dict, registro: dict) -> str:
    """Rehace en la malla fina (10 m) todas las capas del mapa de una subcuenca, salvo el ERI,
    que se ajusta a la malla nueva. No toca indicadores, ríos, sitios ni franja riparia."""
    from chcp.gee.mapas_ficha import CAPAS_SOLO_VALOR
    geometria, _ = resolve_area(AreaSelection(**territorio["area"]))
    destino = DIR_MAPAS / territorio["id"]
    previos = dict(registro.get("mapas") or {})
    claves = [c["clave"] for c in CAPAS if c["clave"] != "eri"] + list(CAPAS_SOLO_VALOR)
    # Se genera en una carpeta temporal y solo se copia si salieron todas las capas: así un corte
    # por tiempo o una capa fallida nunca deja archivos de dos mallas distintas en el territorio.
    import shutil
    temporal = DIR_MAPAS / f".{territorio['id']}_fino"
    shutil.rmtree(temporal, ignore_errors=True)
    try:
        nuevo = generar_mapas(geometria, temporal, ee_module=ee, capas=claves, **_malla(territorio))
        if nuevo["errores"]:
            raise RuntimeError(f"capas con error {sorted(nuevo['errores'])}; se reintentará en la próxima ejecución")
        for archivo in temporal.iterdir():
            shutil.move(str(archivo), str(destino / archivo.name))
    finally:
        shutil.rmtree(temporal, ignore_errors=True)
    mapas = {**previos, **{k: nuevo[k] for k in ("limites", "tamano_pixel_m", "dimensiones", "capas", "valores", "errores")}}
    if "eri" in (previos.get("capas") or []):
        _ajustar_eri(destino, previos, nuevo)
        mapas["capas"] = sorted(set(mapas["capas"]) | {"eri"}, key=[c["clave"] for c in CAPAS].index)
        if "eri" in (previos.get("valores") or []):
            mapas["valores"] = list(dict.fromkeys([*mapas["valores"], "eri"]))
        mapas.setdefault("eri_tamano_pixel_m", previos.get("tamano_pixel_m"))
    registro["mapas"] = mapas
    return f"píxel {previos.get('tamano_pixel_m')} → {nuevo['tamano_pixel_m']} m, {nuevo['dimensiones'][0]} × {nuevo['dimensiones'][1]}"


REGISTRO = RAIZ / "data" / "registro_versiones.json"


def _registrar(datos: dict, inicio: str, procesados: int) -> None:
    """Registro de versiones: una entrada por ejecución (fuente, código, fecha, estado)."""
    from chcp.nucleo.procesamiento import estado_actualizacion

    registro = json.loads(REGISTRO.read_text(encoding="utf-8")) if REGISTRO.exists() else []
    estado = estado_actualizacion(datos)
    registro.append({
        "inicio": inicio, "fin": datetime.now().isoformat(timespec="seconds"),
        "version_codigo": datos["procesamiento"]["version_codigo"], "workflow_run": datos["procesamiento"]["workflow_run"],
        "metodologia": datos["metodologia"], "version_datos": datos["version_datos"],
        "territorios_procesados": procesados, "errores": sorted(datos.get("errores") or {}),
        "estado": "completa" if estado["completa"] else "parcial", "por_version": estado["por_version"],
    })
    REGISTRO.write_text(json.dumps(registro[-200:], ensure_ascii=False, indent=1), encoding="utf-8")


# Entorno de la cuenca para las rutas al Corredor Mesoamericano del simulador: la cuenca más
# 25 km. Sin él, una ruta no puede salir de la cuenca y se desvía hacia un tramo interior más
# lejano aunque haya otro tramo justo fuera del límite. Los assets SINIA llegan a unos 15 km;
# más allá la clase sale de JRC TMF 2025 y ESRI 2024 (rutas_corredor.js, «Sin SINIA general»).
# 25 km alcanzan el tramo oeste del corredor, a 15,8 km de la cuenca (6 320 ha dentro).
MARGEN_ENTORNO_M = 25_000
CAPAS_ENTORNO = ["sinia_2021", "sinia_2021_detalle", "jrc_2025", "esri_2024"]


def _geometria_entorno() -> dict:
    """Cuenca + MARGEN_ENTORNO_M, con el buffer hecho en UTM 17N (metros) y devuelta en EPSG:4326."""
    from pyproj import Transformer
    from shapely.geometry import mapping, shape
    from shapely.ops import transform

    from chcp.territorio.territorio_local import geometria_cuenca

    a_utm = Transformer.from_crs(4326, 32617, always_xy=True).transform
    a_geo = Transformer.from_crs(32617, 4326, always_xy=True).transform
    cuenca = transform(a_utm, shape(geometria_cuenca())).buffer(0)
    entorno = cuenca.buffer(MARGEN_ENTORNO_M).simplify(200)
    return {"type": "Feature", "properties": {"nombre": "Cuenca del Canal + 25 km"},
            "geometry": mapping(transform(a_geo, entorno))}


def _falta_entorno() -> bool:
    meta = DIR_MAPAS / "entorno" / "meta.json"
    if not meta.exists():
        return True
    previo = json.loads(meta.read_text(encoding="utf-8"))
    return previo.get("margen_m") != MARGEN_ENTORNO_M or not set(CAPAS_ENTORNO) <= set(previo.get("valores") or [])


def _mapas_entorno(forzar: bool = False, max_minutos: int = 30) -> None:
    """Genera (una sola vez) las capas de cobertura del entorno en data/mapas/entorno/."""
    from chcp.gee.mapas_ficha import MAX_PIXELES_CUENCA

    destino = DIR_MAPAS / "entorno"
    meta = destino / "meta.json"
    if not forzar and not _falta_entorno():
        return
    inicio = time.time()
    print(f"Entorno de la cuenca (+{MARGEN_ENTORNO_M // 1000} km) para las rutas del simulador: calculando…", flush=True)
    try:
        if max_minutos:
            _limite_tiempo(max_minutos * 60)
        datos = generar_mapas(_geometria_entorno(), destino, ee_module=ee, capas=CAPAS_ENTORNO,
                              max_pixeles=MAX_PIXELES_CUENCA)
        datos.update({"margen_m": MARGEN_ENTORNO_M, "descripcion": "Cuenca del Canal + 25 km (SINIA hasta donde llega; JRC y ESRI más allá)",
                      "generado": datetime.now().isoformat(timespec="seconds")})
        if "sinia_2021" in datos["valores"]:
            meta.write_text(json.dumps(datos, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"Entorno listo: {', '.join(datos['valores']) or 'sin capas'} · {time.time() - inicio:.0f} s", flush=True)
    except (Exception, TiempoAgotado) as exc:  # complementario: no bloquea los territorios
        print(f"Entorno: ERROR {exc}", flush=True)
    finally:
        _limite_tiempo(0)


def _recolorear_si_cambio(previo: dict, datos: dict) -> None:
    """Si cambió la leyenda de alguna capa (colores), repinta sus PNG desde los valores guardados.

    No requiere Earth Engine. Así, adoptar los colores oficiales de una fuente no obliga a
    recalcular los 54 territorios: basta con la siguiente ejecución de cualquier modo.
    """
    from chcp.gee.mapas_ficha import recolorear

    antes = {c.get("clave"): c for c in previo.get("capas_mapa") or []}
    cambiadas = [c["clave"] for c in CAPAS if antes.get(c["clave"]) != c]
    if not cambiadas:
        return
    n = 0
    for ident in datos["territorios"]:
        for clave in cambiadas:
            n += recolorear(DIR_MAPAS / ident, clave)
    print(f"Colores actualizados en {', '.join(cambiadas)}: {n} mapas repintados.", flush=True)
    _guardar(datos)


def _guardar(datos: dict) -> None:
    datos["generado"] = datetime.now().isoformat(timespec="seconds")
    temporal = SALIDA.with_suffix(".tmp")
    temporal.write_text(json.dumps(datos, ensure_ascii=False, indent=1), encoding="utf-8")
    temporal.replace(SALIDA)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--rehacer", action="store_true", help="Recalcular también los territorios ya guardados")
    parser.add_argument("--limite", type=int, default=0, help="Procesar solo N territorios pendientes")
    parser.add_argument("--sin-estructura", action="store_true", help="Omitir fragmentación y conectividad 2021")
    parser.add_argument("--distancia", type=float, default=500, help="Umbral entre parches en metros")
    parser.add_argument("--sin-mapas", action="store_true", help="Omitir mapas temáticos y análisis ripario")
    parser.add_argument("--max-minutos", type=int, default=45,
                        help="Tiempo máximo por subcuenca (la cuenca completa tiene el doble); 0 = sin límite")
    parser.add_argument("--sin-mapa-eri", action="store_true",
                        help="No generar la imagen del mapa ERI (la más lenta); el valor ERI se calcula igual")
    parser.add_argument("--solo-mapa-eri", action="store_true",
                        help="Solo generar la imagen ERI de los territorios que no la tienen (máx. 15 min cada uno)")
    parser.add_argument("--solo-entorno", action="store_true",
                        help="Solo (re)generar las capas del entorno de la cuenca (+25 km) para las rutas del simulador")
    parser.add_argument("--solo-mapas", action="store_true",
                        help="Solo (re)generar mapas y análisis ripario de los territorios ya calculados")
    parser.add_argument("--mapas-finos", action="store_true",
                        help="Rehacer en malla de 10 m los mapas de las subcuencas que aún tienen píxel grueso (> 10.5 m)")
    parser.add_argument("--solo-sinia", default="",
                        help="Solo agregar estos años SINIA de tres categorías a los territorios que no los tienen (p. ej. 2012)")
    parser.add_argument("--solo-capas", default="",
                        help="Solo (re)generar estas capas del mapa, separadas por comas (p. ej. sinia_2021_detalle)")
    args = parser.parse_args()

    datos = {"metodologia": METODOLOGIA_VERSION, "version_datos": VERSION_DATOS, "proyecto": os.environ["GEE_PROJECT_ID"],
             "umbral_conectividad_m": args.distancia, "procesamiento": metadatos_ejecucion(METODOLOGIA_VERSION, VERSION_DATOS), "capas_mapa": CAPAS, "codificacion_valores": CODIFICACION_VALORES, "territorios": {}, "errores": {}}
    # Se conservan siempre los territorios ya publicados para que el sitio no quede
    # incompleto durante una actualización parcial (p. ej. --limite 1). Los de una
    # versión anterior de datos se marcan como pendientes y se reemplazan al recalcularlos.
    if SALIDA.exists():
        previo = json.loads(SALIDA.read_text(encoding="utf-8"))
        datos["territorios"] = previo.get("territorios", {})
        # Un territorio con error en la ejecución anterior (p. ej. al guardar geometrías o mapas)
        # queda pendiente para reintentarlo, aunque sus indicadores ya estén guardados.
        for ident in previo.get("errores") or {}:
            if ident in datos["territorios"]:
                datos["territorios"][ident]["version_datos"] = -1
        if previo.get("version_datos") != VERSION_DATOS:
            for t in datos["territorios"].values():
                t.setdefault("version_datos", previo.get("version_datos") or 1)
        _recolorear_si_cambio(previo, datos)
    vigente = lambda t: (not args.rehacer and t.get("version_datos", VERSION_DATOS) == VERSION_DATOS
                         and t.get("metodologia", METODOLOGIA_VERSION) == METODOLOGIA_VERSION)

    if args.solo_mapa_eri:
        # Desde ERI-2026.2 el mapa y el valor ERI se calculan juntos con scripts/recalcular_eri.py.
        print("--solo-mapa-eri ya no se usa: ejecute scripts/recalcular_eri.py (modo «solo-eri»).")
        return 0

    if args.mapas_finos:
        _initialize_ee()
        ee.data.setDeadline(10 * 60 * 1000)
        objetivo = [t for t in _territorios() if t["id"] != "chcp" and t["id"] in datos["territorios"]
                    and _malla_gruesa(datos["territorios"][t["id"]].get("mapas"))]
        if args.limite:
            objetivo = objetivo[: args.limite]
        print(f"Malla fina pendiente en {len(objetivo)} subcuencas.", flush=True)
        for numero, territorio in enumerate(objetivo, 1):
            inicio = time.time()
            try:
                _limite_tiempo(60 * 60)
                estado = _mapas_finos(territorio, datos["territorios"][territorio["id"]])
            except (Exception, TiempoAgotado) as exc:
                estado = f"ERROR {exc}"
            finally:
                _limite_tiempo(0)
            print(f"[{numero}/{len(objetivo)}] {territorio['nombre']}: {estado} · {time.time() - inicio:.0f} s", flush=True)
            _guardar(datos)
        return 0

    if args.solo_entorno:
        _initialize_ee()
        _mapas_entorno(forzar=True)
        return 0

    if args.solo_sinia:
        # Agrega a cada territorio los productos SINIA de tres categorías que le faltan (p. ej. 2012),
        # sin tocar los ya guardados ni ningún otro indicador. Reanudable.
        anios = [int(a) for a in args.solo_sinia.split(",") if a.strip()]
        objetivo = [t for t in _territorios() if t["id"] in datos["territorios"]
                    and not set(anios) <= {p["year"] for p in datos["territorios"][t["id"]].get("sinia") or []}]
        if args.limite:
            objetivo = objetivo[: args.limite]
        print(f"SINIA {', '.join(map(str, anios))}: {len(objetivo)} territorios pendientes.", flush=True)
        if objetivo:
            _initialize_ee()
            ee.data.setDeadline(10 * 60 * 1000)
        for numero, territorio in enumerate(objetivo, 1):
            inicio = time.time()
            registro = datos["territorios"][territorio["id"]]
            try:
                faltan = [a for a in anios if a not in {p["year"] for p in registro.get("sinia") or []}]
                nuevo = run_sinia_coverages(SiniaCoverageRequest(area=AreaSelection(**territorio["area"]), years=faltan))["result"]
                registro["sinia"] = agregar_productos_sinia(registro.get("sinia") or [], nuevo["products"])
                estado = ", ".join(f"{p['year']}: {p['forest_pct']:.1f} % bosque" for p in nuevo["products"])
            except Exception as exc:  # noqa: BLE001
                estado = f"ERROR {exc}"
            print(f"[{numero}/{len(objetivo)}] {territorio['nombre']}: {estado} · {time.time() - inicio:.0f} s", flush=True)
            _guardar(datos)
        return 0

    if args.solo_capas:
        # Rehace solo las capas pedidas en la misma malla, sin tocar las demás ni los análisis.
        from chcp.gee.mapas_ficha import MAX_PIXELES_CUENCA, MAX_PIXELES_LADO
        _initialize_ee()
        capas = [c.strip() for c in args.solo_capas.split(",") if c.strip()]
        objetivo = [t for t in _territorios() if t["id"] in datos["territorios"] and datos["territorios"][t["id"]].get("mapas")]
        if not args.rehacer:
            # Reanudable: se saltan los territorios que ya tienen todas las capas pedidas.
            # También se rehace una capa de categorías con códigos que no existen a escala nativa
            # (mapas generados antes de la lectura por moda).
            tienen = lambda t: (set(capas) <= set(datos["territorios"][t["id"]]["mapas"].get("valores") or [])  # noqa: E731
                                and not any(capa_con_artefactos(t["id"], c) for c in capas))
            objetivo = [t for t in objetivo if not tienen(t)]
            print(f"{len(objetivo)} territorios sin {', '.join(capas)} o con artefactos.", flush=True)
        if args.limite:
            objetivo = objetivo[: args.limite]
        for numero, territorio in enumerate(objetivo, 1):
            inicio = time.time()
            registro = datos["territorios"][territorio["id"]]["mapas"]
            try:
                geometria, _ = resolve_area(AreaSelection(**territorio["area"]))
                nuevo = generar_mapas(geometria, DIR_MAPAS / territorio["id"], ee_module=ee, capas=capas,
                                      **_malla(territorio, registro))
                igual = lambda x, y: json.loads(json.dumps(x)) == json.loads(json.dumps(y))  # noqa: E731
                if not igual(nuevo["limites"], registro.get("limites")) or not igual(nuevo["dimensiones"], registro.get("dimensiones")):
                    raise RuntimeError("la malla no coincide con la de las demás capas")
                for clave in ("capas", "valores"):
                    registro[clave] = sorted(set(registro.get(clave) or []) | set(nuevo[clave]))
                errores = {k: v for k, v in (registro.get("errores") or {}).items() if k not in capas}
                errores.update(nuevo["errores"])
                registro["errores"] = errores
                estado = f"{len(nuevo['capas']) + len(nuevo['valores'])} archivos" + (f", errores {nuevo['errores']}" if nuevo["errores"] else "")
            except Exception as exc:  # noqa: BLE001
                estado = f"ERROR {exc}"
            print(f"[{numero}/{len(objetivo)}] {territorio['nombre']}: {estado} · {time.time() - inicio:.0f} s", flush=True)
            _guardar(datos)
        return 0

    if args.solo_mapas:
        _initialize_ee()
        objetivo = [t for t in _territorios() if t["id"] in datos["territorios"]]
        if args.limite:
            objetivo = objetivo[: args.limite]
        for numero, territorio in enumerate(objetivo, 1):
            inicio = time.time()
            try:
                _mapas_y_riparia(territorio, datos["territorios"][territorio["id"]])
                capas = datos["territorios"][territorio["id"]]["mapas"]["capas"]
                print(f"[{numero}/{len(objetivo)}] {territorio['nombre']}: {len(capas)} mapas · {time.time() - inicio:.0f} s")
            except Exception as exc:
                print(f"[{numero}/{len(objetivo)}] {territorio['nombre']}: ERROR {exc}")
            _guardar(datos)
        return 0

    if args.rehacer:
        for t in datos["territorios"].values():
            t["version_datos"] = -1  # pendiente, pero visible hasta que se recalcule
    inicio_ejecucion = datetime.now().isoformat(timespec="seconds")
    pendientes = [t for t in _territorios() if t["id"] not in datos["territorios"] or not vigente(datos["territorios"][t["id"]])]
    if args.limite:
        pendientes = pendientes[: args.limite]
    print(f"{len(datos['territorios'])} territorios ya calculados; {len(pendientes)} pendientes.")
    entorno = not args.sin_mapas and _falta_entorno()
    if pendientes or entorno:
        _initialize_ee()
        ee.data.setDeadline(10 * 60 * 1000)  # ninguna consulta individual espera más de 10 min
    if entorno:
        _mapas_entorno()  # una sola vez, antes de los territorios

    for numero, territorio in enumerate(pendientes, 1):
        inicio = time.time()
        etiqueta = f"[{numero}/{len(pendientes)}] {territorio['nombre']}"
        print(f"{etiqueta}: calculando…")
        try:
            if args.max_minutos:
                _limite_tiempo(args.max_minutos * 60 * (2 if territorio["id"] == "chcp" else 1))
            area = AreaSelection(**territorio["area"])
            estructura = None
            if territorio["id"] == "chcp" or args.sin_estructura:
                respuesta = run_ecological_evaluation(EcologicalEvaluationRequest(area=area))
                evaluacion = respuesta["result"]
            else:
                respuesta = run_integrated_evaluation(IntegratedEvaluationRequest(
                    area=area, maximum_distance_m=args.distancia, minimum_patch_area_ha=0,
                    selected_components=["ecological", "fragmentation", "connectivity"],
                ))
                evaluacion = respuesta["result"]["evaluation"]
                estructura = respuesta["result"]["structure"]
            sinia = run_sinia_coverages(SiniaCoverageRequest(area=area))["result"]
            # El ERI (ERI-2026.2) solo lo calcula scripts/recalcular_eri.py (modo «solo-eri»): aquí se
            # conserva el que ya tiene el territorio, para que recalcular los indicadores no lo cambie.
            eri = (datos["territorios"].get(territorio["id"]) or {}).get("eri") or {
                "clase": None, "lectura": "Pendiente: se calcula con el modo «solo-eri»."}
            datos["territorios"][territorio["id"]] = {"version_datos": VERSION_DATOS, **_compactar(
                territorio, evaluacion, estructura, respuesta.get("corridor_context") or {}, sinia, eri
            )}
            _guardar_geometrias(territorio["id"], estructura)
            print(f"    indicadores listos ({time.time() - inicio:.0f} s)", flush=True)
            if not args.sin_mapas:
                _mapas_y_riparia(territorio, datos["territorios"][territorio["id"]], sin_eri=args.sin_mapa_eri)
            datos["errores"].pop(territorio["id"], None)
            print(f"{etiqueta}: {evaluacion['score']} pts ({evaluacion['priority']}) · {time.time() - inicio:.0f} s")
        except (Exception, TiempoAgotado) as exc:  # se registra y se continúa con el siguiente territorio
            datos["errores"][territorio["id"]] = f"{type(exc).__name__}: {exc}"
            if territorio["id"] in datos["territorios"]:
                datos["territorios"][territorio["id"]]["version_datos"] = -1  # visible, pero se reintenta
            print(f"{etiqueta}: ERROR {exc}")
            traceback.print_exc(limit=1)
        finally:
            _limite_tiempo(0)
        _guardar(datos)

    _registrar(datos, inicio_ejecucion, len(pendientes))
    total = len(_territorios())
    print(f"Listo: {len(datos['territorios'])}/{total} territorios en {SALIDA}")
    if datos["errores"]:
        print(f"Con errores: {', '.join(datos['errores'])}. Vuelva a ejecutar para reintentarlos.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

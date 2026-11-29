"""Hectáreas de la preevaluación MT-2026.8 con Earth Engine (ventana común 2020–2025, píxel de 30 m).

Construye, en la malla de JRC TMF (30 m), una banda por fuente con cambio entre finales de 2020
y 2025, el bosque de 2020, el núcleo (JRC o Hansen dentro del bosque de 2020) y la parte
corroborada por Sentinel-2 (ESRI o NDVI en el mismo píxel). Después suma la superficie de cada
banda en el territorio. Las reglas y la clasificación están en
``chcp.nucleo.metodologia_mt2026_8``; aquí solo se mide.

No se ejecuta hasta que se renueve la cuota de Earth Engine (1 de diciembre de 2026).
"""
from __future__ import annotations

from typing import Any

from chcp.nucleo.metodologia_mt2026_8 import VENTANA

# Códigos JRC TMF cambio anual: 1 sin perturbar, 2 degradado, 3 deforestado.
JRC_SIN_PERTURBAR, JRC_DEGRADADO, JRC_DEFORESTADO = 1, 2, 3
ESRI_ARBOLES = 2


def imagen_ventana(geometria, ee) -> Any:
    """Imagen de bandas binarias (0/1) a 30 m para la ventana común."""
    from chcp.gee.analisis_complementario import _ndvi
    from chcp.gee.analisis_temporal import _estado_y_mascara_valida_ee
    from chcp.gee.evaluacion_ecologica import _hansen
    from chcp.nucleo.metodologia_indice import UMBRALES_INDICE

    ini, fin = VENTANA["inicio"], VENTANA["fin"]
    jrc_i, _ = _estado_y_mascara_valida_ee("jrc_tmf", ini, geometria, ee_module=ee)
    jrc_f, _ = _estado_y_mascara_valida_ee("jrc_tmf", fin, geometria, ee_module=ee)
    proy = jrc_f.projection()
    bosque_jrc = jrc_i.eq(JRC_SIN_PERTURBAR).Or(jrc_i.eq(JRC_DEGRADADO)).unmask(0)
    jrc_def = bosque_jrc.And(jrc_f.eq(JRC_DEFORESTADO)).unmask(0)
    jrc_deg = jrc_i.eq(JRC_SIN_PERTURBAR).And(jrc_f.eq(JRC_DEGRADADO)).unmask(0)
    jrc = jrc_def.Or(jrc_deg)
    jrc_acumulado = jrc_f.eq(JRC_DEGRADADO).Or(jrc_f.eq(JRC_DEFORESTADO)).unmask(0)

    post, _, base_2020 = _hansen(geometria, ee)  # pérdida 2021 en adelante; copa ≥ 30 % sin pérdida hasta 2020
    hansen = post.gt(0).unmask(0).reproject(crs=proy)
    bosque_hansen = base_2020.unmask(0).reproject(crs=proy)

    e_i, v_i = _estado_y_mascara_valida_ee("esri_lulc", ini, geometria, ee_module=ee)
    e_f, v_f = _estado_y_mascara_valida_ee("esri_lulc", fin, geometria, ee_module=ee)
    esri = (e_i.eq(ESRI_ARBOLES).And(e_f.neq(ESRI_ARBOLES)).And(v_i).And(v_f).unmask(0)
            .setDefaultProjection(e_i.projection())
            .reduceResolution(reducer=ee.Reducer.max(), bestEffort=True, maxPixels=1024).reproject(crs=proy).gt(0))

    def ndvi30(anio):  # media de los píxeles de 10 m en la celda de 30 m, como en la muestra de validación
        return _ndvi(anio, geometria, ee).reduceResolution(reducer=ee.Reducer.mean(), bestEffort=True,
                                                           maxPixels=64).reproject(crs=proy)

    n_i, n_f = ndvi30(ini), ndvi30(fin)
    ndvi = (n_i.gte(UMBRALES_INDICE["ndvi_vigor_inicial_minimo"])
            .And(n_f.subtract(n_i).lte(UMBRALES_INDICE["ndvi_delta_disminucion"])).unmask(0))

    bosque = bosque_jrc.Or(bosque_hansen)
    nucleo = bosque.And(jrc.Or(hansen))
    corroborada = nucleo.And(esri.Or(ndvi))
    return ee.Image.cat([
        bosque.rename("bosque_2020"), nucleo.rename("nucleo"), corroborada.rename("corroborada"),
        bosque.And(jrc).rename("jrc"), bosque.And(jrc_def).rename("jrc_deforestacion"),
        bosque.And(jrc_deg).rename("jrc_degradacion"), bosque.And(hansen).rename("hansen"),
        bosque.And(esri).rename("esri"), bosque.And(ndvi).rename("ndvi"),
        jrc_acumulado.rename("jrc_acumulado"),
    ]).clip(geometria)


def hectareas(geometria, ee, escala: int = 30) -> dict[str, float]:
    """Superficie (ha) de cada banda de ``imagen_ventana`` dentro de la geometría."""
    img = imagen_ventana(geometria, ee)
    area = img.multiply(ee.Image.pixelArea()).divide(10_000)
    r = area.reduceRegion(reducer=ee.Reducer.sum(), geometry=geometria, crs=img.select("nucleo").projection(),
                          scale=escala, maxPixels=1e10, tileScale=4).getInfo()
    return {k: float(v or 0.0) for k, v in r.items()}

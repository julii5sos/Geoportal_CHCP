"""Método MT-2026.8 de la preevaluación: señal en el mismo píxel, ventana común y tasa por bosque.

Este módulo no depende de Earth Engine. Define, en un único lugar, cómo se pasa de las
hectáreas que calcula ``chcp.gee.convergencia_ventana`` a la clase de prioridad.

Qué corrige respecto de MT-2026.7 (``metodologia_indice.py``, que sigue vigente hasta que
existan los datos de esta versión):

1. Señales en lugares distintos ya no suman. En 2026.7 cada fuente aporta puntos si supera su
   umbral en cualquier parte del territorio, aunque cada una lo haga en un sitio diferente. Aquí
   la superficie que cuenta se mide píxel a píxel (30 m).
2. Todas las fuentes miran el mismo periodo: de finales de 2020 a 2025. JRC acumulado desde 1990
   y GEDI dejan de puntuar y pasan a contexto.
3. La prioridad depende de la proporción del bosque de 2020 afectada por año, no de hectáreas
   sueltas: 5 ha no pesan igual en una finca que en una subcuenca.

Regla del núcleo, elegida con la muestra de validación y no a priori
(``scripts/comparar_reglas_convergencia.py``, ``docs/auditoria/REGLAS_CONVERGENCIA.md``): con los
496 puntos interpretados, exigir que una segunda fuente coincida en el mismo píxel no aumenta la
proporción de aciertos (73–83 % frente a 87 % de JRC o Hansen) y reduce la pérdida detectada del
45 % al 16–17 % (``docs/auditoria/REGLAS_CONVERGENCIA.md``). Por eso el núcleo es la señal Landsat (JRC o Hansen) y la
coincidencia con Sentinel-2 (ESRI o NDVI) se informa como grado de corroboración, sin cambiar la
clase. Los intervalos de esa comparación son amplios (hasta ± 32 puntos): la regla se revisa cuando
haya una muestra nueva o la segunda interpretación.

Alcance: la preevaluación prioriza visitas por evidencia satelital. No estima la superficie de
pérdida de bosque ni tiene una exactitud validada.
"""
from __future__ import annotations

METODOLOGIA_VERSION = "MT-2026.8-VENTANA-COMUN"

VENTANA = {"inicio": 2020, "fin": 2025, "anios": 5}

FUENTES_VENTANA = {
    "jrc": "JRC TMF: bosque en 2020 que en 2025 aparece deforestado o degradado (Landsat)",
    "hansen": "Hansen GFC: pérdida de copa arbórea 2021–2025 (Landsat)",
    "esri": "ESRI 10 m: árboles en 2020 que en 2025 son otra clase (Sentinel-2)",
    "ndvi": "NDVI Sentinel-2: vigor ≥ 0.4 en 2020 con caída ≤ −0.15 en 2025",
}

FUENTES_CONTEXTO = {
    "jrc_acumulado": "JRC TMF: deforestación y degradación acumuladas desde 1990 (historia del territorio)",
    "gedi": "GEDI: altura del dosel (estructura, sin fecha de cambio comparable)",
}

BOSQUE_2020 = ("Bosque al final de 2020: JRC TMF 2020 sin perturbar o degradado, o copa arbórea Hansen ≥ 30 % "
               "en 2000 sin pérdida hasta 2020. Se usa la unión para que ninguna señal del núcleo quede fuera "
               "del denominador.")

REGLA_NUCLEO = "píxel de 30 m dentro del bosque de 2020 con señal JRC o Hansen en la ventana"
REGLA_CORROBORADA = "píxel del núcleo donde además ESRI o NDVI marcan cambio en el mismo píxel"

# Cortes de la tasa anual (% del bosque de 2020 por año). Provisionales: se revisan con los datos
# de diciembre de 2026 y el análisis de sensibilidad antes de publicar la versión.
CORTES_TASA = {"alta": 0.5, "media": 0.2}
# Superficie mínima del núcleo para considerar que hay señal: 2 píxeles de 30 m (igual que el
# umbral de Hansen en MT-2026.7). Evita que un píxel aislado clasifique un territorio.
NUCLEO_MINIMO_HA = 0.18
# Con menos bosque que esto la tasa es inestable (un píxel cambia mucho el porcentaje).
BOSQUE_MINIMO_HA = 5.0

REGLAS_PRIORIDAD = {
    "alta": f"tasa ≥ {CORTES_TASA['alta']} % del bosque de 2020 por año",
    "media": f"tasa ≥ {CORTES_TASA['media']} % y < {CORTES_TASA['alta']} %",
    "preventiva": f"núcleo ≥ {NUCLEO_MINIMO_HA} ha y tasa < {CORTES_TASA['media']} %",
    "baja": f"núcleo < {NUCLEO_MINIMO_HA} ha",
}


def tasa_anual_pct(nucleo_ha: float, bosque_2020_ha: float, anios: int = VENTANA["anios"]) -> float | None:
    """Porcentaje del bosque de 2020 con señal por año. None si no hay bosque."""
    if bosque_2020_ha is None or bosque_2020_ha <= 0:
        return None
    return max(0.0, float(nucleo_ha)) / float(bosque_2020_ha) / anios * 100.0


def clasificar(nucleo_ha: float, bosque_2020_ha: float, cortes: dict | None = None,
               nucleo_minimo_ha: float = NUCLEO_MINIMO_HA) -> str:
    """Clase de prioridad a partir de la superficie con señal y del bosque de 2020."""
    c = cortes or CORTES_TASA
    if nucleo_ha is None or nucleo_ha < nucleo_minimo_ha:
        return "Baja"
    tasa = tasa_anual_pct(nucleo_ha, bosque_2020_ha)
    if tasa is None:
        return "Preventiva"
    if tasa >= c["alta"]:
        return "Alta"
    if tasa >= c["media"]:
        return "Media"
    return "Preventiva"


def evaluar(hectareas: dict) -> dict:
    """Resultado completo de un territorio a partir de las hectáreas de Earth Engine.

    ``hectareas`` necesita ``bosque_2020``, ``nucleo`` y ``corroborada``; las fuentes por separado
    (``jrc``, ``hansen``, ``esri``, ``ndvi``) y el contexto son opcionales y solo se informan.
    """
    bosque = float(hectareas.get("bosque_2020") or 0.0)
    nucleo = float(hectareas.get("nucleo") or 0.0)
    corroborada = min(float(hectareas.get("corroborada") or 0.0), nucleo)
    tasa = tasa_anual_pct(nucleo, bosque)
    avisos = []
    if 0 < bosque < BOSQUE_MINIMO_HA:
        avisos.append(f"Hay menos de {BOSQUE_MINIMO_HA:g} ha de bosque en 2020: la tasa es poco estable.")
    if bosque <= 0:
        avisos.append("No hay bosque en 2020 en este territorio según las fuentes.")
    return {
        "metodologia": METODOLOGIA_VERSION,
        "ventana": f"{VENTANA['inicio']}–{VENTANA['fin']}",
        "bosque_2020_ha": round(bosque, 2),
        "nucleo_ha": round(nucleo, 2),
        "corroborada_ha": round(corroborada, 2),
        "corroboracion_pct": round(corroborada / nucleo * 100, 1) if nucleo > 0 else None,
        "tasa_anual_pct": None if tasa is None else round(tasa, 3),
        "prioridad": clasificar(nucleo, bosque),
        "fuentes_ha": {k: round(float(hectareas[k]), 2) for k in FUENTES_VENTANA if hectareas.get(k) is not None},
        "contexto_ha": {k: round(float(hectareas[k]), 2) for k in FUENTES_CONTEXTO if hectareas.get(k) is not None},
        "avisos": avisos,
    }


# ---------------------------------------------------------------------------
# Prioridad de visita con corredores (subcuencas y cuenca).
# ---------------------------------------------------------------------------
# Se reutiliza el aporte de corredor de MT-2026.7 (``metodologia_indice.prioridad_integrada_visita``:
# proporción del área en corredores publicados, más 0.5 si toca el Corredor Mesoamericano, hasta 1.5).
# La clase por tasa no cambia; el corredor solo sube a «Muy alta» lo que ya es Alta.
APORTE_CORREDOR_MUY_ALTA = 1.0


def prioridad_visita(clase: str, aporte_corredor: float | None) -> str:
    """«Muy alta» si la clase por tasa es Alta y el aporte del corredor es ≥ 1; si no, la misma clase."""
    if clase == "Alta" and (aporte_corredor or 0) >= APORTE_CORREDOR_MUY_ALTA:
        return "Muy alta"
    return clase


# ---------------------------------------------------------------------------
# Polígonos dibujados o subidos (fincas): misma medición, otra pregunta.
# ---------------------------------------------------------------------------
# En una finca la tasa es inestable (un píxel de 0.09 ha en 3 ha de bosque son 0.6 %/año), así que
# la clase no sale de la tasa sola: se informan las hectáreas con señal y, si hay bosque suficiente,
# se compara la tasa de la finca con la de su subcuenca.
VECES_SUBCUENCA_ALTA = 1.0


def clasificar_poligono(nucleo_ha: float, bosque_2020_ha: float, tasa_subcuenca_pct: float | None) -> dict:
    """Prioridad de un polígono, en la misma escala que las subcuencas (Alta, Media, Preventiva, Baja).

    - Baja: sin señal (núcleo < NUCLEO_MINIMO_HA).
    - Alta: hay señal y la tasa del polígono supera la de su subcuenca.
    - Media: hay señal y la tasa es igual o menor que la de su subcuenca.
    - Preventiva: hay señal pero el bosque es menor que BOSQUE_MINIMO_HA (o falta la tasa de la
      subcuenca), así que no se compara.
    """
    tasa = tasa_anual_pct(nucleo_ha, bosque_2020_ha)
    if nucleo_ha is None or nucleo_ha < NUCLEO_MINIMO_HA:
        clase = "Baja"
    elif tasa is None or bosque_2020_ha < BOSQUE_MINIMO_HA or tasa_subcuenca_pct is None:
        clase = "Preventiva"
    elif tasa_subcuenca_pct <= 0 or tasa > tasa_subcuenca_pct * VECES_SUBCUENCA_ALTA:
        clase = "Alta"
    else:
        clase = "Media"
    veces = None if (tasa is None or not tasa_subcuenca_pct) else tasa / tasa_subcuenca_pct
    return {"clase": clase, "tasa_anual_pct": tasa, "veces_subcuenca": veces}


def prioridad_visita_poligono(clase: str, aporte_corredor: float | None) -> str:
    """Igual que en las subcuencas: «Muy alta» si el polígono es Alta y su aporte de corredor es ≥ 1."""
    return prioridad_visita(clase, aporte_corredor)


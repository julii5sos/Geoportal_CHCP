"""Tipo de procesamiento y trazabilidad de cada resultado (auditoría D).

* **A — Calculado con Earth Engine**: el backend ejecuta Earth Engine al momento de la solicitud.
* **B — Precalculado con Earth Engine**: generado antes por un proceso reproducible (GitHub Actions).
* **C — Estimación local derivada**: calculada en el navegador a partir de mapas de valores
  precalculados (tipo B); hereda su fecha y su resolución.

El tipo indica la procedencia, no la exactitud: la exactitud depende de la fuente, la
resolución, la máscara y el algoritmo, y solo una validación independiente la cuantifica.
"""

from __future__ import annotations

import os
import subprocess
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

TIPOS = {
    "A": "Calculado con Earth Engine en el momento de la solicitud",
    "B": "Precalculado con Earth Engine (proceso reproducible)",
    "C": "Estimación local derivada en el navegador a partir de resultados precalculados",
}

FUENTES = [
    {"fuente": "JRC TMF (Annual Changes v1_2024)", "periodo": "estado a diciembre 2025; serie 2020–2025", "resolucion_m": 30},
    {"fuente": "Hansen Global Forest Change", "periodo": "pérdida 2021–2025", "resolucion_m": 30},
    {"fuente": "ESRI 10 m Annual LULC", "periodo": "2017 y 2024", "resolucion_m": 10},
    {"fuente": "Sentinel-2 SR armonizado (NDVI)", "periodo": "medianas 2020 y 2025", "resolucion_m": 10},
    {"fuente": "GEDI altura de dosel (Open Foris)", "periodo": "compuesto", "resolucion_m": 30},
    {"fuente": "SINIA–MiAMBIENTE (assets del proyecto geoportal-513817)", "periodo": "2012, 2019, 2021, 2023", "resolucion_m": "5–20"},
    {"fuente": "Almanaque Azul (corredores y puntos críticos)", "periodo": "publicación vigente", "resolucion_m": "vector"},
]


def version_codigo() -> str:
    sha = os.environ.get("GITHUB_SHA")
    if sha:
        return sha[:12]
    try:
        return subprocess.run(["git", "rev-parse", "--short=12", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    except Exception:  # noqa: BLE001
        return "no registrada"


def metadatos_ejecucion(metodologia: str, version_datos: int) -> dict[str, Any]:
    return {
        "tipo": "B", "descripcion": TIPOS["B"],
        "fecha_procesamiento": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "version_codigo": version_codigo(),
        "workflow_run": os.environ.get("GITHUB_RUN_ID"),
        "repositorio": os.environ.get("GITHUB_REPOSITORY"),
        "metodologia": metodologia, "version_datos": version_datos,
        "proyecto_gee": os.environ.get("GEE_PROJECT_ID", "geoportal-513817"),
        "fuentes": FUENTES,
    }


def estado_actualizacion(datos: dict[str, Any]) -> dict[str, Any]:
    """Resume si todos los territorios provienen de la misma versión y ejecución."""
    territorios = datos.get("territorios") or {}
    vigente = datos.get("version_datos")
    versiones = Counter(str(t.get("version_datos", "1")) for t in territorios.values())
    errores = datos.get("errores") or {}
    completa = len(versiones) == 1 and str(vigente) in versiones and not errores
    return {
        "completa": completa,
        "territorios": len(territorios),
        "por_version": dict(versiones),
        "con_error": sorted(errores),
        "lectura": ("Todos los territorios provienen de la misma versión de datos." if completa else
                    "Actualización parcial: hay territorios de versiones distintas o con error; "
                    "cada ficha indica la versión y la fecha de su propio cálculo."),
    }


def leyenda_sinia_2021_detalle() -> list[dict[str, Any]]:
    """Códigos del raster SINIA 2021 detallado con su categoría, color, grupo y estado."""
    from chcp.catalogos.leyendas_sinia import leyenda

    return [
        {"codigo": int(f["codigo"]), "categoria": f["categoria"], "color": f.get("color"),
         "grupo": f.get("grupo_derivado"), "verificada": f.get("estado") == "verificada_espacialmente",
         "estado": f.get("estado"), "descripcion": f.get("descripcion") or ""}
        for f in leyenda("2021_detallado")
    ]


def enriquecer_estadisticas(datos: dict[str, Any], dir_subcuencas: Any = None) -> dict[str, Any]:
    """Agrega trazabilidad e indicadores experimentales al servir el panel (sin tocar el archivo).

    Si se indica ``dir_subcuencas``, marca ``red_disponible`` en cada territorio según exista
    su red de parches precalculada (la usa el simulador de restauración).
    """
    from chcp.nucleo.indicadores_relativos import bloque_publicable

    salida = dict(datos)
    proc = dict(datos.get("procesamiento") or {})
    proc.setdefault("tipo", "B")
    proc.setdefault("descripcion", TIPOS["B"])
    proc.setdefault("fecha_procesamiento", datos.get("generado"))
    proc.setdefault("version_codigo", "no registrada (datos anteriores al registro de versiones)")
    proc.setdefault("metodologia", datos.get("metodologia"))
    proc.setdefault("fuentes", FUENTES)
    salida["procesamiento"] = proc
    salida["estado_actualizacion"] = estado_actualizacion(datos)
    cuenca = (datos.get("territorios") or {}).get("chcp")
    territorios = {}
    for clave, t in (datos.get("territorios") or {}).items():
        t2 = dict(t)
        t2.setdefault("version_datos", 1)
        if dir_subcuencas is not None:
            t2["red_disponible"] = (Path(dir_subcuencas) / f"{clave}.json").exists()
        try:
            t2["indicadores_relativos"] = bloque_publicable(t, cuenca if clave != "chcp" else None)
        except Exception:  # noqa: BLE001
            t2["indicadores_relativos"] = None
        territorios[clave] = t2
    salida["territorios"] = territorios
    anadir_mt2026_8(salida, Path(dir_subcuencas).parent if dir_subcuencas is not None else None)
    salida.setdefault("leyendas_valores", {})["sinia_2021_detalle"] = leyenda_sinia_2021_detalle()
    return salida


def anadir_mt2026_8(salida: dict[str, Any], dir_datos: Any) -> None:
    """Añade a cada territorio el resultado MT-2026.8 (``data/preevaluacion_mt2026_8.json``) y la
    versión activa de la preevaluación (``data/metodologia_activa.json``; MT-2026.7 si no existe).

    La web muestra MT-2026.8 solo cuando la versión activa lo dice: los resultados se pueden
    calcular y revisar antes de cambiar lo que ve el público."""
    import json

    from chcp.nucleo import metodologia_mt2026_8 as mt

    activa = {"version": "MT-2026.7"}
    if dir_datos is None:
        salida["metodologia_activa"] = activa
        return
    base = Path(dir_datos)
    try:
        activa = json.loads((base / "metodologia_activa.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        pass
    salida["metodologia_activa"] = activa
    if activa.get("version") == "MT-2026.8":
        # La preevaluación que se muestra es MT-2026.8; el resto de indicadores no depende de la versión.
        salida["metodologia_anterior"] = salida.get("metodologia")
        salida["metodologia"] = mt.METODOLOGIA_VERSION
        salida["procesamiento"] = {**(salida.get("procesamiento") or {}), "metodologia": mt.METODOLOGIA_VERSION}
    try:
        mt8 = json.loads((base / "preevaluacion_mt2026_8.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return
    salida["mt2026_8"] = {k: mt8.get(k) for k in ("metodologia", "ventana", "bosque_2020", "regla_nucleo", "regla_corroborada",
                                                   "reglas_prioridad", "alcance", "generado")}
    for clave, t in salida["territorios"].items():
        r = (mt8.get("territorios") or {}).get(clave)
        if not r:
            continue
        # Aporte del corredor de MT-2026.7 (puntaje de visita − puntaje de cambios); no depende de la señal.
        p7 = t.get("preevaluacion") or {}
        aporte = round(p7["puntaje_visita"] - p7["puntaje"], 2) if p7.get("puntaje_visita") is not None and p7.get("puntaje") is not None else None
        t["mt2026_8"] = {**{k: v for k, v in r.items() if k != "sitios"}, "aporte_corredor": aporte,
                         "prioridad_visita": mt.prioridad_visita(r.get("prioridad"), aporte)}
        # Con MT-2026.8 activa, los sitios de campo salen de la pérdida 2020–2025 (scripts/sitios_mt2026_8.py).
        if activa.get("version") == "MT-2026.8" and r.get("sitios") is not None:
            t["sitios_mt2026_7"] = t.get("sitios")
            t["sitios"] = r["sitios"]
            t["sitios_metodo"] = "MT-2026.8"


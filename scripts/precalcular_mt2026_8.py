"""Precalcula la preevaluación MT-2026.8 de la cuenca y de cada subcuenca.

Uso (en GitHub Actions, desde el 1 de diciembre de 2026):
    python scripts/precalcular_mt2026_8.py            # todos los territorios
    python scripts/precalcular_mt2026_8.py --solo chcp # uno, para probar

Guarda ``data/preevaluacion_mt2026_8.json``. No toca ``estadisticas_territoriales.json`` ni la
interfaz: la web sigue con MT-2026.7 hasta que estos datos se revisen y se decida el cambio.
Al final imprime la comparación de clases con MT-2026.7.
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
for p in (RAIZ, RAIZ / "scripts"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

from chcp.nucleo import metodologia_mt2026_8 as mt  # noqa: E402

SALIDA = RAIZ / "data" / "preevaluacion_mt2026_8.json"
ANTERIOR = RAIZ / "data" / "estadisticas_territoriales.json"


def comparar_con_anterior(territorios: dict) -> list[tuple[str, str, str]]:
    """(id, clase 2026.7, clase 2026.8) de los territorios que existen en los dos archivos."""
    if not ANTERIOR.exists():
        return []
    previo = json.loads(ANTERIOR.read_text(encoding="utf-8")).get("territorios", {})
    filas = []
    for tid, nuevo in territorios.items():
        viejo = previo.get(tid) if isinstance(previo, dict) else None
        clase = ((viejo or {}).get("preevaluacion") or {}).get("prioridad") if isinstance(viejo, dict) else None
        filas.append((tid, clase or "—", nuevo["prioridad"]))
    return filas


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--solo", help="id de un territorio")
    args = ap.parse_args()

    import ee
    from chcp.gee.convergencia_ventana import hectareas
    from chcp.gee.gee_config import desactivar_teselas
    from precalcular_panel import _territorios
    from webapp.models import AreaSelection
    from webapp.service import _initialize_ee, resolve_area

    desactivar_teselas(ee)
    _initialize_ee()
    datos = json.loads(SALIDA.read_text(encoding="utf-8")) if SALIDA.exists() else {}
    territorios = datos.get("territorios", {})
    errores = {}
    for t in _territorios():
        if args.solo and t["id"] != args.solo:
            continue
        try:
            geojson, _ = resolve_area(AreaSelection(**t["area"]))
            geom = ee.Geometry(geojson, proj="EPSG:4326", geodesic=False)
            r = mt.evaluar(hectareas(geom, ee))
            territorios[t["id"]] = {"nombre": t["nombre"], **r}
            print(f"{t['nombre']}: {r['prioridad']} ({r['tasa_anual_pct']} %/año, núcleo {r['nucleo_ha']} ha)", flush=True)
        except Exception as exc:  # noqa: BLE001 — se registra y se sigue con el resto
            errores[t["id"]] = str(exc)[:300]
            print(f"{t['nombre']}: ERROR {exc}", flush=True)
    salida = {
        "metodologia": mt.METODOLOGIA_VERSION, "ventana": mt.VENTANA, "bosque_2020": mt.BOSQUE_2020,
        "regla_nucleo": mt.REGLA_NUCLEO, "regla_corroborada": mt.REGLA_CORROBORADA,
        "reglas_prioridad": mt.REGLAS_PRIORIDAD, "proyecto": "geoportal-513817",
        "alcance": "Priorización por evidencia satelital para orientar la verificación de campo. "
                   "No estima la superficie de pérdida de bosque ni tiene una exactitud validada.",
        "territorios": territorios, "errores": errores, "generado": datetime.now().isoformat(timespec="seconds"),
    }
    SALIDA.write_text(json.dumps(salida, ensure_ascii=False, indent=1), encoding="utf-8")
    cambios = [f for f in comparar_con_anterior(territorios) if f[1] != f[2]]
    print(f"\n{len(territorios)} territorios, {len(errores)} errores; {len(cambios)} cambian de clase respecto de MT-2026.7")
    for tid, a, b in cambios:
        print(f"  {tid}: {a} → {b}")
    return 1 if errores and not territorios else 0


if __name__ == "__main__":
    raise SystemExit(main())

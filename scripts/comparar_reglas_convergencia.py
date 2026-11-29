"""Compara reglas de convergencia de fuentes con la muestra de validación ya interpretada.

Uso:
    python scripts/comparar_reglas_convergencia.py
    python scripts/comparar_reglas_convergencia.py --markdown docs/auditoria/REGLAS_CONVERGENCIA.md

Sin Earth Engine. Usa el valor de cada fuente en los 494 puntos interpretados
(``fuentes_puntos.csv``) y los estimadores de Stehman (2014) para muestreo estratificado,
igual que ``exactitud_por_fuente.py``. Sirve para elegir, con datos y no a priori, qué regla
de «coincidencia en el mismo píxel» usa la preevaluación MT-2026.8.

Cada regla se evalúa como un mapa binario de pérdida o degradación 2021–2025:
- exactitud del usuario: de lo que la regla marca, qué parte es pérdida real;
- exactitud del productor: de la pérdida real, qué parte marca la regla;
- F1: equilibrio entre las dos (media armónica).
"""
from __future__ import annotations

import argparse
import csv
import json
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
for p in (RAIZ, RAIZ / "scripts"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

from chcp.nucleo.validacion import exactitud_binaria_estratificada  # noqa: E402

CARPETA = RAIZ / "data" / "validacion" / "senal_perdida"

# L = Landsat (JRC o Hansen); S = Sentinel-2 (ESRI o NDVI).
REGLAS = {
    "dos_de_tres": ("≥ 2 de JRC, Hansen y ESRI (mapa actual)", lambda s: s["jrc"] + s["hansen"] + s["esri"] >= 2),
    "landsat_y_sentinel": ("Landsat y Sentinel-2 en el mismo píxel: (JRC o Hansen) y (ESRI o NDVI)",
                           lambda s: (s["jrc"] or s["hansen"]) and (s["esri"] or s["ndvi"])),
    "hansen": ("Solo Hansen", lambda s: s["hansen"]),
    "hansen_confirmado": ("Hansen y al menos otra fuente", lambda s: s["hansen"] and (s["jrc"] or s["esri"] or s["ndvi"])),
    "landsat": ("JRC o Hansen", lambda s: s["jrc"] or s["hansen"]),
    "dos_de_cuatro": ("≥ 2 de JRC, Hansen, ESRI y NDVI", lambda s: s["jrc"] + s["hansen"] + s["esri"] + s["ndvi"] >= 2),
}


def filas_muestra() -> tuple[list, dict]:
    from evaluar_validacion import referencias_finales  # noqa: PLC0415

    diseno = json.loads((CARPETA / "diseno.json").read_text(encoding="utf-8"))
    areas = {int(k): float(v) for k, v in diseno["areas_ha"].items()}
    perdida = next(c["codigo"] for c in diseno["leyenda"] if c["clave"] == "perdida")
    with (CARPETA / "estratos.csv").open(encoding="utf-8") as f:
        estrato = {x["id"]: int(x["clase_mapa"]) for x in csv.DictReader(f)}
    with (CARPETA / "fuentes_puntos.csv").open(encoding="utf-8") as f:
        fuentes = {x["id"]: x for x in csv.DictReader(f)}
    filas = []
    for pid, ref in referencias_finales(CARPETA).items():
        v = fuentes.get(pid)
        if pid not in estrato or not v:
            continue
        s = {k: int(float(v[k]) > 0) for k in ("jrc", "hansen", "esri", "ndvi")}
        filas.append((estrato[pid], s, int(ref == perdida)))
    return filas, areas


def comparar() -> list[dict]:
    filas, areas = filas_muestra()
    salida = []
    for clave, (nombre, regla) in REGLAS.items():
        r = exactitud_binaria_estratificada([(h, int(bool(regla(s))), ref) for h, s, ref in filas], areas)
        u, p = r["exactitud_usuario"], r["exactitud_productor"]
        salida.append({"clave": clave, "regla": nombre, "n": len(filas), "alertas_en_muestra": r["alertas_en_muestra"],
                       "usuario": u, "usuario_ic": r["exactitud_usuario_ic"], "productor": p, "productor_ic": r["exactitud_productor_ic"],
                       "f1": (2 * u * p / (u + p)) if (u and p) else 0.0, "area_mapa": r["area_mapa"]})
    return salida


def markdown(filas: list[dict]) -> str:
    pc = lambda x: f"{x * 100:.0f} %"  # noqa: E731
    lin = ["# Reglas de convergencia evaluadas con la muestra de validación", "",
           f"Generado con `python scripts/comparar_reglas_convergencia.py --markdown`. {filas[0]['n']} puntos interpretados,",
           "estimadores de Stehman (2014), intervalos de confianza del 95 %. «Pérdida» es la clase de referencia",
           "«pérdida o degradación 2021–2025».", "",
           "| Regla | De lo que marca, es pérdida (usuario) | De la pérdida real, marca (productor) | F1 | Superficie marcada |",
           "|---|---|---|---|---|"]
    for f in filas:
        lin.append(f"| {f['regla']} | {pc(f['usuario'])} ± {pc(f['usuario_ic'])} | {pc(f['productor'])} ± {pc(f['productor_ic'])} | "
                   f"{f['f1']:.2f} | {f['area_mapa']:,.0f} ha |")
    return "\n".join(lin) + "\n"


def main() -> int:
    a = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    a.add_argument("--markdown", type=Path)
    args = a.parse_args()
    filas = comparar()
    texto = markdown(filas)
    if args.markdown:
        args.markdown.write_text(texto, encoding="utf-8")
    print(texto)
    return 0


if __name__ == "__main__":
    sys.exit(main())

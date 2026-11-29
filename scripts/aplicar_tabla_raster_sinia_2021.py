"""Colores oficiales de la cobertura SINIA 2021 detallada desde la tabla de atributos del ráster oficial.

El ráster oficial de MiAMBIENTE (CoberturaBocosaUsoSuelo_2021_25k.tif) trae una tabla de atributos
(.vat.dbf) con el código, el nombre y el color RGB de las 33 clases. Copiada en
``docs/auditoria/datos/B_2021_tabla_raster_oficial.csv``.

El 2026-11-29 se comparó píxel a píxel el ráster que usa el geoportal (asset
SINIA_2021_USO_SUELO_RASTER10M exportado de Earth Engine) con el ráster oficial: coinciden en el
100 % de los píxeles de la cuenca y de un rectángulo de 618 000 ha alrededor. En la cuenca solo
aparecen 18 códigos; los otros 15 tienen 0 píxeles.

Este script pone el color oficial a los códigos que aún usaban la paleta propia del geoportal y
anota el nombre que trae la tabla. No cambia ningún código ni ninguna superficie. Idempotente.

    python scripts/aplicar_tabla_raster_sinia_2021.py
"""
from __future__ import annotations

import csv
import json
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
LEYENDAS = RAIZ / "data" / "leyendas_sinia.json"
TABLA = RAIZ / "docs" / "auditoria" / "datos" / "B_2021_tabla_raster_oficial.csv"
FUENTE = "MiAMBIENTE · tabla de atributos del ráster oficial CoberturaBocosaUsoSuelo_2021_25k.tif"
PRESENCIA = ("Ausente en la cuenca: 0 píxeles en la comparación píxel a píxel del asset con el ráster "
             "oficial (2026-11-29, coincidencia 100 %).")
CUENCA = {1, 2, 3, 7, 8, 9, 10, 11, 12, 14, 23, 24, 25, 26, 27, 28, 29, 30}


def main() -> int:
    with TABLA.open(encoding="utf-8") as f:
        tabla = {int(r["codigo"]): r for r in csv.DictReader(f)}
    datos = json.loads(LEYENDAS.read_text(encoding="utf-8"))
    datos["fuentes_color"]["MiAMBIENTE"] = ("Color oficial: simbología del servicio de MiAMBIENTE o tabla de "
                                            "atributos del ráster oficial.")
    cambios = 0
    for fila in datos["leyendas"]["2021_detallado"]:
        c = int(fila["codigo"])
        r = tabla[c]
        fila["nombre_tabla_raster_oficial"] = r["nombre"]
        if fila["fuente_color"] == "propuesta_geoportal" or fila["color"].upper() != r["color"]:
            fila["color"] = r["color"]
            fila["fuente_color"] = FUENTE
            cambios += 1
        if c not in CUENCA:
            fila["presencia_cuenca"] = PRESENCIA
    LEYENDAS.write_text(json.dumps(datos, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"{cambios} colores cambiados a los oficiales")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

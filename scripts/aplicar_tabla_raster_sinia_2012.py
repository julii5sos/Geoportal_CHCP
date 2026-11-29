"""Colores oficiales de la cobertura SINIA 2012 desde la tabla de atributos de los rásteres oficiales.

El servicio de MiAMBIENTE publica la capa 2012 como ráster sin simbología propia: el color de cada
clase viene de su tabla de atributos (campos Red, Green y Blue). Las tablas de los rásteres oficiales
Cobertura_Boscosa_Uso_Suelo_2012_50k.tif (32 clases) y Cobertura_Boscosa_2012_50k.tif (bosque y no
bosque) están copiadas en ``docs/auditoria/datos/B_2012_tabla_raster_oficial.csv``.

Regla: se pone el color oficial solo cuando el nombre que el geoportal da al código es el mismo que
trae la tabla oficial para ese código. Los códigos marcados como discrepantes con el servicio no se
tocan: se anota el nombre y el color de la tabla para resolverlos con el cruce píxel a píxel. No
cambia ningún código ni ninguna superficie. Idempotente.

    python scripts/aplicar_tabla_raster_sinia_2012.py
"""
from __future__ import annotations

import csv
import json
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
LEYENDAS = RAIZ / "data" / "leyendas_sinia.json"
TABLA = RAIZ / "docs" / "auditoria" / "datos" / "B_2012_tabla_raster_oficial.csv"
FUENTE = {
    "2012_detallado": "MiAMBIENTE, tabla de atributos del ráster oficial Cobertura_Boscosa_Uso_Suelo_2012_50k.tif",
    "2012_binario": "MiAMBIENTE, tabla de atributos del ráster oficial Cobertura_Boscosa_2012_50k.tif",
}
norm = lambda s: " ".join(str(s or "").lower().split())


def main() -> int:
    tabla: dict[str, dict[int, dict]] = {}
    with TABLA.open(encoding="utf-8") as f:
        for r in csv.DictReader(f):
            tabla.setdefault(r["producto"], {})[int(r["codigo"])] = r
    datos = json.loads(LEYENDAS.read_text(encoding="utf-8"))
    cambios = pendientes = 0
    for prod, filas in tabla.items():
        for fila in datos["leyendas"][prod]:
            r = filas.get(int(fila["codigo"]))
            if not r:
                continue
            fila["nombre_tabla_raster_oficial"] = r["nombre"]
            if fila.get("estado") == "discrepante_con_servicio" or norm(fila["categoria"]) != norm(r["nombre"]):
                fila["color_tabla_raster_oficial"] = r["color"]
                pendientes += 1
                continue
            fila.pop("color_tabla_raster_oficial", None)
            if fila["color"].upper() != r["color"] or fila.get("fuente_color") == "propuesta_geoportal":
                fila["color"] = r["color"]
                fila["fuente_color"] = FUENTE[prod]
                cambios += 1
    LEYENDAS.write_text(json.dumps(datos, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"{cambios} colores puestos de la tabla oficial; {pendientes} códigos esperan el cruce píxel a píxel")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

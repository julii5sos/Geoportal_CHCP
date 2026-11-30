"""Verifica los códigos SINIA 2012 detallados con el mapa leído por moda.

Con los mapas rehechos por moda (2026-11-30) se volvió a cruzar cada código del mapa de 34 m con el
ráster oficial (``docs/auditoria/datos/B_2012_cruce_mapa_moda_vs_raster_oficial.csv``). Todos los
códigos presentes coinciden entre el 95 % y el 100 %. Los que aún no estaban verificados (7, 11 y 22)
pasan a «verificada_espacialmente» con el nombre de la tabla oficial, si coinciden en al menos el
90 % de al menos 10 puntos. Idempotente.

    python scripts/aplicar_cruce_moda_sinia_2012.py
"""
from __future__ import annotations

import csv
import json
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
LEYENDAS = RAIZ / "data" / "leyendas_sinia.json"
CRUCE = RAIZ / "docs" / "auditoria" / "datos" / "B_2012_cruce_mapa_moda_vs_raster_oficial.csv"
MINIMO_PCT, MINIMO_PUNTOS = 90.0, 10


def main() -> int:
    cruce = {int(r["codigo"]): r for r in csv.DictReader(CRUCE.open(encoding="utf-8"))}
    datos = json.loads(LEYENDAS.read_text(encoding="utf-8"))
    cambios = 0
    for fila in datos["leyendas"]["2012_detallado"]:
        r = cruce.get(fila["codigo"])
        if not r or fila["estado"] == "verificada_espacialmente":
            continue
        pct, n = float(r["mismo_codigo_pct"]), int(r["puntos"])
        if pct < MINIMO_PCT or n < MINIMO_PUNTOS:
            continue
        fila.update({
            "categoria": r["nombre_tabla_oficial"], "estado": "verificada_espacialmente",
            "fuente_correspondencia": f"Cruce píxel a píxel del mapa del geoportal (lectura por moda) con el ráster oficial "
                                      f"Cobertura_Boscosa_Uso_Suelo_2012_50k.tif, {pct} % de {n} puntos (2026-11-30)",
            "evidencia": {"puntos": n, "acuerdo_pct": pct},
        })
        fila.pop("presencia_cuenca", None)
        cambios += 1
    LEYENDAS.write_text(json.dumps(datos, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"{cambios} códigos de 2012 verificados con el cruce por moda")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

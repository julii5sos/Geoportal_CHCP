"""Anota en la leyenda SINIA qué códigos no tienen superficie en la cuenca.

Lee las superficies a escala nativa de ``data/coberturas/estadisticas/chcp.json`` y, en cada
producto, marca con ``presencia_cuenca`` («Ausente en la cuenca…») los códigos con 0 ha. La página
Coberturas los agrupa aparte, cerrados, para que la leyenda muestre primero lo que sí hay. No cambia
nombres, colores ni estados. Respeta las anotaciones que ya existen (p. ej. las del cruce píxel a
píxel). Idempotente.

    python scripts/marcar_presencia_cuenca.py
"""
from __future__ import annotations

import json
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
LEYENDAS = RAIZ / "data" / "leyendas_sinia.json"
ESTADISTICAS = RAIZ / "data" / "coberturas" / "estadisticas" / "chcp.json"
TEXTO = "Ausente en la cuenca: 0 ha a escala nativa en las superficies precalculadas."


def main() -> int:
    datos = json.loads(LEYENDAS.read_text(encoding="utf-8"))
    estad = json.loads(ESTADISTICAS.read_text(encoding="utf-8"))
    cambios = 0
    for clave, filas in datos["leyendas"].items():
        if clave not in estad or not estad[clave].get("classes"):
            continue
        ha = {c["code"]: c["area_ha"] for c in estad[clave]["classes"]}
        for fila in filas:
            if fila.get("presencia_cuenca") or fila["codigo"] not in ha:
                continue
            if ha[fila["codigo"]] == 0:
                fila["presencia_cuenca"] = TEXTO
                cambios += 1
    LEYENDAS.write_text(json.dumps(datos, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"{cambios} códigos marcados como ausentes en la cuenca")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

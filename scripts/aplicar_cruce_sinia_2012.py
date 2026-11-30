"""Aplica a la leyenda SINIA 2012 detallada el resultado del cruce con el ráster oficial.

El cruce de 2026-11-29 (docs/auditoria/SINIA_2012_CRUCE_OFICIAL.md) mostró que los 17 códigos
marcados como «discrepantes con el servicio» no eran códigos con otro significado: eran valores
intermedios que Earth Engine crea al promediar las pirámides del asset. A escala nativa (5 m)
15 de ellos tienen 0 ha en la cuenca y los otros dos (7 y 22) son marginales.

A cada uno se le pone el nombre y el color de la tabla de atributos del ráster oficial del mismo
producto, con el estado «documentada_tabla_raster_oficial»: el nombre es el oficial para ese
código, pero en la cuenca no hay píxeles suficientes para comprobarlo, así que no se presenta
como oficial. El grupo derivado se toma del mismo nombre en la leyenda 2021 verificada.
Idempotente.

    python scripts/aplicar_cruce_sinia_2012.py
"""
from __future__ import annotations

import csv
import json
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
LEYENDAS = RAIZ / "data" / "leyendas_sinia.json"
TABLA = RAIZ / "docs" / "auditoria" / "datos" / "B_2012_tabla_raster_oficial.csv"
CRUCE = RAIZ / "docs" / "auditoria" / "datos" / "B_2012_cruce_mapa_vs_raster_oficial.csv"
ESTADO = "documentada_tabla_raster_oficial"
DESCRIPCION_ESTADO = ("Nombre y color de la tabla de atributos del ráster oficial del mismo producto. El código no "
                      "aparece en la cuenca a escala nativa, o aparece en muy pocos píxeles, así que no se ha "
                      "comprobado espacialmente. No se presenta como oficial.")
FUENTE = "MiAMBIENTE, tabla de atributos del ráster oficial Cobertura_Boscosa_Uso_Suelo_2012_50k.tif"
norm = lambda s: " ".join(str(s or "").lower().split())


def main() -> int:
    tabla = {int(r["codigo"]): r for r in csv.DictReader(TABLA.open(encoding="utf-8")) if r["producto"] == "2012_detallado"}
    ha = {int(r["codigo"]): float(r["ha_escala_nativa_5m"] or 0) for r in csv.DictReader(CRUCE.open(encoding="utf-8"))}
    datos = json.loads(LEYENDAS.read_text(encoding="utf-8"))
    datos["estados"][ESTADO] = DESCRIPCION_ESTADO
    grupo_2021 = {norm(f["categoria"]): f["grupo_derivado"] for f in datos["leyendas"]["2021_detallado"]
                  if f["estado"] == "verificada_espacialmente"}
    grupo_2021.update({norm(f.get("nombre_informe_oficial")): f["grupo_derivado"] for f in datos["leyendas"]["2021_detallado"]
                       if f.get("nombre_informe_oficial")})
    # Mismo código en 2021 cuando el nombre difiere solo en la redacción («arenal» y «arena»).
    grupo_codigo_2021 = {f["codigo"]: f["grupo_derivado"] for f in datos["leyendas"]["2021_detallado"]}
    cambios = 0
    for fila in datos["leyendas"]["2012_detallado"]:
        if fila["estado"] not in ("discrepante_con_servicio", ESTADO):
            continue
        r = tabla[fila["codigo"]]
        h = ha.get(fila["codigo"], 0.0)
        presencia = ("Ausente en la cuenca: 0 ha a escala nativa (5 m)." if h == 0 else
                     f"Marginal en la cuenca: {h:.1f} ha a escala nativa (5 m), sin comprobar con el ráster oficial.")
        nuevo = {
            "categoria": f"Código {fila['codigo']} · {r['nombre']} (tabla oficial; sin verificar en la cuenca)",
            "color": r["color"], "fuente_color": FUENTE, "estado": ESTADO,
            "fuente_correspondencia": "Cruce del mapa del geoportal con el ráster oficial (2026-11-29): los píxeles con este "
                                      "código en el mapa grueso eran promedios de las pirámides de Earth Engine, no la categoría. "
                                      "Detalle en docs/auditoria/SINIA_2012_CRUCE_OFICIAL.md.",
            "grupo_derivado": grupo_2021.get(norm(r["nombre"])) or grupo_codigo_2021.get(fila["codigo"], fila["grupo_derivado"]),
            "candidato_leyenda_oficial": r["nombre"], "nombre_tabla_raster_oficial": r["nombre"], "presencia_cuenca": presencia,
        }
        for k in ("evidencia", "color_tabla_raster_oficial"):
            fila.pop(k, None)
        if any(fila.get(k) != v for k, v in nuevo.items()):
            fila.update(nuevo)
            cambios += 1
    LEYENDAS.write_text(json.dumps(datos, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"{cambios} códigos de 2012 actualizados")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

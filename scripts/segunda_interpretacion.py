"""Segunda interpretación ciega de la muestra de validación (control de calidad).

Uso:
    python scripts/segunda_interpretacion.py preparar     # crea la planilla ciega de 45 puntos
    python scripts/segunda_interpretacion.py incorporar   # pasa la planilla llena a muestra.csv e informa el acuerdo

Selección (45 puntos, semilla fija):
- 25 al azar del estrato «pérdida» del mapa, donde está la mayor incertidumbre (40 % ± 11 %).
- Todos los puntos de los estratos «bosque» y «no bosque» que la primera intérprete marcó como
  pérdida (9). Son los que estiman la pérdida que el mapa no detecta: cada uno representa cientos
  de hectáreas, así que revisarlos es lo que más cambia la estimación.
- 11 al azar del resto de esos dos estratos (6 de bosque y 5 de no bosque), para que la segunda
  intérprete no reciba solo casos dudosos.

La planilla no lleva la clase del mapa ni la respuesta de la primera intérprete, y el orden es
aleatorio. Con los puntos revisados, evaluar_validacion.py recalcula las exactitudes: los
desacuerdos quedan fuera hasta que se resuelvan en «clase_final».
"""
from __future__ import annotations

import argparse
import csv
import random
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
CARPETA = RAIZ / "data" / "validacion" / "senal_perdida"
SALIDA = CARPETA / "segunda_interpretacion"
SEMILLA = 20261129
N_PERDIDA, N_BOSQUE, N_NO_BOSQUE = 25, 6, 5
CLASES = {"1": "Pérdida o degradación 2021–2025", "2": "Bosque", "3": "No bosque", "0": "Sin evidencia suficiente"}
TIPOS = {"a_no_bosque": "Pasó de bosque a no bosque (deforestación)",
         "degradacion": "Sigue siendo bosque, pero perturbado (degradación)"}


def leer(nombre: str) -> list[dict]:
    with (CARPETA / nombre).open(encoding="utf-8") as f:
        return list(csv.DictReader(f))


def seleccionar(muestra: list[dict], estratos: dict[str, str]) -> list[dict]:
    rnd = random.Random(SEMILLA)
    validos = [f for f in muestra if f["clase_referencia"] in ("1", "2", "3")]
    por = lambda e: [f for f in validos if estratos[f["id"]] == e]  # noqa: E731
    elegidos = rnd.sample(por("1"), N_PERDIDA)
    omision = [f for f in por("2") + por("3") if f["clase_referencia"] == "1"]
    elegidos += omision
    for estrato, n in (("2", N_BOSQUE), ("3", N_NO_BOSQUE)):
        resto = [f for f in por(estrato) if f["clase_referencia"] != "1"]
        elegidos += rnd.sample(resto, n)
    rnd.shuffle(elegidos)
    return elegidos


def kml(filas: list[dict]) -> str:
    marcas = "".join(
        f'<Placemark><name>{f["punto"]}</name><Point><coordinates>{f["lon"]},{f["lat"]},0</coordinates></Point></Placemark>'
        for f in filas)
    return ('<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>'
            f'<name>Segunda interpretación ciega</name>{marcas}</Document></kml>\n')


def preparar() -> int:
    estratos = {f["id"]: f["clase_mapa"] for f in leer("estratos.csv")}
    muestra = leer("muestra.csv")
    # Los 45 puntos se eligieron con la lectura inicial, que ya no es la referencia: se conserva
    # aparte solo para que la selección sea reproducible.
    inicial = SALIDA / "lectura_inicial.csv"
    if inicial.exists():
        with inicial.open(encoding="utf-8") as f:
            previa = {r["id"]: r["clase_referencia"] for r in csv.DictReader(f)}
        muestra = [dict(r, clase_referencia=previa.get(r["id"], r["clase_referencia"])) for r in muestra]
    elegidos = seleccionar(muestra, estratos)
    SALIDA.mkdir(exist_ok=True)
    planilla = [{"punto": f"P{i:02d}", "lon": f["lon"], "lat": f["lat"], "clase": "", "tipo_cambio": "",
                 "confianza": "", "anios_imagen": "", "interprete": "", "notas": ""} for i, f in enumerate(elegidos, 1)]
    with (SALIDA / "planilla.csv").open("w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(planilla[0]))
        w.writeheader()
        w.writerows(planilla)
    (SALIDA / "planilla.kml").write_text(kml(planilla), encoding="utf-8")
    with (SALIDA / "clave.csv").open("w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(["punto", "id"])
        w.writerows([(p["punto"], e["id"]) for p, e in zip(planilla, elegidos)])
    print(f"Planilla de {len(planilla)} puntos en {SALIDA}")
    return 0


def kappa(pares: list[tuple[str, str]]) -> float | None:
    if not pares:
        return None
    clases = sorted({c for p in pares for c in p})
    n = len(pares)
    po = sum(a == b for a, b in pares) / n
    pe = sum((sum(a == c for a, _ in pares) / n) * (sum(b == c for _, b in pares) / n) for c in clases)
    return None if pe == 1 else (po - pe) / (1 - pe)


def incorporar() -> int:
    with (SALIDA / "planilla.csv").open(encoding="utf-8") as f:
        llenas = {r["punto"]: r for r in csv.DictReader(f)}
    with (SALIDA / "clave.csv").open(encoding="utf-8") as f:
        clave = {r["punto"]: r["id"] for r in csv.DictReader(f)}
    faltan = [p for p, r in llenas.items() if r["clase"].strip() not in CLASES]
    if faltan:
        print(f"Faltan o no son válidas ({len(faltan)}): {', '.join(faltan[:15])}. Use 1, 2, 3 o 0.")
        return 1
    por_id = {clave[p]: r for p, r in llenas.items()}
    muestra = leer("muestra.csv")
    campos = list(muestra[0])
    pares, desacuerdos = [], []
    for fila in muestra:
        r = por_id.get(fila["id"])
        if not r:
            continue
        fila["interprete_2"] = r["interprete"].strip() or "segunda intérprete"
        fila["clase_referencia_2"] = r["clase"].strip()
        extra = "; ".join(x for x in (f"tipo de cambio: {TIPOS.get(r['tipo_cambio'].strip(), r['tipo_cambio'].strip())}" if r["tipo_cambio"].strip() else "",
                                       r["notas"].strip()) if x)
        if extra:
            fila["notas"] = "; ".join(x for x in (fila.get("notas", "").strip(), f"2.ª: {extra}") if x)
        if fila["clase_referencia"] in ("1", "2", "3") and fila["clase_referencia_2"] in ("1", "2", "3"):
            pares.append((fila["clase_referencia"], fila["clase_referencia_2"]))
            if fila["clase_referencia"] != fila["clase_referencia_2"] and not fila.get("clase_final", "").strip():
                desacuerdos.append(fila["id"])
    with (CARPETA / "muestra.csv").open("w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=campos)
        w.writeheader()
        w.writerows(muestra)
    acuerdo = sum(a == b for a, b in pares) / len(pares) * 100 if pares else 0
    k = kappa(pares)
    print(f"Puntos comparados: {len(pares)}. Acuerdo: {acuerdo:.1f} %. Kappa de Cohen: {k:.2f}" if k is not None else "Sin pares para comparar")
    if desacuerdos:
        print(f"Desacuerdos por resolver en «clase_final» de muestra.csv ({len(desacuerdos)}): {', '.join(desacuerdos)}")
    print("Después: python scripts/evaluar_validacion.py")
    return 0


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("accion", choices=["preparar", "incorporar"])
    return preparar() if p.parse_args().accion == "preparar" else incorporar()


if __name__ == "__main__":
    sys.exit(main())

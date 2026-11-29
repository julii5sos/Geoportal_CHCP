"""Análisis de sensibilidad de los pesos y cortes de la preevaluación MT-2026.7.

Uso:
    python scripts/sensibilidad_preevaluacion.py            # imprime el resumen
    python scripts/sensibilidad_preevaluacion.py --markdown docs/auditoria/SENSIBILIDAD_PESOS.md

No cambia ningún resultado publicado. Toma las señales ya evaluadas de cada subcuenca
(qué fuentes superan su umbral) y recalcula el puntaje con otros pesos y otros cortes:

- cada peso multiplicado por 0.5 y por 1.5, de a uno;
- todos los pesos iguales;
- 2000 combinaciones al azar con cada peso entre −50 % y +50 % (semilla fija);
- los cortes de prioridad (3, 1.5 y 0.5) movidos ±25 %.

Para cada escenario mide: correlación de Spearman del orden de las subcuencas frente al
original, cuántas cambian de prioridad y cuántos puntajes distintos hay (cuánto discrimina).
"""
from __future__ import annotations

import argparse
import json
import random
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(RAIZ))

from chcp.nucleo.metodologia_indice import PESOS_INDICE  # noqa: E402

CORTES = (3.0, 1.5, 0.5)
NIVELES = ("Alta", "Media", "Preventiva", "Baja")
SEMILLA = 20261129


def clase(puntaje: float, cortes=CORTES) -> str:
    for nivel, corte in zip(NIVELES, cortes):
        if puntaje >= corte:
            return nivel
    return "Baja"


def rangos(valores: list[float]) -> list[float]:
    """Rangos promedio (los empates comparten rango), para Spearman con empates."""
    orden = sorted(range(len(valores)), key=lambda i: -valores[i])
    r = [0.0] * len(valores)
    i = 0
    while i < len(orden):
        j = i
        while j + 1 < len(orden) and valores[orden[j + 1]] == valores[orden[i]]:
            j += 1
        for k in range(i, j + 1):
            r[orden[k]] = (i + j) / 2 + 1
        i = j + 1
    return r


def spearman(a: list[float], b: list[float]) -> float:
    ra, rb = rangos(a), rangos(b)
    n = len(a)
    ma, mb = sum(ra) / n, sum(rb) / n
    cov = sum((x - ma) * (y - mb) for x, y in zip(ra, rb))
    va = sum((x - ma) ** 2 for x in ra) ** 0.5
    vb = sum((y - mb) ** 2 for y in rb) ** 0.5
    return cov / (va * vb) if va and vb else 1.0


def puntajes(senales: list[dict], pesos: dict) -> list[float]:
    return [round(sum(pesos[f] for f, activa in s.items() if activa), 2) for s in senales]


def analizar(datos: dict) -> dict:
    subs = {k: v for k, v in datos["territorios"].items() if v and k != "chcp"}
    ids = sorted(subs)
    senales = [subs[i]["preevaluacion"]["senales"] for i in ids]
    base = puntajes(senales, PESOS_INDICE)
    clases_base = [clase(p) for p in base]

    def escenario(nombre, pesos, cortes=CORTES):
        p = puntajes(senales, pesos)
        c = [clase(x, cortes) for x in p]
        return {"escenario": nombre, "spearman": round(spearman(base, p), 3),
                "cambian_prioridad": sum(a != b for a, b in zip(clases_base, c)),
                "puntajes_distintos": len(set(p)),
                "reparto": {n: c.count(n) for n in NIVELES}}

    filas = [escenario("Pesos actuales (2, 2, 1.5, 0.5, 0.5)", PESOS_INDICE)]
    for f in PESOS_INDICE:
        for k in (0.5, 1.5):
            pesos = dict(PESOS_INDICE)
            pesos[f] = PESOS_INDICE[f] * k
            filas.append(escenario(f"{f} × {k}", pesos))
    iguales = {f: sum(PESOS_INDICE.values()) / len(PESOS_INDICE) for f in PESOS_INDICE}
    filas.append(escenario("Todos iguales (1.3 cada uno)", iguales))
    for k in (0.75, 1.25):
        filas.append(escenario(f"Cortes × {k}", PESOS_INDICE, tuple(c * k for c in CORTES)))

    rnd = random.Random(SEMILLA)
    rhos, cambios = [], []
    for _ in range(2000):
        pesos = {f: w * rnd.uniform(0.5, 1.5) for f, w in PESOS_INDICE.items()}
        e = escenario("azar", pesos)
        rhos.append(e["spearman"])
        cambios.append(e["cambian_prioridad"])
    rhos.sort()
    cambios.sort()
    combinaciones = {}
    for s in senales:
        clave = " + ".join(f for f in PESOS_INDICE if s.get(f)) or "ninguna"
        combinaciones[clave] = combinaciones.get(clave, 0) + 1
    return {
        "subcuencas": len(ids),
        "frecuencia_senales": {f: sum(bool(s.get(f)) for s in senales) for f in PESOS_INDICE},
        "combinaciones": dict(sorted(combinaciones.items(), key=lambda x: -x[1])),
        "escenarios": filas,
        "azar": {"n": 2000, "spearman_mediana": rhos[1000], "spearman_p5": rhos[100],
                 "cambian_prioridad_mediana": cambios[1000], "cambian_prioridad_p95": cambios[1900]},
    }


def markdown(r: dict) -> str:
    n = r["subcuencas"]
    lin = ["# Sensibilidad de los pesos y cortes de la preevaluación MT-2026.7", "",
           "Generado con `python scripts/sensibilidad_preevaluacion.py --markdown`. No cambia ningún",
           "resultado publicado: recalcula el puntaje de las mismas señales con otros pesos y cortes.", "",
           f"## Cuántas subcuencas activan cada fuente (de {n})", "",
           "| Fuente | Subcuencas con señal |", "|---|---|"]
    lin += [f"| {f} | {v} |" for f, v in r["frecuencia_senales"].items()]
    lin += ["", "## Combinaciones de señales", "", "| Fuentes con señal | Subcuencas |", "|---|---|"]
    lin += [f"| {k} | {v} |" for k, v in r["combinaciones"].items()]
    lin += ["", "## Escenarios", "",
            "| Escenario | Spearman frente al original | Cambian de prioridad | Puntajes distintos | Alta / Media / Preventiva / Baja |",
            "|---|---|---|---|---|"]
    for e in r["escenarios"]:
        rep = " / ".join(str(e["reparto"][k]) for k in NIVELES)
        lin.append(f"| {e['escenario']} | {e['spearman']:.3f} | {e['cambian_prioridad']} | {e['puntajes_distintos']} | {rep} |")
    a = r["azar"]
    lin += ["", f"**2000 combinaciones al azar** (cada peso entre −50 % y +50 %): Spearman mediana "
            f"{a['spearman_mediana']:.3f} (5 % de los casos por debajo de {a['spearman_p5']:.3f}); "
            f"cambian de prioridad {a['cambian_prioridad_mediana']} subcuencas en la mediana y hasta "
            f"{a['cambian_prioridad_p95']} en el 95 % de los casos.", ""]
    return "\n".join(lin) + "\n"


def cortes_mt2026_8(datos: dict) -> str:
    """Sensibilidad de los cortes de MT-2026.8 (cuando exista data/preevaluacion_mt2026_8.json)."""
    from chcp.nucleo import metodologia_mt2026_8 as mt  # noqa: PLC0415

    ts = [t for t in datos.get("territorios", {}).values() if t.get("bosque_2020_ha")]
    base = {k: mt.clasificar(t["nucleo_ha"], t["bosque_2020_ha"]) for k, t in enumerate(ts)}
    lin = ["", "## Cortes de MT-2026.8", "", f"{len(ts)} territorios con bosque en 2020.", "",
           "| Cortes (alta, media) % por año | Cambian de prioridad | Alta / Media / Preventiva / Baja |", "|---|---|---|"]
    for f in (0.5, 0.75, 1.0, 1.25, 1.5, 2.0):
        c = {k: v * f for k, v in mt.CORTES_TASA.items()}
        cl = {k: mt.clasificar(t["nucleo_ha"], t["bosque_2020_ha"], cortes=c) for k, t in enumerate(ts)}
        n = [sum(v == x for v in cl.values()) for x in ("Alta", "Media", "Preventiva", "Baja")]
        lin.append(f"| {c['alta']:.2f}, {c['media']:.2f} | {sum(cl[k] != base[k] for k in cl)} | {' / '.join(map(str, n))} |")
    tasas = sorted(t["tasa_anual_pct"] for t in ts if t.get("tasa_anual_pct") is not None)
    if tasas:
        q = lambda p: tasas[min(len(tasas) - 1, int(p * len(tasas)))]  # noqa: E731
        lin += ["", f"Tasa anual: mínima {tasas[0]:.3f} %, mediana {q(0.5):.3f} %, percentil 90 {q(0.9):.3f} %, "
                f"máxima {tasas[-1]:.3f} %.", ""]
    return "\n".join(lin) + "\n"


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--markdown", type=Path)
    a = p.parse_args()
    r = analizar(json.loads((RAIZ / "data" / "estadisticas_territoriales.json").read_text(encoding="utf-8")))
    texto = markdown(r)
    nuevo = RAIZ / "data" / "preevaluacion_mt2026_8.json"
    if nuevo.exists():
        texto += cortes_mt2026_8(json.loads(nuevo.read_text(encoding="utf-8")))
    if a.markdown:
        a.markdown.write_text(texto, encoding="utf-8")
    print(texto)
    return 0


if __name__ == "__main__":
    sys.exit(main())

"""Método MT-2026.8: tasa por bosque, núcleo en el mismo píxel y reglas elegidas con la validación."""
import importlib.util
import sys
from pathlib import Path

import pytest

from chcp.nucleo import metodologia_mt2026_8 as mt

RAIZ = Path(__file__).resolve().parents[1]


def _script(nombre):
    sys.path.insert(0, str(RAIZ / "scripts"))
    spec = importlib.util.spec_from_file_location(nombre, RAIZ / "scripts" / f"{nombre}.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def test_tasa_normaliza_por_bosque():
    # 5 ha en 5 años: en una finca de 20 ha de bosque es 5 %/año; en una subcuenca de 10 000 ha, 0.01 %/año.
    assert mt.tasa_anual_pct(5, 20) == pytest.approx(5.0)
    assert mt.tasa_anual_pct(5, 10_000) == pytest.approx(0.01)
    assert mt.clasificar(5, 20) == "Alta"
    assert mt.clasificar(5, 10_000) == "Preventiva"
    assert mt.tasa_anual_pct(1, 0) is None


def test_cortes_y_minimo():
    b = 1000.0
    assert mt.clasificar(0.09, b) == "Baja"           # un solo píxel no clasifica
    assert mt.clasificar(b * 0.005 * 5, b) == "Alta"  # justo en el corte alto
    assert mt.clasificar(b * 0.002 * 5, b) == "Media"
    assert mt.clasificar(b * 0.001 * 5, b) == "Preventiva"


def test_evaluar_corroboracion_no_cambia_clase():
    base = {"bosque_2020": 1000, "nucleo": 20}
    a = mt.evaluar({**base, "corroborada": 0})
    b = mt.evaluar({**base, "corroborada": 20})
    assert a["prioridad"] == b["prioridad"]
    assert a["corroboracion_pct"] == 0 and b["corroboracion_pct"] == 100
    assert mt.evaluar({**base, "corroborada": 50})["corroborada_ha"] == 20  # nunca mayor que el núcleo


def test_avisos_poco_bosque():
    assert mt.evaluar({"bosque_2020": 2, "nucleo": 0, "corroborada": 0})["avisos"]
    assert mt.evaluar({"bosque_2020": 0, "nucleo": 0, "corroborada": 0})["prioridad"] == "Baja"


def test_regla_del_nucleo_sale_de_la_validacion():
    """Exigir otra fuente en el mismo píxel no mejora los aciertos y reduce la pérdida detectada."""
    if not (RAIZ / "data" / "validacion" / "senal_perdida" / "fuentes_puntos.csv").exists():
        pytest.skip("sin valores de las fuentes en la muestra")
    r = {f["clave"]: f for f in _script("comparar_reglas_convergencia").comparar()}
    assert r["landsat"]["f1"] >= r["landsat_y_sentinel"]["f1"]
    assert r["landsat"]["productor"] > r["dos_de_tres"]["productor"]
    assert r["landsat"]["usuario"] >= r["hansen_confirmado"]["usuario"]


def test_sensibilidad_de_pesos_corre():
    import json
    m = _script("sensibilidad_preevaluacion")
    r = m.analizar(json.loads((RAIZ / "data" / "estadisticas_territoriales.json").read_text(encoding="utf-8")))
    assert "Sensibilidad" in m.markdown(r) or m.markdown(r)

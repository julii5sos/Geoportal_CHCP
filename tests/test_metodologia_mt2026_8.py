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


def test_prioridad_de_visita_con_corredor():
    assert mt.prioridad_visita("Alta", 1.2) == "Muy alta"
    assert mt.prioridad_visita("Alta", 0.4) == "Alta"
    assert mt.prioridad_visita("Media", 1.5) == "Media"  # el corredor no sube lo que no es Alta
    assert mt.prioridad_visita("Baja", None) == "Baja"


def test_regla_de_poligonos():
    assert mt.clasificar_poligono(0.1, 30, 0.4)["clase"] == "Sin señal"
    assert mt.clasificar_poligono(0.5, 3, 0.4)["clase"] == "Con señal"      # poco bosque: no se compara
    r = mt.clasificar_poligono(1.8, 30, 0.4)                                # 1.2 %/año frente a 0.4
    assert r["clase"] == "Alta" and r["veces_subcuenca"] == pytest.approx(3.0)
    assert mt.clasificar_poligono(0.6, 30, 0.4)["clase"] == "Media"         # 0.4 %/año: igual que la subcuenca
    assert mt.clasificar_poligono(0.6, 30, None)["clase"] == "Con señal"


def test_el_navegador_usa_los_mismos_parametros_y_bits():
    import json
    import shutil
    import subprocess

    node = shutil.which("node")
    if not node:
        pytest.skip("node no disponible")
    modulo = json.dumps(str(RAIZ / "webapp/static/js/analisis_poligono.js"))
    codigo = (f"const P = require({modulo});"
              "const v = {0: 5, 1: 20, 3: 1, 5: 0.5, 7: 0.2, 11: 0.3, 15: 0.1};"
              "const casos = [[0.1, 30, 0.4], [0.5, 3, 0.4], [1.8, 30, 0.4], [0.6, 30, 0.4], [0.6, 30, null]];"
              "console.log(JSON.stringify({p: P.MT8, v: P.ventanaHa(v), c: casos.map((c) => P.clasificarPoligono(...c))}));")
    r = json.loads(subprocess.run([node, "-"], input=codigo, capture_output=True, text=True, check=True).stdout)
    assert r["p"]["nucleo_minimo_ha"] == mt.NUCLEO_MINIMO_HA
    assert r["p"]["bosque_minimo_ha"] == mt.BOSQUE_MINIMO_HA
    assert r["p"]["anios"] == mt.VENTANA["anios"]
    assert r["p"]["veces_subcuenca_alta"] == mt.VECES_SUBCUENCA_ALTA
    assert r["v"]["bosque_2020"] == pytest.approx(22.1)
    assert r["v"]["nucleo"] == pytest.approx(2.1)
    assert r["v"]["jrc"] == pytest.approx(1.6)
    assert r["v"]["hansen"] == pytest.approx(0.8)
    assert r["v"]["corroborada"] == pytest.approx(0.4)
    for js, caso in zip(r["c"], [[0.1, 30, 0.4], [0.5, 3, 0.4], [1.8, 30, 0.4], [0.6, 30, 0.4], [0.6, 30, None]]):
        assert js["clase"] == mt.clasificar_poligono(*caso)["clase"]


def test_capa_de_bits_y_clases_del_mapa():
    import numpy as np

    from chcp.gee import mapas_ficha as mf

    v = np.array([[0, 1, 3, 5], [7, 11, 15, mf.SIN_DATO]], dtype="float64")
    c = mf.clases_ventana(v)
    assert np.isnan(c[0, 0]) and c[0, 1] == 1 and c[0, 2] == 2 and c[1, 1] == 3 and np.isnan(c[1, 3])
    assert mf.CODIFICACION_VALORES["ventana_2026_8"]["tipo"] == "bits"
    assert "ventana_2026_8" in mf.CAPAS_POR_CLAVE


def test_la_web_recibe_mt2026_8_solo_si_esta_activa(tmp_path):
    import json

    from chcp.nucleo.procesamiento import enriquecer_estadisticas

    datos = {"metodologia": "MT-2026.7-X", "territorios": {"s1": {"id": "s1", "preevaluacion": {"puntaje": 4.0, "puntaje_visita": 5.2, "prioridad": "Alta"}}}}
    (tmp_path / "subcuencas").mkdir()
    (tmp_path / "preevaluacion_mt2026_8.json").write_text(json.dumps({"territorios": {"s1": {"prioridad": "Alta", "tasa_anual_pct": 0.8}}}))
    r = enriquecer_estadisticas(datos, tmp_path / "subcuencas")
    assert r["metodologia_activa"]["version"] == "MT-2026.7"
    assert r["territorios"]["s1"]["mt2026_8"]["prioridad_visita"] == "Muy alta"   # aporte 1.2
    assert r["metodologia"] == "MT-2026.7-X"
    (tmp_path / "metodologia_activa.json").write_text(json.dumps({"version": "MT-2026.8"}))
    r = enriquecer_estadisticas(datos, tmp_path / "subcuencas")
    assert r["metodologia_activa"]["version"] == "MT-2026.8"
    assert r["metodologia"] == mt.METODOLOGIA_VERSION


def test_sitios_de_campo_desde_la_capa():
    import numpy as np

    m = _script("sitios_mt2026_8")
    bits = np.zeros((40, 40), dtype=np.uint8)
    bits[:, :] = 1                      # bosque de 2020 sin señal
    bits[5:15, 5:15] = 1 | 2 | 4 | 8    # 100 píxeles: JRC, Hansen y corroborada → 3 evidencias
    bits[25:35, 25:31] = 1 | 4          # 60 píxeles: solo Hansen → 1 evidencia
    bits[0, 39] = 1 | 2                 # un píxel suelto: menos de 0.5 ha, no es sitio
    bits[39, 0] = 255                   # fuera del territorio
    lim = [[9.0, -80.0], [9.004, -79.996]]
    s = m.sitios_de_capa(bits, lim, 10.0, "s99")
    assert [x["fuentes"] for x in s] == [3, 1]
    assert [x["area_ha"] for x in s] == [1.0, 0.6]
    assert all(9.0 < x["lat"] < 9.004 and -80.0 < x["lon"] < -79.996 for x in s)

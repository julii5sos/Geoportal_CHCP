import unittest

import numpy as np

from chcp.nucleo.eri_indicativo import PESOS_ERI
from chcp.nucleo.eri_red import (
    conectividad_red, indice_connect, malla_desde_mapas, pesos_variados, proximidad_riparia,
    redes_de_parches, sensibilidad,
)


def cuadrado(lon, lat, lado, pid):
    return {"type": "Feature", "properties": {"patch_id": pid}, "geometry": {"type": "Polygon", "coordinates": [[
        [lon, lat], [lon + lado, lat], [lon + lado, lat + lado], [lon, lat + lado], [lon, lat]]]}}


class EriRedTests(unittest.TestCase):
    def test_red_por_umbral(self):
        nodos = [[1, 10, 1], [2, 30, 1], [3, 60, 1]]
        aristas = [[1, 2, 300], [2, 3, 800]]  # 2–3 está a más de 500 m
        v = redes_de_parches(nodos, aristas)
        self.assertAlmostEqual(v[1], 0.4)
        self.assertAlmostEqual(v[2], 0.4)
        self.assertAlmostEqual(v[3], 0.6)

    def test_connect(self):
        nodos = [[1, 1, 1], [2, 1, 1], [3, 1, 1], [9, 1, 0]]  # 9 está en el margen: no cuenta
        c = indice_connect(nodos, [[1, 2, 100], [2, 3, 700], [1, 9, 10]])
        self.assertEqual(c["uniones"], 1)
        self.assertAlmostEqual(c["valor_pct"], 33.33, places=2)

    def test_pesos_variados_suman_uno(self):
        for _, _, pesos in pesos_variados():
            self.assertAlmostEqual(sum(pesos.values()), 1.0)
        self.assertEqual(len(pesos_variados()), 2 * len(PESOS_ERI))

    def test_sensibilidad(self):
        s = sensibilidad({k: 0.6 for k in PESOS_ERI})
        self.assertAlmostEqual(s["minimo"], 0.6)
        self.assertTrue(s["estable"])
        s = sensibilidad({"integridad_estructural": 1, "conectividad": 0.7, "estabilidad_topografica": 0.6, "proximidad_riparia": 0.55})
        self.assertLess(s["minimo"], s["maximo"])

    def test_rasteres(self):
        m = malla_desde_mapas({"limites": [[9.0, -80.0], [9.01, -79.99]], "dimensiones": [111, 111]})
        self.assertAlmostEqual(m["pixel_m"], 10, delta=0.5)
        parches = [cuadrado(-79.999, 9.001, 0.002, 1), cuadrado(-79.993, 9.001, 0.002, 2)]
        c = conectividad_red(m, parches, {1: 0.25, 2: 1.0})
        self.assertAlmostEqual(np.nanmax(c), 1.0)
        self.assertAlmostEqual(float(c[90, 20]), 0.25)  # dentro del parche 1
        self.assertEqual(float(c[2, 5]), 0.0)  # a más de 500 m de todo parche
        rio = {"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[-80.0, 9.005], [-79.99, 9.005]]}}
        r = proximidad_riparia(m, [rio])
        self.assertAlmostEqual(float(r[55, 50]), 1.0)
        self.assertLess(float(r[0, 50]), 0.6)


if __name__ == "__main__":
    unittest.main()

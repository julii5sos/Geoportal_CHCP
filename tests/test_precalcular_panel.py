import importlib.util
import unittest
from pathlib import Path

RUTA = Path(__file__).resolve().parents[1] / "scripts" / "precalcular_panel.py"
spec = importlib.util.spec_from_file_location("precalcular_panel", RUTA)
modulo = importlib.util.module_from_spec(spec)
spec.loader.exec_module(modulo)


class PrecalculoPanelTests(unittest.TestCase):
    def test_lista_cuenca_y_53_subcuencas(self):
        territorios = modulo._territorios()
        self.assertEqual(len(territorios), 54)
        self.assertEqual(territorios[0]["id"], "chcp")
        self.assertEqual(len({t["id"] for t in territorios}), 54)

    def test_geometrycollection_de_earth_engine_no_rompe_el_guardado(self):
        g = {"type": "GeometryCollection", "geometries": [
            {"type": "Polygon", "coordinates": [[[0.123456789, 1], [1, 1], [1, 0], [0.123456789, 1]]]},
            {"type": "LineString", "coordinates": [[0, 0], [1, 1]]},
            {"type": "MultiPolygon", "coordinates": [[[[2, 2], [3, 2], [3, 3], [2, 2]]]]}]}
        r = modulo._geometria_redondeada(g)
        self.assertEqual(r["type"], "MultiPolygon")
        self.assertEqual(len(r["coordinates"]), 2)
        self.assertEqual(r["coordinates"][0][0][0][0], 0.12346)
        self.assertIsNone(modulo._geometria_redondeada(None))
        self.assertIsNone(modulo._geometria_redondeada({"type": "GeometryCollection", "geometries": []}))
        self.assertEqual(modulo._geometria_redondeada({"type": "Point", "coordinates": [1.0000001, 2]})["coordinates"], [1.0, 2])

    def test_tiempo_agotado_no_lo_absorben_los_except_exception(self):
        self.assertFalse(issubclass(modulo.TiempoAgotado, Exception))

    def test_compactar_conserva_indicadores_sin_geometrias(self):
        evaluacion = {
            "score": 4.0, "maximum_score": 6.5, "priority": "Alta",
            "signals": {"tmf": True}, "contributions": {"tmf": 2.0},
            "consistency": {"nivel": "Parcial", "fuentes_deterioro": ["JRC TMF"]},
            "visit_priority": {"prioridad_visita": "Alta", "puntaje_integrado": 5.0},
            "metrics": {"area_ha": 510.0, "tmf_estable": 300.0, "hansen_post": 2.1},
            "annual_series": [{"anio": 2020}],
        }
        estructura = {"metricas_clase": {"numero_parches": 6, "lista": [1]}, "metricas_red": {"numero_aristas": 9},
                      "parches_geojson": {"features": [1, 2]}, "conexion_corredor": {"conecta": True}}
        sinia = {"products": [{"year": 2021, "name": "x", "classified_ha": 1, "forest_ha": 1, "forest_pct": 100,
                               "unclassified_or_nodata_ha": 0, "classes": [], "asset": "no-se-guarda"}]}
        registro = modulo._compactar(modulo._territorios()[1], evaluacion, estructura, {"corredores": []}, sinia)
        self.assertEqual(registro["preevaluacion"]["puntaje"], 4.0)
        self.assertEqual(registro["estructura_2021"]["metricas_clase"], {"numero_parches": 6})
        self.assertNotIn("parches_geojson", registro["estructura_2021"])
        self.assertNotIn("asset", registro["sinia"][0])


class MallaFinaTests(unittest.TestCase):
    def test_que_subcuencas_tienen_malla_gruesa(self):
        self.assertTrue(modulo._malla_gruesa({"tamano_pixel_m": 40.3, "dimensiones": [331, 901]}))
        self.assertFalse(modulo._malla_gruesa({"tamano_pixel_m": 10.1, "dimensiones": [1323, 3601]}))
        self.assertFalse(modulo._malla_gruesa({"tamano_pixel_m": 16.1, "dimensiones": [3601, 2832]}))  # ya fina, tope
        self.assertFalse(modulo._malla_gruesa({"tamano_pixel_m": 10.0, "dimensiones": [109, 76]}))
        self.assertFalse(modulo._malla_gruesa(None))

    def test_parametros_de_malla(self):
        self.assertIn("max_pixeles", modulo._malla({"id": "chcp"}))
        self.assertIn("objetivo_m", modulo._malla({"id": "s49"}))
        # Rehacer una capa suelta en una subcuenca aún gruesa conserva su malla.
        self.assertEqual(modulo._malla({"id": "s49"}, {"tamano_pixel_m": 40.3, "dimensiones": [331, 901]}), {"max_pixeles": 900})
        # Subcuenca no migrada que ya estaba cerca de 10 m (Quebrada del Medio, 900 × 749 a 10.1 m).
        self.assertEqual(modulo._malla({"id": "s10"}, {"tamano_pixel_m": 10.1, "dimensiones": [900, 749]}), {"max_pixeles": 900})
        self.assertIn("objetivo_m", modulo._malla({"id": "s49"}, {"tamano_pixel_m": 10.1, "dimensiones": [1321, 3601]}))

    def test_remuestreo_vecino_mas_cercano(self):
        import numpy as np
        lim = [[9.0, -80.0], [9.1, -79.9]]
        arr = np.array([[1, 2], [3, 4]], dtype="uint8")
        r = modulo.remuestrear_imagen(arr, lim, lim, (4, 4), vacio=255)
        self.assertEqual(r.tolist(), [[1, 1, 2, 2], [1, 1, 2, 2], [3, 3, 4, 4], [3, 3, 4, 4]])
        rgba = np.zeros((2, 2, 4), dtype="uint8"); rgba[0, 0] = [10, 20, 30, 255]
        r2 = modulo.remuestrear_imagen(rgba, lim, [[9.0, -80.1], [9.1, -79.9]], (2, 4), vacio=0)
        self.assertEqual(r2[0, 0].tolist(), [0, 0, 0, 0])  # fuera de la malla de origen
        self.assertEqual(r2[0, 2].tolist(), [10, 20, 30, 255])


class EriPendienteTests(unittest.TestCase):
    def test_que_eri_se_rehace(self):
        self.assertTrue(modulo._eri_pendiente({"capas": ["jrc_2025"]}))
        self.assertTrue(modulo._eri_pendiente({"capas": ["eri"], "eri_origen": "cuenca", "eri_tamano_pixel_m": 42.6}))
        self.assertTrue(modulo._eri_pendiente({"capas": ["eri"], "eri_tamano_pixel_m": 44.3}))
        self.assertFalse(modulo._eri_pendiente({"capas": ["eri"], "eri_tamano_pixel_m": 30.0}))
        self.assertFalse(modulo._eri_pendiente({"capas": ["eri"], "tamano_pixel_m": 10.0}))


class SiniaYModosTests(unittest.TestCase):
    def test_agregar_productos_sinia_no_cambia_los_guardados_y_ordena(self):
        guardados = [{"year": 2019, "forest_pct": 44.0}, {"year": 2021, "forest_pct": 46.0}]
        nuevo = {k: 1 for k in modulo.CAMPOS_SINIA} | {"year": 2012, "forest_pct": 50.0, "asset": "x"}
        otro_2019 = {k: 1 for k in modulo.CAMPOS_SINIA} | {"year": 2019, "forest_pct": 99.0}
        r = modulo.agregar_productos_sinia(guardados, [nuevo, otro_2019])
        self.assertEqual([p["year"] for p in r], [2012, 2019, 2021])
        self.assertEqual(r[1]["forest_pct"], 44.0)
        self.assertNotIn("asset", r[0])

    def test_modos_por_capa_existen_en_main(self):
        texto = RUTA.read_text(encoding="utf-8")
        for bandera in ("args.solo_capas", "args.solo_entorno", "args.solo_mapas", "args.mapas_finos", "args.solo_sinia"):
            self.assertIn(f"if {bandera}:", texto)

    def test_artefactos_de_promedio_en_el_mapa_detallado(self):
        sin = modulo._codigos_sin_verificar("2021_detallado")
        self.assertIn(15, sin)
        self.assertNotIn(1, sin)
        self.assertFalse(modulo.capa_con_artefactos("s23", "sinia_2021_detalle"))
        self.assertFalse(modulo.capa_con_artefactos("s23", "jrc_2025"))

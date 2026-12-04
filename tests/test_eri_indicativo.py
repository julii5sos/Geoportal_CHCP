import unittest

from chcp.nucleo.eri_indicativo import (
    CLASES_ERI,
    PESOS_ERI,
    calcular_valor_eri,
    clasificar_eri,
    construir_resultado_eri,
)


class EriIndicativoTests(unittest.TestCase):
    def test_pesos_suman_uno(self):
        self.assertAlmostEqual(sum(PESOS_ERI.values()), 1.0)

    def test_clases_cubren_todo_el_intervalo(self):
        # Malaperdas y Soler (2026): baja < 0,40; moderada 0,50–0,75; alta > 0,75.
        self.assertEqual(clasificar_eri(0)["etiqueta"], "Baja")
        self.assertEqual(clasificar_eri(0.39)["etiqueta"], "Baja")
        self.assertEqual(clasificar_eri(0.40)["etiqueta"], "Intermedia")
        self.assertEqual(clasificar_eri(0.50)["etiqueta"], "Moderada")
        self.assertEqual(clasificar_eri(0.60)["etiqueta"], "Moderada")
        self.assertEqual(clasificar_eri(0.75)["etiqueta"], "Alta")
        self.assertEqual(clasificar_eri(1)["etiqueta"], "Alta")
        self.assertEqual(len(CLASES_ERI), 4)

    def test_valor_es_promedio_ponderado_transparente(self):
        componentes = {
            "integridad_estructural": 0.8,
            "conectividad": 0.4,
            "estabilidad_topografica": 0.6,
            "proximidad_riparia": 0.5,
        }
        self.assertAlmostEqual(calcular_valor_eri(componentes), 0.6)

    def test_resultado_identifica_limitante_y_no_cambia_prioridad(self):
        resumen = {
            "integridad_estructural": 0.8,
            "conectividad": 0.2,
            "estabilidad_topografica": 0.7,
            "proximidad_riparia": 0.6,
            "eri_baja_ha": 5,
            "eri_intermedia_ha": 5,
            "eri_moderada_ha": 7,
            "eri_alta_ha": 11,
        }

        resultado = construir_resultado_eri(resumen)

        self.assertEqual(resultado["componente_limitante"], "conectividad")
        self.assertFalse(resultado["participa_en_prioridad"])
        self.assertEqual(
            sum(item["area_ha"] for item in resultado["distribucion_clases"]),
            28,
        )


if __name__ == "__main__":
    unittest.main()

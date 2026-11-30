import csv
import importlib.util
import shutil
import tempfile
import unittest
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("seg", RAIZ / "scripts" / "segunda_interpretacion.py")
seg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(seg)


class SegundaInterpretacionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        shutil.copytree(RAIZ / "data" / "validacion" / "senal_perdida", self.tmp / "sp")
        seg.CARPETA = self.tmp / "sp"
        seg.SALIDA = seg.CARPETA / "segunda_interpretacion"
        # La muestra publicada ya trae la referencia final; la prueba parte de la muestra sin revisar.
        ruta = seg.CARPETA / "muestra.csv"
        with ruta.open(encoding="utf-8") as f:
            filas = list(csv.DictReader(f))
        for r in filas:
            for c in ("interprete_2", "clase_referencia_2", "clase_final", "resolucion"):
                r[c] = ""
        with ruta.open("w", encoding="utf-8", newline="") as f:
            w = csv.DictWriter(f, fieldnames=list(filas[0]))
            w.writeheader()
            w.writerows(filas)

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def test_planilla_ciega_de_45_puntos(self):
        seg.preparar()
        with (seg.SALIDA / "planilla.csv").open(encoding="utf-8") as f:
            filas = list(csv.DictReader(f))
        self.assertEqual(len(filas), 45)
        self.assertNotIn("clase_referencia", filas[0])
        self.assertNotIn("clase_mapa", filas[0])

    def test_incorporar_y_kappa(self):
        seg.preparar()
        with (seg.SALIDA / "clave.csv").open(encoding="utf-8") as f:
            clave = {r["punto"]: r["id"] for r in csv.DictReader(f)}
        with (seg.CARPETA / "muestra.csv").open(encoding="utf-8") as f:
            ref = {r["id"]: r["clase_referencia"] for r in csv.DictReader(f)}
        ruta = seg.SALIDA / "planilla.csv"
        with ruta.open(encoding="utf-8") as f:
            filas = list(csv.DictReader(f))
        for r in filas:  # la segunda intérprete coincide en todo
            r["clase"] = ref[clave[r["punto"]]]
        with ruta.open("w", encoding="utf-8", newline="") as f:
            w = csv.DictWriter(f, fieldnames=list(filas[0]))
            w.writeheader()
            w.writerows(filas)
        self.assertEqual(seg.incorporar(), 0)
        with (seg.CARPETA / "muestra.csv").open(encoding="utf-8") as f:
            revisados = [r for r in csv.DictReader(f) if r["clase_referencia_2"]]
        self.assertEqual(len(revisados), 45)
        self.assertAlmostEqual(seg.kappa([("1", "1"), ("2", "2"), ("3", "3")]), 1.0)


if __name__ == "__main__":
    unittest.main()

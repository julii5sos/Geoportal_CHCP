"""Franjas de restauración que siguen el terreno (franjas_restauracion.js)."""
import json
import shutil
import subprocess
import unittest
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
NODE = shutil.which("node")

# Malla 9 × 5: bosque en las columnas 0 y 8; en medio pasto (otras_tierras), salvo una fila de
# rastrojo (regeneración) por abajo y una columna de agua en el centro con paso solo en la fila 4.
BASE = """
const RC = require(%s), FR = require(%s);
const C = RC.C, w = 9, h = 5, n = w * h, paso = 30;
const clase = new Uint8Array(n).fill(C.otras_tierras);
for (let y = 0; y < h; y++) { clase[y * w] = C.bosque; clase[y * w + 8] = C.bosque; }
for (let x = 1; x < 8; x++) clase[4 * w + x] = C.regeneracion;
for (let y = 0; y < 4; y++) clase[y * w + 4] = C.agua;
const A = new Uint8Array(n), B = new Uint8Array(n);
for (let y = 0; y < h; y++) { A[y * w] = 1; B[y * w + 8] = 1; }
"""


@unittest.skipUnless(NODE, "node no disponible")
class FranjasRestauracionJsTests(unittest.TestCase):
    def ejecutar(self, codigo: str):
        base = BASE % (json.dumps(str(RAIZ / "webapp/static/js/rutas_corredor.js")), json.dumps(str(RAIZ / "webapp/static/js/franjas_restauracion.js")))
        salida = subprocess.run([NODE, "-"], input=base + codigo, capture_output=True, text=True, check=True)
        return json.loads(salida.stdout)

    def test_rodea_el_agua_y_prefiere_el_rastrojo(self):
        r = self.ejecutar(
            "const ruta = FR.trazar(FR.costos(clase, null), w, h, A, B, paso);"
            "console.log(JSON.stringify({ filas: ruta.map((i) => Math.floor(i / w)), cols: ruta.map((i) => i % w), m: FR.medir(ruta, clase, null, w, paso) }));"
        )
        self.assertTrue(all(f == 4 for f, c in zip(r["filas"], r["cols"]) if 0 < c < 8))  # va por el rastrojo
        self.assertNotIn(4, [c for f, c in zip(r["filas"], r["cols"]) if f < 4])  # nunca por el agua
        self.assertEqual(r["m"]["restaurar_m"], 7 * 30)
        self.assertEqual(r["m"]["agua_m"], 0)
        self.assertEqual(r["m"]["rastrojo_m"], 7 * 30)
        self.assertEqual(r["m"]["otras_m"], 0)

    def test_cruza_un_rio_angosto_pero_no_un_lago(self):
        r = self.ejecutar(
            "clase[4 * w + 4] = C.agua;"
            "const m = (p) => FR.medir(FR.trazar(FR.costos(clase, null), w, h, A, B, p), clase, null, w, p);"
            "const angosto = m(30), ancho = m(200);"
            "console.log(JSON.stringify({ angosto: [angosto.agua_m, FR.viable(angosto)], ancho: [ancho.agua_m, FR.viable(ancho)], rest: angosto.restaurar_m }));"
        )
        self.assertEqual(r["angosto"], [30, True])   # 30 m de río: se cruza
        self.assertEqual(r["ancho"], [200, False])   # 200 m de agua: lago, inviable
        self.assertEqual(r["rest"], 6 * 30)          # el agua no cuenta como superficie a restaurar

    def test_el_mapa_2023_abarata_lo_que_ya_regenera(self):
        r = self.ejecutar(
            "const cmp = new Uint8Array(n); for (let x = 1; x < 4; x++) cmp[x] = FR.C2023.solo2023;"
            "const res = FR.costos(clase, cmp);"
            "const ruta = FR.trazar(res, w, h, A, B, paso);"
            "console.log(JSON.stringify({ pasto: res[1], pasto2023: res[1 + w], m: FR.medir(ruta, clase, cmp, w, paso) }));"
        )
        self.assertAlmostEqual(r["pasto"], FR_COSTO_OTRAS * 0.4, places=5)
        self.assertAlmostEqual(r["pasto2023"], FR_COSTO_OTRAS, places=5)


FR_COSTO_OTRAS = 2.5

if __name__ == "__main__":
    unittest.main()

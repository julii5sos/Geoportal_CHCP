"""Rutas de menor costo hacia el Corredor Mesoamericano (rutas_corredor.js)."""
import json
import shutil
import subprocess
import unittest
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
NODE = shutil.which("node")


@unittest.skipUnless(NODE, "node no disponible")
class RutasCorredorJsTests(unittest.TestCase):
    def ejecutar(self, codigo: str):
        script = f"const R = require({json.dumps(str(RAIZ / 'webapp/static/js/rutas_corredor.js'))});\n{codigo}"
        salida = subprocess.run([NODE, "-"], input=script, capture_output=True, text=True, check=True)
        return json.loads(salida.stdout)

    def test_clasificacion_de_coberturas(self):
        r = self.ejecutar(
            "console.log(JSON.stringify(["
            "R.clasificar(1, 1, 255), R.clasificar(1, 2, 255), R.clasificar(2, 4, 255), R.clasificar(2, 6, 255),"
            "R.clasificar(2, 6, 7), R.clasificar(3, 1, 255), R.clasificar(255, 255, 255), R.clasificar(255, 5, 255)"
            "].map((c) => R.CLASES[c])));"
        )
        self.assertEqual(r, ["bosque", "bosque_degradado", "regeneracion", "otras_tierras",
                             "construido", "agua", "sin_dato", "agua"])

    def test_la_ruta_rodea_el_agua(self):
        # 10 × 5 de bosque con una columna de agua abierta solo en la fila inferior.
        r = self.ejecutar(
            "const w = 10, h = 5, n = w * h, sinia = new Uint8Array(n).fill(1);"
            "for (let y = 0; y < 4; y++) sinia[y * w + 5] = 3;"
            "const { clase, res } = R.superficie({ sinia }, n);"
            "const fuente = new Uint8Array(n); for (let y = 0; y < h; y++) fuente[y * w + 9] = 1;"
            "const { costo, previo } = R.costoAcumulado(res, w, h, fuente, 100);"
            "const parche = new Uint8Array(n); parche[0] = 1;"
            "const ruta = R.trazar(previo, R.mejorCelda(costo, parche));"
            "console.log(JSON.stringify({ ruta, resumen: R.resumir(ruta, clase, w, 100) }));"
        )
        self.assertIn(45, r["ruta"])  # cruza por la fila abierta (x = 5, y = 4)
        self.assertEqual(r["ruta"][0], 0)
        self.assertEqual(r["ruta"][-1] % 10, 9)
        self.assertEqual(r["resumen"]["km"]["agua"], 0)
        self.assertEqual(r["resumen"]["fuera_bosque_km"], 0)

    def test_fuera_de_la_cuenca_no_hay_paso(self):
        r = self.ejecutar(
            "const w = 5, h = 1, sinia = Uint8Array.from([1, 1, 255, 1, 1]);"
            "const { res } = R.superficie({ sinia }, w);"
            "const { costo } = R.costoAcumulado(res, w, h, Uint8Array.from([0, 0, 0, 0, 1]), 100);"
            "console.log(JSON.stringify(Array.from(costo, (c) => Number.isFinite(c))));"
        )
        self.assertEqual(r, [False, False, False, True, True])

    def test_tramos_fuera_del_bosque_y_franja(self):
        r = self.ejecutar(
            "const w = 7, h = 1, sinia = Uint8Array.from([1, 2, 2, 1, 2, 1, 1]);"
            "const { clase, res } = R.superficie({ sinia }, w);"
            "const a = R.costoAcumulado(res, w, h, Uint8Array.from([0, 0, 0, 0, 0, 0, 1]), 100);"
            "const p = R.costoAcumulado(res, w, h, Uint8Array.from([1, 0, 0, 0, 0, 0, 0]), 100);"
            "const ruta = R.trazar(a.previo, 0);"
            "const f = R.franja(p.costo, a.costo, a.costo[0], 0.1);"
            "console.log(JSON.stringify({ r: R.resumir(ruta, clase, w, 100), celdas: f.celdas }));"
        )
        self.assertEqual(r["r"]["tramos_fuera_bosque"], 2)
        self.assertAlmostEqual(r["r"]["longitud_km"], 0.6)
        self.assertAlmostEqual(r["r"]["fuera_bosque_km"], 0.3)
        self.assertEqual(r["celdas"], 7)  # en una sola fila la única ruta ocupa todas las celdas

    def test_reducir_toma_la_moda_y_rasterizar_rellena(self):
        r = self.ejecutar(
            "const v = Uint8Array.from([1, 1, 2, 2,  1, 3, 2, 255,  255, 255, 3, 3,  255, 255, 3, 1]);"
            "const red = R.reducir(v, 4, 4, 2);"
            "const cuadro = { type: 'Polygon', coordinates: [[[1, 1], [3, 1], [3, 3], [1, 3], [1, 1]]] };"
            "const m = R.rasterizar(cuadro, (x, y) => [x, y], 4, 4);"
            "console.log(JSON.stringify({ red: Array.from(red.v), m: Array.from(m) }));"
        )
        self.assertEqual(r["red"], [1, 2, 255, 3])
        self.assertEqual(r["m"], [0, 0, 0, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 0, 0, 0])


if __name__ == "__main__":
    unittest.main()


@unittest.skipUnless(NODE, "node no disponible")
class RiberaYDetalleJsTests(unittest.TestCase):
    ejecutar = RutasCorredorJsTests.ejecutar

    def test_clasificacion_con_detalle_y_ribera(self):
        # (sinia, jrc, esri, detalle, ribera)
        casos = [
            (1, 1, 255, 1, 4, "bosque_ribera"), (1, 1, 255, 1, 5, "bosque"), (1, 1, 255, 8, 1, "plantacion"),
            (1, 1, 255, 9, 255, "regeneracion"), (2, 6, 255, 26, 3, "ribera_sin_bosque"),
            (2, 6, 255, 26, 255, "otras_tierras"), (2, 6, 255, 28, 1, "construido"), (2, 6, 255, 27, 1, "agua"),
            (1, 2, 255, 2, 1, "bosque_degradado"),
        ]
        codigo = ",".join(f"R.CLASES[R.clasificar({a},{b},{c},{d},{e})]" for a, b, c, d, e, _ in casos)
        r = self.ejecutar(f"console.log(JSON.stringify([{codigo}]));")
        self.assertEqual(r, [x[-1] for x in casos])

    def test_la_ruta_prefiere_el_bosque_de_ribera(self):
        # 3 filas de bosque; la fila inferior es ribera. Con la misma longitud, la ruta va por ella.
        r = self.ejecutar(
            "const w = 8, h = 3, n = w * h, sinia = new Uint8Array(n).fill(1), ribera = new Uint8Array(n).fill(255);"
            "for (let x = 0; x < w; x++) ribera[2 * w + x] = 3;"
            "const { clase, res } = R.superficie({ sinia, ribera }, n);"
            "const f = new Uint8Array(n); f[1 * w + 7] = 1;"
            "const { costo, previo } = R.costoAcumulado(res, w, h, f, 30);"
            "const p = new Uint8Array(n); p[1 * w] = 1;"
            "const ruta = R.trazar(previo, R.mejorCelda(costo, p));"
            "console.log(JSON.stringify({ filas: ruta.map((i) => Math.floor(i / w)), km: R.resumir(ruta, clase, w, 30).km.bosque_ribera }));"
        )
        self.assertGreaterEqual(r["filas"].count(2), 4)
        self.assertGreater(r["km"], 0)

    def test_reducir_clases_conserva_riberas_y_composicion(self):
        r = self.ejecutar(
            # Bloque 4×4 de otras tierras con una franja de ribera sin bosque de 1 columna (25 %).
            "const C = R.C, v = new Uint8Array(16).fill(C.otras_tierras); for (let y = 0; y < 4; y++) v[y * 4 + 1] = C.ribera_sin_bosque;"
            "const red = R.reducirClases(v, 4, 4, 4);"
            "const clase = Uint8Array.from([C.bosque, C.otras_tierras, C.otras_tierras, C.construido]), cod = Uint8Array.from([1, 26, 255, 28]);"
            "const comp = R.composicion([0, 1, 2, 3], clase, cod, 4, 100);"
            "console.log(JSON.stringify({ red: R.CLASES[red.v[0]], comp }));"
        )
        self.assertEqual(r["red"], "ribera_sin_bosque")
        self.assertEqual(r["comp"], {"26": 0.1, "otras_tierras": 0.1, "28": 0.1})

    def test_remuestrear_toma_el_minimo(self):
        # Origen 4×4 con un cauce (1) en una sola celda; destino 2×2 sobre la misma extensión.
        r = self.ejecutar(
            "const lim = [[9, -80], [9.01, -79.99]], o = new Uint8Array(16).fill(255); o[1 * 4 + 1] = 1;"
            "console.log(JSON.stringify(Array.from(R.remuestrear(o, lim, 4, 4, lim, 2, 2))));"
        )
        self.assertEqual(r, [1, 255, 255, 255])


@unittest.skipUnless(NODE, "node no disponible")
class EnlacesEntrePoligonosJsTests(unittest.TestCase):
    """Enlaces de menor costo entre las partes de un polígono (Simulador, «Mi polígono»)."""

    def ejecutar(self, codigo: str):
        script = f"const R = require({json.dumps(str(RAIZ / 'webapp/static/js/rutas_corredor.js'))});\n{codigo}"
        salida = subprocess.run([NODE, "-"], input=script, capture_output=True, text=True, check=True)
        return json.loads(salida.stdout)

    def test_ventana_y_recorte(self):
        r = self.ejecutar(
            "const w = 6, h = 4, m = new Uint8Array(w * h); m[1 * w + 2] = 1; m[2 * w + 3] = 1;"
            "const v = R.ventana([m], w, h, 1);"
            "const datos = Uint8Array.from({ length: w * h }, (_, i) => i);"
            "console.log(JSON.stringify({ v, rec: Array.from(R.recortar(datos, w, v)), vacia: R.ventana([new Uint8Array(w * h)], w, h, 1) }));"
        )
        self.assertEqual(r["v"], [1, 0, 5, 4])
        self.assertEqual(r["rec"][:4], [1, 2, 3, 4])
        self.assertEqual(len(r["rec"]), 16)
        self.assertIsNone(r["vacia"])

    def test_arbol_minimo_une_todo_y_mide_lo_que_no_es_bosque(self):
        # Fila de 9 celdas: A(0) bosque, 1-2 pasto, B(3), 4 bosque, C(5), 6-8 bosque; D(8).
        r = self.ejecutar(
            "const w = 9, h = 1, sinia = Uint8Array.from([1, 2, 2, 1, 1, 1, 1, 1, 1]);"
            "const { clase, res } = R.superficie({ sinia }, w);"
            "const m = (i) => { const x = new Uint8Array(w); x[i] = 1; return x; };"
            "const r = R.enlacesMinimos(res, w, h, [m(0), m(3), m(5), m(8)], 100);"
            "console.log(JSON.stringify({ redes: r.redes, n: r.enlaces.length,"
            " fuera: r.enlaces.map((e) => R.resumir(e.ruta, clase, w, 100).fuera_bosque_km).reduce((a, b) => a + b, 0),"
            " pares: r.enlaces.map((e) => [e.i, e.j]).sort() }));"
        )
        self.assertEqual(r["redes"], 1)
        self.assertEqual(r["n"], 3)
        self.assertEqual(sorted(map(tuple, r["pares"])), [(0, 1), (1, 2), (2, 3)])
        self.assertAlmostEqual(r["fuera"], 0.2, places=2)

    def test_parte_sin_celda_transitable_queda_fuera(self):
        r = self.ejecutar(
            "const w = 4, h = 1, sinia = Uint8Array.from([1, 1, 255, 1]);"
            "const { res } = R.superficie({ sinia }, w);"
            "const m = (i) => { const x = new Uint8Array(w); x[i] = 1; return x; };"
            "const r = R.enlacesMinimos(res, w, h, [m(0), m(2), m(3)], 100);"
            "console.log(JSON.stringify({ validas: r.validas, redes: r.redes, n: r.enlaces.length }));"
        )
        self.assertEqual(r["validas"], [True, False, True])
        self.assertEqual(r["n"], 0)
        self.assertEqual(r["redes"], 3)

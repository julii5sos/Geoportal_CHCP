# Decisiones metodológicas de la integración

Fecha: 2026-11-21. Repositorio de destino: `julii5sos/Geoportal_CHCP`.

## Fuentes revisadas

| Origen | Versión del método | Papel en la integración |
|---|---|---|
| `geoportal-chcp-conectividad-ecologica` (commit `67247c1`) | `MT-2026.7-DIAGNOSTICO-INTEGRADO` | **Base**: motores, API Flask, interfaz, datos y 193 pruebas. |
| `visor-preevaluacion-territorial` (commit `cb0e0db`) | `MT-2026.4` (UX-0.2.9) | Antecesor. Revisado regla por regla; no aporta lógica ausente en la base. |
| `conectividad_canal.zip` (diseño de referencia) | Motor propio (Dynamic World, FRAGSTATS, riesgo RF, KBA) | **Solo modelo visual**. Su motor no se incorporó. |

## Comparación MT-2026.4 frente a MT-2026.7

Comparación automática de constantes y funciones de `metodologia_indice.py`:

| Elemento | Visor (MT-2026.4) | Base (MT-2026.7) | Decisión |
|---|---|---|---|
| Peso NDVI | 0.0 (solo visual) | 0.5 con umbrales | MT-2026.7 (exigido por el prompt) |
| Puntaje máximo | 6.0 | 6.5 | MT-2026.7 |
| Umbrales JRC, Hansen, ESRI, GEDI | idénticos | idénticos | Sin cambio |
| Umbrales NDVI | ausentes | Δ ≤ −0.15, NDVI inicial ≥ 0.4, ≥ 0.12 ha y 5 %, ≥ 70 % válido | MT-2026.7 |
| `clasificar_prioridad` | idéntica | idéntica | Sin cambio |
| `evaluar_consistencia` | texto «recuperación» | texto «regeneración forestal» | Base |
| Prioridad integrada de visita | ausente | hasta +1.5 por corredor; máximo 8.0 | Base |
| Contexto estructural 2021 | ausente | clasifica, no suma puntos | Base |

No se modificó ninguna fórmula. `METODOLOGIA_VERSION` es ahora la única
declaración de versión (`chcp/nucleo/metodologia_indice.py`) y se expone en
`/api/v1/config` y en cada resultado de preevaluación. Las referencias históricas
a `MT-2026.15` y `MT-2026.17` pertenecían a la interfaz Streamlit y no se migraron.

## Elementos no migrados

- Interfaz Streamlit (`app.py`, `app_experiencia.py`, `app_temporal.py` y sus
  componentes): queda como respaldo en el repositorio de origen.
- Módulo de fincas: excluido como elemento principal, según el prompt maestro.
- Motor del ZIP de referencia (Dynamic World, riesgo Random Forest, KBA,
  prioridades proteger/restaurar/vigilar): metodología distinta, sin validar contra
  Earth Engine en su propio README. Puede evaluarse por separado.

## Cambios agregados en esta integración

- **Serie anual 2020–2025** (`annual_series`) en la preevaluación: superficie de
  degradación, deforestación y regeneración JRC TMF por año y pérdida Hansen del
  año (2021–2025). Las fuentes no se suman. Alimenta la gráfica «Evolución de
  cambios».
- **Gráfico de dinámica JRC**: usa las seis clases excluyentes de JRC TMF del año
  diagnóstico, de modo que los porcentajes suman 100 % del área. La pérdida Hansen
  se presenta aparte porque no es una clase excluyente de JRC.
- Leaflet se sirve localmente y la política CSP ya no permite scripts de terceros.

## Pendiente de verificación

- Ejecutar `scripts/verificar_geoportal_gee.py` con credenciales locales para
  comprobar la serie anual contra Earth Engine.
- Leyenda de los códigos 10–33 del ráster `SINIA_2021_USO_SUELO_RASTER10M`
  (contrastar con los geoservicios de MiAMBIENTE; no se inventan nombres).
- Secciones 13 en adelante del prompt maestro (ERI y siguientes), que llegaron
  incompletas.

## Hallazgo del precálculo por subcuenca (2026-11-21)

Con el índice `MT-2026.7` sin cambios, **47 de 54 territorios** (CHCP y 53 subcuencas)
resultan en prioridad **Alta**, 6 en Media y 1 en Preventiva. Los umbrales de
activación combinan una superficie absoluta pequeña (p. ej., 0.5 ha de deforestación
JRC o 0.18 ha de pérdida Hansen) con un porcentaje del área; fueron diseñados para
predios y polígonos pequeños. En subcuencas de miles de hectáreas el criterio
absoluto casi siempre se cumple y el índice tiende a saturarse.

No se modificó ninguna fórmula. Para comparar subcuencas entre sí el panel ordena
por puntaje y muestra superficies y porcentajes reales. Una recalibración de
umbrales por escala territorial sería una nueva versión del método y requiere
decisión explícita del equipo.

## Mapas de la ficha, análisis ripario y simulador de restauración (2026-11-22)

- **Mapas temáticos.** Ocho capas por territorio (SINIA 2021, JRC TMF 2025, Hansen 2021–2025, cambio ESRI 2017→2024, cambio NDVI 2020→2025, ERI, señales coincidentes y franja riparia) se piden a Earth Engine con `computePixels` en una malla Web Mercator (≤ 900 px por lado, ≥ 10 m) y se colorean con leyendas fijas en `chcp/gee/mapas_ficha.py`. Son ilustraciones: las superficies siguen calculándose a la resolución nativa de cada fuente.
- **Red hídrica.** Se reutiliza la misma definición del ERI: cauces MERIT Hydro con área de drenaje ≥ 1 km². La distancia al cauce se interpola (bilineal) desde la malla de 90 m, por lo que las franjas de 30, 50 y 100 m son indicativas. Desde 2026-11-23 los ríos dibujados son los del IGNTG (ver «Hidrografía oficial»). Para que el análisis ripario use también el IGNTG, la red debe subirse como asset del proyecto.
- **Bosque ripario.** SINIA 2021 (oficial, la misma base de la conectividad) y árboles ESRI 2024 como segunda fuente. Las orillas sin bosque se describen por clases de pendiente (0–15 %, 15–30 %, ≥ 30 %, Copernicus DEM 30 m); no es un modelo de erosión ni de caudal.
- **Simulador de restauración.** Recalcula en el navegador componentes, parches aislados y el IIC binario (misma fórmula que `metricas_paisaje.py`, verificada en `tests/test_red_conectividad_js.py`). Una franja restaurada se modela como un enlace nuevo; su superficie no se suma al hábitat (resultado conservador). Las brechas candidatas combinan las del motor y el enlace más corto entre cada par de redes (≤ max(4 × umbral, 2 km)), medido entre vértices. La priorización ordena por ganancia de IIC por hectárea con el ancho elegido (30/60/100 m). Es un resultado estructural: no considera resistencia del paisaje, tenencia ni costos.

## Análisis de polígonos propios sin Earth Engine en tiempo real (2026-11-22)

- **Precálculo:** el precálculo de cada subcuenca guarda, además de los mapas coloreados, **mapas de valores** sin pérdida (`data/mapas/<id>/<capa>.v.png`, escala de grises).
  - Capas: JRC 2025, Hansen 2021–2025, cambio ESRI, SINIA 2021, coincidencias, franja riparia, ERI, cambio de NDVI y altura GEDI.
  - Una capa auxiliar de bits marca la línea base arbórea Hansen, el NDVI válido, el descenso fuerte de NDVI y el GEDI válido.
  - La codificación se publica en `codificacion_valores`.
- **Cálculo en el navegador:** al dibujar o subir un polígono, el navegador lo rasteriza sobre la malla de cada subcuenca que toca, suma superficies por clase y aplica **exactamente** las reglas MT-2026.7: señales, puntaje, consistencia y prioridad de visita con corredores del Almanaque Azul. `tests/test_analisis_poligono_js.py` compara 300 casos con `metodologia_indice.py`.
- **Red de parches:** usa los parches oficiales 2021 que toca el polígono y sus enlaces precalculados (umbral de 500 m).
- **Cada píxel una sola vez (corrección 2026-11-23):** la máscara de cada malla es el polígono **intersecado con su subcuenca**. Las mallas de subcuencas vecinas se solapan y, fuera de su subcuenca, los mapas de valores generados hasta el 2026-11-22 tenían 0 (código válido) en lugar de 255; un polígono que cruzaba subcuencas contaba dos veces la superficie y sumaba ese 0 como pérdida Hansen. Hansen suma ahora solo los códigos 21–25. La generación usa `unmask(SIN_DATO, False)`.
- **Fragmentación en polígonos (2026-11-23):** los parches oficiales 2021 de las subcuencas cercanas se rasterizan en una malla UTM 17N de 10 m (más gruesa solo en polígonos muy grandes) con 250 m de margen exterior.
  - Fragmentos: bosque contiguo (8 vecinos) dentro del polígono; se indica cuántos continúan fuera.
  - El límite dibujado **no** cuenta como borde: la densidad de borde y el bosque interior (50, 100 y 200 m, como en `metricas_paisaje.py`) se miden contra el no bosque real, también fuera del polígono. Así un trazo arbitrario no crea bordes artificiales.
  - Por eso las cifras no son idénticas a las de la ficha de una subcuenca, donde el límite recorta los parches. La distancia entre parches y la cohesión no se calculan para polígonos porque dependen de ese recorte.
- **Limitaciones:**
  - El píxel es de 10 m en casi todas las subcuencas (16 m en las dos más grandes desde la malla fina de 2026-12-01; antes, hasta 64 m). En polígonos pequeños para la malla las superficies son aproximadas: ver «Polígonos pequeños: fracción de píxel y límites por efecto de borde».
  - Los resultados corresponden a la fecha del último precálculo.
  - La versión con Earth Engine sigue siendo la referencia para áreas fuera de la CHCP o para parámetros distintos.

## Rutas de menor costo al Corredor Biológico Mesoamericano (2026-11-22)

- **Objetivo:** desde un parche de bosque del simulador, mostrar por dónde conectaría con el Corredor Biológico Mesoamericano cruzando la menor cantidad posible de terreno hostil. Responde en parte a la limitación de distancia euclidiana del simulador (auditoría E.2, punto 3).
- **Destinos:** los tramos mesoamericanos de la capa de corredores del Almanaque Azul (`es_mesoamericano`).
  - **Tramo este:** unas 89 000 ha dentro de la cuenca.
  - **Tramo San Lorenzo:** unas 777 ha dentro de la cuenca.
  - **Tramo oeste:** a unos 16 km de la cuenca; no se evalúa.
- **Superficie de resistencia:** mapas de valores precalculados de la cuenca completa (`data/mapas/chcp`), reducidos por moda a ≤ 1 000 celdas por lado. Valores relativos al bosque sin perturbación:

  | Cobertura | Fuente | Resistencia |
  |---|---|---|
  | Bosque | SINIA 1 con JRC 1 | 1 |
  | Bosque degradado | SINIA 1 con JRC 2 o 3 | 2 |
  | Regeneración | SINIA 2 con JRC 4 | 5 |
  | Otras tierras | SINIA 2 | 25 |
  | Área construida | ESRI 2024, clase 7 | 100 |
  | Agua | SINIA 3 o JRC 5 | 1 000 |
  | Sin dato (fuera de la cuenca) | — | sin paso |

  Son un **supuesto del modelo** (escala ordinal de opinión experta, práctica habitual según Zeller et al. 2012). No se calibraron con datos de movimiento de ninguna especie. La capa ESRI 2024 (`esri_2024`, solo valores) se genera a partir de la actualización de datos posterior a este cambio; mientras falte, el área construida cuenta como «otras tierras» y la interfaz lo indica.
- **Algoritmo:**
  - Costo acumulado (Dijkstra, 8 vecinos, costo de paso = media de las resistencias × longitud) desde cada tramo.
  - La ruta parte de la celda del parche con menor costo y sigue las celdas previas.
  - La **franja de alternativas** reúne las celdas donde costo(parche → celda) + costo(celda → tramo) ≤ (1 + t) × costo óptimo, con t = 5, 10 o 20 %. Es un corredor de menor costo al estilo de Linkage Mapper.
- **Resultados por ruta:**
  - longitud total;
  - kilómetros por bosque;
  - kilómetros fuera del bosque («a restaurar») y número de tramos continuos fuera del bosque;
  - kilómetros sobre agua y sobre área construida.
- **Pruebas:** `tests/test_rutas_corredor_js.py`.
- **Limitaciones:**
  - Celdas de unos 40 a 230 m según la versión de los datos.
  - Solo dentro de la cuenca.
  - No considera tenencia de la tierra, carreteras (salvo como área construida) ni pendiente.
  - Una ruta hipotética no garantiza su uso por la fauna y requiere verificación en campo.

## Correcciones del simulador de restauración tras la revisión científica (2026-11-22)

Detalle y estado en `docs/auditoria/E_COHERENCIA_ECOLOGICA.md` (tabla de limitaciones) y en la matriz (E6–E11).

- **Red ampliada (precálculo, `red_simulacion` versión 2):** se añade al resultado de `analizar_fragmentacion_geojson` sin cambiar las métricas oficiales ni MT-2026.7.
  - **Nodos:** parches de la subcuenca con su superficie completa (sin cortar en la divisoria) y parches hasta `MARGEN_SIMULACION_M = 1000` m fuera. El margen no supera el contexto exterior leído del asset (5 km en el precálculo).
  - **Aristas:** todas las de hasta `DISTANCIA_MAX_SIMULACION_M = 1000` m, con su distancia. El navegador las filtra por umbral (250, 500 y 1 000 m).
  - **Área de paisaje:** subcuenca + margen. Se conserva la red anterior (aristas al umbral y superficies recortadas) por compatibilidad.
- **Conectividad equivalente:** EC = √N, con N = Σᵢ Σⱼ aᵢ·aⱼ/(1 + nlᵢⱼ) (el numerador del IIC). No depende del área de paisaje y es comparable entre subcuencas. La ganancia relativa es la misma en IIC, N y EC².
- **Ganancia exacta por enlace (`gananciaEnlace`):**
  - *Entre redes distintas:* ΔN = 2 Σₖ Σₘ Sₐ(k)·S_b(m)/(2 + k + m), donde Sₐ(k) es la superficie a k saltos de a.
  - *Dentro de la misma red:* se recalcula exactamente el acortamiento de caminos con la matriz de saltos de la componente (hasta 3 000 parches).
  - Se verifica frente al recálculo completo en 300 grafos aleatorios.
- **Efectividad según el ancho:** e(ancho) = min(1, ancho / ancho de referencia); referencia por defecto de 100 m. Supuesto explícito para no favorecer franjas angostas que serían casi todo borde; los efectos de borde en bosques tropicales penetran de decenas a cientos de metros (Laurance et al. 2002; Broadbent et al. 2008). No está calibrado con especies.
- **Cruces de agua y zonas construidas:** cada brecha se muestrea cada ⅓ de píxel sobre la malla completa de la cuenca, con la misma clasificación que las rutas al corredor. Se marca cuando cruza al menos un píxel completo de agua o de zona construida (ESRI 2024, clase 7), para no marcar orillas.
- **Robustez:** puesto de cada brecha con cada umbral. «Robusta» = entre las primeras (25 % de las candidatas, entre 3 y 10) con todos los umbrales; «depende del umbral» = solo con alguno.
- **Candidatos:**
  - brechas del motor;
  - el enlace más corto entre cada par de redes;
  - el enlace más corto entre las redes que se forman con 250 m, que con umbrales mayores acortan caminos.
  - Al menos un extremo debe estar en la subcuenca.
- **Plan voraz:** hasta 8 pasos; en cada uno se elige la mayor ganancia × efectividad / ha sobre la red ya modificada. No garantiza el óptimo combinatorio.

## Hidrografía oficial y cobertura detallada en las rutas al corredor (2026-11-23)

### Red hidrográfica del IGNTG

- **Fuente:** Instituto Geográfico Nacional Tommy Guardia, «Hidrografía y drenajes» 2022, de los mapas topográficos 1:25 000 (EPSG:32617). Se usaron dos capas:
  - `Redhidrologica_2022`: 52 ríos principales en todo el país, 7 en la cuenca.
  - `Redhidrologica2_2022`: 18 405 tramos de ríos y quebradas, 861 en la cuenca.

  En total, unos 2 570 km de cauces dentro de la CHCP.
- **Producto derivado:** `scripts/preparar_hidrografia_igntg.py` genera `data/hidrografia/riparia_igntg.v.png` y su `.json`. Es una malla EPSG:3857 de 20 m sobre la cuenca más 2 km, con la distancia al cauce por clases:
  - 1 = cauce (≈ ±10 m);
  - 3 = ≤ 30 m;
  - 4 = ≤ 50 m;
  - 5 = ≤ 100 m.

  También genera `data/hidrografia/rios_igntg_chcp.geojson`: los cauces recortados a la cuenca + 2 km, simplificados a 5 m, con nombre, nombre alternativo, tipo, afluente de y red (principal o secundaria). La red del IGNTG es de **acceso abierto** (confirmado por el equipo del proyecto, 2026-11-23); se cita al IGNTG como productor.
- **Ríos dibujados:** `rios.json` de cada territorio se recorta localmente de esa red (`chcp/territorio/hidrografia.py`, sin Earth Engine) y sustituye a HydroSHEDS. Solo se recurre a HydroSHEDS en las subcuencas donde el IGNTG no cartografía cauces (5 de las 25 con mapas en esta versión). La fuente queda en `mapas.rios_fuente`.
- **Uso:** la franja ribereña de las rutas es de **≤ 50 m** a cada lado del cauce. La Ley 1 de 1994 (Ley Forestal), art. 23, protege a cada lado de ríos y quebradas una franja igual o mayor al ancho del cauce y nunca menor de 10 m. La banda de 50 m es mayor que ese mínimo legal porque la malla de rutas tiene celdas de 40 a 80 m, y coincide con una de las bandas del análisis ripario del geoportal.
- **Remuestreo:** a la malla de la cuenca se pasa con el mínimo de 2 × 2 submuestras, para no perder cauces estrechos. En la reducción de la malla de rutas, una celda es ribereña si al menos el 25 % de sus subceldas lo son.
- **Pendiente:** el análisis ripario de la ficha (ERI) sigue con MERIT Hydro. Pasarlo al IGNTG exige subir la red como asset de Earth Engine.

### Cobertura y uso del suelo 2021 detallada (SINIA–MiAMBIENTE)

- **Nueva capa de valores** `sinia_2021_detalle` en los mapas precalculados, tomada del raster `SINIA_2021_USO_SUELO_RASTER10M`. La correspondencia código → categoría se lee de `data/leyendas_sinia.json`: los 18 códigos presentes en la CHCP están verificados espacialmente. Un código no verificado se muestra como «Código N (sin verificar)».
- **Composición de lo que corta un corredor:**
  - en cada brecha se muestrea la línea sobre la malla completa;
  - en cada ruta se recorren sus celdas.

  En ambos casos se suma la longitud **fuera del bosque** por código detallado («Corta: Pasto 70 % · Área poblada 20 %…»). Donde falta el código, se usa la clase del modelo.
- **Base forestal:** la categoría general «Bosques y otras tierras boscosas» incluye en la cuenca unas 7 845 ha de plantaciones (códigos 7 y 8) y 2 793 ha de rastrojo (código 9), según el inventario de `docs/DICCIONARIO_CAPAS_SINIA.md`. Las métricas oficiales siguen usando la categoría general. Las rutas las distinguen cuando está la capa detallada.

### Resistencias de las rutas (supuesto del modelo, sin calibrar con especies)

| Clase | Regla | Resistencia |
|---|---|---|
| Bosque de ribera | Bosque natural o secundario a ≤ 50 m de un cauce del IGNTG | 0,5 |
| Bosque | SINIA general 1, JRC sin perturbación | 1 |
| Bosque degradado | SINIA general 1 con JRC 2 o 3 | 2 |
| Plantación | Detallado 7 u 8 | 3 |
| Regeneración o rastrojo | Detallado 9, o JRC 4 | 5 |
| Ribera sin bosque | Otras tierras a ≤ 50 m de un cauce | 10 |
| Otras tierras | Pasto, cultivos, vegetación herbácea, etc. | 25 |
| Zona construida | Detallado 28 (poblada), 29 (infraestructura), 30 (minería), o ESRI 2024 clase 7 | 100 |
| Agua | Detallado 27, SINIA general 3 o JRC 5 | 1 000 |

- La ribera sin bosque tiene una resistencia menor que las otras tierras: así la ruta tiende a seguir los ríos donde habría que restaurar, que son franjas protegidas por ley.
- Las rutas informan los km por ribera con bosque, los km de ribera sin bosque y los km por plantación.

## SINIA 2012 en las barras de bosque por producto (2026-12-03)

- Se agrega la capa oficial 2012 bosque / no bosque (5 m, `SINIA_2012_BOSQUE_BINARIO_RASTER5M`) a las barras de
  bosque por producto. Su clase «Bosque» es la categoría amplia de ese año e incluye plantaciones
  (`MASCARAS_FORESTALES["2012_binario"]`); colores de la tabla de atributos del ráster oficial.
- Se calcula con el modo «solo-sinia-2012», que solo agrega ese año a `territorios[*].sinia`.
- El mapa SINIA 2021 detallado de la cuenca completa y del entorno (+25 km) se generó antes de la lectura por
  moda y tenía códigos que no existen a escala nativa (p. ej. 15, Cítrico). El modo «solo-mapa-sinia-detalle»
  ahora rehace las capas con esos códigos y las del entorno.

## Series anuales y Plataforma SIG por temas (2026-11-23)

- **Por qué:** la Plataforma SIG mostraba sobre todo JRC; ESRI, NDVI, Hansen y GEDI apenas aparecían, y no se podía ver la evolución año por año ni comparar dos años.
- **Series anuales (`scripts/precalcular_series.py`, flujo «Series anuales»):** por territorio (CHCP y 53 subcuencas), mapas por año y superficies por clase.
  - JRC TMF 1990–2025: estado de cada año (6 clases).
  - Hansen 2001–2025: año de la pérdida (un mapa) y superficie por año, más la cobertura arbórea del año 2000 (≥ 30 %).
  - ESRI 2017–2025: clase de cada año (sin la clase 10, nubes).
  - NDVI 2017–2025: los cinco intervalos de METODOLOGIA.md y el NDVI medio.
  - Superficies con `ee.Image.pixelArea` a la escala nativa (30, 30, 10 y 20 m). Mapas como PNG de valores (255 = sin dato) que el navegador colorea y filtra por clase.
- **El índice no cambia:** MT-2026.7 sigue usando los períodos fijos (`PERIODOS_ANALISIS`). Las series sirven para ver la evolución y comparar años; cada tarjeta dice qué período usa el índice.
- **Plataforma SIG por temas** (modelo MapBiomas): un tema a la vez (preevaluación, JRC, Hansen, ESRI, NDVI, GEDI, SINIA, fragmentación, corredores, franjas riparias, ERI).
  - Leyenda con clases que se pueden ocultar y barra de años sobre el mapa.
  - Panel de gráficas: superficie por clase del año, evolución, comparación de dos años (mancuernas) y subcuencas con mayor proporción de una clase.
  - La preevaluación muestra las cinco fuentes con el mismo peso visual, cada una con su umbral y su señal.
  - Cada gráfica tiene tooltip, leyenda y tabla equivalente.
- **Polígonos:** las series se calculan en el navegador contando los píxeles de los mapas por año dentro del polígono ∩ subcuenca (superficie aproximada, como el resto de la estimación local).
- **Sin series todavía:** cada tema muestra las cifras del período del índice y un aviso de que las series se generan con el flujo «Series anuales».

## Polígonos pequeños: fracción de píxel y límites por efecto de borde (2026-12-01)

Reemplaza la regla D4 de la auditoría (`docs/auditoria/D_PARIDAD_PROCESAMIENTO.md`), que rechazaba el análisis cuando el error de borde estimado, perímetro × píxel / (2 × área), pasaba del 25 %. Con píxeles de 40 a 64 m en las subcuencas grandes, esa regla dejaba sin respuesta fincas de menos de unas 10 ha y conjuntos de fincas pequeñas.

- **Fracción de píxel.** Cada píxel cuenta por la fracción que cae dentro del polígono, medida con 8 × 8 submuestras por píxel (regla par-impar, centro de cada submuestra). Antes contaba entero si su centro caía dentro y nada si caía fuera. Es la ponderación por área de la estadística zonal estándar: `reduceRegion` de Earth Engine pondera por defecto por la fracción del píxel dentro de la región, y exactextract (R, QGIS) hace lo mismo. Las medias (GEDI, ERI, NDVI) se ponderan igual. Elimina el sesgo sistemático del borde; no puede saber en qué parte del píxel está cada clase.
- **Límites por efecto de borde.** Para cada indicador se dan tres valores: el central (fracciones), el mínimo (solo píxeles enteros dentro) y el máximo (todos los píxeles que tocan el polígono). El puntaje y la categoría se calculan con los tres. Son **cotas**, no un intervalo de confianza estadístico, y no incluyen el error de clasificación de cada mapa, que se informa aparte (sección «Exactitud»).
- **Incertidumbre de borde:** (máximo − mínimo) / (2 × central) de la superficie analizada.
- **Confianza (decisión metodológica propia; ninguna norma fija estos umbrales):**
  - hasta 10 %: **normal**;
  - más de 10 % y hasta 40 %: **orientativo**, con los límites visibles;
  - más de 40 %, o menos de 4 píxeles de superficie: **solo rango**, con el aviso de que sirve para decidir la visita y no para medir. Se apoya en la idea de unidad mínima cartografiable: un objeto de pocos píxeles se puede detectar, no medir.
- **Píxel de cada parte.** Cada parte de un polígono se mide en la malla de la subcuenca donde está, no con el píxel más grueso de las subcuencas que toca el conjunto.
- **Varias partes (p. ej. fincas).** Se informa el total y una tabla por parte con superficie, bosque SINIA 2021 (con límites), pérdida Hansen 2021–2025, JRC deforestado + degradado, píxel y confianza. Las partes no deben solaparse: una zona común se contaría dos veces.
- **Ya no se rechaza ningún polígono** dentro de la CHCP. La paridad con Python (`chcp/nucleo/estimacion_local.py`, con pesos) se comprueba en `tests/test_analisis_poligono_js.py`.


## Simulador: tareas, sugerencia automática y preferencia ribereña (2026-12-01)

- **Una sola vista para todo público.** No hay modos «sencillo» y «técnico»: arriba van la tarea, el botón «Sugerirme dónde restaurar» y cuatro cifras (redes de bosque, % del bosque en la red principal, mejora de la conectividad IIC, hectáreas). La tabla técnica completa (IIC, EC, sensibilidad a 250 m, 500 m y 1 km, escenarios A y B) y el alcance del simulador quedan en un desplegable. Cada término tiene un botón «i» con su definición.
- **Tres tareas con un mismo fin, llegar al Corredor Biológico Mesoamericano:** reconectar el bosque de la subcuenca y llevar la red principal al corredor (ruta desde el parche mayor de la red principal, con las franjas del escenario aplicadas); conectar un parche con el corredor; y trabajar con una finca o polígono, que muestra el corredor propio en dos tramos (dentro del área: enlaces de menor costo entre los polígonos y el bosque principal; hasta el Mesoamericano: ruta de menor costo) y la suma de lo que habría que restaurar con el ancho elegido.
- **Sugerencia automática.** Usa el mismo plan voraz de hasta 8 enlaces y se detiene cuando una franja adicional aportaría menos de la décima parte de la ganancia de IIC de la primera, para no proponer hectáreas con ganancias marginales. El plan completo sigue disponible.
- **Preferencia ribereña (activable).** Puntaje de orden = ganancia de IIC por hectárea ajustada por el ancho × (1 + 0.5 × f), donde f es la fracción del tramo sin bosque de la brecha que es orilla sin bosque (franja de 50 m a cada lado de los cauces del IGNTG). Sin esa capa, f = 0.5 si el punto medio de la brecha está a menos de 150 m de un cauce. Solo cambia el orden de las sugerencias y del plan; las ganancias de IIC y EC informadas no se ponderan. Justificación: la vegetación ribereña protege el agua y funciona como paso, y la Ley 1 de 1994 (art. 23) protege al menos 10 m a cada lado de ríos y quebradas. El peso 0.5 es un supuesto declarado, no una calibración.
- **Finca.** Las sugerencias pueden limitarse a brechas que tocan el polígono (muestreo de 11 puntos a lo largo de la brecha). Al traer o subir un polígono, el simulador abre la subcuenca donde cae su centro.

**Ajuste del mismo día.** Las cifras clave pasan a una banda encima del mapa. «Conectar con el Corredor Mesoamericano» calcula sola la ruta desde el parche mayor de la red principal, con las franjas de la propuesta activa, y un clic en otro parche cambia el origen. El botón «Siguiente: llevar esta red al Corredor Mesoamericano» solo lleva a esa tarjeta, así que hay un único camino al corredor. Cada franja lleva un número en el mapa y su «por qué aquí»: qué redes une y cuánto bosque suma, la longitud sin bosque, lo que corta según la cobertura SINIA 2021 (detallada donde existe), la orilla que restaura y si es robusta a 250 m, 500 m y 1 km. Los escenarios se llaman ahora «Propuesta A y B» y se pueden copiar de una a otra. La franja morada clara de las rutas se llama «Zona de rutas alternativas».

### Franjas que siguen el terreno, con el mapa 2023 como segunda revisión

Una franja ya no es la línea recta entre dos parches. Es el camino de **menor costo de restauración** entre ellos sobre la malla de cobertura de la cuenca (SINIA 2021 general y detallado, ribera IGNTG de 50 m, JRC 2025 y ESRI 2024; celdas de unos 43 m), calculado en una ventana alrededor de la brecha (margen de 600 m o 0.6 veces la distancia recta). Se calcula en el navegador (`franjas_restauracion.js`).

- **Costos relativos (supuesto de diseño, no un costo económico):**
  - bosque y bosque de ribera: 0.02 (se aprovechan, no se restauran);
  - bosque degradado: 0.3 (enriquecimiento);
  - plantación: 0.8;
  - orilla sin bosque: 0.8 (prioridad legal y ecológica);
  - rastrojo: 1 (regeneración natural asistida, la opción más barata);
  - pasto, cultivo u otras tierras: 2.5;
  - camino o zona construida: 40;
  - agua: 60;
  - sin dato: no se pasa.
- **Ríos y caminos:** se pueden atravesar pero no cuentan como superficie a restaurar. Una franja que cruzaría más de 150 m de agua (un lago) o más de 100 m de zona construida se considera inviable y se excluye.
- **Segunda revisión con el mapa oficial 2023:** se usa el ráster «bosque 2021 frente a 2023» de MiAMBIENTE (código 1). Donde una celda sin bosque en 2021 figura como bosque en 2023, su costo se multiplica por 0.4: posible regeneración, que se informa como «a confirmar en campo». Donde el bosque de 2021 que usa la franja no figura en 2023, se avisa. Como los dos mapas se hicieron con métodos distintos, no se presenta como cambio medido.
- **Superficie:** metros fuera del bosque del trazado × ancho elegido. Con eso se ordena por ganancia de IIC por hectárea y se arma el plan; el enlace del grafo sigue siendo el mismo par de parches.
- **Dibujo:** la franja se dibuja con su ancho real según el zoom: gruesa donde hay que restaurar y punteada donde pasa por bosque existente.
- **Exportación GeoJSON:** la línea del trazado, con distancia recta, recorrido, metros a restaurar, metros por bosque, orilla, rastrojo y metros que ya figuran como bosque en 2023.

### Corredor de la finca o de varias fincas (2026-12-01)

Al traer o subir una o varias fincas (dibujadas en la Plataforma, KML o GeoJSON en WGS 84; con huecos, diminutas o grandes), «Diseñar el corredor de mis fincas» traza dos tramos con el mismo costo de restauración y la misma segunda revisión 2023 que las franjas de la subcuenca:

1. **Dentro del área.** Los nodos son:
   - cada parche de bosque (8 vecinos, al menos 0.5 ha) que toca alguna finca;
   - cada finca sin bosque propio, que entra como nodo ella misma;
   - el bosque principal del entorno (3 km alrededor).

   Se unen con un árbol de expansión mínima de menor costo de restauración. A diferencia de la versión anterior, lo que cae dentro de las fincas **sí** cuenta como superficie a restaurar, porque ahí es donde el propietario puede actuar. Cada franja informa cuántos metros caen dentro de sus fincas y cuántos en terrenos vecinos.
2. **Hasta el Corredor Mesoamericano.** Es la franja de menor costo de restauración desde cualquiera de las fincas hasta el tramo más cercano (Almanaque Azul), sobre la malla de rutas de la cuenca y su entorno. Si una finca ya toca un tramo, se indica.

Las franjas se numeran en el mapa y en el panel, con su «por qué por aquí», y se exportan en GeoJSON. Se rechazan con un mensaje claro los archivos sin polígonos (solo puntos o líneas), con coordenadas que no están en grados y los polígonos fuera del área con cobertura.

### Resultados explicados y leyenda que solo muestra lo visible (2026-12-01)

Los resultados del simulador siguen el formato de las tarjetas de GFW que usa la ficha: cada uno es una pregunta, una gráfica y una lectura en palabras.

- **Subcuenca:** cuatro tarjetas.
  - ¿En cuántas partes está dividido el bosque? (redes).
  - ¿Cuánto del bosque está unido a la red principal?
  - ¿Cuánto mejora la conectividad? (IIC con las tres distancias, para mostrar la robustez).
  - ¿Qué hay que restaurar y dónde conviene empezar? (cobertura SINIA 2021 de las franjas, rastrojo, orilla y lo que ya figura como bosque en 2023).
  - La tabla técnica completa queda en un desplegable.
- **Fincas:** dos tarjetas: qué hay que restaurar y dónde cae, dentro de sus fincas, en terrenos vecinos o en el tramo hasta el Mesoamericano. Debajo va la lista de franjas con su «por qué por aquí».
- **Leyenda:** muestra solo lo que de verdad está en el mapa.
  - «Otras redes» solo si hay más de una red.
  - «Bosque del margen exterior» solo si existe ese bosque (se dibuja más visible).
  - «Brechas» solo en la tarea de la subcuenca.
  - «Mi polígono» solo con un polígono cargado.
  - «Llegada al Corredor Mesoamericano» solo en el diseño de fincas.

### Plan completo: unir todos los remanentes de una subcuenca (2026-12-01)

Responde a la pregunta «¿cómo uniría un técnico de restauración todos los remanentes de bosque de la subcuenca?» con la información disponible.

1. **Proteger primero:** todo el bosque SINIA 2021 que queda, y en especial el bosque de galería. Se informa la franja riparia de 50 m: con bosque, sin bosque con pendiente menor de 30 % y sin bosque con pendiente de 30 % o más (cauces MERIT Hydro, pendiente Copernicus DEM GLO-30).
2. **Unir todos los remanentes de 0.5 ha o más** que tocan la subcuenca, con 1 km de margen exterior, sobre la malla de la cuenca. Se calcula el costo acumulado de restauración desde todos los remanentes a la vez: cada celda queda asignada al remanente más barato. Donde dos zonas se tocan hay un enlace candidato, y el árbol de expansión mínima (Kruskal) elige los que unen todo al menor costo. Es el mismo principio de Linkage Mapper (`franjas_restauracion.js`, `unirTodos`). Las manchas menores de 0.5 ha no son nodos, pero las franjas pasan por ellas.
3. **Costos:** los mismos de las franjas sobre el terreno, más la pendiente cuando está calculada (corrida `solo-capa-pendiente`): una celda sin bosque en ladera de 30 a 50 % cuesta ×0.7 y una de 50 % o más ×0.6. Es un criterio técnico de control de erosión y aptitud forestal. La Ley 1 de 1994 protege riberas (art. 23: al menos el ancho del cauce y nunca menos de 10 m por lado) y nacimientos, pero no fija pendientes.
4. **Prioridad:** bosque que cada franja deja de aislar (el lado menor del árbol al quitarla) por hectárea a restaurar, en tercios. Se informa cuánto bosque tendría la red principal con la prioridad 1, con las prioridades 1 y 2, y con todas.

**Resultado en Río Trinidad**, con franjas de 100 m y sin la capa de pendiente:
- 438 remanentes (10 733 ha) se unen con 437 franjas: 36.4 km y unas 400 ha.
- Con las 146 de prioridad 1 (98 ha), la red principal pasa de 8 742 ha a 10 170 ha.
- El plan pasa 9.2 km por orillas sin bosque.
- En la franja riparia hay 508 ha de bosque de galería que mantener y 394 ha sin bosque, 29 de ellas en pendiente de 30 % o más.

### Elegir los parches que se quieren unir (2026-12-01)

En la práctica no se puede conectar todo: quien diseña decide qué parches unir, según la tenencia de la tierra, el acceso y los acuerdos que tenga. Con «Elegir yo los parches que quiero unir», la persona toca en el mapa dos o más parches (hasta 15) y el simulador hace lo siguiente:

1. Traza la franja sobre el terreno entre cada par de parches elegidos que estén a menos de 8 km, con el mismo costo de restauración y la misma segunda revisión 2023.
2. Con un árbol de expansión mínima, elige las franjas que los unen todos con la menor superficie a restaurar. Las franjas que pasan por bosque existente pesan muy poco.
3. Pone esas franjas en la propuesta activa, cada una con su número y su «por qué aquí», y recalcula las cifras.

Esto reemplaza a «Unir dos parches», que era el caso particular de dos parches. «Sugerirme dónde restaurar» sigue siendo la forma automática. El plan para unir todos los remanentes queda como referencia de lo que costaría unirlo todo.

### Simulador más simple: la persona elige y el asistente es aparte (2026-12-01)

Después de probarlo, la conclusión fue que mostrar todas las opciones a la vez abruma y que «franja» y «brecha» confundían. Por eso se hicieron estos cambios:

- **Una sola palabra:** «corredor» para lo que se restaura. Las «brechas» pasan a ser «opciones del asistente» y solo se ven al abrirlo.
- **La acción principal es elegir:** «Elegir en el mapa los parches que quiero unir». El simulador traza los corredores entre los parches elegidos.
- **Asistente de diseño, aparte:** reúne «Sugerirme dónde restaurar», sus opciones (líneas rojas), el plan paso a paso, el plan de referencia para unir todos los parches y sus supuestos (ancho funcional de referencia y exclusión de agua o zonas construidas). No se llama «IA» porque es un algoritmo de optimización.
- **Ajustes arriba, con su explicación:**
  - «Unir parches de al menos» (1, 5, 10 o 25 ha; 1 ha por defecto);
  - ancho de cada corredor;
  - «Parches unidos si están a menos de» (la distancia de análisis).

  Una opción del asistente se considera pequeña cuando la red que suma no llega al mínimo, aunque su parche de extremo sea diminuto. Los parches pequeños se siguen viendo y protegiendo, pero no se pueden elegir.
- **Ficha resumen:** una hoja con mapa esquemático (SVG), cifras, lista de corredores con su «por qué aquí», supuestos, fuentes y aviso. Se puede imprimir o guardar en PDF. Sirve para la propuesta, para la finca y para el plan de referencia.

## Plataforma: fragmentación y conectividad con más contenido (2026-12-01)

El tema «Fragmentación y conectividad» de la Plataforma presenta los resultados ya calculados del motor siguiendo el orden del reporte de fragmentación y conectividad de la CHCP (RPubs, «Fragmentacion y conectividad CHCP»):

1. **Resumen** con tarjetas: bosque y % del territorio, parches y densidad, parche mayor, mediana y promedio de tamaño, borde, bosque interior, % del bosque en la red principal y parches de prioridad alta. Debajo, la **clasificación de la conectividad estructural** según el % del bosque en la red principal: alta desde 90 %, media de 60 a 90 % y baja por debajo de 60 %. Es una regla de lectura del geoportal, no un estándar externo.
2. **¿Qué tan fragmentado está el bosque?** Una lectura en palabras, el bosque por tamaño de parche y el bosque interior a 50, 100 y 200 m del borde.
3. **¿Qué tan conectado está?** Tarjetas (parches evaluados, conexiones, grupos, % del bosque en la red principal, distancia media entre parches conectados, parches aislados) y una lectura en palabras.
4. **Prioridad de conectividad (semáforo):** el índice conector del motor (40 % grado, 30 % intermediación, 20 % área y 10 % fuerza), con prioridad alta desde el percentil 75, media desde el 50 y baja el resto. Botones para colorear el mapa por prioridad, grupos, puentes (los 10 parches con mayor dIIC) o número de conexiones. La leyenda decía antes que la importancia era el dIIC; se corrigió, porque es el índice conector.
5. **Parches clave:** dIIC (puente o gran hábitat) y los conectores con más vecinos.
6. **Mensajes clave para decidir:** conservar, usar como soporte, reconocer el valor, proteger los puentes, reconectar o unir con el Simulador y ensanchar los bordes cuando hay poco bosque interior.
7. **Anexo técnico:** métricas con sus códigos equivalentes de landscapemetrics (np, ca, pland, pd, ed, lpi, area_mn, area_md, area_sd, shape_mn, cpland, enn_mn, cohesion, IIC) y descarga de las métricas por parche en CSV.

Se mantienen los verdes del geoportal para la prioridad (más oscuro, más prioridad), en lugar de rojo, amarillo y verde: en el geoportal el rojo ya significa pérdida de bosque.

**Misma lectura en la ficha y en su resumen.** La clasificación de la conectividad, el bosque por tamaño de parche, el semáforo de prioridad, los mensajes para decidir y el anexo técnico se calculan en un módulo compartido (`webapp/static/js/fragmentacion_lectura.js`). Lo usan la Plataforma, la sección de fragmentación de la ficha técnica, la respuesta a «¿Qué tan fragmentado está el bosque?» y una hoja nueva del resumen en PDF («¿Qué parches conservar primero?», con mapa por prioridad). Así las tres vistas dicen lo mismo.

## Estado de la red por superficie y colores de las redes (2026-12-03)

- **Estado general de conectividad:** se mide con el porcentaje de la superficie de bosque del territorio que está en la red principal, no con el porcentaje de parches. Ejemplo: Río Palenque I tiene 6 de 9 parches en la red principal (67 %), pero esos 6 reúnen el 99.3 % del bosque; contar parches la dejaba en «media» por tres manchas mínimas.
- **Cortes:** se vuelve a los del método original del proyecto (alta ≥ 75 %, media 50–75 %, baja < 50 %), en lugar de 90 % y 60 %. Ninguno está calibrado; se prefieren los ya documentados. A 500 m: 52 subcuencas alta y 1 media (Lago Miraflores, 61 %).
- **Colores de las redes** (simulador, vista «Grupos» y mapa de la ficha del simulador): red principal #145A32; otra red a ≤ 500 m de la principal #73BE45; más lejos #D6F0A2. Distancia = hueco directo más corto entre la red y la principal (aristas precalculadas hasta 1 km).

## ERI como contexto en el simulador (2026-12-03)

- Cada corredor muestra el ERI medio del terreno a restaurar (muestra cada 10 m sobre `eri.v.png`) y una frase: si es bajo o intermedio (< 0,50), que reforestar allí también mejora la resiliencia y cuál es el componente más débil de la subcuenca (sin contar la cercanía a ríos, que no se cambia restaurando); si es moderado o alto, que el beneficio principal es la conexión.
- La propuesta y su ficha informan el % de la superficie a restaurar en ERI bajo o intermedio.
- El ERI no entra en el puntaje del asistente ni en el orden: sus pesos no están calibrados y la pendiente y las orillas ya están en el costo del trazado (contarlas otra vez las duplicaría).

# Preevaluación MT-2026.8: qué cambia respecto de MT-2026.7

> La preevaluación es una herramienta de priorización por convergencia de evidencia satelital que orienta la verificación de campo. No estima la superficie de pérdida de bosque ni tiene una exactitud validada.

Estado: preparado, sin datos. La web sigue usando MT-2026.7 hasta que el cálculo de Earth Engine (cuota renovada el 1 de diciembre de 2026) se revise y se decida el cambio. Esta versión no modifica en silencio la anterior: las dos quedan documentadas y el resultado nuevo se guarda en un archivo aparte (`data/preevaluacion_mt2026_8.json`).

## Los tres problemas de MT-2026.7

| Problema | MT-2026.7 | MT-2026.8 |
|---|---|---|
| Señales en sitios distintos suman | Cada fuente suma puntos si supera su umbral en cualquier parte del territorio | La superficie se mide píxel a píxel (30 m): solo cuenta donde hay señal |
| Periodos distintos | JRC acumulado desde 1990, Hansen 2021–2025, ESRI 2017→2024, NDVI 2020→2025, GEDI sin fecha | Todas las fuentes de 2020 a 2025; JRC acumulado y GEDI pasan a contexto |
| Hectáreas sin escala | Umbrales «ha o %» pensados para fincas; 46 de 53 subcuencas salen Alta y solo hay 7 puntajes distintos | Tasa anual: superficie con señal ÷ bosque de 2020 ÷ 5 años |

El análisis de sensibilidad (`docs/auditoria/SENSIBILIDAD_PESOS.md`) muestra que el orden de MT-2026.7 casi no depende de los pesos (Spearman ≥ 0.99 con cualquier cambio de ± 50 %). El problema está en que el puntaje distingue poco, no en los pesos. Por eso la versión nueva cambia la medida y deja de usar pesos.

## La regla, elegida con la validación

Se compararon seis reglas de «coincidencia en el mismo píxel» con los 496 puntos interpretados y los estimadores de Stehman (2014) (`docs/auditoria/REGLAS_CONVERGENCIA.md`):

| Regla | De lo que marca, es pérdida | De la pérdida real, marca |
|---|---|---|
| ≥ 2 de JRC, Hansen y ESRI (mapa actual) | 71 % ± 10 % | 23 % ± 18 % |
| Landsat y Sentinel-2 en el mismo píxel | 82 % ± 10 % | 22 % ± 17 % |
| Hansen y al menos otra fuente | 71 % ± 11 % | 23 % ± 17 % |
| JRC o Hansen | 87 % ± 11 % | 62 % ± 39 % |

Exigir una segunda fuente no mejora los aciertos de JRC o Hansen (87 %) y deja fuera casi dos tercios de la pérdida que sí detectan (62 % frente a 22–23 %). ESRI acierta en el 5 % de lo que marca y NDVI en el 10 %: con esa calidad, pedir su coincidencia no confirma nada. El intervalo del productor es amplio (± 39 %) porque la pérdida fuera de las alertas pesa mucho en la superficie de la cuenca y hay pocos puntos de pérdida en esos estratos. Por eso:

- **Núcleo**: píxel dentro del bosque de 2020 con señal JRC (2020→2025) o Hansen (2021–2025). Es lo que clasifica.
- **Corroborada**: parte del núcleo donde ESRI o NDVI también marcan cambio en el mismo píxel. Se informa como porcentaje, no cambia la clase.

Las fuentes siguen siendo independientes: cada una se calcula por separado, se informa por separado y ninguna sustituye a la validación.

## Clases

| Clase | Regla |
|---|---|
| Alta | tasa ≥ 0.5 % del bosque de 2020 por año |
| Media | tasa ≥ 0.2 % y < 0.5 % |
| Preventiva | núcleo ≥ 0.18 ha (dos píxeles) y tasa < 0.2 % |
| Baja | núcleo < 0.18 ha |

Con menos de 5 ha de bosque en 2020 la ficha avisa que la tasa es poco estable.

## Límites que hay que decir

- Los cortes 0.5 y 0.2 son provisionales. Se revisan con los datos de diciembre: `python scripts/sensibilidad_preevaluacion.py` añade la sensibilidad de los cortes cuando existe el archivo nuevo.
- La regla se eligió con la misma muestra con la que se evalúa; con seis reglas candidatas el sesgo es pequeño, pero existe. Los intervalos de «JRC o Hansen» son amplios (± 28 y ± 20 puntos) porque pocos puntos caen fuera del estrato de pérdida del mapa actual. La segunda interpretación (45 puntos) y una muestra nueva sobre el mapa 2026.8 los acotarían.
- ESRI se validó con 2017→2024; en la ventana común se usa 2020→2025. JRC se amplía para incluir bosque degradado en 2020 que en 2025 aparece deforestado.
- Hansen marca pérdida de copa, incluida la cosecha de plantaciones; el bosque de 2020 es la unión de JRC y Hansen para que ninguna señal quede fuera del denominador.
- Un mapa de núcleo para analizar polígonos dibujados por el usuario requiere exportar un asset en Earth Engine; no se hace sin autorización.

## Cómo se ejecuta

1. Desde el 1 de diciembre de 2026: Actions, «Preevaluación MT-2026.8», con `chcp` en el campo del territorio para probar solo la cuenca.
2. Si sale bien, lanzarlo vacío para los 54 territorios. El registro imprime cuántos cambian de clase respecto de MT-2026.7.
3. Revisar la sensibilidad de los cortes y decidir el cambio en la interfaz.

Archivos: `chcp/nucleo/metodologia_mt2026_8.py` (reglas), `chcp/gee/convergencia_ventana.py` (medición), `scripts/precalcular_mt2026_8.py`, `.github/workflows/preevaluacion-mt-2026-8.yml`, `tests/test_metodologia_mt2026_8.py`.

# Preevaluación MT-2026.8: qué cambia respecto de MT-2026.7

> La preevaluación es una herramienta de priorización por convergencia de evidencia satelital que orienta la verificación de campo. No estima la superficie de pérdida de bosque ni tiene una exactitud validada.

Estado: interfaz preparada (2026-12-01). La web muestra MT-2026.8 cuando `data/metodologia_activa.json` contiene `{"version": "MT-2026.8"}`; sin ese archivo sigue con MT-2026.7. Esta versión no modifica en silencio la anterior: las dos quedan documentadas, el resultado nuevo se guarda aparte (`data/preevaluacion_mt2026_8.json`) y la activación es una decisión explícita, después de revisar los datos y los cortes.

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
| ≥ 2 de JRC, Hansen y ESRI (mapa actual) | 73 % ± 10 % | 17 % ± 12 % |
| Landsat y Sentinel-2 en el mismo píxel | 83 % ± 9 % | 16 % ± 11 % |
| Hansen y al menos otra fuente | 72 % ± 10 % | 17 % ± 11 % |
| JRC o Hansen | 87 % ± 11 % | 45 % ± 32 % |

Exigir una segunda fuente no mejora los aciertos de JRC o Hansen (87 %) y deja fuera más de la mitad de la pérdida que sí detectan (45 % frente a 16–17 %). ESRI acierta en el 7 % de lo que marca y NDVI en el 10 %: con esa calidad, pedir su coincidencia no confirma nada. El intervalo del productor es amplio (± 32 %) porque la pérdida fuera de las alertas pesa mucho en la superficie de la cuenca y hay pocos puntos de pérdida en esos estratos. Por eso:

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
- La regla se eligió con la misma muestra con la que se evalúa; con seis reglas candidatas el sesgo es pequeño, pero existe. Los intervalos de «JRC o Hansen» son amplios (± 11 y ± 32 puntos) porque pocos puntos caen fuera del estrato de pérdida del mapa actual. Una muestra nueva sobre el mapa 2026.8 los acotaría.
- ESRI se validó con 2017→2024; en la ventana común se usa 2020→2025. JRC se amplía para incluir bosque degradado en 2020 que en 2025 aparece deforestado.
- Hansen marca pérdida de copa, incluida la cosecha de plantaciones; el bosque de 2020 es la unión de JRC y Hansen para que ninguna señal quede fuera del denominador.
- Un mapa de núcleo para analizar polígonos dibujados por el usuario requiere exportar un asset en Earth Engine; no se hace sin autorización.

## Cómo se ejecuta

1. Desde el 1 de diciembre de 2026: Actions, «Preevaluación MT-2026.8», con `chcp` en el campo del territorio para probar solo la cuenca.
2. Si sale bien, lanzarlo vacío para los 54 territorios. El registro imprime cuántos cambian de clase respecto de MT-2026.7.
3. Revisar la sensibilidad de los cortes y decidir el cambio en la interfaz.

Archivos: `chcp/nucleo/metodologia_mt2026_8.py` (reglas), `chcp/gee/convergencia_ventana.py` (medición), `scripts/precalcular_mt2026_8.py`, `.github/workflows/preevaluacion-mt-2026-8.yml`, `tests/test_metodologia_mt2026_8.py`.

## Cómo se muestra en la web (2026-12-01)

- **Activación:** `data/metodologia_activa.json`. El servidor (y el sitio estático) añade a cada territorio `mt2026_8` con el resultado y la prioridad de visita, y la versión activa en `metodologia_activa` (`chcp/nucleo/procesamiento.py`, `anadir_mt2026_8`).
- **Prioridad de visita:** Muy alta = Alta y aporte del corredor ≥ 1 (el mismo aporte de MT-2026.7: proporción del área en corredores publicados, más 0.5 si toca el Corredor Mesoamericano). En los demás casos coincide con la clase (`prioridad_visita`).
- **Panel, Plataforma, ficha y PDF:** muestran la tasa (% del bosque de 2020 por año), la clase, la prioridad de visita, la superficie con señal, cada fuente por separado y la corroboración. JRC acumulado queda como contexto.
- **Áreas dibujadas o subidas:** usan la capa precalculada `ventana_2026_8` (bits: 1 bosque de 2020, 2 JRC, 4 Hansen, 8 corroborada) con fracción de píxel y límites por efecto de borde. Prioridad, en la misma escala que las subcuencas: Alta si hay señal (≥ 0.18 ha) y la tasa supera la de su subcuenca; Media si la iguala o es menor; Preventiva si hay señal pero el bosque es menor de 5 ha; Baja si no hay señal (`clasificar_poligono`). Prioridad de visita: Muy alta si es Alta y el aporte del corredor del área es ≥ 1. Mientras una subcuenca no tenga la capa, el área se evalúa con MT-2026.7 y se avisa.
- **Capa:** «Actualizar datos con Earth Engine», modo `solo-capa-ventana`, la agrega a cada territorio sin rehacer las demás.


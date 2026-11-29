# Reglas de convergencia evaluadas con la muestra de validación

Generado con `python scripts/comparar_reglas_convergencia.py --markdown`. 494 puntos interpretados,
estimadores de Stehman (2014), intervalos de confianza del 95 %. «Pérdida» es la clase de referencia
«pérdida o degradación 2021–2025».

| Regla | De lo que marca, es pérdida (usuario) | De la pérdida real, marca (productor) | F1 | Superficie marcada |
|---|---|---|---|---|
| ≥ 2 de JRC, Hansen y ESRI (mapa actual) | 40 % ± 11 % | 7 % ± 5 % | 0.12 | 1,380 ha |
| Landsat y Sentinel-2 en el mismo píxel: (JRC o Hansen) y (ESRI o NDVI) | 41 % ± 12 % | 6 % ± 4 % | 0.10 | 1,123 ha |
| Solo Hansen | 63 % ± 28 % | 17 % ± 20 % | 0.27 | 2,170 ha |
| Hansen y al menos otra fuente | 41 % ± 11 % | 7 % ± 5 % | 0.12 | 1,362 ha |
| JRC o Hansen | 62 % ± 28 % | 17 % ± 20 % | 0.27 | 2,189 ha |
| ≥ 2 de JRC, Hansen, ESRI y NDVI | 40 % ± 11 % | 7 % ± 5 % | 0.12 | 1,380 ha |

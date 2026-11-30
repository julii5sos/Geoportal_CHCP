# Reglas de convergencia evaluadas con la muestra de validación

Generado con `python scripts/comparar_reglas_convergencia.py --markdown`. 496 puntos interpretados,
estimadores de Stehman (2014), intervalos de confianza del 95 %. «Pérdida» es la clase de referencia
«pérdida o degradación 2021–2025».

| Regla | De lo que marca, es pérdida (usuario) | De la pérdida real, marca (productor) | F1 | Superficie marcada |
|---|---|---|---|---|
| ≥ 2 de JRC, Hansen y ESRI (mapa actual) | 71 % ± 10 % | 23 % ± 18 % | 0.35 | 1,380 ha |
| Landsat y Sentinel-2 en el mismo píxel: (JRC o Hansen) y (ESRI o NDVI) | 82 % ± 10 % | 22 % ± 17 % | 0.35 | 1,134 ha |
| Solo Hansen | 87 % ± 11 % | 61 % ± 39 % | 0.72 | 2,965 ha |
| Hansen y al menos otra fuente | 71 % ± 11 % | 23 % ± 17 % | 0.35 | 1,361 ha |
| JRC o Hansen | 87 % ± 11 % | 62 % ± 39 % | 0.72 | 2,984 ha |
| ≥ 2 de JRC, Hansen, ESRI y NDVI | 71 % ± 10 % | 23 % ± 18 % | 0.35 | 1,380 ha |

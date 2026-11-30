# Reglas de convergencia evaluadas con la muestra de validación

Generado con `python scripts/comparar_reglas_convergencia.py --markdown`. 496 puntos interpretados,
estimadores de Stehman (2014), intervalos de confianza del 95 %. «Pérdida» es la clase de referencia
«pérdida o degradación 2021–2025».

| Regla | De lo que marca, es pérdida (usuario) | De la pérdida real, marca (productor) | F1 | Superficie marcada |
|---|---|---|---|---|
| ≥ 2 de JRC, Hansen y ESRI (mapa actual) | 73 % ± 10 % | 17 % ± 12 % | 0.28 | 1,380 ha |
| Landsat y Sentinel-2 en el mismo píxel: (JRC o Hansen) y (ESRI o NDVI) | 83 % ± 9 % | 16 % ± 11 % | 0.27 | 1,134 ha |
| Solo Hansen | 87 % ± 11 % | 44 % ± 32 % | 0.59 | 2,965 ha |
| Hansen y al menos otra fuente | 72 % ± 10 % | 17 % ± 11 % | 0.27 | 1,361 ha |
| JRC o Hansen | 87 % ± 11 % | 45 % ± 32 % | 0.59 | 2,984 ha |
| ≥ 2 de JRC, Hansen, ESRI y NDVI | 73 % ± 10 % | 17 % ± 12 % | 0.28 | 1,380 ha |

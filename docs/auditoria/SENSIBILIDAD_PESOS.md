# Sensibilidad de los pesos y cortes de la preevaluación MT-2026.7

Generado con `python scripts/sensibilidad_preevaluacion.py --markdown`. No cambia ningún
resultado publicado: recalcula el puntaje de las mismas señales con otros pesos y cortes.

## Cuántas subcuencas activan cada fuente (de 53)

| Fuente | Subcuencas con señal |
|---|---|
| tmf | 52 |
| hansen | 46 |
| esri | 19 |
| gedi | 13 |
| ndvi | 1 |

## Combinaciones de señales

| Fuentes con señal | Subcuencas |
|---|---|
| tmf + hansen | 25 |
| tmf + hansen + esri + gedi | 10 |
| tmf + hansen + esri | 9 |
| tmf | 6 |
| tmf + hansen + gedi + ndvi | 1 |
| gedi | 1 |
| tmf + hansen + gedi | 1 |

## Escenarios

| Escenario | Spearman frente al original | Cambian de prioridad | Puntajes distintos | Alta / Media / Preventiva / Baja |
|---|---|---|---|---|
| Pesos actuales (2, 2, 1.5, 0.5, 0.5) | 1.000 | 0 | 7 | 46 / 6 / 1 / 0 |
| tmf × 0.5 | 1.000 | 6 | 7 | 46 / 0 / 7 / 0 |
| tmf × 1.5 | 1.000 | 6 | 7 | 52 / 0 / 1 / 0 |
| hansen × 0.5 | 1.000 | 0 | 7 | 46 / 6 / 1 / 0 |
| hansen × 1.5 | 1.000 | 0 | 7 | 46 / 6 / 1 / 0 |
| esri × 0.5 | 0.996 | 0 | 7 | 46 / 6 / 1 / 0 |
| esri × 1.5 | 1.000 | 0 | 7 | 46 / 6 / 1 / 0 |
| gedi × 0.5 | 1.000 | 1 | 7 | 46 / 6 / 0 / 1 |
| gedi × 1.5 | 1.000 | 0 | 7 | 46 / 6 / 1 / 0 |
| ndvi × 0.5 | 1.000 | 0 | 7 | 46 / 6 / 1 / 0 |
| ndvi × 1.5 | 1.000 | 0 | 7 | 46 / 6 / 1 / 0 |
| Todos iguales (1.3 cada uno) | 0.989 | 31 | 4 | 21 / 25 / 7 / 0 |
| Cortes × 0.75 | 1.000 | 0 | 7 | 46 / 6 / 1 / 0 |
| Cortes × 1.25 | 1.000 | 1 | 7 | 46 / 6 / 0 / 1 |

**2000 combinaciones al azar** (cada peso entre −50 % y +50 %): Spearman mediana 1.000 (5 % de los casos por debajo de 0.996); cambian de prioridad 1 subcuencas en la mediana y hasta 32 en el 95 % de los casos.


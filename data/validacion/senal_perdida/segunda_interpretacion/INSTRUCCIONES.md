# Segunda interpretación ciega: 45 puntos

Es el control de calidad de la evaluación de exactitud de la alerta «pérdida o degradación
2021–2025». Una segunda persona interpreta, sin ver ninguna respuesta anterior, 45 de los 498
puntos de la muestra. Con eso se mide cuánto coinciden las dos intérpretes y se corrigen las
cifras de exactitud.

## Antes de empezar

- Trabaje solo con `planilla.csv` y `planilla.kml` de esta carpeta.
- No abra `muestra.csv`, `estratos.csv`, `clave.csv` ni las capas del geoportal: perdería la
  condición de ciega.
- Use las mismas imágenes que la primera interpretación: medianas anuales sin nubes de
  Sentinel-2 (2020, 2022 y 2025), y la serie de NDVI y el radar Sentinel-1 cuando haya dudas.
  Sirven QGIS, Google Earth Engine o Google Earth Pro.
- Mire el píxel de 30 m centrado en el punto, no el paisaje alrededor.

## Qué anotar en cada punto

| Columna | Valores |
|---|---|
| `clase` | **1** pérdida o degradación 2021–2025, **2** bosque, **3** no bosque, **0** sin evidencia suficiente |
| `tipo_cambio` | Solo si `clase` es 1: `a_no_bosque` o `degradacion` (ver abajo) |
| `confianza` | `alta`, `media` o `baja` |
| `anios_imagen` | Años que miró, por ejemplo `2020, 2022, 2025` |
| `interprete` | Su nombre o sus iniciales |
| `notas` | Lo que vio, sobre todo si dudó |

## Definiciones

- **Pérdida de bosque (`a_no_bosque`)**: paso de **bosque a no bosque**. A fines de 2020 había
  dosel arbóreo continuo y entre 2021 y 2025 queda pasto, cultivo, suelo desnudo, construcción
  o agua.
- **Degradación (`degradacion`)**: el bosque **sigue siendo bosque**, pero perturbado. Hay tala
  selectiva, quema bajo el dosel, claros o caminos nuevos, y el dosel se mantiene en buena parte.
- **Bosque (2)**: dosel arbóreo continuo en 2020–2025, incluidos el bosque secundario cerrado y
  las plantaciones de dosel cerrado.
- **No bosque (3)**: pasto, cultivo, rastrojo bajo, suelo, construcción o agua durante todo
  2020–2025. Si ya no había bosque en 2020, es 3 aunque haya cambios después.
- **Sin evidencia (0)**: nubes, sombras o imágenes que no permiten decidir. Se excluye y se informa.

La columna `tipo_cambio` permite informar por separado la exactitud del paso de bosque a no
bosque y la de la degradación, que hoy van juntas en la clase 1.

## Al terminar

```bash
python scripts/segunda_interpretacion.py incorporar   # pasa las respuestas e informa acuerdo y kappa
python scripts/evaluar_validacion.py                  # recalcula las exactitudes
```

Los puntos en desacuerdo quedan fuera del cálculo hasta que las dos intérpretes los revisen
juntas y anoten la clase acordada en la columna `clase_final` de `muestra.csv`, con su
justificación en `resolucion`.

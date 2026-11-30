# SINIA 2012 detallado: cruce del mapa del geoportal con el ráster oficial

Fecha: 2026-11-29.

## Qué se comparó

- **Mapa del geoportal:** `data/coberturas/mapas/chcp/2012_detallado.v.png`, la malla Web Mercator de 34 m de toda la cuenca que muestra la página Coberturas.
- **Ráster oficial de MiAMBIENTE:** `Cobertura_Boscosa_Uso_Suelo_2012_50k.tif` (5 m, EPSG:32617), con su tabla de atributos de código, nombre y color.

Para cada código del mapa se tomaron hasta 3000 píxeles al azar. En el centro de cada píxel se leyó el código del ráster oficial. La tabla completa está en `datos/B_2012_cruce_mapa_vs_raster_oficial.csv`.

## Resultado

- **13 códigos coinciden** con el ráster oficial, entre el 64 % y el 100 % de los píxeles: 1, 2, 8, 9, 10, 12, 23, 26, 27, 28, 29 y 30, además de 11 con el 31 %. Los que no llegan al 100 % pierden casi todo en los bordes entre clases.
- **17 códigos no coinciden nunca** (0 % a 8 %): 3 a 7, 13 a 22, 24 y 25. Sus píxeles caen sobre bosque latifoliado (1, 2), pasto (26) o agua (27) del ráster oficial.
- **Superficie a escala nativa:** en la superficie calculada a escala nativa (5 m, `estadisticas/chcp.json`), 15 de esos 17 códigos tienen 0 ha. El código 7 tiene 132 ha y el 22 tiene 1,4 ha.

## Causa

Earth Engine lee un asset a una escala más gruesa que la nativa desde sus pirámides. Por defecto, las pirámides **promedian** los valores. En un ráster de categorías, el promedio de bosque (1, 2) y pasto (26) da 13, 14 o 20, que son códigos de otras categorías.

Por eso esos códigos aparecían en el mapa de 34 m y en el inventario a 10 m usado en la auditoría. No están en el producto a escala nativa. La «discrepancia con el servicio» de esos códigos venía de ese promedio, no de una diferencia de códigos entre el asset y el producto oficial.

## Qué no se ve afectado

Las **superficies** por código de la página Coberturas, de la ficha y de los análisis se calculan a la escala nativa del producto, así que no tienen el artefacto. Lo afectado son solo los **mapas** precalculados de categorías.

## Corrección

`chcp/gee/coberturas_sinia.py` (`por_moda`) y `chcp/gee/mapas_ficha.py` (`sinia_2021_detalle`) leen ahora los rásteres de categorías con `reduceResolution` y la **moda** de los píxeles nativos. Cada píxel del mapa toma la categoría más frecuente, nunca un valor intermedio.

Para aplicarlo se vuelven a calcular solo los mapas: flujo «Coberturas SINIA», con «Recalcular» y «Solo los mapas» marcados. Después conviene repetir este cruce y, si los 17 códigos desaparecen del mapa, actualizar su estado en la leyenda.

## Revisión de los demás productos (2026-11-29)

Para cada mapa precalculado se buscaron códigos que aparecen en el mapa pero no tienen superficie a escala nativa:

| Producto | Mapas revisados | Píxeles con códigos que no existen a escala nativa |
|---|---|---|
| 2012 detallado (5 m) | Coberturas: cuenca y subcuencas | 3,2 % (15 códigos) |
| 2021 detallado (10 m) | Coberturas: cuenca (34 m) | 12 códigos (4, 5, 6, 13, 15 a 22) |
| 2021 detallado (10 m) | Coberturas: subcuencas | 1,1 % |
| 2021 detallado (10 m) | Ficha, mapa SINIA 2021 detallado de los 55 territorios | 3,2 % |
| 1992, 2000, 2012 bosque/no bosque, 2019, 2021 general, 2023 | Coberturas | ninguno |

Los productos generales y los de 30 m no tienen el problema. Tienen pocas clases, o su resolución nativa es igual o más gruesa que la del mapa.

La lectura por moda corrige los mapas al recalcularlos:

- **Coberturas:** flujo «Coberturas SINIA», con «Recalcular» y «Solo los mapas».
- **Ficha:** flujo «Actualizar datos con Earth Engine», con el modo `solo-mapa-sinia-detalle`. Rehace solo esa capa en la misma malla, sin tocar las demás capas ni los análisis.

## Cruce con el mapa leído por moda (2026-11-30)

Con los mapas rehechos por moda, se repitió el cruce con el ráster oficial (`datos/B_2012_cruce_mapa_moda_vs_raster_oficial.csv`):

- **Códigos que sí aparecen en la cuenca:** coinciden entre el 95 % y el 100 %.
- **Códigos falsos:** ya no queda ninguno en el mapa.
- **Códigos 7, 11 y 22:** pasan a «verificada» (`scripts/aplicar_cruce_moda_sinia_2012.py`). Son Bosque plantado de coníferas (97 % de 1146 puntos), Vegetación baja inundable (97 % de 1500 puntos) y Maíz (100 % de 12 puntos).

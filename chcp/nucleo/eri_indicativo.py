"""Reglas transparentes para presentar el ERI como lectura complementaria.

El módulo no depende de Streamlit ni de Earth Engine. La aplicación construye
las cuatro imágenes componentes y este archivo conserva pesos, clases y textos
en un único lugar verificable. El ERI no modifica el índice de indicios ni la
prioridad de visita de la preevaluación vigente.

Estructura y pesos: Malaperdas, G. y Soler, M. (2026). Landscape structure, hydrological
ecosystem services, and regional resilience: A GIS-based vegetation plot assessment of
the Panama Canal Watershed, Panama. Urban Resilience and Sustainability 4(2): 111-128.
https://doi.org/10.3934/urs.2026007. Las entradas de cada componente se adaptan a capas
satelitales globales (ver METODOLOGIA.md).
"""

from __future__ import annotations


PESOS_ERI = {
    "integridad_estructural": 0.35,
    "conectividad": 0.25,
    "estabilidad_topografica": 0.20,
    "proximidad_riparia": 0.20,
}

ETIQUETAS_COMPONENTES_ERI = {
    "integridad_estructural": "Integridad estructural",
    "conectividad": "Conectividad de la red de bosque",
    "estabilidad_topografica": "Estabilidad topográfica",
    "proximidad_riparia": "Proximidad riparia",
}

COLORES_COMPONENTES_ERI = {
    "integridad_estructural": "#0A4393",
    "conectividad": "#2A9D8F",
    "estabilidad_topografica": "#FABC20",
    "proximidad_riparia": "#3A7CA5",
}

# Clases de Malaperdas y Soler (2026): alta > 0,75, moderada 0,50–0,75 y baja < 0,40. El artículo
# no nombra el tramo 0,40–0,50; aquí se llama «intermedia».
CLASES_ERI = (
    {
        "clave": "baja",
        "etiqueta": "Baja",
        "minimo": 0.00,
        "maximo": 0.40,
        "color": "#B42318",
        "lectura": "Paisaje fragmentado o modificado: varios componentes muestran limitaciones.",
    },
    {
        "clave": "intermedia",
        "etiqueta": "Intermedia",
        "minimo": 0.40,
        "maximo": 0.50,
        "color": "#F79009",
        "lectura": "Entre baja y moderada (tramo que el artículo de referencia no define); conviene revisar los componentes más débiles.",
    },
    {
        "clave": "moderada",
        "etiqueta": "Moderada",
        "minimo": 0.50,
        "maximo": 0.75,
        "color": "#F2C94C",
        "lectura": "Condición moderada: parte de los componentes conserva una condición favorable.",
    },
    {
        "clave": "alta",
        "etiqueta": "Alta",
        "minimo": 0.75,
        "maximo": 1.01,
        "color": "#2E7D32",
        "lectura": "Bosque estructuralmente íntegro, conectado y estable dentro del modelo.",
    },
)


def limitar_01(valor) -> float:
    """Convierte un valor numérico en una proporción entre cero y uno."""

    try:
        numero = float(valor)
    except (TypeError, ValueError):
        numero = 0.0
    return max(0.0, min(1.0, numero))


def calcular_valor_eri(componentes: dict) -> float:
    """Combina los cuatro componentes con los pesos documentados."""

    return sum(
        limitar_01(componentes.get(clave)) * peso
        for clave, peso in PESOS_ERI.items()
    )


def clasificar_eri(valor) -> dict:
    """Devuelve la clase visual e interpretación de un ERI entre cero y uno."""

    valor = limitar_01(valor)
    for clase in CLASES_ERI:
        if clase["minimo"] <= valor < clase["maximo"]:
            return dict(clase)
    return dict(CLASES_ERI[-1])


def construir_resultado_eri(resumen: dict) -> dict:
    """Normaliza la respuesta de Earth Engine para la interfaz y las descargas."""

    componentes = {
        clave: limitar_01(resumen.get(clave)) for clave in PESOS_ERI
    }
    valor = calcular_valor_eri(componentes)
    clase = clasificar_eri(valor)
    distribucion = []
    for item in CLASES_ERI:
        distribucion.append(
            {
                "clave": item["clave"],
                "clase": item["etiqueta"],
                "color": item["color"],
                "area_ha": max(
                    0.0,
                    float(resumen.get(f"eri_{item['clave']}_ha") or 0.0),
                ),
            }
        )
    componente_limitante = min(componentes, key=componentes.get)
    return {
        "nombre": "Índice de Resiliencia Ecológica indicativo",
        "valor": round(valor, 4),
        "clase": clase["etiqueta"],
        "color": clase["color"],
        "lectura": clase["lectura"],
        "componentes": componentes,
        "componente_limitante": componente_limitante,
        "componente_limitante_etiqueta": ETIQUETAS_COMPONENTES_ERI[
            componente_limitante
        ],
        "distribucion_clases": distribucion,
        "pesos": dict(PESOS_ERI),
        "participa_en_prioridad": False,
        "caracter": "Complementario e indicativo; requiere validación de campo.",
    }

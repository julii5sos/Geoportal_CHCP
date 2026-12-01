"""Servidor Flask del Geoportal de Conectividad Ecológica de la CHCP."""

from __future__ import annotations

import json
import re

import logging
import os
import uuid
from pathlib import Path
from urllib.parse import urlsplit

from flask import Flask, g, jsonify, redirect, render_template, request, send_file, url_for
from pydantic import ValidationError
from werkzeug.middleware.proxy_fix import ProxyFix

from chcp.gee.gee_config import resolver_proyecto_gee
from chcp.catalogos.catalogo_assets_sinia import catalogo_assets_sinia
from chcp.territorio.territorio_local import nombres_subcuencas
from webapp.models import (
    AnalysisRequest,
    EcologicalEvaluationRequest,
    IntegratedEvaluationRequest,
    EriRequest,
    EvidenceRequest,
    LayerPreviewRequest,
    OfficialCoverageRequest,
    SiniaCoverageRequest,
    SiniaStatisticsRequest,
    SiniaTilesRequest,
    StructuralComparisonRequest,
    StructuralConnectivityRequest,
)
from webapp.security import ConcurrencyGate, SlidingWindowRateLimiter
from webapp.service import (
    RequestLimitError,
    build_download,
    build_technical_report,
    latest_result,
    public_cached_result,
    configuration,
    run_analysis,
    run_ecological_evaluation,
    run_integrated_evaluation,
    run_layer_preview,
    run_evidence,
    run_eri,
    run_official_coverage,
    run_official_coverage_2021,
    run_sinia_coverages,
    run_sinia_statistics,
    run_sinia_tiles,
    sinia_catalog_payload,
    run_structural_comparison,
    run_structural_connectivity,
    source_catalog,
    territory_payload,
)
from chcp.territorio.territorio_busqueda import buscar_territorios, resumen_territorial


ROOT = Path(__file__).resolve().parent
PANEL_STATISTICS_PATH = ROOT.parent / "data" / "estadisticas_territoriales.json"


def _env_int(name: str, default: int, *, minimum: int, maximum: int) -> int:
    try:
        value = int(os.getenv(name, str(default)))
    except ValueError as exc:
        raise ValueError(f"{name} debe ser un número entero.") from exc
    return max(minimum, min(value, maximum))


def _validation_details(exc: ValidationError) -> list[dict[str, str]]:
    """No devuelve el valor de entrada, que podría contener una geometría completa."""

    return [
        {
            "location": ".".join(str(part) for part in error.get("loc", ())),
            "message": str(error.get("msg", "Parámetro inválido.")),
            "type": str(error.get("type", "validation_error")),
        }
        for error in exc.errors(include_url=False, include_input=False)
    ]


def create_app(*, testing: bool = False) -> Flask:
    app = Flask(
        __name__,
        template_folder=str(ROOT / "templates"),
        static_folder=str(ROOT / "static"),
    )
    # Los datos (leyendas, catálogos) usan « · » como separador; en pantalla se muestra como coma.
    app.jinja_env.finalize = lambda v: type(v)(re.sub(r"(\S)· ", r"\1 ", v).replace(" · ", ", ")) if isinstance(v, str) else v
    app.config.update(
        TESTING=testing,
        MAX_CONTENT_LENGTH=_env_int(
            "WEB_MAX_REQUEST_BYTES",
            1024 * 1024,
            minimum=64 * 1024,
            maximum=4 * 1024 * 1024,
        ),
        JSON_SORT_KEYS=False,
    )
    if os.getenv("WEB_TRUST_PROXY_HEADERS", "").lower() in {"1", "true", "yes"}:
        app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)

    window_seconds = _env_int("WEB_RATE_LIMIT_WINDOW_SECONDS", 600, minimum=60, maximum=3600)
    analysis_limiter = SlidingWindowRateLimiter(
        limit=_env_int("WEB_ANALYSIS_RATE_LIMIT", 30, minimum=1, maximum=120),
        window_seconds=window_seconds,
    )
    download_limiter = SlidingWindowRateLimiter(
        limit=_env_int("WEB_DOWNLOAD_RATE_LIMIT", 20, minimum=1, maximum=240),
        window_seconds=window_seconds,
    )
    analysis_gate = ConcurrencyGate(
        _env_int("WEB_MAX_CONCURRENT_ANALYSES", 1, minimum=1, maximum=4)
    )
    app.extensions["chcp_analysis_limiter"] = analysis_limiter
    app.extensions["chcp_download_limiter"] = download_limiter
    app.extensions["chcp_analysis_gate"] = analysis_gate

    def client_identity() -> str:
        if os.getenv("WEB_TRUST_IAP_HEADERS", "").lower() in {"1", "true", "yes"}:
            authenticated = request.headers.get("X-Goog-Authenticated-User-Email", "").strip()
            if authenticated:
                return f"iap:{authenticated.lower()}"
        return f"remote:{request.remote_addr or 'unknown'}"

    def check_rate_limit(limiter: SlidingWindowRateLimiter):
        decision = limiter.check(client_identity())
        g.rate_limit = decision
        if decision.allowed:
            return None
        response = jsonify(
            error="Se alcanzó el límite temporal de solicitudes. Intente más tarde.",
            code="rate_limit",
        )
        response.status_code = 429
        response.headers["Retry-After"] = str(decision.retry_after)
        return response

    @app.before_request
    def request_safety_checks():
        g.request_id = uuid.uuid4().hex[:12]
        if request.method not in {"POST", "PUT", "PATCH", "DELETE"}:
            return None
        fetch_site = request.headers.get("Sec-Fetch-Site", "").lower()
        if fetch_site == "cross-site":
            return jsonify(error="No se permiten solicitudes entre sitios.", code="cross_site"), 403
        origin = request.headers.get("Origin")
        if origin:
            parsed = urlsplit(origin)
            if parsed.scheme not in {"http", "https"} or parsed.netloc.lower() != request.host.lower():
                return jsonify(error="El origen de la solicitud no está autorizado.", code="origin"), 403
        return None

    @app.after_request
    def security_headers(response):
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        response.headers.setdefault("X-Robots-Tag", "noindex, nofollow")
        response.headers.setdefault("X-Request-ID", getattr(g, "request_id", ""))
        if request.is_secure:
            response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        decision = getattr(g, "rate_limit", None)
        if decision is not None:
            response.headers.setdefault("RateLimit-Limit", str(decision.limit))
            response.headers.setdefault("RateLimit-Remaining", str(decision.remaining))
        response.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; "
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
            "font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https:; "
            "connect-src 'self' https://api.github.com; object-src 'none'; base-uri 'self'; frame-ancestors 'self'",
        )
        if request.path.startswith(("/api/v1/analyses", "/api/v1/eri", "/api/v1/results/")):
            response.headers.setdefault("Cache-Control", "no-store, private")
        return response

    @app.context_processor
    def static_site_context():
        return {
            "sitio_estatico": app.config.get("STATIC_SITE", False),
            "full_app_url": app.config.get("FULL_APP_URL", ""),
            "repo_url": app.config.get("REPO_URL", "https://github.com/julii5sos/Geoportal_CHCP"),
            "static_map": app.config.get("STATIC_API_MAP", {}),
            "metodologia_activa": _metodologia_activa(),
        }

    def _metodologia_activa() -> str:
        """Versión de la preevaluación que se muestra (data/metodologia_activa.json; MT-2026.7 si no existe)."""
        try:
            activa = json.loads((PANEL_STATISTICS_PATH.parent / "metodologia_activa.json").read_text(encoding="utf-8"))
            return str(activa.get("version") or "MT-2026.7")
        except (OSError, ValueError):
            return "MT-2026.7"

    @app.get("/")
    def index():
        return render_template(
            "index.html",
            active="home",
            subbasin_count=len(nombres_subcuencas()),
        )

    @app.get("/platform")
    def platform():
        if app.config.get("STATIC_SITE"):
            # Sitio publicado: capas y resultados precalculados (sin Earth Engine en el navegador).
            return render_template("plataforma_estatica.html", active="platform", use_map=True, app_page=True)
        return render_template(
            "platform.html",
            active="platform",
            project_id=resolver_proyecto_gee(),
            use_map=True,
            app_page=True,
        )

    @app.get("/panel")
    def panel():
        return render_template(
            "monitoreo.html",
            active="panel",
            project_id=resolver_proyecto_gee(),
            use_map=True,
            app_page=True,
        )

    @app.get("/coberturas")
    def coberturas():
        return render_template("coberturas.html", active="coberturas", project_id=resolver_proyecto_gee(),
                               use_map=True, app_page=True)

    @app.get("/api/v1/sinia/catalog")
    def api_sinia_catalog():
        return jsonify(sinia_catalog_payload())

    @app.post("/api/v1/sinia/statistics")
    def api_sinia_statistics():
        return execute_guarded(
            SiniaStatisticsRequest, run_sinia_statistics,
            validation_message="Seleccione el área y uno o dos productos SINIA.",
            failure_message="No se pudieron calcular las superficies SINIA.",
        )

    @app.post("/api/v1/sinia/tiles")
    def api_sinia_tiles():
        try:
            payload = SiniaTilesRequest.model_validate(request.get_json(silent=True) or {})
        except ValidationError as exc:
            return jsonify(error="Solicitud de capa no válida.", details=_validation_details(exc)), 400
        try:
            return jsonify(run_sinia_tiles(payload))
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
        except Exception:
            app.logger.exception("Fallo al preparar teselas SINIA")
            return jsonify(error="No se pudo preparar la capa en Earth Engine."), 502

    @app.get("/panel/territorial")
    def panel_territorial():
        return render_template(
            "panel.html",
            active="panel",
            project_id=resolver_proyecto_gee(),
            use_map=True,
        )

    @app.get("/ficha")
    def ficha():
        return render_template("ficha.html", active="ficha", project_id=resolver_proyecto_gee(), use_map=True, app_page=True)

    @app.get("/campo")
    def campo():
        return render_template("campo.html", active="campo", project_id=resolver_proyecto_gee(), use_map=True, app_page=True)

    @app.get("/validacion")
    def validacion():
        # La herramienta de interpretación se retiró; los resultados están en Metodología.
        return redirect(url_for("methodology") + "#exactitud")

    @app.get("/api/v1/validacion/<path:ruta>")
    def api_validacion(ruta: str):
        if not re.fullmatch(r"(indice\.json|[a-z0-9_]{1,40}/(diseno|resultados|resultados_fuentes)\.json)", ruta):
            return jsonify(error="Solicitud no válida."), 400
        path = PANEL_STATISTICS_PATH.parent / "validacion" / ruta
        if not path.exists():
            return jsonify(error="Aún no existe."), 404
        tipos = {".json": "application/json", ".csv": "text/csv", ".kml": "application/vnd.google-earth.kml+xml"}
        return send_file(path, mimetype=tipos[path.suffix], max_age=60)

    @app.get("/restauracion")
    def restauracion():
        return render_template("restauracion.html", active="restauracion", project_id=resolver_proyecto_gee(), use_map=True, app_page=True)

    @app.get("/api/v1/panel/geometry/<identificador>")
    def api_panel_geometry(identificador: str):
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", identificador):
            return jsonify(error="Identificador no válido."), 400
        path = PANEL_STATISTICS_PATH.parent / "subcuencas" / f"{identificador}.json"
        if not path.exists():
            return jsonify(error="Geometrías no calculadas para este territorio."), 404
        return send_file(path, mimetype="application/json", max_age=300)

    @app.get("/api/v1/panel/maps/<identificador>/<archivo>")
    def api_panel_map(identificador: str, archivo: str):
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", identificador) or not re.fullmatch(r"[a-z0-9_]{1,40}(\.v)?\.(png|json)", archivo):
            return jsonify(error="Solicitud no válida."), 400
        path = PANEL_STATISTICS_PATH.parent / "mapas" / identificador / archivo
        if not path.exists():
            return jsonify(error="Mapa no calculado para este territorio."), 404
        return send_file(path, mimetype="image/png" if archivo.endswith(".png") else "application/json", max_age=300)

    @app.get("/api/v1/hidrografia/<archivo>")
    def api_hidrografia(archivo: str):
        # Solo el producto derivado (banda ribereña); el vector original del IGNTG no se sirve.
        if archivo not in {"riparia_igntg.v.png", "riparia_igntg.json"}:
            return jsonify(error="Solicitud no válida."), 400
        path = PANEL_STATISTICS_PATH.parent / "hidrografia" / archivo
        if not path.exists():
            return jsonify(error="Capa hidrográfica no preparada."), 404
        return send_file(path, mimetype="image/png" if archivo.endswith(".png") else "application/json", max_age=3600)

    @app.get("/api/v1/coberturas/<path:ruta>")
    def api_coberturas(ruta: str):
        # Comparación precalculada del bosque oficial 2021 y 2023 (scripts/comparar_bosque_2021_2023.py).
        import re as _re

        if not _re.fullmatch(r"comparacion/[a-z0-9]{1,8}\.json|mapas/[a-z0-9]{1,8}/bosque_2021_2023\.v\.png", ruta):
            return jsonify(error="Solicitud no válida."), 400
        path = PANEL_STATISTICS_PATH.parent / "coberturas" / ruta
        if not path.exists():
            return jsonify(error="Comparación no calculada."), 404
        return send_file(path, mimetype="image/png" if ruta.endswith(".png") else "application/json", max_age=300)

    @app.get("/api/v1/series/<path:ruta>")
    def api_series(ruta: str):
        # Series anuales precalculadas: indice.json, estadisticas/<id>.json, mapas/<id>/<producto>_<año>.v.png
        import re as _re

        if not _re.fullmatch(r"indice\.json|estadisticas/[a-z0-9]{1,8}\.json|mapas/[a-z0-9]{1,8}/[a-z]{3,6}(_\d{4})?\.v\.png", ruta):
            return jsonify(error="Solicitud no válida."), 400
        path = PANEL_STATISTICS_PATH.parent / "series" / ruta
        if not path.exists():
            return jsonify(error="Serie no calculada."), 404
        return send_file(path, mimetype="image/png" if ruta.endswith(".png") else "application/json", max_age=300)

    @app.get("/api/v1/panel/statistics")
    def api_panel_statistics():
        path = PANEL_STATISTICS_PATH
        if not path.exists():
            return jsonify(
                error="Los indicadores del panel aún no se han calculado.",
                hint="Ejecute: python scripts/precalcular_panel.py",
            ), 404
        # Se sirve con trazabilidad (tipo B, versión, estado de la actualización) e
        # indicadores relativos experimentales; el archivo original no se modifica.
        from chcp.nucleo.procesamiento import enriquecer_estadisticas

        datos = json.loads(path.read_text(encoding="utf-8"))
        response = jsonify(enriquecer_estadisticas(datos, path.parent / "subcuencas"))
        response.headers["Cache-Control"] = "public, max-age=300"
        return response

    @app.get("/methodology")
    def methodology():
        return render_template("methodology.html", active="methodology", official_assets=catalogo_assets_sinia())

    @app.get("/about")
    def about():
        return render_template("about.html", active="about")

    @app.get("/tutoriales")
    def tutoriales():
        return render_template("tutoriales.html", active="tutoriales")

    @app.get("/api/v1/health")
    def health():
        return jsonify(
            status="ok",
            application="Geoportal de Conectividad Ecológica de la CHCP",
            project_id=resolver_proyecto_gee(),
            earth_engine="lazy",
        )

    @app.get("/api/v1/config")
    def api_config():
        return jsonify(configuration())

    @app.get("/api/v1/territory")
    def api_territory():
        return jsonify(territory_payload())

    @app.get("/api/v1/territories/search")
    def api_territory_search():
        query = request.args.get("q", "")[:160]
        return jsonify(query=query, results=buscar_territorios(query))

    @app.get("/api/v1/territories/<path:identifier>/summary")
    def api_territory_summary(identifier: str):
        try:
            return jsonify(resumen_territorial(identifier))
        except KeyError:
            return jsonify(error="El territorio no existe.", code="not_found"), 404

    @app.get("/api/v1/catalog/sources")
    def api_source_catalog():
        return jsonify(source_catalog())

    @app.post("/api/v1/analyses")
    def api_analysis():
        if not request.is_json:
            return jsonify(error="Se requiere Content-Type application/json."), 415
        limited = check_rate_limit(analysis_limiter)
        if limited is not None:
            return limited
        payload = request.get_json(silent=True)
        if not isinstance(payload, dict):
            return jsonify(error="La solicitud debe contener un objeto JSON."), 400
        try:
            model = AnalysisRequest.model_validate(payload)
            if not analysis_gate.acquire():
                response = jsonify(
                    error="La instancia ya está procesando un análisis. Intente nuevamente.",
                    code="busy",
                )
                response.status_code = 429
                response.headers["Retry-After"] = "15"
                return response
            try:
                return jsonify(run_analysis(model))
            finally:
                analysis_gate.release()
        except ValidationError as exc:
            return jsonify(error="Revise los parámetros.", details=_validation_details(exc)), 400
        except RequestLimitError as exc:
            return jsonify(error=str(exc), code="request_limit"), 413
        except ValueError as exc:
            app.logger.warning(
                "Solicitud analítica rechazada: %s",
                getattr(exc, "technical_detail", str(exc)),
            )
            return jsonify(error=getattr(exc, "public_message", str(exc))), 400
        except Exception:
            error_id = uuid.uuid4().hex[:10]
            app.logger.exception("Análisis web fallido [%s]", error_id)
            return jsonify(
                error="No se pudo completar el análisis con Earth Engine.",
                support_id=error_id,
            ), 502

    def execute_guarded(model_type, operation, *, validation_message: str, failure_message: str):
        if not request.is_json:
            return jsonify(error="Se requiere Content-Type application/json."), 415
        limited = check_rate_limit(analysis_limiter)
        if limited is not None:
            return limited
        payload = request.get_json(silent=True)
        if not isinstance(payload, dict):
            return jsonify(error="La solicitud debe contener un objeto JSON."), 400
        try:
            model = model_type.model_validate(payload)
            if not analysis_gate.acquire():
                response = jsonify(
                    error="La instancia ya está procesando un análisis. Intente nuevamente.",
                    code="busy",
                )
                response.status_code = 429
                response.headers["Retry-After"] = "15"
                return response
            try:
                return jsonify(operation(model))
            finally:
                analysis_gate.release()
        except ValidationError as exc:
            return jsonify(error=validation_message, details=_validation_details(exc)), 400
        except RequestLimitError as exc:
            return jsonify(error=str(exc), code="request_limit"), 413
        except ValueError as exc:
            app.logger.warning(
                "Solicitud analítica rechazada: %s",
                getattr(exc, "technical_detail", str(exc)),
            )
            return jsonify(error=getattr(exc, "public_message", str(exc))), 400
        except Exception:
            error_id = uuid.uuid4().hex[:10]
            app.logger.exception("Solicitud analítica fallida [%s]", error_id)
            return jsonify(error=failure_message, support_id=error_id), 502

    @app.post("/api/v1/evaluations/ecological")
    def api_ecological_evaluation():
        return execute_guarded(
            EcologicalEvaluationRequest,
            run_ecological_evaluation,
            validation_message="Revise el área de evaluación.",
            failure_message="No se pudo completar la evaluación ecológica.",
        )

    @app.post("/api/v1/evaluations/integrated")
    def api_integrated_evaluation():
        return execute_guarded(
            IntegratedEvaluationRequest,
            run_integrated_evaluation,
            validation_message="Revise el área y los parámetros estructurales.",
            failure_message="No se pudo completar el análisis integral.",
        )

    @app.post("/api/v1/official-coverages/2023")
    def api_official_coverage_2023():
        return execute_guarded(
            OfficialCoverageRequest,
            run_official_coverage,
            validation_message="Revise el área solicitada.",
            failure_message="No se pudo consultar la cobertura oficial 2023.",
        )

    @app.post("/api/v1/official-coverages/2021")
    def api_official_coverage_2021():
        return execute_guarded(
            OfficialCoverageRequest,
            run_official_coverage_2021,
            validation_message="Revise el área solicitada.",
            failure_message="No se pudo consultar la cobertura oficial 2021.",
        )

    @app.post("/api/v1/official-coverages/sinia")
    def api_sinia_coverages():
        return execute_guarded(
            SiniaCoverageRequest,
            run_sinia_coverages,
            validation_message="Revise el área y los años solicitados (2019, 2021 o 2023).",
            failure_message="No se pudieron calcular las superficies SINIA por categoría.",
        )

    @app.post("/api/v1/structural-connectivity")
    def api_structural_connectivity():
        return execute_guarded(
            StructuralConnectivityRequest,
            run_structural_connectivity,
            validation_message="Revise el área y los parámetros estructurales.",
            failure_message="No se pudo completar la conectividad estructural.",
        )

    @app.post("/api/v1/structural-comparison")
    def api_structural_comparison():
        return execute_guarded(
            StructuralComparisonRequest,
            run_structural_comparison,
            validation_message="Revise el área y los parámetros de comparación.",
            failure_message="No se pudo completar la comparación estructural 2021–2023.",
        )

    @app.post("/api/v1/eri")
    def api_eri():
        if not request.is_json:
            return jsonify(error="Se requiere Content-Type application/json."), 415
        limited = check_rate_limit(analysis_limiter)
        if limited is not None:
            return limited
        payload = request.get_json(silent=True)
        if not isinstance(payload, dict):
            return jsonify(error="La solicitud debe contener un objeto JSON."), 400
        try:
            model = EriRequest.model_validate(payload)
            if not analysis_gate.acquire():
                response = jsonify(
                    error="La instancia ya está procesando un análisis. Intente nuevamente.",
                    code="busy",
                )
                response.status_code = 429
                response.headers["Retry-After"] = "15"
                return response
            try:
                return jsonify(run_eri(model))
            finally:
                analysis_gate.release()
        except ValidationError as exc:
            return jsonify(error="Revise el área.", details=_validation_details(exc)), 400
        except RequestLimitError as exc:
            return jsonify(error=str(exc), code="request_limit"), 413
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
        except Exception:
            error_id = uuid.uuid4().hex[:10]
            app.logger.exception("ERI web fallido [%s]", error_id)
            return jsonify(
                error="No se pudo completar el ERI complementario.",
                support_id=error_id,
            ), 502

    @app.post("/api/v1/evidence")
    def api_evidence():
        if not request.is_json:
            return jsonify(error="Se requiere Content-Type application/json."), 415
        limited = check_rate_limit(analysis_limiter)
        if limited is not None:
            return limited
        try:
            model = EvidenceRequest.model_validate(request.get_json(silent=True) or {})
            if not analysis_gate.acquire():
                return jsonify(error="La instancia ya está procesando un análisis.", code="busy"), 429
            try:
                return jsonify(run_evidence(model))
            finally:
                analysis_gate.release()
        except ValidationError as exc:
            return jsonify(error="Revise los parámetros.", details=_validation_details(exc)), 400
        except RequestLimitError as exc:
            return jsonify(error=str(exc), code="request_limit"), 413
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
        except Exception:
            error_id = uuid.uuid4().hex[:10]
            app.logger.exception("Evidencia multifuente fallida [%s]", error_id)
            return jsonify(error="No se pudo completar la evidencia solicitada.", support_id=error_id), 502

    @app.post("/api/v1/layers/preview")
    def api_layer_preview():
        if not request.is_json:
            return jsonify(error="Se requiere Content-Type application/json."), 415
        limited = check_rate_limit(analysis_limiter)
        if limited is not None:
            return limited
        try:
            model = LayerPreviewRequest.model_validate(request.get_json(silent=True) or {})
            if not analysis_gate.acquire():
                return jsonify(error="La instancia ya está procesando una solicitud.", code="busy"), 429
            try:
                return jsonify(run_layer_preview(model))
            finally:
                analysis_gate.release()
        except ValidationError as exc:
            return jsonify(error="Revise los parámetros.", details=_validation_details(exc)), 400
        except (RequestLimitError, ValueError) as exc:
            return jsonify(error=str(exc)), 400
        except Exception:
            error_id = uuid.uuid4().hex[:10]
            app.logger.exception("Vista previa cartográfica fallida [%s]", error_id)
            return jsonify(error="No se pudo preparar la capa solicitada.", support_id=error_id), 502

    @app.get("/api/v1/results/<identifier>/download.zip")
    def api_download(identifier: str):
        limited = check_rate_limit(download_limiter)
        if limited is not None:
            return limited
        content = build_download(identifier)
        if content is None:
            return jsonify(error="El resultado no existe o expiró."), 404
        from io import BytesIO

        return send_file(
            BytesIO(content),
            mimetype="application/zip",
            as_attachment=True,
            download_name=f"geoportal_chcp_{identifier[:8]}.zip",
        )

    @app.get("/api/v1/results/<identifier>/report.pdf")
    def api_technical_report(identifier: str):
        """Entrega el informe desde el resultado en caché, sin recalcular el análisis."""
        limited = check_rate_limit(download_limiter)
        if limited is not None:
            return limited
        content = build_technical_report(identifier)
        if content is None:
            return jsonify(error="El resultado no existe o expiró."), 404
        from io import BytesIO

        return send_file(
            BytesIO(content),
            mimetype="application/pdf",
            as_attachment=True,
            download_name=f"informe_tecnico_chcp_{identifier[:8]}.pdf",
        )

    @app.get("/api/v1/results/<identifier>")
    def api_result(identifier: str):
        result = public_cached_result(identifier)
        if result is None:
            return jsonify(error="El resultado no existe o expiró.", code="not_found"), 404
        return jsonify(result)

    @app.get("/api/v1/territories/<path:identifier>/results/latest")
    def api_latest_result(identifier: str):
        result = latest_result(identifier)
        if result is None:
            return jsonify(status="not_calculated", result=None)
        return jsonify(status="available", result=result)

    @app.errorhandler(413)
    def too_large(_error):
        return jsonify(error="La solicitud supera el tamaño máximo permitido."), 413

    return app


app = create_app()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    app.run(host="127.0.0.1", port=int(os.getenv("PORT", "8080")), debug=False)


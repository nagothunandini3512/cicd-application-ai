import re
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
from urllib.parse import quote

import httpx
from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models.build_reports import BuildExecutionSnapshot, BuildSonarQubeReport
from app.models.pipeline import Pipeline
from app.models.subscription import Subscription, ToolInstance
from app.services.credential_service import retrieve_secret
from app.services.jenkins_service import JenkinsClient
from app.services.instance_resolver import resolve_jenkins_instance

settings = get_settings()

_CE_TASK_RE = re.compile(r"ceTaskId=([A-Za-z0-9_-]+)|More about the report processing at [^\s]+id=([A-Za-z0-9_-]+)")
_PROJECT_KEY_RE = re.compile(r"-Dsonar\.projectKey=([^\s'\"]+)|projectKey=([A-Za-z0-9_.:-]+)")


def resolve_sonarqube_instance_optional(
    db: Session,
    subscription_id: str,
) -> Optional[Dict[str, str]]:
    inst = (
        db.query(ToolInstance)
        .filter(
            ToolInstance.subscription_id == subscription_id,
            ToolInstance.tool_type == "sonarqube",
        )
        .first()
    )
    if not inst or not inst.service_url:
        return None
    token = ""
    try:
        sec = retrieve_secret(db, subscription_id, inst.credential_reference)
        token = sec.get("api_token") or sec.get("token") or sec.get("password") or ""
    except Exception:
        token = ""
    return {
        "instance_id": inst.id,
        "service_url": inst.service_url.rstrip("/"),
        "token": token,
    }


def _sonar_get(base_url: str, token: str, path: str, params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    auth = (token, "") if token else None
    with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
        resp = client.get(f"{base_url}{path}", params=params, auth=auth)
        if resp.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"SonarQube API {path} returned HTTP {resp.status_code}",
            )
        return resp.json() if resp.content else {}


def _extract_sonar_steps(pipeline: Pipeline, branch: str) -> List[Dict[str, Any]]:
    cfg = pipeline.pipeline_configuration or {}
    mb = cfg.get("multibranchConfig") or {}
    br_cfg = (mb.get("branchConfigs") or {}).get(branch) or {}
    stages = br_cfg.get("stages") or cfg.get("stages") or []
    found: List[Dict[str, Any]] = []
    idx = 0
    for st in stages:
        for step in st.get("steps") or []:
            if step.get("enabled") is False:
                continue
            if step.get("type") == "SonarQubeScan":
                c = step.get("config") or {}
                found.append(
                    {
                        "step_key": step.get("id") or f"sonar_{idx}",
                        "step_index": idx,
                        "step_name": step.get("name") or "SonarQube Scan",
                        "project_key": c.get("projectKey") or pipeline.identifier,
                    }
                )
                idx += 1
    if not found:
        found.append(
            {
                "step_key": "default",
                "step_index": 0,
                "step_name": "SonarQube Scan",
                "project_key": pipeline.identifier,
            }
        )
    return found


def collect_sonarqube_reports_for_build(
    db: Session,
    sub: Subscription,
    pipeline: Pipeline,
    branch: str,
    build_number: int,
    build_details: Optional[Dict[str, Any]] = None,
    console_text: Optional[str] = None,
    force_refresh: bool = False,
) -> List[BuildSonarQubeReport]:
    existing = (
        db.query(BuildSonarQubeReport)
        .filter(
            BuildSonarQubeReport.subscription_id == sub.id,
            BuildSonarQubeReport.pipeline_id == pipeline.id,
            BuildSonarQubeReport.branch == branch,
            BuildSonarQubeReport.build_number == build_number,
        )
        .order_by(BuildSonarQubeReport.step_index.asc())
        .all()
    )
    if existing and not force_refresh:
        return existing

    sonar_cfg = resolve_sonarqube_instance_optional(db, sub.id)
    if not sonar_cfg:
        return existing

    if console_text is None and build_details is not None:
        try:
            j_cfg = resolve_jenkins_instance(db, sub.id, expected_instance_id=pipeline.jenkins_instance_id, require_active=False)
            j_client = JenkinsClient(j_cfg)
            console_text = j_client.get_build_console(
                pipeline.jenkins_job_path,
                build_number,
                branch=branch,
                is_multibranch=(pipeline.pipeline_type == "Multibranch"),
            ).get("text")
        except Exception:
            console_text = ""

    console = console_text or ""
    ce_match = _CE_TASK_RE.search(console)
    detected_ce_task = (ce_match.group(1) or ce_match.group(2)) if ce_match else None
    pk_match = _PROJECT_KEY_RE.search(console)
    detected_pk = (pk_match.group(1) or pk_match.group(2)) if pk_match else None

    steps = _extract_sonar_steps(pipeline, branch)
    collected: List[BuildSonarQubeReport] = []
    for st in steps:
        project_key = detected_pk or st["project_key"]
        report = (
            db.query(BuildSonarQubeReport)
            .filter(
                BuildSonarQubeReport.subscription_id == sub.id,
                BuildSonarQubeReport.pipeline_id == pipeline.id,
                BuildSonarQubeReport.branch == branch,
                BuildSonarQubeReport.build_number == build_number,
                BuildSonarQubeReport.step_key == st["step_key"],
            )
            .first()
        )
        if not report:
            report = BuildSonarQubeReport(
                subscription_id=sub.id,
                pipeline_id=pipeline.id,
                branch=branch,
                build_number=build_number,
                step_key=st["step_key"],
                step_index=st["step_index"],
                step_name=st["step_name"],
            )
            db.add(report)

        report.project_key = project_key
        report.ce_task_id = detected_ce_task or report.ce_task_id
        report.commit_id = (build_details or {}).get("commit_id") or report.commit_id
        report.dashboard_url = f"{sonar_cfg['service_url']}/dashboard?id={quote(project_key, safe='')}"

        try:
            analysis_id = report.analysis_id
            if report.ce_task_id:
                ce_data = _sonar_get(sonar_cfg["service_url"], sonar_cfg["token"], "/api/ce/task", {"id": report.ce_task_id})
                task_info = ce_data.get("task") or {}
                analysis_id = task_info.get("analysisId") or analysis_id
                report.scanner_status = str(task_info.get("status") or "SUCCESS")
                if task_info.get("componentKey"):
                    project_key = task_info["componentKey"]
                    report.project_key = project_key
            report.analysis_id = analysis_id

            qg_params: Dict[str, Any] = {"analysisId": analysis_id} if analysis_id else {"projectKey": project_key}
            qg_data = _sonar_get(sonar_cfg["service_url"], sonar_cfg["token"], "/api/qualitygates/project_status", qg_params)
            proj_status = qg_data.get("projectStatus") or {}
            report.qg_status = str(proj_status.get("status") or "NONE")
            report.qg_conditions_json = proj_status.get("conditions") or []

            measures_data = _sonar_get(
                sonar_cfg["service_url"],
                sonar_cfg["token"],
                "/api/measures/component",
                {
                    "component": project_key,
                    "metricKeys": "bugs,vulnerabilities,code_smells,security_hotspots,coverage,duplicated_lines_density,sqale_rating,reliability_rating,security_rating,ncloc",
                },
            )
            comp = measures_data.get("component") or {}
            report.project_name = comp.get("name") or project_key
            measures_map = {
                m.get("metric"): m.get("value")
                for m in (comp.get("measures") or [])
                if m.get("metric")
            }
            report.measures_json = measures_map

            issues_data = _sonar_get(
                sonar_cfg["service_url"],
                sonar_cfg["token"],
                "/api/issues/search",
                {"componentKeys": project_key, "resolved": "false", "ps": 50},
            )
            report.issues_json = {
                "total": int(issues_data.get("total") or len(issues_data.get("issues") or [])),
                "items": issues_data.get("issues") or [],
            }

            try:
                hotspots_data = _sonar_get(
                    sonar_cfg["service_url"],
                    sonar_cfg["token"],
                    "/api/hotspots/search",
                    {"projectKey": project_key, "ps": 25},
                )
                hs_items = hotspots_data.get("hotspots") or []
                report.hotspots_json = {
                    "total": int((hotspots_data.get("paging") or {}).get("total") or len(hs_items)),
                    "to_review": sum(1 for h in hs_items if h.get("status") == "TO_REVIEW"),
                    "reviewed": sum(1 for h in hs_items if h.get("status") == "REVIEWED"),
                    "items": hs_items,
                }
            except Exception:
                pass

            report.overview_json = {
                "project_key": project_key,
                "qg_status": report.qg_status,
                "bugs": measures_map.get("bugs", "0"),
                "vulnerabilities": measures_map.get("vulnerabilities", "0"),
                "code_smells": measures_map.get("code_smells", "0"),
                "coverage": measures_map.get("coverage", "0"),
                "duplication": measures_map.get("duplicated_lines_density", "0"),
            }
            report.collection_status = "COMPLETED"
            report.analyzed_at = datetime.now(timezone.utc)
            report.error_detail = None
        except Exception as exc:
            report.collection_status = "FAILED"
            report.error_detail = str(exc)[:500]

        snap = (
            db.query(BuildExecutionSnapshot)
            .filter(
                BuildExecutionSnapshot.subscription_id == sub.id,
                BuildExecutionSnapshot.pipeline_id == pipeline.id,
                BuildExecutionSnapshot.branch == branch,
                BuildExecutionSnapshot.build_number == build_number,
            )
            .first()
        )
        if snap:
            snap.sonarqube_project_key = report.project_key
            snap.sonarqube_ce_task_id = report.ce_task_id
            snap.sonarqube_analysis_id = report.analysis_id
            snap.sonarqube_snapshot_reference = report.id

        collected.append(report)

    db.commit()
    for r in collected:
        db.refresh(r)
    return collected


def fetch_sonarqube_file_source(
    db: Session,
    sub: Subscription,
    report: BuildSonarQubeReport,
    component_key: str,
) -> Dict[str, Any]:
    sonar_cfg = resolve_sonarqube_instance_optional(db, sub.id)
    if not sonar_cfg:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="SonarQube instance is not configured for this subscription.",
        )
    data = _sonar_get(
        sonar_cfg["service_url"],
        sonar_cfg["token"],
        "/api/sources/lines",
        {"key": component_key, "from": 1, "to": 500},
    )
    return {
        "component_key": component_key,
        "commit_id": report.commit_id,
        "analysis_id": report.analysis_id,
        "sources": data.get("sources") or [],
    }

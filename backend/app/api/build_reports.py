from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.build_reports import (
    BuildExecutionSnapshot,
    BuildSonarQubeReport,
)
from app.models.pipeline import Pipeline, PipelineExecutionRecord
from app.models.subscription import Subscription
from app.security import require_active_subscription
from app.services.instance_resolver import resolve_jenkins_instance
from app.services.jenkins_service import JenkinsClient
from app.services.sonarqube_collector import (
    collect_sonarqube_reports_for_build,
    fetch_sonarqube_file_source,
)

router = APIRouter(tags=["BuildReports"])


def _get_owned_pipeline(db: Session, sub: Subscription, pipeline_id: str) -> Pipeline:
    p = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not p:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")
    return p


def _resolve_target_branch(pipeline: Pipeline, branch: Optional[str]) -> str:
    if branch and branch.strip():
        return branch.strip()
    return ((pipeline.branch_configuration or {}).get("selectedBranches") or ["main"])[0]


def _extract_stages_for_branch(pipeline: Pipeline, branch: str) -> List[Dict[str, Any]]:
    cfg = pipeline.pipeline_configuration or {}
    mb = cfg.get("multibranchConfig") or {}
    branch_cfg = (mb.get("branchConfigs") or {}).get(branch) or {}
    return branch_cfg.get("stages") or cfg.get("stages") or []


def _normalize_jenkins_status(details: Dict[str, Any]) -> str:
    if details.get("building"):
        return "Running"
    res = str(details.get("result") or "").upper()
    if res == "SUCCESS":
        return "Success"
    if res == "ABORTED":
        return "Aborted"
    if res in ("FAILURE", "UNSTABLE"):
        return "Failed"
    return res.title() if res else "Pending"


def _ensure_build_snapshot(
    db: Session,
    sub: Subscription,
    pipeline: Pipeline,
    branch: str,
    build_number: int,
    refresh: bool = False,
) -> tuple[BuildExecutionSnapshot, Optional[Dict[str, Any]], Optional[str]]:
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

    stages_cfg = _extract_stages_for_branch(pipeline, branch)
    active_types = {
        str(s.get("type") or "")
        for st in stages_cfg
        for s in (st.get("steps") or [])
        if s.get("enabled") is not False
    }
    cfg_has_sonar = any(t in ("SonarQubeScan", "QualityGate") for t in active_types)

    if snap and not refresh and snap.status not in ("Running", "Pending"):
        return snap, {
            "number": snap.build_number,
            "building": False,
            "result": "SUCCESS" if snap.status == "Success" else ("ABORTED" if snap.status == "Aborted" else "FAILURE"),
            "timestamp": int(snap.started_at.timestamp() * 1000) if snap.started_at else None,
            "duration": snap.duration_ms,
            "url": snap.jenkins_build_url,
            "commit_id": snap.commit_id,
            "commit_message": snap.commit_message,
            "commit_author": snap.commit_author,
            "wfapi_stages": snap.wfapi_stages_json or [],
            "artifacts": snap.artifacts_index_json or [],
        }, None

    build_details: Optional[Dict[str, Any]] = None
    console_text: Optional[str] = None
    try:
        j_cfg = resolve_jenkins_instance(db, sub.id, expected_instance_id=pipeline.jenkins_instance_id, require_active=False)
        client = JenkinsClient(j_cfg)
        is_mb = pipeline.pipeline_type == "Multibranch"
        build_details = client.get_build_details(
            pipeline.jenkins_job_path, build_number, branch=branch, is_multibranch=is_mb
        )
        try:
            console_text = client.get_build_console(
                pipeline.jenkins_job_path, build_number, branch=branch, is_multibranch=is_mb, start=0
            ).get("text")
        except Exception:
            console_text = None
    except HTTPException:
        if snap:
            return snap, None, None
        raise
    except Exception as exc:
        if snap:
            return snap, None, None
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Failed to fetch Jenkins build #{build_number}: {exc}",
        )

    artifacts = build_details.get("artifacts") or []
    art_paths = [str(a.get("relativePath") or "") for a in artifacts]
    art_has_sonar = any(".devforge/reports/sonar/" in p for p in art_paths)

    if not snap:
        snap = BuildExecutionSnapshot(
            subscription_id=sub.id,
            pipeline_id=pipeline.id,
            branch=branch,
            build_number=build_number,
        )
        db.add(snap)

    ts_ms = build_details.get("timestamp")
    dur_ms = int(build_details.get("duration") or 0)
    started_dt = datetime.fromtimestamp(ts_ms / 1000.0, tz=timezone.utc) if ts_ms else None
    ended_dt = (
        datetime.fromtimestamp((ts_ms + dur_ms) / 1000.0, tz=timezone.utc)
        if ts_ms and dur_ms and not build_details.get("building")
        else None
    )

    causes = [
        c
        for a in (build_details.get("actions") or [])
        if isinstance(a, dict)
        for c in (a.get("causes") or [])
        if isinstance(c, dict)
    ]
    trigger_desc = str(causes[0].get("shortDescription") or "") if causes else ""
    triggered_by = str(causes[0].get("userName") or "jenkins") if causes else "jenkins"
    trigger_type = "Webhook" if "push" in trigger_desc.lower() or "github" in trigger_desc.lower() else "Manual"

    snap.commit_id = build_details.get("commit_id")
    snap.commit_message = build_details.get("commit_message")
    snap.commit_author = build_details.get("commit_author")
    snap.trigger_type = trigger_type
    snap.triggered_by = triggered_by
    snap.status = _normalize_jenkins_status(build_details)
    snap.duration_ms = dur_ms
    snap.started_at = started_dt
    snap.ended_at = ended_dt
    snap.jenkins_build_url = build_details.get("url")
    snap.has_sonarqube = bool(cfg_has_sonar or art_has_sonar)
    snap.steps_config_json = stages_cfg
    snap.wfapi_stages_json = build_details.get("wfapi_stages") or []
    snap.artifacts_index_json = artifacts

    exec_rec = (
        db.query(PipelineExecutionRecord)
        .filter(
            PipelineExecutionRecord.subscription_id == sub.id,
            PipelineExecutionRecord.pipeline_id == pipeline.id,
            PipelineExecutionRecord.branch == branch,
            PipelineExecutionRecord.build_number == build_number,
        )
        .first()
    )
    if exec_rec:
        exec_rec.status = snap.status
        exec_rec.duration_ms = snap.duration_ms
        exec_rec.commit_id = snap.commit_id or exec_rec.commit_id
        exec_rec.commit_message = snap.commit_message or exec_rec.commit_message
        if snap.ended_at:
            exec_rec.ended_at = snap.ended_at
        snap.execution_record_id = exec_rec.id

    db.commit()
    db.refresh(snap)
    return snap, build_details, console_text


def _serialize_sonar_report(r: BuildSonarQubeReport) -> Dict[str, Any]:
    return {
        "id": r.id,
        "pipeline_id": r.pipeline_id,
        "branch": r.branch,
        "build_number": r.build_number,
        "commit_id": r.commit_id,
        "step_key": r.step_key,
        "step_index": r.step_index,
        "step_name": r.step_name,
        "collection_status": r.collection_status,
        "scanner_status": r.scanner_status,
        "qg_status": r.qg_status,
        "qg_name": r.qg_name,
        "project_key": r.project_key,
        "project_name": r.project_name,
        "ce_task_id": r.ce_task_id,
        "analysis_id": r.analysis_id,
        "dashboard_url": r.dashboard_url,
        "sonarqube_version": r.sonarqube_version,
        "sonarqube_edition": r.sonarqube_edition,
        "supports_branches": r.supports_branches,
        "supports_new_code": r.supports_new_code,
        "analyzed_at": r.analyzed_at.isoformat() if r.analyzed_at else None,
        "duration_ms": r.duration_ms,
        "error_detail": r.error_detail,
        "overview": r.overview_json or {},
        "qg_conditions": r.qg_conditions_json or [],
        "measures": r.measures_json or {},
        "issues": r.issues_json or {"total": 0, "items": []},
        "hotspots": r.hotspots_json or {"total": 0, "to_review": 0, "reviewed": 0, "items": []},
        "coverage_tree": r.coverage_tree_json or {"summary": {}, "directories": []},
        "code_tree": r.code_tree_json or {"total_files": 0, "directories": []},
        "rules_cache": r.rules_cache_json or {},
        "history": r.history_snapshot_json or {"build_series": [], "comparison": None, "sonar_timeline": []},
        "analysis_logs": r.analysis_logs_json or {},
        "collected_at": r.collected_at.isoformat() if r.collected_at else None,
    }


@router.get("/api/pipelines/{pipeline_id}/builds/{build_number}/summary")
def get_build_summary(
    pipeline_id: str,
    build_number: int,
    branch: Optional[str] = Query(None),
    refresh: bool = Query(False),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    pipeline = _get_owned_pipeline(db, sub, pipeline_id)
    target_branch = _resolve_target_branch(pipeline, branch)
    snap, build_details, console_text = _ensure_build_snapshot(
        db, sub, pipeline, target_branch, build_number, refresh=refresh
    )

    sonar_rows = (
        db.query(BuildSonarQubeReport)
        .filter(
            BuildSonarQubeReport.subscription_id == sub.id,
            BuildSonarQubeReport.pipeline_id == pipeline.id,
            BuildSonarQubeReport.branch == target_branch,
            BuildSonarQubeReport.build_number == build_number,
        )
        .all()
    )

    if (snap.has_sonarqube and (not sonar_rows or refresh)) and build_details is not None:
        sonar_rows = collect_sonarqube_reports_for_build(
            db, sub, pipeline, target_branch, build_number, build_details, console_text, force_refresh=refresh
        )

    has_sonar = bool(snap.has_sonarqube or sonar_rows)

    return {
        "pipeline_id": pipeline.id,
        "pipeline_name": pipeline.pipeline_name,
        "pipeline_type": pipeline.pipeline_type,
        "repository_url": pipeline.repository_url,
        "branch": target_branch,
        "build_number": build_number,
        "commit_id": snap.commit_id,
        "commit_message": snap.commit_message,
        "commit_author": snap.commit_author,
        "trigger_type": snap.trigger_type,
        "triggered_by": snap.triggered_by,
        "status": snap.status,
        "duration_ms": snap.duration_ms,
        "started_at": snap.started_at.isoformat() if snap.started_at else None,
        "ended_at": snap.ended_at.isoformat() if snap.ended_at else None,
        "jenkins_build_url": snap.jenkins_build_url,
        "has_sonarqube": has_sonar,
        "stages_config": snap.steps_config_json or [],
        "wfapi_stages": snap.wfapi_stages_json or [],
        "sonarqube_summary": [
            {
                "step_key": r.step_key,
                "step_name": r.step_name,
                "collection_status": r.collection_status,
                "scanner_status": r.scanner_status,
                "qg_status": r.qg_status,
                "project_key": r.project_key,
            }
            for r in sonar_rows
        ],
    }


@router.get("/api/pipelines/{pipeline_id}/builds/{build_number}/sonarqube")
def get_build_sonarqube_report(
    pipeline_id: str,
    build_number: int,
    branch: Optional[str] = Query(None),
    refresh: bool = Query(False),
    step_key: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    pipeline = _get_owned_pipeline(db, sub, pipeline_id)
    target_branch = _resolve_target_branch(pipeline, branch)
    snap, build_details, console_text = _ensure_build_snapshot(
        db, sub, pipeline, target_branch, build_number, refresh=refresh
    )
    reports = collect_sonarqube_reports_for_build(
        db, sub, pipeline, target_branch, build_number, build_details, console_text, force_refresh=refresh
    )
    serialized = [_serialize_sonar_report(r) for r in reports]
    selected = (
        next((item for item in serialized if item["step_key"] == step_key), None)
        if step_key
        else (serialized[0] if serialized else None)
    )
    return {
        "pipeline_id": pipeline.id,
        "branch": target_branch,
        "build_number": build_number,
        "has_sonarqube": bool(snap.has_sonarqube or serialized),
        "steps": serialized,
        "selected_report": selected,
    }


@router.get("/api/pipelines/{pipeline_id}/builds/{build_number}/sonarqube/source")
def get_build_sonarqube_file_source(
    pipeline_id: str,
    build_number: int,
    component_key: str = Query(..., min_length=1),
    branch: Optional[str] = Query(None),
    step_key: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    pipeline = _get_owned_pipeline(db, sub, pipeline_id)
    target_branch = _resolve_target_branch(pipeline, branch)
    q = db.query(BuildSonarQubeReport).filter(
        BuildSonarQubeReport.subscription_id == sub.id,
        BuildSonarQubeReport.pipeline_id == pipeline.id,
        BuildSonarQubeReport.branch == target_branch,
        BuildSonarQubeReport.build_number == build_number,
    )
    if step_key:
        q = q.filter(BuildSonarQubeReport.step_key == step_key)
    report = q.first()
    if not report:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="SonarQube build report not found.")
    return fetch_sonarqube_file_source(db, sub, report, component_key)

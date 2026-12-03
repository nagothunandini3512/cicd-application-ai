import asyncio
import json
from datetime import datetime, timezone
from typing import List, Optional

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.database import SessionLocal, get_db
from app.models.gitops import AuditLog
from app.models.pipeline import (
    GitHubConnection,
    Pipeline,
    PipelineCreationTask,
    PipelineExecutionRecord,
    WebhookMapping,
)
from app.models.subscription import Subscription
from app.models.user import User
from app.schemas.pipeline import (
    PipelineCreateAcceptedResponse,
    PipelineCreationTaskResponse,
    PipelineResponse,
    PipelineUpsertRequest,
    RunPipelineRequest,
)
from app.security import get_current_user, require_active_subscription
from app.services.credential_service import retrieve_secret
from app.services.github_service import delete_repository_webhook, parse_github_owner_repo
from app.services.instance_resolver import resolve_jenkins_instance
from app.services.jenkins_service import JenkinsClient
from app.services.pipeline_orchestrator import (
    create_or_update_pipeline_and_enqueue,
    retry_pipeline_task,
    to_pipeline_response,
    to_task_response,
)

router = APIRouter(tags=["Pipelines"])


class RetryPipelineTaskBody(BaseModel):
    confirmed_overwrite_branches: List[str] = []


@router.get("/api/pipelines", response_model=list[PipelineResponse])
def list_pipelines(
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(Pipeline)
        .filter(Pipeline.subscription_id == sub.id)
        .order_by(Pipeline.updated_at.desc())
        .all()
    )
    out = []
    for p in rows:
        latest_task = (
            db.query(PipelineCreationTask)
            .filter(PipelineCreationTask.pipeline_id == p.id)
            .order_by(PipelineCreationTask.created_at.desc())
            .first()
        )
        out.append(to_pipeline_response(p, latest_task_id=latest_task.id if latest_task else None))
    return out


@router.post("/api/pipelines", response_model=PipelineCreateAcceptedResponse, status_code=status.HTTP_202_ACCEPTED)
def create_pipeline(
    req: PipelineUpsertRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return create_or_update_pipeline_and_enqueue(db, sub, user, req)


@router.get("/api/pipelines/{pipeline_id}", response_model=PipelineResponse)
def get_pipeline(
    pipeline_id: str,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    p = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not p:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")
    latest_task = (
        db.query(PipelineCreationTask)
        .filter(PipelineCreationTask.pipeline_id == p.id)
        .order_by(PipelineCreationTask.created_at.desc())
        .first()
    )
    return to_pipeline_response(p, latest_task_id=latest_task.id if latest_task else None)


@router.put("/api/pipelines/{pipeline_id}", response_model=PipelineCreateAcceptedResponse, status_code=status.HTTP_202_ACCEPTED)
def update_pipeline(
    pipeline_id: str,
    req: PipelineUpsertRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    p = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not p:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")
    return create_or_update_pipeline_and_enqueue(db, sub, user, req, existing_pipeline=p)


@router.delete("/api/pipelines/{pipeline_id}", status_code=status.HTTP_200_OK)
def delete_pipeline(
    pipeline_id: str,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    p = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not p:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")

    # Attempt cleanup in tenant Jenkins & GitHub webhook best-effort
    try:
        j_cfg = resolve_jenkins_instance(db, sub.id, expected_instance_id=p.jenkins_instance_id)
        JenkinsClient(j_cfg).delete_job(p.jenkins_job_path)
    except Exception:
        pass

    whs = db.query(WebhookMapping).filter(WebhookMapping.pipeline_id == p.id).all()
    if p.github_connection_id and whs:
        gh_conn = (
            db.query(GitHubConnection)
            .filter(GitHubConnection.id == p.github_connection_id, GitHubConnection.subscription_id == sub.id)
            .first()
        )
        if gh_conn:
            try:
                token = retrieve_secret(db, sub.id, gh_conn.credential_reference).get("access_token", "")
                owner, repo = parse_github_owner_repo(p.repository_url)
                for wh in whs:
                    if wh.github_webhook_id:
                        delete_repository_webhook(token, owner, repo, wh.github_webhook_id)
            except Exception:
                pass

    db.add(
        AuditLog(
            subscription_id=sub.id,
            user_id=user.id,
            actor=user.username,
            category="Pipeline",
            action=f"Deleted pipeline '{p.pipeline_name}'",
            target=p.identifier,
            outcome="Allowed",
        )
    )
    db.delete(p)
    db.commit()
    return {"status": "deleted", "id": pipeline_id}


@router.post("/api/pipelines/{pipeline_id}/run")
def run_pipeline(
    pipeline_id: str,
    req: RunPipelineRequest,
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    p = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not p:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")
    j_cfg = resolve_jenkins_instance(db, sub.id, expected_instance_id=p.jenkins_instance_id)
    client = JenkinsClient(j_cfg)
    queue_id = client.trigger_build(
        job_name=p.jenkins_job_path,
        branch=req.branch,
        is_multibranch=(p.pipeline_type == "Multibranch"),
        parameters=req.parameters or None,
    )
    rec = PipelineExecutionRecord(
        subscription_id=sub.id,
        pipeline_id=p.id,
        jenkins_instance_id=j_cfg.instance_id,
        queue_id=queue_id,
        branch=req.branch,
        trigger_type="Manual",
        triggered_by=user.username,
        status="Running",
    )
    db.add(rec)
    db.add(
        AuditLog(
            subscription_id=sub.id,
            user_id=user.id,
            actor=user.username,
            category="PipelineExecution",
            action=f"Triggered Jenkins build for '{p.pipeline_name}'",
            target=f"{p.identifier}@{req.branch}",
            outcome="Allowed",
        )
    )
    db.commit()
    db.refresh(rec)
    return {
        "execution_id": rec.id,
        "pipeline_id": p.id,
        "branch": req.branch,
        "queue_id": queue_id,
        "status": "Queued",
    }


@router.get("/api/pipelines/{pipeline_id}/builds")
def list_pipeline_builds(
    pipeline_id: str,
    branch: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    p = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not p:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")
    j_cfg = resolve_jenkins_instance(db, sub.id, expected_instance_id=p.jenkins_instance_id)
    client = JenkinsClient(j_cfg)
    is_mb = p.pipeline_type == "Multibranch"
    target_branch = branch or ((p.branch_configuration or {}).get("selectedBranches") or ["main"])[0]
    builds = client.get_builds(p.jenkins_job_path, branch=target_branch, is_multibranch=is_mb)
    return {"pipeline_id": p.id, "branch": target_branch, "builds": builds}


@router.get("/api/pipelines/{pipeline_id}/builds/{build_number}")
def get_pipeline_build_details(
    pipeline_id: str,
    build_number: int,
    branch: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    p = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not p:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")
    j_cfg = resolve_jenkins_instance(db, sub.id, expected_instance_id=p.jenkins_instance_id)
    client = JenkinsClient(j_cfg)
    is_mb = p.pipeline_type == "Multibranch"
    target_branch = branch or ((p.branch_configuration or {}).get("selectedBranches") or ["main"])[0]
    return client.get_build_details(p.jenkins_job_path, build_number, branch=target_branch, is_multibranch=is_mb)


@router.get("/api/pipelines/{pipeline_id}/builds/{build_number}/logs")
def get_pipeline_build_logs(
    pipeline_id: str,
    build_number: int,
    branch: Optional[str] = Query(None),
    start: int = Query(0, ge=0),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    p = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not p:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")
    j_cfg = resolve_jenkins_instance(db, sub.id, expected_instance_id=p.jenkins_instance_id)
    client = JenkinsClient(j_cfg)
    is_mb = p.pipeline_type == "Multibranch"
    target_branch = branch or ((p.branch_configuration or {}).get("selectedBranches") or ["main"])[0]
    return client.get_build_console(p.jenkins_job_path, build_number, branch=target_branch, is_multibranch=is_mb, start=start)


@router.post("/api/pipelines/{pipeline_id}/builds/{build_number}/abort")
def abort_pipeline_build(
    pipeline_id: str,
    build_number: int,
    branch: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    p = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not p:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")
    j_cfg = resolve_jenkins_instance(db, sub.id, expected_instance_id=p.jenkins_instance_id)
    client = JenkinsClient(j_cfg)
    is_mb = p.pipeline_type == "Multibranch"
    target_branch = branch or ((p.branch_configuration or {}).get("selectedBranches") or ["main"])[0]
    client.stop_build(p.jenkins_job_path, build_number, branch=target_branch, is_multibranch=is_mb)
    return {"status": "aborted", "build_number": build_number}


@router.get("/api/executions")
def list_executions(
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(PipelineExecutionRecord)
        .filter(PipelineExecutionRecord.subscription_id == sub.id)
        .order_by(PipelineExecutionRecord.started_at.desc())
        .limit(100)
        .all()
    )
    return [
        {
            "id": r.id,
            "pipeline_id": r.pipeline_id,
            "build_number": r.build_number,
            "queue_id": r.queue_id,
            "branch": r.branch,
            "trigger_type": r.trigger_type,
            "triggered_by": r.triggered_by,
            "status": r.status,
            "duration_ms": r.duration_ms,
            "started_at": r.started_at,
            "ended_at": r.ended_at,
        }
        for r in rows
    ]


@router.get("/api/pipeline-tasks/{task_id}", response_model=PipelineCreationTaskResponse)
def get_pipeline_task(
    task_id: str,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    task = (
        db.query(PipelineCreationTask)
        .filter(PipelineCreationTask.id == task_id, PipelineCreationTask.subscription_id == sub.id)
        .first()
    )
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline creation task not found.")
    return to_task_response(task)


@router.post("/api/pipeline-tasks/{task_id}/retry", response_model=PipelineCreationTaskResponse)
def retry_pipeline_task_endpoint(
    task_id: str,
    body: Optional[RetryPipelineTaskBody] = Body(default=None),
    sub: Subscription = Depends(require_active_subscription),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return retry_pipeline_task(
        db=db,
        sub=sub,
        user=user,
        task_id=task_id,
        confirmed_overwrite_branches=(body.confirmed_overwrite_branches if body else None),
    )


@router.get("/api/pipeline-tasks/{task_id}/events")
async def stream_pipeline_task_events(
    task_id: str,
    request: Request,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    task = (
        db.query(PipelineCreationTask)
        .filter(PipelineCreationTask.id == task_id, PipelineCreationTask.subscription_id == sub.id)
        .first()
    )
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline creation task not found.")

    initial_snap = to_task_response(task)

    async def event_generator():
        yield f"data: {json.dumps({'type': 'snapshot', 'task': initial_snap.model_dump(mode='json')})}\n\n"
        if initial_snap.status in ("COMPLETED", "FAILED", "CONFLICT", "PENDING_PR"):
            return

        last_sig = (initial_snap.status, initial_snap.current_step)
        for _ in range(600):
            if await request.is_disconnected():
                break
            await asyncio.sleep(1.0)
            poll_db = SessionLocal()
            try:
                t = (
                    poll_db.query(PipelineCreationTask)
                    .filter(PipelineCreationTask.id == task_id, PipelineCreationTask.subscription_id == sub.id)
                    .first()
                )
                if not t:
                    break
                snap = to_task_response(t)
                sig = (snap.status, snap.current_step)
                if sig != last_sig:
                    last_sig = sig
                    yield f"data: {json.dumps({'type': 'snapshot', 'task': snap.model_dump(mode='json')})}\n\n"
                else:
                    yield ": keep-alive\n\n"
                if snap.status in ("COMPLETED", "FAILED", "CONFLICT", "PENDING_PR"):
                    break
            finally:
                poll_db.close()

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )

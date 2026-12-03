from pathlib import PurePosixPath
from typing import Optional
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.pipeline import Pipeline, PublishedArtifactRecord
from app.models.subscription import Subscription
from app.security import require_active_subscription
from app.services.artifact_mapping_service import (
    get_artifact_version_history,
    get_pipeline_build_artifacts_payload,
    serialize_artifact_record,
)
from app.services.instance_resolver import (
    resolve_nexus_instance,
    resolve_nexus_instance_optional,
)
from app.services.nexus_service import NexusClient, build_nexus_ui_url

router = APIRouter(tags=["Nexus Artifacts"])


@router.get("/api/artifacts")
def list_subscription_artifacts(
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    nexus_cfg = resolve_nexus_instance_optional(db, sub.id, require_active=False)
    rows = (
        db.query(PublishedArtifactRecord)
        .filter(PublishedArtifactRecord.subscription_id == sub.id)
        .order_by(PublishedArtifactRecord.published_at.desc())
        .limit(200)
        .all()
    )
    pipelines = {
        p.id: p.pipeline_name
        for p in db.query(Pipeline).filter(Pipeline.subscription_id == sub.id).all()
    }
    nexus_url = nexus_cfg.service_url if nexus_cfg else ""
    return {
        "nexus": {
            "provisioned": bool(nexus_cfg),
            "service_url": nexus_url,
            "ui_url": build_nexus_ui_url(nexus_url) if nexus_url else "",
        },
        "artifacts": [
            serialize_artifact_record(
                r,
                nexus_url,
                pipelines.get(r.pipeline_id, r.pipeline_id),
                in_nexus=bool(nexus_cfg),
            )
            for r in rows
        ],
    }


@router.get("/api/pipelines/{pipeline_id}/artifacts")
def get_pipeline_artifacts(
    pipeline_id: str,
    branch: Optional[str] = Query(None),
    build_number: Optional[int] = Query(None, ge=1),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    pipeline = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not pipeline:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")

    target_branch = branch or ((pipeline.branch_configuration or {}).get("selectedBranches") or ["main"])[0]
    return get_pipeline_build_artifacts_payload(
        db=db,
        sub=sub,
        pipeline=pipeline,
        branch=target_branch,
        build_number=build_number,
    )


@router.get("/api/pipelines/{pipeline_id}/artifacts/{artifact_id}")
def get_pipeline_artifact_detail(
    pipeline_id: str,
    artifact_id: str,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    pipeline = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not pipeline:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")

    rec = (
        db.query(PublishedArtifactRecord)
        .filter(
            PublishedArtifactRecord.id == artifact_id,
            PublishedArtifactRecord.pipeline_id == pipeline.id,
            PublishedArtifactRecord.subscription_id == sub.id,
        )
        .first()
    )
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Artifact record not found.")

    nexus_cfg = resolve_nexus_instance_optional(db, sub.id, require_active=False)
    in_nexus = False
    if nexus_cfg:
        try:
            nexus = NexusClient(nexus_cfg)
            asset = nexus.get_asset(rec.primary_asset_id) if rec.primary_asset_id else None
            comp = nexus.get_component(rec.component_id) if rec.component_id else None
            in_nexus = bool(asset or comp)
        except HTTPException:
            in_nexus = False

    return serialize_artifact_record(
        rec,
        nexus_cfg.service_url if nexus_cfg else "",
        pipeline.pipeline_name,
        in_nexus=in_nexus,
    )


@router.get("/api/pipelines/{pipeline_id}/artifacts/{artifact_id}/versions")
def list_pipeline_artifact_versions(
    pipeline_id: str,
    artifact_id: str,
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    pipeline = (
        db.query(Pipeline)
        .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
        .first()
    )
    if not pipeline:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")

    rec = (
        db.query(PublishedArtifactRecord)
        .filter(
            PublishedArtifactRecord.id == artifact_id,
            PublishedArtifactRecord.pipeline_id == pipeline.id,
            PublishedArtifactRecord.subscription_id == sub.id,
        )
        .first()
    )
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Artifact record not found.")

    return {
        "artifact_id": rec.id,
        "group_id": rec.group_id,
        "artifact_name": rec.artifact_id,
        "versions": get_artifact_version_history(db=db, sub=sub, pipeline=pipeline, record=rec),
    }


@router.get("/api/artifacts/nexus/download")
def download_nexus_artifact(
    asset_id: str = Query(..., min_length=1),
    pipeline_id: Optional[str] = Query(None),
    sub: Subscription = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    if pipeline_id:
        pipeline = (
            db.query(Pipeline)
            .filter(Pipeline.id == pipeline_id, Pipeline.subscription_id == sub.id)
            .first()
        )
        if not pipeline:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pipeline not found.")

    nexus_cfg = resolve_nexus_instance(db, sub.id, require_active=True)
    nexus = NexusClient(nexus_cfg)
    asset = nexus.get_asset(asset_id)
    if not asset or not asset.get("downloadUrl"):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Artifact is no longer available in Nexus.",
        )

    download_url = str(asset["downloadUrl"])
    filename = (
        PurePosixPath(str(asset.get("path") or "")).name
        or PurePosixPath(urlparse(download_url).path).name
        or "artifact.bin"
    )
    content_type = str(asset.get("contentType") or "application/octet-stream")
    return StreamingResponse(
        nexus.iter_asset_bytes(download_url),
        media_type=content_type,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )

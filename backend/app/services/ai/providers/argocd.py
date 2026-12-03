from typing import Any, Dict, List, Optional

from sqlalchemy.orm import Session

from app.models.gitops import GitOpsApplicationRecord
from app.models.subscription import Subscription
from app.services.ai.sanitizer import sanitize_dict
from app.services.argocd_service import get_tenant_argocd_client


def fetch_argocd_context(
    db: Session,
    sub: Subscription,
    application_id_or_name: Optional[str] = None,
) -> Dict[str, Any]:
    app_rec: Optional[GitOpsApplicationRecord] = None
    if application_id_or_name:
        app_rec = (
            db.query(GitOpsApplicationRecord)
            .filter(
                GitOpsApplicationRecord.subscription_id == sub.id,
                (GitOpsApplicationRecord.id == application_id_or_name)
                | (GitOpsApplicationRecord.name == application_id_or_name),
            )
            .first()
        )
    else:
        app_rec = (
            db.query(GitOpsApplicationRecord)
            .filter(GitOpsApplicationRecord.subscription_id == sub.id)
            .order_by(GitOpsApplicationRecord.updated_at.desc())
            .first()
        )

    if not app_rec:
        return {
            "available": False,
            "message": "No matching ArgoCD application found for this subscription.",
        }

    live_app: Dict[str, Any] = {}
    resource_tree: Dict[str, Any] = {}
    events: List[Dict[str, Any]] = []
    pod_logs_sample: Optional[str] = None
    argo_error: Optional[str] = None

    try:
        client, _ = get_tenant_argocd_client(db, sub.id)
        live_app = client.get_application(app_rec.name)
        try:
            resource_tree = client.get_resource_tree(app_rec.name)
        except Exception:
            resource_tree = {}
        try:
            ev_resp = client.get_events(app_rec.name)
            events = (ev_resp.get("items") or [])[:25]
        except Exception:
            events = []

        # If degraded/out-of-sync, try fetching logs from first unhealthy pod when authorized
        nodes = resource_tree.get("nodes") or []
        unhealthy_pod = next(
            (
                n for n in nodes
                if n.get("kind") == "Pod"
                and str((n.get("health") or {}).get("status") or "") in ("Degraded", "Missing", "Unknown", "Progressing")
            ),
            None,
        )
        if unhealthy_pod and unhealthy_pod.get("name"):
            try:
                pod_logs_sample = client.get_pod_logs(
                    app_rec.name,
                    pod_name=str(unhealthy_pod["name"]),
                    namespace=unhealthy_pod.get("namespace") or app_rec.namespace,
                )[:3500]
            except Exception:
                pod_logs_sample = None
    except Exception as exc:
        argo_error = f"ArgoCD API unavailable: {exc}"

    live_status = live_app.get("status") or {}
    live_sync = (live_status.get("sync") or {}).get("status") or app_rec.sync_status
    live_health = (live_status.get("health") or {}).get("status") or app_rec.health_status
    op_state = live_status.get("operationState") or {}
    conditions = live_status.get("conditions") or []
    resources = [
        {
            "kind": r.get("kind"),
            "name": r.get("name"),
            "namespace": r.get("namespace"),
            "status": r.get("status"),
            "health": (r.get("health") or {}).get("status"),
            "message": (r.get("health") or {}).get("message"),
        }
        for r in (live_status.get("resources") or [])[:30]
    ]

    return sanitize_dict(
        {
            "available": bool(live_app) or argo_error is None,
            "error": argo_error,
            "application_id": app_rec.id,
            "application_name": app_rec.name,
            "repository_url": app_rec.repo_url,
            "path": app_rec.path,
            "target_revision": app_rec.target_revision,
            "destination_cluster": app_rec.cluster_name,
            "destination_namespace": app_rec.namespace,
            "sync_status": live_sync,
            "health_status": live_health,
            "operation_state": {
                "phase": op_state.get("phase"),
                "message": op_state.get("message"),
                "syncResult_revision": ((op_state.get("syncResult") or {}).get("revision")),
            },
            "conditions": conditions[:10],
            "resources": resources,
            "events": [
                {
                    "reason": e.get("reason"),
                    "type": e.get("type"),
                    "message": e.get("message"),
                    "involvedObject": (e.get("involvedObject") or {}).get("name"),
                }
                for e in events
            ],
            "unhealthy_pod_logs": pod_logs_sample,
        }
    )

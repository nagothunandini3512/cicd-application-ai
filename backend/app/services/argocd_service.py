from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
from urllib.parse import quote

import httpx
from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models.gitops import (
    AuditLog,
    GitOpsApplicationRecord,
    GitOpsApplicationSetRecord,
    GitOpsClusterRecord,
    GitOpsDeploymentHistory,
    GitOpsEnvironmentRecord,
    GitOpsProject,
    GitOpsRepositoryRecord,
)
from app.security import validate_external_url
from app.services.credential_service import retrieve_secret, store_secret
from app.services.instance_resolver import resolve_argocd_instance

settings = get_settings()


class ArgoCdClient:
    def __init__(self, base_url: str, api_token: str):
        self.base_url = base_url.rstrip("/")
        self.verify = settings.ARGOCD_TLS_VERIFY
        self.headers = {
            "Authorization": f"Bearer {api_token}",
            "Content-Type": "application/json",
        }

    def _raise(self, resp: httpx.Response, action: str) -> None:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Argo CD API failure during {action} (HTTP {resp.status_code}): {resp.text[:300]}",
        )

    def register_repository(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS, verify=self.verify) as client:
            resp = client.post(
                f"{self.base_url}/api/v1/repositories",
                headers=self.headers,
                params={"upsert": "true"},
                json=payload,
            )
            if resp.status_code >= 400:
                self._raise(resp, "register_repository")
            return resp.json()

    def validate_repository(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS, verify=self.verify) as client:
            resp = client.post(
                f"{self.base_url}/api/v1/repositories/validate",
                headers=self.headers,
                json=payload,
            )
            if resp.status_code >= 400:
                self._raise(resp, "validate_repository")
            return resp.json()

    def delete_repository(self, repo_url: str) -> None:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.delete(
                f"{self.base_url}/api/v1/repositories/{quote(repo_url, safe='')}",
                headers=self.headers,
            )
            if resp.status_code not in (200, 204, 404):
                self._raise(resp, "delete_repository")

    def register_cluster(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.post(
                f"{self.base_url}/api/v1/clusters",
                headers=self.headers,
                params={"upsert": "true"},
                json=payload,
            )
            if resp.status_code >= 400:
                self._raise(resp, "register_cluster")
            return resp.json()

    def delete_cluster(self, server_url: str) -> None:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.delete(
                f"{self.base_url}/api/v1/clusters/{quote(server_url, safe='')}",
                headers=self.headers,
            )
            if resp.status_code not in (200, 204, 404):
                self._raise(resp, "delete_cluster")

    def upsert_project(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.post(
                f"{self.base_url}/api/v1/projects",
                headers=self.headers,
                json={"project": payload, "upsert": True},
            )
            if resp.status_code >= 400:
                self._raise(resp, "upsert_project")
            return resp.json()

    def create_or_update_application(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.post(
                f"{self.base_url}/api/v1/applications",
                headers=self.headers,
                params={"upsert": "true"},
                json=payload,
            )
            if resp.status_code >= 400:
                self._raise(resp, "create_application")
            return resp.json()

    def get_application(self, app_name: str, refresh_mode: Optional[str] = None) -> Dict[str, Any]:
        params = {"refresh": refresh_mode} if refresh_mode else None
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.get(
                f"{self.base_url}/api/v1/applications/{quote(app_name, safe='')}",
                headers=self.headers,
                params=params,
            )
            if resp.status_code >= 400:
                self._raise(resp, f"get_application({app_name})")
            return resp.json()

    def sync_application(self, app_name: str, prune: bool = False, dry_run: bool = False, revision: Optional[str] = None) -> Dict[str, Any]:
        body: Dict[str, Any] = {"prune": prune, "dryRun": dry_run}
        if revision:
            body["revision"] = revision
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.post(
                f"{self.base_url}/api/v1/applications/{quote(app_name, safe='')}/sync",
                headers=self.headers,
                json=body,
            )
            if resp.status_code >= 400:
                self._raise(resp, f"sync_application({app_name})")
            return resp.json()

    def rollback_application(self, app_name: str, revision_id: int) -> Dict[str, Any]:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.post(
                f"{self.base_url}/api/v1/applications/{quote(app_name, safe='')}/rollback",
                headers=self.headers,
                json={"id": revision_id},
            )
            if resp.status_code >= 400:
                self._raise(resp, f"rollback_application({app_name})")
            return resp.json()

    def delete_application(self, app_name: str) -> None:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.delete(
                f"{self.base_url}/api/v1/applications/{quote(app_name, safe='')}",
                headers=self.headers,
                params={"cascade": "true"},
            )
            if resp.status_code not in (200, 204, 404):
                self._raise(resp, f"delete_application({app_name})")

    def get_resource_tree(self, app_name: str) -> Dict[str, Any]:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.get(
                f"{self.base_url}/api/v1/applications/{quote(app_name, safe='')}/resource-tree",
                headers=self.headers,
            )
            if resp.status_code >= 400:
                self._raise(resp, f"resource_tree({app_name})")
            return resp.json()

    def get_managed_resources(self, app_name: str) -> Dict[str, Any]:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.get(
                f"{self.base_url}/api/v1/applications/{quote(app_name, safe='')}/managed-resources",
                headers=self.headers,
            )
            if resp.status_code >= 400:
                self._raise(resp, f"managed_resources({app_name})")
            return resp.json()

    def get_pod_logs(self, app_name: str, pod_name: str, container: Optional[str] = None, namespace: Optional[str] = None) -> str:
        params: Dict[str, Any] = {"podName": pod_name, "tailLines": "200"}
        if container:
            params["container"] = container
        if namespace:
            params["namespace"] = namespace
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.get(
                f"{self.base_url}/api/v1/applications/{quote(app_name, safe='')}/logs",
                headers=self.headers,
                params=params,
            )
            if resp.status_code >= 400:
                self._raise(resp, f"pod_logs({app_name}/{pod_name})")
            return resp.text

    def get_events(self, app_name: str) -> Dict[str, Any]:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.get(
                f"{self.base_url}/api/v1/applications/{quote(app_name, safe='')}/events",
                headers=self.headers,
            )
            if resp.status_code >= 400:
                self._raise(resp, f"events({app_name})")
            return resp.json()


def get_tenant_argocd_client(db: Session, subscription_id: str) -> tuple[ArgoCdClient, str]:
    cfg = resolve_argocd_instance(db, subscription_id)
    return ArgoCdClient(cfg.service_url, cfg.api_token), cfg.instance_id


def add_audit_log(
    db: Session,
    subscription_id: str,
    user_id: str,
    actor: str,
    category: str,
    action: str,
    target: str,
    project_id: Optional[str] = None,
    outcome: str = "Allowed",
    details: str = "",
) -> None:
    db.add(
        AuditLog(
            subscription_id=subscription_id,
            user_id=user_id,
            actor=actor,
            category=category,
            action=action,
            target=target,
            project_id=project_id,
            outcome=outcome,
            details=details,
        )
    )

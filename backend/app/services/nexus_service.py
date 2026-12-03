from typing import Any, Dict, Iterator, List, Optional
from urllib.parse import quote, urlparse

import httpx
from fastapi import HTTPException, status

from app.config import get_settings
from app.services.instance_resolver import ResolvedNexusClientConfig

settings = get_settings()


def build_nexus_ui_url(
    service_url: str,
    repository: Optional[str] = None,
    group_id: Optional[str] = None,
    artifact_id: Optional[str] = None,
    version: Optional[str] = None,
) -> str:
    base = service_url.rstrip("/")
    if repository and group_id and artifact_id:
        query_parts = [f"maven.groupId={group_id}", f"maven.artifactId={artifact_id}"]
        if version:
            query_parts.append(f"maven.baseVersion={version}")
        return f"{base}/#browse/search/maven={quote(' AND '.join(query_parts), safe='')}"
    if repository:
        return f"{base}/#browse/browse:{quote(repository, safe='')}"
    return base


class NexusClient:
    def __init__(self, cfg: ResolvedNexusClientConfig):
        self.cfg = cfg
        self.base_url = cfg.service_url.rstrip("/")
        self.auth = (cfg.username, cfg.api_token) if cfg.api_token else None

    def _request(
        self,
        method: str,
        path: str,
        params: Optional[Dict[str, Any]] = None,
        allow_404: bool = False,
        timeout: Optional[float] = None,
    ) -> Optional[Any]:
        url = f"{self.base_url}{path}"
        req_timeout = timeout or settings.EXTERNAL_API_TIMEOUT_SECONDS
        try:
            with httpx.Client(timeout=req_timeout) as client:
                resp = client.request(method, url, params=params, auth=self.auth)
        except httpx.RequestError as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Nexus instance unreachable: {exc}",
            ) from exc

        if allow_404 and resp.status_code == 404:
            return None
        if resp.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Nexus API {path} failed with HTTP {resp.status_code}",
            )
        if not resp.content:
            return None
        return resp.json()

    def list_repositories(self) -> List[Dict[str, Any]]:
        data = self._request("GET", "/service/rest/v1/repositories", timeout=10.0)
        return data if isinstance(data, list) else []

    def search_components(
        self,
        repository: Optional[str] = None,
        group: Optional[str] = None,
        name: Optional[str] = None,
        version: Optional[str] = None,
        q: Optional[str] = None,
        continuation_token: Optional[str] = None,
    ) -> Dict[str, Any]:
        params: Dict[str, Any] = {}
        if repository:
            params["repository"] = repository
        if group:
            params["group"] = group
        if name:
            params["name"] = name
        if version:
            params["version"] = version
        if q:
            params["q"] = q
        if continuation_token:
            params["continuationToken"] = continuation_token
        data = self._request("GET", "/service/rest/v1/search", params=params)
        return data if isinstance(data, dict) else {"items": [], "continuationToken": None}

    def search_all_components(
        self,
        repository: Optional[str] = None,
        group: Optional[str] = None,
        name: Optional[str] = None,
        version: Optional[str] = None,
        q: Optional[str] = None,
        max_pages: int = 20,
    ) -> List[Dict[str, Any]]:
        items: List[Dict[str, Any]] = []
        token: Optional[str] = None
        for _ in range(max_pages):
            page = self.search_components(
                repository=repository,
                group=group,
                name=name,
                version=version,
                q=q,
                continuation_token=token,
            )
            items.extend(page.get("items") or [])
            token = page.get("continuationToken")
            if not token:
                break
        return items

    def search_assets(
        self,
        repository: Optional[str] = None,
        group: Optional[str] = None,
        name: Optional[str] = None,
        version: Optional[str] = None,
        sha1: Optional[str] = None,
        sha256: Optional[str] = None,
        q: Optional[str] = None,
        continuation_token: Optional[str] = None,
    ) -> Dict[str, Any]:
        params: Dict[str, Any] = {}
        if repository:
            params["repository"] = repository
        if group:
            params["group"] = group
        if name:
            params["name"] = name
        if version:
            params["version"] = version
        if sha1:
            params["sha1"] = sha1
        if sha256:
            params["sha256"] = sha256
        if q:
            params["q"] = q
        if continuation_token:
            params["continuationToken"] = continuation_token
        data = self._request("GET", "/service/rest/v1/search/assets", params=params)
        return data if isinstance(data, dict) else {"items": [], "continuationToken": None}

    def search_all_assets(
        self,
        repository: Optional[str] = None,
        group: Optional[str] = None,
        name: Optional[str] = None,
        version: Optional[str] = None,
        sha1: Optional[str] = None,
        sha256: Optional[str] = None,
        q: Optional[str] = None,
        max_pages: int = 20,
    ) -> List[Dict[str, Any]]:
        items: List[Dict[str, Any]] = []
        token: Optional[str] = None
        for _ in range(max_pages):
            page = self.search_assets(
                repository=repository,
                group=group,
                name=name,
                version=version,
                sha1=sha1,
                sha256=sha256,
                q=q,
                continuation_token=token,
            )
            items.extend(page.get("items") or [])
            token = page.get("continuationToken")
            if not token:
                break
        return items

    def get_component(self, component_id: str) -> Optional[Dict[str, Any]]:
        data = self._request(
            "GET",
            f"/service/rest/v1/components/{quote(component_id, safe='')}",
            allow_404=True,
        )
        return data if isinstance(data, dict) else None

    def get_asset(self, asset_id: str) -> Optional[Dict[str, Any]]:
        data = self._request(
            "GET",
            f"/service/rest/v1/assets/{quote(asset_id, safe='')}",
            allow_404=True,
        )
        return data if isinstance(data, dict) else None

    def validate_download_url(self, download_url: str) -> str:
        parsed_target = urlparse(download_url)
        parsed_base = urlparse(self.base_url)
        if parsed_target.scheme not in ("http", "https") or parsed_target.netloc != parsed_base.netloc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Artifact download URL does not belong to the provisioned Nexus instance.",
            )
        return download_url

    def iter_asset_bytes(self, download_url: str) -> Iterator[bytes]:
        safe_url = self.validate_download_url(download_url)
        try:
            with httpx.Client(timeout=max(settings.EXTERNAL_API_TIMEOUT_SECONDS, 60.0)) as client:
                with client.stream("GET", safe_url, auth=self.auth) as resp:
                    if resp.status_code == 404:
                        raise HTTPException(
                            status_code=status.HTTP_404_NOT_FOUND,
                            detail="Artifact asset is no longer available in Nexus.",
                        )
                    if resp.status_code >= 400:
                        raise HTTPException(
                            status_code=status.HTTP_502_BAD_GATEWAY,
                            detail=f"Nexus asset download failed with HTTP {resp.status_code}",
                        )
                    for chunk in resp.iter_bytes(chunk_size=65536):
                        if chunk:
                            yield chunk
        except httpx.RequestError as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Failed streaming artifact from Nexus: {exc}",
            ) from exc

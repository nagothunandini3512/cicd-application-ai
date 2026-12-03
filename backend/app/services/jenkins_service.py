import json
from typing import Any, Dict, List, Optional
from urllib.parse import quote

import httpx
from fastapi import HTTPException, status

from app.config import get_settings
from app.services.instance_resolver import ResolvedJenkinsClientConfig

settings = get_settings()


class JenkinsClient:
    def __init__(self, cfg: ResolvedJenkinsClientConfig):
        self.cfg = cfg
        self.base_url = cfg.service_url.rstrip("/")
        self.auth = (cfg.username, cfg.api_token)

    def _get_crumb_headers(self, client: httpx.Client) -> Dict[str, str]:
        try:
            resp = client.get(f"{self.base_url}/crumbIssuer/api/json", auth=self.auth)
            if resp.status_code == 200:
                data = resp.json()
                field = data.get("crumbRequestField")
                crumb = data.get("crumb")
                if field and crumb:
                    return {field: crumb}
        except Exception:
            pass
        return {}

    def _raise_error(self, resp: httpx.Response, action: str) -> None:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Jenkins API failure during {action} (HTTP {resp.status_code}): {resp.text[:300]}",
        )

    def ping(self) -> str:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.get(f"{self.base_url}/api/json", auth=self.auth)
            if resp.status_code >= 400:
                self._raise_error(resp, "ping")
            return resp.headers.get("x-jenkins") or "reachable"

    def ensure_username_password_credential(
        self,
        credential_id: str,
        username: str,
        secret: str,
        description: str = "",
    ) -> None:
        payload = {
            "": "0",
            "credentials": {
                "scope": "GLOBAL",
                "id": credential_id,
                "username": username,
                "password": secret,
                "description": description or f"Managed credential {credential_id}",
                "$class": "com.cloudbees.plugins.credentials.impl.UsernamePasswordCredentialsImpl",
            },
        }
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            crumbs = self._get_crumb_headers(client)
            check = client.get(
                f"{self.base_url}/credentials/store/system/domain/_/credential/{quote(credential_id, safe='')}/api/json",
                auth=self.auth,
            )
            if check.status_code == 200:
                upd = client.post(
                    f"{self.base_url}/credentials/store/system/domain/_/credential/{quote(credential_id, safe='')}/config.xml",
                    auth=self.auth,
                    headers={**crumbs, "Content-Type": "application/xml"},
                    content=f"""<com.cloudbees.plugins.credentials.impl.UsernamePasswordCredentialsImpl>
  <scope>GLOBAL</scope>
  <id>{credential_id}</id>
  <description>{description}</description>
  <username>{username}</username>
  <password>{secret}</password>
</com.cloudbees.plugins.credentials.impl.UsernamePasswordCredentialsImpl>""",
                )
                if upd.status_code >= 400:
                    self._raise_error(upd, "update_credential")
                return

            resp = client.post(
                f"{self.base_url}/credentials/store/system/domain/_/createCredentials",
                auth=self.auth,
                headers=crumbs,
                data={"json": json.dumps(payload)},
            )
            if resp.status_code >= 400:
                self._raise_error(resp, "create_credential")

    def job_exists(self, job_name: str) -> bool:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.get(f"{self.base_url}/job/{quote(job_name, safe='')}/api/json", auth=self.auth)
            return resp.status_code == 200

    def create_or_update_job(self, job_name: str, config_xml: str) -> str:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            crumbs = self._get_crumb_headers(client)
            headers = {**crumbs, "Content-Type": "application/xml; charset=utf-8"}
            if self.job_exists(job_name):
                resp = client.post(
                    f"{self.base_url}/job/{quote(job_name, safe='')}/config.xml",
                    auth=self.auth,
                    headers=headers,
                    content=config_xml.encode("utf-8"),
                )
                if resp.status_code >= 400:
                    self._raise_error(resp, f"update_job({job_name})")
                return "updated"

            resp = client.post(
                f"{self.base_url}/createItem",
                params={"name": job_name},
                auth=self.auth,
                headers=headers,
                content=config_xml.encode("utf-8"),
            )
            if resp.status_code >= 400:
                self._raise_error(resp, f"create_job({job_name})")
            return "created"

    def trigger_multibranch_scan(self, job_name: str) -> None:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            crumbs = self._get_crumb_headers(client)
            resp = client.post(
                f"{self.base_url}/job/{quote(job_name, safe='')}/build",
                auth=self.auth,
                headers=crumbs,
                params={"delay": "0sec"},
            )
            if resp.status_code >= 400:
                self._raise_error(resp, f"trigger_multibranch_scan({job_name})")

    def trigger_build(
        self,
        job_name: str,
        branch: Optional[str] = None,
        is_multibranch: bool = False,
        parameters: Optional[Dict[str, Any]] = None,
    ) -> Optional[int]:
        if is_multibranch and branch:
            encoded_branch = quote(branch, safe="")
            job_path = f"/job/{quote(job_name, safe='')}/job/{encoded_branch}"
        else:
            job_path = f"/job/{quote(job_name, safe='')}"

        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            crumbs = self._get_crumb_headers(client)
            endpoint = f"{self.base_url}{job_path}/buildWithParameters" if parameters else f"{self.base_url}{job_path}/build"
            resp = client.post(
                endpoint,
                auth=self.auth,
                headers=crumbs,
                params=parameters or None,
            )
            if resp.status_code == 404 and is_multibranch:
                # Branch may not have been indexed yet; scan parent first
                self.trigger_multibranch_scan(job_name)
                resp = client.post(endpoint, auth=self.auth, headers=crumbs, params=parameters or None)
            if resp.status_code == 400 and parameters and "not parameterized" in resp.text.lower():
                resp = client.post(f"{self.base_url}{job_path}/build", auth=self.auth, headers=crumbs)
            if resp.status_code >= 400:
                self._raise_error(resp, f"trigger_build({job_path})")
            loc = resp.headers.get("location", "")
            if "/queue/item/" in loc:
                try:
                    return int(loc.rstrip("/").split("/")[-1])
                except ValueError:
                    return None
            return None

    def get_builds(self, job_name: str, branch: Optional[str] = None, is_multibranch: bool = False) -> List[Dict[str, Any]]:
        if is_multibranch and branch:
            job_path = f"/job/{quote(job_name, safe='')}/job/{quote(branch, safe='')}"
        else:
            job_path = f"/job/{quote(job_name, safe='')}"

        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.get(
                f"{self.base_url}{job_path}/api/json",
                params={"tree": "builds[number,result,building,timestamp,duration,url,actions[causes[shortDescription,userName]]]"},
                auth=self.auth,
            )
            if resp.status_code == 404:
                return []
            if resp.status_code >= 400:
                self._raise_error(resp, f"get_builds({job_path})")
            return resp.json().get("builds") or []

    def get_build_details(
        self,
        job_name: str,
        build_number: int,
        branch: Optional[str] = None,
        is_multibranch: bool = False,
    ) -> Dict[str, Any]:
        if is_multibranch and branch:
            job_path = f"/job/{quote(job_name, safe='')}/job/{quote(branch, safe='')}"
        else:
            job_path = f"/job/{quote(job_name, safe='')}"

        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.get(
                f"{self.base_url}{job_path}/{build_number}/api/json",
                auth=self.auth,
            )
            if resp.status_code >= 400:
                self._raise_error(resp, f"get_build_details({job_path}#{build_number})")
            details = resp.json()

            wfapi_resp = client.get(
                f"{self.base_url}{job_path}/{build_number}/wfapi/describe",
                auth=self.auth,
            )
            stages = wfapi_resp.json().get("stages", []) if wfapi_resp.status_code == 200 else []
            details["wfapi_stages"] = stages
            return details

    def get_build_console(
        self,
        job_name: str,
        build_number: int,
        branch: Optional[str] = None,
        is_multibranch: bool = False,
        start: int = 0,
    ) -> Dict[str, Any]:
        if is_multibranch and branch:
            job_path = f"/job/{quote(job_name, safe='')}/job/{quote(branch, safe='')}"
        else:
            job_path = f"/job/{quote(job_name, safe='')}"

        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.get(
                f"{self.base_url}{job_path}/{build_number}/logText/progressiveText",
                params={"start": start},
                auth=self.auth,
            )
            if resp.status_code >= 400:
                self._raise_error(resp, f"get_build_console({job_path}#{build_number})")
            return {
                "text": resp.text,
                "next_start": int(resp.headers.get("x-text-size", start) or start),
                "has_more": resp.headers.get("x-more-data", "false").lower() == "true",
            }

    def get_wfapi_node_log(
        self,
        job_name: str,
        build_number: int,
        node_id: str,
        branch: Optional[str] = None,
        is_multibranch: bool = False,
    ) -> str:
        if is_multibranch and branch:
            job_path = f"/job/{quote(job_name, safe='')}/job/{quote(branch, safe='')}"
        else:
            job_path = f"/job/{quote(job_name, safe='')}"
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.get(
                f"{self.base_url}{job_path}/{build_number}/execution/node/{quote(str(node_id), safe='')}/wfapi/log",
                auth=self.auth,
            )
            if resp.status_code != 200:
                return ""
            data = resp.json()
            return str(data.get("text") or "")

    def get_build_artifact_content(
        self,
        job_name: str,
        build_number: int,
        artifact_relative_path: str,
        branch: Optional[str] = None,
        is_multibranch: bool = False,
    ) -> Optional[str]:
        if is_multibranch and branch:
            job_path = f"/job/{quote(job_name, safe='')}/job/{quote(branch, safe='')}"
        else:
            job_path = f"/job/{quote(job_name, safe='')}"
        clean_art = artifact_relative_path.lstrip("/")
        encoded_art = "/".join(quote(part, safe="") for part in clean_art.split("/"))
        with httpx.Client(timeout=max(settings.EXTERNAL_API_TIMEOUT_SECONDS, 30.0)) as client:
            resp = client.get(
                f"{self.base_url}{job_path}/{build_number}/artifact/{encoded_art}",
                auth=self.auth,
            )
            if resp.status_code == 404:
                return None
            if resp.status_code >= 400:
                self._raise_error(resp, f"get_build_artifact({clean_art})")
            return resp.text

    def get_job_config_xml(self, job_name: str) -> str:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.get(
                f"{self.base_url}/job/{quote(job_name, safe='')}/config.xml",
                auth=self.auth,
            )
            if resp.status_code >= 400:
                return ""
            return resp.text

    def stop_build(
        self,
        job_name: str,
        build_number: int,
        branch: Optional[str] = None,
        is_multibranch: bool = False,
    ) -> None:
        if is_multibranch and branch:
            job_path = f"/job/{quote(job_name, safe='')}/job/{quote(branch, safe='')}"
        else:
            job_path = f"/job/{quote(job_name, safe='')}"

        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            crumbs = self._get_crumb_headers(client)
            resp = client.post(
                f"{self.base_url}{job_path}/{build_number}/stop",
                auth=self.auth,
                headers=crumbs,
            )
            if resp.status_code >= 400:
                self._raise_error(resp, f"stop_build({job_path}#{build_number})")

    def delete_job(self, job_name: str) -> None:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            crumbs = self._get_crumb_headers(client)
            resp = client.post(
                f"{self.base_url}/job/{quote(job_name, safe='')}/doDelete",
                auth=self.auth,
                headers=crumbs,
            )
            if resp.status_code not in (200, 204, 302, 404):
                self._raise_error(resp, f"delete_job({job_name})")

    def forward_github_webhook(self, event_type: str, delivery_id: str, raw_body: bytes, signature: str = "") -> int:
        headers = {
            "Content-Type": "application/json",
            "X-GitHub-Event": event_type,
            "X-GitHub-Delivery": delivery_id,
        }
        if signature:
            headers["X-Hub-Signature-256"] = signature

        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.post(
                f"{self.base_url}/github-webhook/",
                headers=headers,
                content=raw_body,
            )
            return resp.status_code

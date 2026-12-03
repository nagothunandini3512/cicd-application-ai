import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Dict, List, Optional

import ansible_runner
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models.subscription import ProvisioningTask, Subscription
from app.security import confine_path, sanitize_log_line

settings = get_settings()

PROVISIONING_STEPS: List[Dict[str, str]] = [
    {"key": "subscription_creation", "label": "Subscription creation"},
    {"key": "infrastructure_validation", "label": "Infrastructure validation"},
    {"key": "namespace_preparation", "label": "Namespace or instance preparation"},
    {"key": "jenkins_installation", "label": "Jenkins installation"},
    {"key": "jenkins_plugins", "label": "Jenkins plugin configuration"},
    {"key": "build_tools", "label": "Build tool configuration"},
    {"key": "sonarqube_integration", "label": "SonarQube installation and integration"},
    {"key": "nexus_integration", "label": "Nexus installation and integration"},
    {"key": "argocd_installation", "label": "Argo CD installation"},
    {"key": "api_credentials", "label": "API credential configuration"},
    {"key": "connectivity_validation", "label": "Tool connectivity validation"},
    {"key": "workspace_activation", "label": "Workspace activation"},
]

# Maps keywords in Ansible role/task names to platform provisioning step keys
TASK_TO_STEP_RULES = [
    ("preflight", "infrastructure_validation"),
    ("cluster-info", "infrastructure_validation"),
    ("helm", "infrastructure_validation"),
    ("validate", "infrastructure_validation"),
    ("inventory", "infrastructure_validation"),
    ("prepare", "namespace_preparation"),
    ("namespace", "namespace_preparation"),
    ("cloudnativepg", "namespace_preparation"),
    ("cnpg", "namespace_preparation"),
    ("quota", "namespace_preparation"),
    ("network", "namespace_preparation"),
    ("sonar", "sonarqube_integration"),
    ("postgresql", "sonarqube_integration"),
    ("nexus", "nexus_integration"),
    ("harbor", "build_tools"),
    ("argocd", "argocd_installation"),
    ("argo", "argocd_installation"),
    ("plugin", "jenkins_plugins"),
    ("jenkins", "jenkins_installation"),
    ("credential", "api_credentials"),
    ("token", "api_credentials"),
    ("connect", "api_credentials"),
    ("export", "api_credentials"),
    ("bootstrap", "api_credentials"),
    ("verify", "connectivity_validation"),
]


def build_initial_steps() -> List[Dict[str, Optional[str]]]:
    now_iso = datetime.now(timezone.utc).isoformat()
    steps = []
    for idx, item in enumerate(PROVISIONING_STEPS):
        steps.append(
            {
                "key": item["key"],
                "label": item["label"],
                "status": "Completed" if idx == 0 else "Pending",
                "started_at": now_iso if idx == 0 else None,
                "completed_at": now_iso if idx == 0 else None,
                "message": "Subscription record created in PostgreSQL." if idx == 0 else None,
            }
        )
    return steps


def map_ansible_task_to_step(task_name: str, play_name: str = "") -> str:
    combined = f"{play_name} {task_name}".lower()
    for keyword, step_key in TASK_TO_STEP_RULES:
        if keyword in combined:
            return step_key
    return "jenkins_installation"


def validate_ansible_configuration() -> Dict[str, str]:
    project_dir = Path(settings.ANSIBLE_PROJECT_DIR)
    if not project_dir.exists() or not project_dir.is_dir():
        raise FileNotFoundError(
            f"Configured ANSIBLE_PROJECT_DIR does not exist: {settings.ANSIBLE_PROJECT_DIR}. "
            "Mount or configure your existing Ansible automation directory before provisioning."
        )

    inventory_path = Path(settings.ANSIBLE_INVENTORY_PATH)
    if not inventory_path.exists() or not inventory_path.is_file():
        raise FileNotFoundError(
            f"Configured ANSIBLE_INVENTORY_PATH was not found: {settings.ANSIBLE_INVENTORY_PATH}. "
            "Provider inventory must exist; localhost fallback is intentionally disabled."
        )

    inv_content = inventory_path.read_text(encoding="utf-8", errors="ignore").strip()
    if not inv_content:
        raise ValueError(f"Configured inventory file is empty: {settings.ANSIBLE_INVENTORY_PATH}")

    playbook_path = confine_path(str(project_dir), settings.ANSIBLE_PLAYBOOK_PATH)
    if not playbook_path.exists() or not playbook_path.is_file():
        raise FileNotFoundError(
            f"Configured ANSIBLE_PLAYBOOK_PATH was not found: {playbook_path}"
        )

    if settings.ANSIBLE_PRIVATE_KEY_PATH:
        key_path = Path(settings.ANSIBLE_PRIVATE_KEY_PATH)
        if not key_path.exists():
            raise FileNotFoundError(
                f"Configured ANSIBLE_PRIVATE_KEY_PATH does not exist: {settings.ANSIBLE_PRIVATE_KEY_PATH}"
            )

    if settings.ANSIBLE_VAULT_PASSWORD_FILE:
        vault_path = Path(settings.ANSIBLE_VAULT_PASSWORD_FILE)
        if not vault_path.exists():
            raise FileNotFoundError(
                f"Configured ANSIBLE_VAULT_PASSWORD_FILE does not exist: {settings.ANSIBLE_VAULT_PASSWORD_FILE}"
            )

    return {
        "project_dir": str(project_dir.resolve()),
        "inventory_path": str(inventory_path.resolve()),
        "playbook_path": str(playbook_path),
    }


def build_subscription_extravars(subscription: Subscription, task_id: str) -> Dict[str, object]:
    sub_slug = subscription.id.lower().replace("_", "-")
    tenant_ns = subscription.namespace.lower().replace("_", "-")
    bootstrap_dir = Path(settings.BOOTSTRAP_OUTPUT_DIR)
    bootstrap_dir.mkdir(parents=True, exist_ok=True)
    bootstrap_file = str((bootstrap_dir / f"{subscription.id}.json").resolve())

    return {
        "customer_id": subscription.user_id,
        "subscription_id": subscription.id,
        "tenant_id": subscription.user_id,
        "namespace": tenant_ns,
        "sonar_namespace": f"{tenant_ns}-sonar",
        "nexus_namespace": f"{tenant_ns}-nexus",
        "harbor_namespace": f"{tenant_ns}-harbor",
        "jenkins_namespace": f"{tenant_ns}-jenkins",
        "argocd_namespace": f"{tenant_ns}-argocd",
        "harbor_project": f"ci-{sub_slug}",
        "infrastructure_id": subscription.infrastructure_id,
        "provider_infra_mode": settings.PROVIDER_INFRA_MODE,
        "jenkins_release_name": f"jenkins-{sub_slug}",
        "argocd_release_name": f"argocd-{sub_slug}",
        "sonarqube_release_name": f"sonarqube-{sub_slug}",
        "nexus_release_name": f"nexus-{sub_slug}",
        "harbor_release_name": f"harbor-{sub_slug}",
        "jenkins_service_type": settings.PROVIDER_TOOL_SERVICE_TYPE,
        "argocd_service_type": settings.PROVIDER_TOOL_SERVICE_TYPE,
        "tool_public_host": settings.PROVIDER_TOOL_HOST,
        "install_argocd": True,
        "secret_name_prefix": f"tenant-{sub_slug}",
        "provisioning_id": task_id,
        "bootstrap_output_path": bootstrap_file,
    }


def run_ansible_provisioning(
    db: Session,
    subscription: Subscription,
    task: ProvisioningTask,
    emit_event: Callable[[Dict], None],
) -> str:
    """
    Executes the provider's existing Ansible playbook via ansible_runner.
    Never simulates success when Ansible files or inventory are unavailable.
    Returns path to the post-installation bootstrap JSON output.
    """
    paths = validate_ansible_configuration()
    extravars = build_subscription_extravars(subscription, task.id)
    bootstrap_output_path = extravars["bootstrap_output_path"]

    # Remove stale bootstrap artifact from previous failed attempts if any
    if os.path.exists(bootstrap_output_path):
        os.remove(bootstrap_output_path)

    private_data_dir = Path(settings.BOOTSTRAP_OUTPUT_DIR) / "runner" / task.id
    private_data_dir.mkdir(parents=True, exist_ok=True)

    # Mark infrastructure validation running
    _update_step(db, task, "infrastructure_validation", "Running", "Validating provider Ansible inventory and playbook.")
    emit_event({"type": "step", "step": "infrastructure_validation", "status": "Running"})

    envvars = {
        "ANSIBLE_HOST_KEY_CHECKING": settings.ANSIBLE_HOST_KEY_CHECKING,
        "ANSIBLE_FORCE_COLOR": "0",
    }
    if settings.ANSIBLE_VAULT_PASSWORD_FILE:
        envvars["ANSIBLE_VAULT_PASSWORD_FILE"] = settings.ANSIBLE_VAULT_PASSWORD_FILE

    cmdline_parts = []
    if settings.ANSIBLE_PRIVATE_KEY_PATH:
        cmdline_parts.append(f"--private-key={settings.ANSIBLE_PRIVATE_KEY_PATH}")

    def _event_handler(event: dict) -> bool:
        ev_type = event.get("event", "")
        event_data = event.get("event_data", {}) or {}
        stdout_line = event.get("stdout", "")

        if stdout_line:
            clean_line = sanitize_log_line(stdout_line)
            task.sanitized_logs = (task.sanitized_logs or "") + clean_line + "\n"
            emit_event({"type": "log", "line": clean_line})

        if ev_type == "playbook_on_task_start":
            t_name = event_data.get("name", "")
            play_name = event_data.get("play", "")
            step_key = map_ansible_task_to_step(t_name, play_name)
            _advance_steps_to(db, task, step_key, f"Executing Ansible task: {sanitize_log_line(t_name)}")
            emit_event({"type": "step", "step": step_key, "status": "Running", "task": t_name})

        elif ev_type == "runner_on_failed":
            t_name = event_data.get("task", "Ansible task")
            res = event_data.get("res", {}) or {}
            msg = sanitize_log_line(str(res.get("msg") or "Task execution failed"))
            step_key = map_ansible_task_to_step(t_name)
            _update_step(db, task, step_key, "Failed", msg)
            emit_event({"type": "step", "step": step_key, "status": "Failed", "error": msg})

        db.commit()
        return True

    _update_step(db, task, "infrastructure_validation", "Completed", "Validated provider inventory and playbook.")
    db.commit()

    runner = ansible_runner.run(
        private_data_dir=str(private_data_dir),
        playbook=paths["playbook_path"],
        inventory=paths["inventory_path"],
        project_dir=paths["project_dir"],
        extravars=extravars,
        envvars=envvars,
        cmdline=" ".join(cmdline_parts) if cmdline_parts else None,
        timeout=settings.PROVISIONING_TIMEOUT,
        event_handler=_event_handler,
        quiet=True,
    )

    if runner.rc != 0 or runner.status != "successful":
        err_msg = sanitize_log_line(
            f"Ansible provisioning exited with status={runner.status}, rc={runner.rc}."
        )
        raise RuntimeError(err_msg)

    # Mark remaining Ansible-managed steps completed before bootstrap validation
    for step_key in [
        "namespace_preparation",
        "jenkins_installation",
        "jenkins_plugins",
        "build_tools",
        "sonarqube_integration",
        "nexus_integration",
        "argocd_installation",
        "api_credentials",
    ]:
        _complete_if_not_failed(db, task, step_key)
    db.commit()

    return bootstrap_output_path


def _update_step(db: Session, task: ProvisioningTask, step_key: str, step_status: str, message: Optional[str] = None) -> None:
    now_iso = datetime.now(timezone.utc).isoformat()
    steps = list(task.steps_json or [])
    for s in steps:
        if s["key"] == step_key:
            s["status"] = step_status
            if step_status == "Running" and not s.get("started_at"):
                s["started_at"] = now_iso
            if step_status in ("Completed", "Failed"):
                s["completed_at"] = now_iso
            if message:
                s["message"] = message
    task.steps_json = steps
    task.current_step = step_key
    db.add(task)


def _advance_steps_to(db: Session, task: ProvisioningTask, target_key: str, message: Optional[str] = None) -> None:
    now_iso = datetime.now(timezone.utc).isoformat()
    steps = list(task.steps_json or [])
    seen_target = False
    for s in steps:
        if s["key"] == target_key:
            seen_target = True
            if s["status"] == "Pending":
                s["status"] = "Running"
                s["started_at"] = now_iso
            if message:
                s["message"] = message
        elif not seen_target and s["status"] in ("Pending", "Running"):
            s["status"] = "Completed"
            if not s.get("started_at"):
                s["started_at"] = now_iso
            s["completed_at"] = now_iso
    task.steps_json = steps
    task.current_step = target_key
    db.add(task)


def _complete_if_not_failed(db: Session, task: ProvisioningTask, step_key: str) -> None:
    now_iso = datetime.now(timezone.utc).isoformat()
    steps = list(task.steps_json or [])
    for s in steps:
        if s["key"] == step_key and s["status"] in ("Pending", "Running"):
            s["status"] = "Completed"
            if not s.get("started_at"):
                s["started_at"] = now_iso
            s["completed_at"] = now_iso
    task.steps_json = steps
    db.add(task)

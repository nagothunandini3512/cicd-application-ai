import json
import re
from pathlib import Path
from typing import Any, Dict, List

_DANGEROUS_PATTERNS = [
    re.compile(r"rm\s+-rf\s+/(\s|$)"),
    re.compile(r"(ghp_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,})"),
    re.compile(r"-----BEGIN [A-Z ]+ PRIVATE KEY-----"),
    re.compile(r"\bcurl\b[^|\n]*\|\s*(?:ba)?sh\b"),
]

_JENKINS_CREDENTIAL_ID_ALIASES: Dict[str, str] = {
    "nexus_publish_pwd": "nexus-credentials",
    "nexus_deploy_token": "nexus-credentials",
    "nexus-credentials-id": "nexus-credentials",
    "nexus_creds": "nexus-credentials",
    "nexus_releases": "nexus-credentials",
    "sonarqube_api_token": "sonarqube-token",
    "sonarqube_token": "sonarqube-token",
    "sonar-creds": "sonarqube-token",
    "sonarqube_prod": "sonarqube-token",
    "ghcr_push_token": "harbor-credentials",
    "docker_registry_password": "harbor-credentials",
    "harbor_robot_secret": "harbor-credentials",
    "dockerhub-credentials": "harbor-credentials",
    "dockerhub_registry": "harbor-credentials",
    "docker_ghcr": "harbor-credentials",
    "github_enterprise_pat": "github-credentials",
    "github_pat_org": "github-credentials",
    "github-creds": "github-credentials",
}


def _normalize_jenkins_credential_id(raw: Any, fallback: str = "") -> str:
    val = str(raw or "").strip()
    m = re.match(r'^<\+secrets\.getValue\("([^"]+)"\)>$', val)
    if m:
        val = m.group(1).strip()
    if not val:
        return fallback
    return _JENKINS_CREDENTIAL_ID_ALIASES.get(val, val)


_PLACEHOLDER_NEXUS_BASES = (
    "https://nexus.acme-internal.io",
    "http://nexus.acme-internal.io",
    "https://nexus.company.com",
    "http://nexus.company.com",
    "https://nexus.acme-cloud.io",
    "http://nexus.acme-cloud.io",
)


def _rewrite_placeholder_nexus_urls(text: str, nexus_base_url: str = "") -> str:
    base = (nexus_base_url or "http://nexus.nexus.svc:8081").strip().rstrip("/")
    if not base or not text:
        return text
    updated = text
    for placeholder in _PLACEHOLDER_NEXUS_BASES:
        updated = updated.replace(placeholder, base)
    return updated


def _resolve_nexus_repo_url(
    configured_url: Any,
    repo_name: str,
    nexus_base_url: str = "",
    with_repo_suffix: bool = True,
) -> str:
    base = (nexus_base_url or "http://nexus.nexus.svc:8081").strip().rstrip("/")
    raw = str(configured_url or "").strip()
    if raw:
        return _rewrite_placeholder_nexus_urls(raw, base)
    clean_repo = (repo_name or "maven-releases").strip()
    return f"{base}/repository/{clean_repo}/" if with_repo_suffix else f"{base}/repository"


def _build_maven_settings_shell(mvn_cmd: str, repo_id: str, raw_settings: str) -> str:
    safe_repo = re.sub(r"[^A-Za-z0-9_.-]", "", repo_id or "")
    server_ids: List[str] = []
    for sid in ("maven-releases", "maven-snapshots", safe_repo):
        if sid and sid not in server_ids:
            server_ids.append(sid)
    servers_xml = "".join(
        f"<server><id>{sid}</id><username>${{env.NEXUS_USER}}</username><password>${{env.NEXUS_PASS}}</password></server>"
        for sid in server_ids
    )
    settings_xml_payload = f"<settings><servers>{servers_xml}</servers></settings>"
    mvn_with_settings = re.sub(r"^mvn\b", 'mvn -s "$MAVEN_SETTINGS"', mvn_cmd.strip())
    create_temp = (
        "MAVEN_SETTINGS=$(mktemp); trap 'rm -f \"$MAVEN_SETTINGS\"' EXIT; "
        f"printf '%s\\n' '{settings_xml_payload}' > \"$MAVEN_SETTINGS\""
    )
    if raw_settings == "settings.xml":
        return f'if [ -f "settings.xml" ]; then MAVEN_SETTINGS="settings.xml"; else {create_temp}; fi; {mvn_with_settings}'
    return f"{create_temp}; {mvn_with_settings}"


def _normalize_pre_rendered_jenkinsfile(content: str, nexus_base_url: str = "") -> str:
    updated = content
    for legacy, canonical in _JENKINS_CREDENTIAL_ID_ALIASES.items():
        updated = updated.replace(f"'{legacy}'", f"'{canonical}'")
        updated = updated.replace(f'"{legacy}"', f'"{canonical}"')
    updated = _rewrite_placeholder_nexus_urls(updated, nexus_base_url)

    # Upgrade legacy "sh 'mvn -s settings.xml ...'" lines so repos without settings.xml never fail
    def _upgrade_legacy_mvn(match: re.Match[str]) -> str:
        inner_cmd = match.group(1).replace("\\'", "'")
        clean_mvn = re.sub(r"\s+-s\s+settings\.xml\b", "", inner_cmd)
        repo_m = re.search(r"-DaltDeploymentRepository=([^:\s]+)::", clean_mvn)
        repo_id = repo_m.group(1) if repo_m else "maven-releases"
        wrapped = _build_maven_settings_shell(clean_mvn, repo_id, "settings.xml")
        return _format_sh_line(wrapped)

    def _upgrade_legacy_mvn_double(match: re.Match[str]) -> str:
        inner_cmd = match.group(1).replace('\\"', '"').replace("\\\\", "\\")
        clean_mvn = re.sub(r"\s+-s\s+settings\.xml\b", "", inner_cmd)
        repo_m = re.search(r"-DaltDeploymentRepository=([^:\s]+)::", clean_mvn)
        repo_id = repo_m.group(1) if repo_m else "maven-releases"
        wrapped = _build_maven_settings_shell(clean_mvn, repo_id, "settings.xml")
        return _format_sh_line(wrapped)

    updated = re.sub(r"sh\s+'(mvn\s+[^'\n]*?-s\s+settings\.xml[^'\n]*)'", _upgrade_legacy_mvn, updated)
    updated = re.sub(r'sh\s+"(mvn\s+[^"\n]*?-s\s+settings\.xml[^"\n]*)"', _upgrade_legacy_mvn_double, updated)
    return updated


def load_inline_commands() -> Dict[str, str]:
    candidates = [
        Path("/app/applet/inline-commands.json"),
        Path("inline-commands.json"),
        Path("../inline-commands.json"),
        Path(__file__).resolve().parents[3] / "inline-commands.json",
    ]
    for path in candidates:
        if path.exists():
            try:
                return json.loads(path.read_text(encoding="utf-8"))
            except Exception:
                return {}
    return {}


def _escape_single(val: str) -> str:
    return (val or "").replace("\\", "\\\\").replace("'", "\\'")


def _escape_double(val: str) -> str:
    return (val or "").replace("\\", "\\\\").replace('"', '\\"')


def _render_template(template: str, vars_map: Dict[str, str]) -> str:
    if not template:
        return ""
    rendered = re.sub(
        r"\$\{([A-Za-z0-9_]+)\}",
        lambda m: vars_map.get(m.group(1), m.group(0)),
        template,
    )
    return re.sub(r"[ \t]{2,}", " ", rendered).strip()


def _format_sh_line(cmd: str) -> str:
    trimmed = (cmd or "").strip()
    if "\n" in trimmed:
        return f"sh '''\n{trimmed}\n'''"
    without_env = re.sub(r"\$\{env\.(?:NEXUS_USER|NEXUS_PASS)\}", "", trimmed)
    if re.search(r"\$\{[A-Za-z0-9_.]+\}", without_env):
        escaped = trimmed.replace("\\", "\\\\").replace('"', '\\"')
        escaped = re.sub(r"\$\{env\.(NEXUS_USER|NEXUS_PASS)\}", r"\\${env.\1}", escaped)
        escaped = re.sub(r"\$(?!\\?\{[A-Za-z0-9_.]+\})", r"\\$", escaped)
        return f'sh "{escaped}"'
    return f"sh '{_escape_single(trimmed)}'"


def validate_jenkinsfile_safety(jenkinsfile_text: str) -> None:
    if not jenkinsfile_text or "pipeline {" not in jenkinsfile_text:
        raise ValueError("Generated Jenkinsfile does not contain a valid Declarative pipeline block.")
    for pat in _DANGEROUS_PATTERNS:
        if pat.search(jenkinsfile_text):
            raise ValueError("Generated Jenkinsfile contains unsafe shell commands or embedded secret material.")


def _resolve_inline_command(
    step: Dict[str, Any],
    branch_cfg: Dict[str, Any],
    pipeline_cfg: Dict[str, Any],
    inline_cmds: Dict[str, str],
    nexus_base_url: str = "",
) -> str:
    stype = step.get("type", "")
    c = step.get("config") or {}
    tmpl = inline_cmds.get(stype, "")
    pub = branch_cfg.get("artifactPublishing") or {}

    if stype in ("ShellScript", "CustomBuildScript", "CustomSecurityScript", "CustomScript"):
        script = (c.get("script") or "").strip()
        if script:
            return script

    if stype == "GitCheckout":
        branch = c.get("branch") or branch_cfg.get("branch") or pipeline_cfg.get("singleBranch") or "main"
        repo_url = (
            c.get("repoUrl")
            or (pipeline_cfg.get("multibranchConfig") or {}).get("repoUrl")
            or (pipeline_cfg.get("singleBranchRepo") or {}).get("repoUrl")
            or ""
        )
        return _render_template(tmpl, {"BRANCH": branch, "REPO_URL": repo_url})

    if stype == "MavenBuild":
        goals = c.get("mavenGoals") or ["clean", "test", "package"]
        pom = (c.get("pomPath") or "").strip()
        settings_xml = (c.get("mavenSettingsXml") or "").strip()
        profiles = (c.get("mavenProfiles") or "").strip()
        test_flag = "-DskipTests" if c.get("skipTests") else ""
        return _render_template(
            tmpl,
            {
                "POM_FLAG": f"-f {pom}" if pom and pom != "pom.xml" else "",
                "SETTINGS_FLAG": f"-s {settings_xml}" if settings_xml else "",
                "PROFILES_FLAG": f"-P{profiles}" if profiles else "",
                "TEST_FLAG": test_flag,
                "ADDITIONAL_ARGS": (c.get("additionalArgs") or "").strip(),
                "MAVEN_GOALS": " ".join(goals),
            },
        )

    if stype == "GradleBuild":
        tasks = list(c.get("gradleTasksList") or [])
        if (c.get("customGradleTasks") or "").strip():
            tasks.extend((c.get("customGradleTasks") or "").strip().split())
        props_raw = (c.get("gradleProperties") or "").strip()
        props = " ".join(f"-P{p.strip()}" for p in props_raw.split(",") if p.strip())
        build_gradle = (c.get("buildGradlePath") or "").strip()
        return _render_template(
            tmpl,
            {
                "BUILD_FILE_FLAG": f"-b {build_gradle}" if build_gradle and build_gradle != "build.gradle" else "",
                "GRADLE_PROPERTIES_FLAGS": props,
                "ADDITIONAL_ARGS": (c.get("additionalArgs") or "").strip(),
                "GRADLE_TASKS": " ".join(tasks or ["clean", "build"]),
            },
        )

    if stype == "MavenDeployNexus":
        goals = c.get("mavenGoals") or ["clean", "deploy"]
        pom = (c.get("pomPath") or "").strip()
        settings_xml = (c.get("mavenSettingsXml") or "").strip()
        has_custom_settings = bool(settings_xml) and settings_xml not in ("settings.xml", "nexus-config")
        profiles = (c.get("mavenProfiles") or "").strip()
        version_override = (c.get("versionOverride") or "").strip()
        repo_id = (c.get("nexusRepo") or pub.get("repositoryName") or "maven-releases").strip()
        raw_repo_url = (c.get("nexusRepoUrl") or "").strip()
        if raw_repo_url:
            repo_url = _resolve_nexus_repo_url(raw_repo_url, repo_id, nexus_base_url, with_repo_suffix=True)
            alt_repo_flag = f"-DaltDeploymentRepository={repo_id}::default::{repo_url}"
        elif nexus_base_url and repo_id in ("maven-releases", "maven-snapshots"):
            rel_url = _resolve_nexus_repo_url("", "maven-releases", nexus_base_url, with_repo_suffix=True)
            snap_url = _resolve_nexus_repo_url("", "maven-snapshots", nexus_base_url, with_repo_suffix=True)
            alt_repo_flag = (
                f"-DaltReleaseDeploymentRepository=maven-releases::default::{rel_url} "
                f"-DaltSnapshotDeploymentRepository=maven-snapshots::default::{snap_url}"
            )
        elif nexus_base_url:
            repo_url = _resolve_nexus_repo_url("", repo_id, nexus_base_url, with_repo_suffix=True)
            alt_repo_flag = f"-DaltDeploymentRepository={repo_id}::default::{repo_url}"
        else:
            alt_repo_flag = ""
        return _render_template(
            tmpl,
            {
                "POM_FLAG": f"-f {pom}" if pom and pom != "pom.xml" else "",
                "SETTINGS_FLAG": f"-s {settings_xml}" if has_custom_settings else "",
                "PROFILES_FLAG": f"-P{profiles}" if profiles else "",
                "REVISION_FLAG": f"-Drevision={version_override}" if version_override else "",
                "ALT_REPO_FLAG": alt_repo_flag,
                "ADDITIONAL_ARGS": (c.get("additionalArgs") or "").strip(),
                "MAVEN_GOALS": " ".join(goals),
            },
        )

    if stype == "GradlePublishNexus":
        build_gradle = (c.get("buildGradlePath") or "").strip()
        repo_name = (c.get("nexusRepo") or pub.get("repositoryName") or "maven-releases").strip()
        version = (c.get("version") or pub.get("version") or "").strip()
        raw_repo_url = (c.get("nexusRepoUrl") or "").strip()
        repo_url = _resolve_nexus_repo_url(raw_repo_url, repo_name, nexus_base_url, with_repo_suffix=True) if (raw_repo_url or nexus_base_url) else ""
        return _render_template(
            tmpl,
            {
                "BUILD_FILE_FLAG": f"-b {build_gradle}" if build_gradle and build_gradle != "build.gradle" else "",
                "NEXUS_REPO_FLAG": f"-PnexusRepo={repo_name}" if repo_name else "",
                "VERSION_FLAG": f"-Pversion={version}" if version else "",
                "NEXUS_URL_FLAG": f"-PnexusUrl={repo_url}" if repo_url else "",
                "ADDITIONAL_ARGS": (c.get("additionalArgs") or "").strip(),
                "PUBLISH_TASK": (c.get("publishTask") or "publish").strip(),
            },
        )

    if stype == "PythonPublish":
        if (c.get("buildCommand") or "").strip():
            return (c.get("buildCommand") or "").strip()
        if c.get("nexusRepoUrl") or pub.get("repositoryName"):
            repo_name = c.get("nexusRepo") or pub.get("repositoryName") or "pypi-internal"
            repo_url = _resolve_nexus_repo_url(c.get("nexusRepoUrl"), repo_name, nexus_base_url, with_repo_suffix=False).rstrip("/")
            return _render_template(
                inline_cmds.get("PythonPublish_Nexus", tmpl),
                {"NEXUS_REPO_URL": repo_url, "NEXUS_REPO": repo_name},
            )
        if (c.get("dependencyManager") or "Poetry") == "Poetry":
            return _render_template(
                inline_cmds.get("PythonPublish_Poetry", tmpl),
                {"REPO_FLAG": f"-r {c['publishRegistry']}" if c.get("publishRegistry") else ""},
            )
        return _render_template(
            tmpl,
            {"REGISTRY_FLAG": f"--repository {c['publishRegistry']}" if c.get("publishRegistry") else ""},
        )

    if stype == "NodePublish":
        if (c.get("buildCommand") or "").strip():
            return (c.get("buildCommand") or "").strip()
        registry = _rewrite_placeholder_nexus_urls(str(c.get("publishRegistry") or "").strip(), nexus_base_url)
        return _render_template(
            tmpl,
            {
                "NODE_PKG_MGR": "yarn" if c.get("packageManager") == "yarn" else "npm",
                "REGISTRY_FLAG": f"--registry {registry}" if registry else "",
            },
        )

    if stype == "UploadGenericArtifact":
        repo = (c.get("nexusRepo") or "raw-releases").strip()
        repo_url = _resolve_nexus_repo_url(c.get("nexusRepoUrl"), repo, nexus_base_url, with_repo_suffix=False).rstrip("/")
        ver = (c.get("version") or "1.0.0").strip()
        name = (c.get("artifactName") or "bundle").strip()
        ext = (c.get("packaging") or "ZIP").lower()
        return _render_template(
            tmpl,
            {
                "FILE_PATH": (c.get("filePath") or "dist/bundle.zip").strip(),
                "ARTIFACT_URL": f"{repo_url}/{repo}/{name}/{ver}/{name}-{ver}.{ext}",
            },
        )

    if stype == "DownloadGenericArtifact":
        repo = (c.get("nexusRepo") or "raw-releases").strip()
        repo_url = _resolve_nexus_repo_url(c.get("nexusRepoUrl"), repo, nexus_base_url, with_repo_suffix=False).rstrip("/")
        ver = (c.get("version") or "1.0.0").strip()
        name = (c.get("artifactName") or "bundle").strip()
        ext = (c.get("packaging") or "ZIP").lower()
        dest = c.get("downloadDestination") or "./artifacts/"
        return _render_template(
            tmpl,
            {
                "DOWNLOAD_PATH": f"{dest}{name}-{ver}.{ext}",
                "ARTIFACT_URL": f"{repo_url}/{repo}/{name}/{ver}/{name}-{ver}.{ext}",
            },
        )

    if stype == "SonarQubeScan":
        project_key = c.get("projectKey") or pipeline_cfg.get("identifier") or "service-key"
        project_name = c.get("projectName") or pipeline_cfg.get("name") or project_key
        sources = c.get("sourceDirectory") or "src/"
        runner = c.get("scannerConfig") or "sonar-scanner"
        scanner_bin = "mvn sonar:sonar" if runner == "maven" else ("./gradlew sonar" if runner == "gradle" else "sonar-scanner")
        sonar_tmpl = tmpl or "${SCANNER_BIN} ${PROJECT_KEY_FLAG} ${PROJECT_NAME_FLAG} ${SOURCES_FLAG} ${SERVER_URL_FLAG} ${ADDITIONAL_ARGS}"
        return _render_template(
            sonar_tmpl,
            {
                "SCANNER_BIN": scanner_bin,
                "PROJECT_KEY_FLAG": f"-Dsonar.projectKey={project_key}" if project_key else "",
                "PROJECT_NAME_FLAG": f'-Dsonar.projectName="{project_name}"' if project_name else "",
                "SOURCES_FLAG": f"-Dsonar.sources={sources}" if sources else "",
                "SERVER_URL_FLAG": "",
                "ADDITIONAL_ARGS": (c.get("additionalArgs") or "").strip(),
            },
        )

    if stype in ("TrivyFSScan", "TrivyImageScan"):
        scan_type = c.get("scanType") or ("image" if stype == "TrivyImageScan" else "fs")
        target = c.get("target") or "."
        report = c.get("reportName") or ("trivy-image-report.html" if scan_type == "image" else "trivy-fs-report.html")
        json_report = "trivy-image-report.json" if scan_type == "image" else "trivy-fs-report.json"
        severity = (c.get("severityThreshold") or "").strip()
        sev_flag = f"--severity {severity}" if severity else ""
        exit_code = "--exit-code 1" if c.get("failOnCritical") else ""
        primary_cmd = _render_template(tmpl, {"SCAN_TYPE": scan_type, "REPORT_NAME": report, "TARGET": target})
        json_cmd = f"trivy {scan_type} --format json --output {json_report} {sev_flag} {exit_code} {target}".strip()
        json_cmd = re.sub(r"\s{2,}", " ", json_cmd)
        return [
            "container('trivy') {",
            f"  {_format_sh_line(primary_cmd)}",
            f"  {_format_sh_line(json_cmd)}",
            "}",
            f"archiveArtifacts artifacts: '{_escape_single(json_report)},{_escape_single(report)}', allowEmptyArchive: true",
        ]

    if stype in ("DockerBuildAndTag", "ContainerImageBuild"):
        img_name = c.get("imageName") or pipeline_cfg.get("identifier") or "app-image"
        img_tag = c.get("imageTag") or branch_cfg.get("dockerImageTag") or "${BUILD_NUMBER}"
        dockerfile = (c.get("dockerfilePath") or "Dockerfile").strip()
        context = (c.get("buildContext") or ".").strip()
        all_steps = [
            st_s
            for st in (branch_cfg.get("stages") or pipeline_cfg.get("stages") or [])
            for st_s in (st.get("steps") or [])
            if st_s.get("enabled") is not False
        ]
        has_push = any(s.get("type") == "DockerPush" for s in all_steps)
        if has_push:
            return [f"echo 'Kaniko build configured: {_escape_single(img_name)}:{_escape_single(img_tag)} (dockerfile={_escape_single(dockerfile)}, context={_escape_single(context)}) — executed in Docker Push step'"]
        return [
            "container('kaniko') {",
            f"  sh '/kaniko/executor --dockerfile={_escape_single(dockerfile)} --context={_escape_single(context)} --destination={_escape_single(img_name)}:{_escape_single(img_tag)} --no-push'",
            "}",
        ]

    if stype == "DockerPush":
        reg_url = (c.get("registryUrl") or "docker.io").replace("https://", "").replace("http://", "").rstrip("/")
        custom_repo = (c.get("repository") or "").strip()
        repo = (custom_repo if custom_repo and custom_repo != "myapp" else "") or c.get("imageName") or pipeline_cfg.get("identifier") or "platform/app"
        img_tag = c.get("imageTag") or branch_cfg.get("dockerImageTag") or "${BUILD_NUMBER}"
        cred_id = (c.get("credentialsRef") or "harbor-credentials").replace('<+secrets.getValue("', "").replace('")>', "")
        all_steps = [
            st_s
            for st in (branch_cfg.get("stages") or pipeline_cfg.get("stages") or [])
            for st_s in (st.get("steps") or [])
            if st_s.get("enabled") is not False
        ]
        build_cfg = next(((s.get("config") or {}) for s in all_steps if s.get("type") in ("DockerBuildAndTag", "ContainerImageBuild")), {})
        dockerfile = (c.get("dockerfilePath") or build_cfg.get("dockerfilePath") or "Dockerfile").strip()
        context = (c.get("buildContext") or build_cfg.get("buildContext") or ".").strip()
        full_ref = f"{repo}:{img_tag}" if repo.startswith(reg_url) else f"{reg_url}/{repo}:{img_tag}"
        kaniko_cmd = f"/kaniko/executor --dockerfile={dockerfile} --context={context} --destination={full_ref} --cache=true --insecure --skip-tls-verify"
        return [
            "container('kaniko') {",
            f"  withCredentials([usernamePassword(credentialsId: '{_escape_single(cred_id)}', usernameVariable: 'DOCKER_USER', passwordVariable: 'DOCKER_PASS')]) {{",
            "    sh '''",
            "      mkdir -p /kaniko/.docker",
            "      AUTH=$(printf '%s:%s' \"$DOCKER_USER\" \"$DOCKER_PASS\" | base64 | tr -d '\\n')",
            f"      printf '{{\"auths\":{{\"%s\":{{\"auth\":\"%s\"}}}}}}\\n' \"{_escape_single(reg_url)}\" \"$AUTH\" > /kaniko/.docker/config.json",
            f"      {_escape_single(kaniko_cmd)}",
            "    '''",
            "  }",
            "}",
        ]

    if stype in ("ManualApproval", "EnvironmentApproval", "DeploymentApproval"):
        msg = c.get("approvalMessage") or f"Approve {step.get('name', 'deployment')}?"
        approvers = ",".join(c.get("approvers") or ["sre-lead"])
        return [f"input message: '{_escape_single(msg)}', submitter: '{_escape_single(approvers)}'"]

    if stype == "SonarQubeScan":
        cmd = _resolve_inline_command(step, branch_cfg, pipeline_cfg, inline_cmds, nexus_base_url=nexus_base_url)
        runner = c.get("scannerConfig") or "sonar-scanner"
        sh_line = _format_sh_line(cmd)
        if runner == "sonar-scanner":
            inner = [
                "withSonarQubeEnv('sonar-server') {",
                '  withEnv(["PATH+SONAR=${tool \'SonarScanner\'}/bin"]) {',
                f"    {sh_line}",
                "  }",
                "}",
            ]
        else:
            inner = [
                "withSonarQubeEnv('sonar-server') {",
                f"  {sh_line}",
                "}",
            ]
        work_dir = (c.get("workingDirectory") or branch_cfg.get("workingDirectory") or ".").strip()
        if work_dir and work_dir != ".":
            return [f"dir('{_escape_single(work_dir)}') {{", *[f"  {line}" for line in inner], "}"]
        return inner

    if stype == "QualityGate":
        raw_timeout = str(c.get("qualityGateTimeout") or "5m").strip()
        digits = re.match(r"^(\d+)", raw_timeout)
        timeout_mins = int(digits.group(1)) if digits else 5
        abort_pipeline = "false" if c.get("failOnQualityGateError") is False else "true"
        return [
            f"timeout(time: {timeout_mins}, unit: 'MINUTES') {{",
            f"  waitForQualityGate abortPipeline: {abort_pipeline}",
            "}",
        ]

    if stype in (
        "MavenDeployNexus",
        "NodePublish",
        "GradlePublishNexus",
        "PythonPublish",
        "UploadGenericArtifact",
        "DownloadGenericArtifact",
    ):
        raw_cmd = _resolve_inline_command(step, branch_cfg, pipeline_cfg, inline_cmds, nexus_base_url=nexus_base_url)
        cred_id = _normalize_jenkins_credential_id(
            c.get("uploadCredentialsRef") or c.get("repoCredentialsRef") or pub.get("credentialsRef"),
            "nexus-credentials",
        )
        repo_name = re.sub(r'["\r\n]', "", str(c.get("nexusRepo") or pub.get("repositoryName") or "maven-releases")).strip()

        if stype == "MavenDeployNexus":
            raw_settings = (c.get("mavenSettingsXml") or "").strip()
            if not raw_settings or raw_settings in ("settings.xml", "nexus-config"):
                raw_cmd = _build_maven_settings_shell(raw_cmd, repo_name, raw_settings)
        elif "NEXUS_NETRC" in raw_cmd:
            raw_cmd = (
                "NEXUS_NETRC=$(mktemp); trap 'rm -f \"$NEXUS_NETRC\"' EXIT; "
                "printf 'default login %s password %s\n' \"$NEXUS_USER\" \"$NEXUS_PASS\" > \"$NEXUS_NETRC\"; "
                f"{raw_cmd}"
            )

        sh_line = _format_sh_line(raw_cmd)
        if cred_id:
            return [
                f"withCredentials([usernamePassword(credentialsId: '{_escape_single(cred_id)}', usernameVariable: 'NEXUS_USER', passwordVariable: 'NEXUS_PASS')]) {{",
                f"  {sh_line}",
                "}",
            ]
        return [sh_line]

    raw_cmd = _resolve_inline_command(step, branch_cfg, pipeline_cfg, inline_cmds, nexus_base_url=nexus_base_url)
    sh_line = _format_sh_line(raw_cmd)
    requires_aws = stype in (
        "TerraformInit",
        "TerraformPlan",
        "TerraformApply",
        "TerraformDestroy",
        "CloudFormationValidate",
        "CloudFormationPackage",
        "CloudFormationChangeSet",
        "CloudFormationDeploy",
        "CloudFormationDelete",
    )
    wrapped: List[str] = [sh_line]
    if requires_aws:
        infra_defs = pipeline_cfg.get("infraAwsDefaults") or (pipeline_cfg.get("multibranchConfig") or {}).get("infraAwsDefaults") or {}
        aws_auth_mode = c.get("awsAuthMode") or branch_cfg.get("awsAuthMode") or infra_defs.get("awsAuthMode") or "jenkins_aws_credentials"
        aws_cred_id = _normalize_jenkins_credential_id(
            c.get("awsCredentialsId")
            or branch_cfg.get("awsCredentialsId")
            or infra_defs.get("awsCredentialsId")
            or c.get("awsConnectorRef")
            or branch_cfg.get("awsConnectorRef")
            or infra_defs.get("awsConnectorRef")
        )
        if aws_auth_mode != "iam_instance_role" and aws_cred_id:
            wrapped = [
                f"withCredentials([[$class: 'AmazonWebServicesCredentialsBinding', credentialsId: '{_escape_single(aws_cred_id)}', accessKeyVariable: 'AWS_ACCESS_KEY_ID', secretKeyVariable: 'AWS_SECRET_ACCESS_KEY']]) {{",
                *[f"  {line}" for line in wrapped],
                "}",
            ]

    return wrapped


def generate_jenkinsfile_for_branch(
    pipeline_cfg: Dict[str, Any],
    branch: str,
    version: int = 1,
    nexus_base_url: str = "",
) -> str:
    generated_map = pipeline_cfg.get("generatedJenkinsfiles") or {}
    if isinstance(generated_map, dict) and branch in generated_map:
        pre_rendered = (generated_map[branch] or {}).get("content")
        if isinstance(pre_rendered, str) and "pipeline {" in pre_rendered:
            normalized_pre = _normalize_pre_rendered_jenkinsfile(pre_rendered, nexus_base_url=nexus_base_url)
            validate_jenkinsfile_safety(normalized_pre)
            return normalized_pre

    mb = pipeline_cfg.get("multibranchConfig") or {}
    branch_cfg = (mb.get("branchConfigs") or {}).get(branch) or {}
    stages = branch_cfg.get("stages") or pipeline_cfg.get("stages") or []

    uses_docker = any(
        st_s.get("enabled") is not False and st_s.get("type") in ("DockerBuildAndTag", "ContainerImageBuild", "DockerPush")
        for st in stages
        for st_s in (st.get("steps") or [])
    )
    agent_lines = [
        "  agent {",
        "    kubernetes {",
        "      yaml '''",
        "apiVersion: v1",
        "kind: Pod",
        "spec:",
        "  containers:",
        "    - name: kaniko",
        "      image: gcr.io/kaniko-project/executor:debug",
        "      command:",
        "        - /busybox/sh",
        "        - -c",
        '        - "mkdir -p /bin && ln -sf /busybox/* /bin/ && while true; do /busybox/sleep 3600; done"',
        "      tty: true",
        "'''",
        "    }",
        "  }",
    ] if uses_docker else ["  agent any"]

    active_steps = [
        st_step
        for st in stages
        for st_step in (st.get("steps") or [])
        if st_step.get("enabled") is not False
    ]
    uses_maven = any(
        s.get("type") in ("MavenBuild", "MavenDeployNexus")
        or (s.get("type") == "SonarQubeScan" and (s.get("config") or {}).get("scannerConfig") == "maven")
        for s in active_steps
    )
    sonar_step = next(
        (s for s in active_steps if s.get("type") in ("SonarQubeScan", "QualityGate")),
        None,
    )
    uses_sonar = sonar_step is not None
    tools_block = [
        "",
        "  tools {",
        "    maven 'maven3'",
        "  }",
    ] if uses_maven else []

    env_lines: List[str] = [
        f'    PIPELINE_NAME = "{_escape_double(pipeline_cfg.get("name", "pipeline"))}"',
        f'    TARGET_BRANCH = "{_escape_double(branch)}"',
    ]
    seen_env_keys = {"PIPELINE_NAME", "TARGET_BRANCH"}

    for var in [*(pipeline_cfg.get("variables") or []), *(branch_cfg.get("envVariables") or [])]:
        key = str(var.get("key") or "").strip()
        if not key or key in seen_env_keys:
            continue
        seen_env_keys.add(key)
        if var.get("isSecret"):
            secret_id = _normalize_jenkins_credential_id(var.get("value"))
            env_lines.append(f"    {key} = credentials('{_escape_single(secret_id)}')")
        else:
            env_lines.append(f'    {key} = "{_escape_double(str(var.get("value") or ""))}"')

    if uses_sonar:
        sonar_cred = _normalize_jenkins_credential_id(
            (sonar_step.get("config") or {}).get("credentialsRef"),
            "sonarqube-token",
        )
        if "SONARQUBE_SERVER" not in seen_env_keys:
            env_lines.append('    SONARQUBE_SERVER = "sonar-server"')
        if "SONAR_TOKEN" not in seen_env_keys:
            env_lines.append(f"    SONAR_TOKEN = credentials('{_escape_single(sonar_cred)}')")

    lines: List[str] = [
        "// ============================================================================",
        f"// Auto-Generated Jenkinsfile by DevForge CI/CD SaaS (Config v{version})",
        "// Command Templates: inline-commands.json (Direct Inline CLI Execution)",
        f"// Pipeline: {pipeline_cfg.get('name', 'pipeline')} | Branch: {branch}",
        "// ============================================================================",
        "",
        "pipeline {",
        *agent_lines,
        *tools_block,
        "",
        "  options {",
        "    timestamps()",
        "    disableConcurrentBuilds()",
        "    timeout(time: 60, unit: 'MINUTES')",
        "  }",
        "",
        "  environment {",
        *env_lines,
        "  }",
        "",
        "  stages {",
    ]

    if not stages:
        lines.extend(
            [
                f"    stage('Build { _escape_single(branch) }') {{",
                "      steps {",
                f"        echo 'Executing pipeline on branch {_escape_single(branch)}'",
                "      }",
                "    }",
            ]
        )
    else:
        for st in stages:
            st_name = _escape_single(st.get("name", "Stage"))
            lines.append(f"    stage('{st_name}') {{")
            st_env = [v for v in (st.get("envVariables") or []) if str(v.get("key") or "").strip()]
            if st_env:
                lines.append("      environment {")
                for v in st_env:
                    key = str(v.get("key") or "").strip()
                    if v.get("isSecret"):
                        secret_id = _normalize_jenkins_credential_id(v.get("value"))
                        lines.append(f"        {key} = credentials('{_escape_single(secret_id)}')")
                    else:
                        lines.append(f"        {key} = '{_escape_single(str(v.get('value') or ''))}'")
                lines.append("      }")
            lines.append("      steps {")
            steps = st.get("steps") or []
            if not steps:
                lines.append(f"        echo 'Stage {st_name} has no configured steps'")
            else:
                for step in steps:
                    step_lines = _render_step_lines(step, branch_cfg, pipeline_cfg, nexus_base_url=nexus_base_url)
                    step_env = [v for v in (step.get("envVariables") or []) if str(v.get("key") or "").strip()]
                    if step_env:
                        plain = [v for v in step_env if not v.get("isSecret")]
                        secret = [v for v in step_env if v.get("isSecret")]
                        if plain:
                            pairs = ", ".join(
                                f"'{_escape_single(str(v['key']).strip())}={_escape_single(str(v.get('value') or ''))}'"
                                for v in plain
                            )
                            step_lines = [f"withEnv([{pairs}]) {{", *[f"  {sl}" for sl in step_lines], "}"]
                        if secret:
                            bindings = ", ".join(
                                f"string(credentialsId: '{_escape_single(_normalize_jenkins_credential_id(v.get('value')))}', variable: '{_escape_single(str(v['key']).strip())}')"
                                for v in secret
                            )
                            step_lines = [f"withCredentials([{bindings}]) {{", *[f"  {sl}" for sl in step_lines], "}"]
                    for sl in step_lines:
                        lines.append(f"        {sl}")
            lines.append("      }")
            lines.append("    }")

    lines.extend(
        [
            "  }",
            "",
            "  post {",
            "    always {",
            f'      echo "Completed {_escape_double(pipeline_cfg.get("name", "pipeline"))} on {_escape_double(branch)}"',
            "    }",
            "  }",
            "}",
        ]
    )

    rendered = "\n".join(lines)
    rendered = _rewrite_placeholder_nexus_urls(rendered, nexus_base_url)
    validate_jenkinsfile_safety(rendered)
    return rendered


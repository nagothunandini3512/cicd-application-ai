import {
  ApplicationType,
  ArtifactPublishMethod,
  BranchArtifactPublishConfig,
  BranchBuildConfig,
  BranchBuildTool,
  BranchLanguage,
  DiscoveredBranch,
  ExecutionConfigSnapshot,
  GeneratedJenkinsfileRecord,
  GlobalContainerizationConfig,
  GlobalSecurityConfig,
  InfraAwsDefaults,
  InfraProvider,
  JenkinsChildJob,
  JenkinsMultibranchJob,
  Pipeline,
  PipelineConfigVersion,
  PipelineStage,
  PipelineStep,
  StageTemplate,
} from '../types/cicd';
import { createId, slugifyIdentifier } from '../utils/formatters';
import { generateStepCommandPreview, getInlineCommand } from '../utils/commandGenerator';
import { instantiateStagesFromTemplateFolder } from '../data/stageTemplates';
import { applyInfraDefaultsToStep } from '../data/stepCatalog';

const JENKINS_CREDENTIAL_ID_ALIASES: Record<string, string> = {
  nexus_publish_pwd: 'nexus-credentials',
  nexus_deploy_token: 'nexus-credentials',
  'nexus-credentials-id': 'nexus-credentials',
  nexus_creds: 'nexus-credentials',
  nexus_releases: 'nexus-credentials',
  sonarqube_api_token: 'sonarqube-token',
  sonarqube_token: 'sonarqube-token',
  'sonar-creds': 'sonarqube-token',
  sonarqube_prod: 'sonarqube-token',
  ghcr_push_token: 'harbor-credentials',
  docker_registry_password: 'harbor-credentials',
  harbor_robot_secret: 'harbor-credentials',
  'dockerhub-credentials': 'harbor-credentials',
  dockerhub_registry: 'harbor-credentials',
  docker_ghcr: 'harbor-credentials',
  github_enterprise_pat: 'github-credentials',
  github_pat_org: 'github-credentials',
  'github-creds': 'github-credentials',
};

export function normalizeJenkinsCredentialId(raw?: string, fallback = ''): string {
  const cleaned = (raw || '')
    .replace(/^<\+secrets\.getValue\("([^"]+)"\)>$/, '$1')
    .trim();
  if (!cleaned) return fallback;
  return JENKINS_CREDENTIAL_ID_ALIASES[cleaned] || cleaned;
}

export function getBuildFileForTool(
  language: BranchLanguage,
  buildTool: BranchBuildTool
): string {
  if (language === 'Java') {
    return buildTool === 'Gradle' ? 'build.gradle.kts' : 'pom.xml';
  }
  if (language === 'Python') {
    return buildTool === 'Poetry' ? 'pyproject.toml' : 'requirements.txt';
  }
  return 'package.json';
}

export function sanitizeBranchSlug(branch: string): string {
  return (
    branch
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'branch'
  );
}

export function computeContentHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function getBuildToolsForLanguage(language: BranchLanguage): BranchBuildTool[] {
  switch (language) {
    case 'Java':
      return ['Maven', 'Gradle'];
    case 'Python':
      return ['pip', 'Poetry'];
    case 'Node.js':
      return ['npm', 'yarn'];
  }
}

export function getRuntimeVersionsForLanguage(language: BranchLanguage): string[] {
  switch (language) {
    case 'Java':
      return ['21', '17', '11'];
    case 'Python':
      return ['3.12', '3.11', '3.10'];
    case 'Node.js':
      return ['22', '20', '18'];
  }
}

export function getPublishMethodForTool(
  language: BranchLanguage,
  buildTool: BranchBuildTool
): ArtifactPublishMethod {
  if (language === 'Java') {
    return buildTool === 'Gradle' ? 'GradlePublishNexus' : 'MavenDeployNexus';
  }
  if (language === 'Python') {
    return 'PythonPublishNexus';
  }
  return 'NpmPublishNexus';
}

export function getPublishMethodLabel(method: ArtifactPublishMethod): string {
  switch (method) {
    case 'MavenDeployNexus':
      return 'Maven Deploy to Nexus';
    case 'GradlePublishNexus':
      return 'Gradle Publish to Nexus';
    case 'PythonPublishNexus':
      return 'Publish Python package to Nexus (PyPI)';
    case 'NpmPublishNexus':
      return 'Publish npm package to Nexus';
  }
}

export function computeBranchDockerTag(
  branch: string,
  tagStrategy: GlobalContainerizationConfig['tagStrategy']
): string {
  const slug = sanitizeBranchSlug(branch);
  switch (tagStrategy) {
    case 'BranchAndBuild':
      return `${slug}-\${BUILD_NUMBER}`;
    case 'CommitShortSha':
      return `${slug}-\${GIT_COMMIT_SHORT}`;
    case 'BranchLatest':
    default:
      return `${slug}-latest`;
  }
}

export function getDefaultsForLanguageTool(
  language: BranchLanguage,
  buildTool: BranchBuildTool,
  branch: string,
  repoBaseName = 'service-app',
  tagStrategy: GlobalContainerizationConfig['tagStrategy'] = 'BranchAndBuild'
): Pick<
  BranchBuildConfig,
  | 'runtimeVersion'
  | 'buildCommand'
  | 'testCommand'
  | 'workingDirectory'
  | 'deploymentEnvironment'
  | 'dockerImageTag'
  | 'artifactPublishing'
> {
  const env =
    branch === 'main'
      ? 'Production US-East'
      : branch.startsWith('release/')
      ? 'Staging EU-West'
      : 'Dev Integration';

  const publishMethod = getPublishMethodForTool(language, buildTool);
  const slug = sanitizeBranchSlug(branch);

  if (language === 'Java') {
    const isGradle = buildTool === 'Gradle';
    return {
      runtimeVersion: '21',
      buildCommand: isGradle ? './gradlew clean build -x test' : 'mvn -B clean package -DskipTests',
      testCommand: isGradle ? './gradlew test' : 'mvn -B test',
      workingDirectory: '.',
      deploymentEnvironment: env,
      dockerImageTag: computeBranchDockerTag(branch, tagStrategy),
      artifactPublishing: {
        enabled: branch === 'main' || branch === 'develop' || branch.startsWith('release/'),
        method: publishMethod,
        connectorRef: 'nexus_releases',
        repositoryName: branch === 'main' ? 'maven-releases' : 'maven-snapshots',
        groupId: 'com.acme.platform',
        artifactId: repoBaseName,
        version: branch === 'main' ? '1.0.0' : `1.0.0-${slug}-SNAPSHOT`,
        packaging: 'JAR',
        credentialsRef: '<+secrets.getValue("nexus-credentials")>',
      },
    };
  }

  if (language === 'Python') {
    const isPoetry = buildTool === 'Poetry';
    return {
      runtimeVersion: '3.12',
      buildCommand: isPoetry
        ? 'poetry install --no-interaction && poetry build'
        : 'pip install -r requirements.txt && python -m build',
      testCommand: isPoetry ? 'poetry run pytest -v' : 'pytest -v',
      workingDirectory: '.',
      deploymentEnvironment: env,
      dockerImageTag: computeBranchDockerTag(branch, tagStrategy),
      artifactPublishing: {
        enabled: false,
        method: 'PythonPublishNexus',
        connectorRef: 'nexus_releases',
        repositoryName: 'pypi-internal',
        artifactId: repoBaseName.replace(/-/g, '_'),
        version: branch === 'main' ? '1.0.0' : '0.1.0.dev0',
        packaging: 'WHL',
        credentialsRef: '<+secrets.getValue("nexus-credentials")>',
      },
    };
  }

  const isYarn = buildTool === 'yarn';
  return {
    runtimeVersion: '20',
    buildCommand: isYarn ? 'yarn install --frozen-lockfile && yarn build' : 'npm ci && npm run build',
    testCommand: isYarn ? 'yarn test --watchAll=false' : 'npm test -- --watchAll=false',
    workingDirectory: '.',
    deploymentEnvironment: env,
    dockerImageTag: computeBranchDockerTag(branch, tagStrategy),
    artifactPublishing: {
      enabled: branch.startsWith('release/'),
      method: 'NpmPublishNexus',
      connectorRef: 'nexus_releases',
      repositoryName: 'npm-internal',
      artifactId: `@acme/${repoBaseName}`,
      version: branch === 'main' ? '1.0.0' : `1.0.0-${slug}.0`,
      packaging: 'TGZ',
      credentialsRef: '<+secrets.getValue("nexus-credentials")>',
    },
  };
}

export function createDefaultGlobalSecurity(projectPrefix: string): GlobalSecurityConfig {
  return {
    sonarQubeScan: true,
    sonarQubeConnectorRef: 'sonarqube_prod',
    sonarQubeProjectKeyPrefix: projectPrefix || 'acme-service',
    sonarQubeQualityGate: true,
    trivyFsScan: true,
    trivyFsTarget: '.',
    trivyFsReportName: 'trivy-fs-report.html',
    trivyImageScan: true,
    trivyImageReportName: 'trivy-image-report.html',
  };
}

export function createDefaultContainerization(imageName: string): GlobalContainerizationConfig {
  const safeName = slugifyIdentifier(imageName || 'app-service').replace(/_/g, '-');
  return {
    enableDockerBuildAndTag: true,
    enableDockerPush: true,
    dockerfilePath: 'Dockerfile',
    imageName: safeName,
    tagStrategy: 'BranchAndBuild',
    registryConnectorRef: 'dockerhub_registry',
    registryUrl: 'registry.acme-cloud.io',
    repository: `platform/${safeName}`,
    credentialsRef: '<+secrets.getValue("harbor-credentials")>',
  };
}

export function createBranchBuildConfigFromDiscovered(
  branch: DiscoveredBranch,
  defaultJenkinsfilePath: string,
  repoBaseName: string,
  globalSecurity: GlobalSecurityConfig,
  containerization: GlobalContainerizationConfig,
  infraContext?: {
    applicationType?: ApplicationType;
    infraProvider?: InfraProvider;
    awsDefaults?: InfraAwsDefaults;
  }
): BranchBuildConfig {
  const defaults = getDefaultsForLanguageTool(
    branch.detectedLanguage,
    branch.detectedBuildTool,
    branch.name,
    repoBaseName,
    containerization.tagStrategy
  );

  if (infraContext?.applicationType === 'Infrastructure') {
    const prov: InfraProvider =
      infraContext.infraProvider || branch.detectedInfraProvider || 'Terraform';
    const awsDefs = infraContext.awsDefaults;
    const isMain = branch.name === 'main' || branch.name === 'master';
    const isStaging = branch.name === 'staging' || branch.name.startsWith('release/');
    const defaultWorkDir =
      awsDefs?.workingDirectory?.trim() ||
      (prov === 'CloudFormation'
        ? isMain
          ? 'infra/prod'
          : isStaging
          ? 'infra/staging'
          : 'infra/dev'
        : isMain
        ? 'terraform/prod'
        : isStaging
        ? 'terraform/staging'
        : 'terraform/dev');
    const awsRegion = awsDefs?.awsRegion?.trim() || 'us-east-1';
    const varFile = awsDefs?.varFile !== undefined ? awsDefs.varFile : 'terraform.tfvars';
    const varFileMode = awsDefs?.varFileMode || 'if-available';
    const detectedFile =
      branch.detectedIacFiles ||
      branch.detectedBuildFile ||
      (prov === 'CloudFormation' ? `${defaultWorkDir}/template.yaml` : `${defaultWorkDir}/main.tf`);

    return {
      branch: branch.name,
      detectedBuildFile: detectedFile,
      language: branch.detectedLanguage,
      buildTool: branch.detectedBuildTool,
      runtimeVersion: prov === 'CloudFormation' ? 'CFN CLI' : 'Terraform 1.9',
      buildCommand:
        prov === 'CloudFormation'
          ? `aws cloudformation validate-template --template-body file://${detectedFile}`
          : `terraform -chdir=${defaultWorkDir} plan`,
      testCommand:
        prov === 'CloudFormation' ? 'cfn-lint template.yaml' : 'tfsec .',
      workingDirectory: defaultWorkDir,
      deploymentEnvironment: isMain ? 'Production' : isStaging ? 'Staging' : 'Dev Integration',
      envVariables: [
        { key: 'TF_ENV', value: isMain ? 'production' : isStaging ? 'staging' : 'dev' },
        { key: 'AWS_DEFAULT_REGION', value: awsRegion },
      ],
      jenkinsfilePath: branch.jenkinsfilePath || defaultJenkinsfilePath || 'Jenkinsfile',
      overwriteConfirmed: branch.overwriteConfirmed || false,
      dockerImageTag: defaults.dockerImageTag,
      infraProvider: prov,
      awsAuthMode: awsDefs?.awsAuthMode || 'jenkins_aws_credentials',
      awsConnectorRef: awsDefs?.awsConnectorRef,
      awsCredentialsId: awsDefs?.awsCredentialsId,
      awsRegion,
      varFileMode,
      varFile,
      securityOverride: {
        enabled: false,
        sonarQubeScan: false,
        sonarQubeQualityGate: false,
        trivyFsScan: false,
        trivyFsTarget: '.',
        trivyFsReportName: 'trivy-fs-report.html',
        trivyImageScan: false,
        trivyImageTarget: '',
        trivyImageReportName: 'trivy-image-report.html',
      },
      artifactPublishing: {
        ...defaults.artifactPublishing,
        enabled: false,
      },
      stages: [],
      nodes: [],
    };
  }

  return {
    branch: branch.name,
    detectedBuildFile:
      branch.detectedBuildFile ||
      getBuildFileForTool(branch.detectedLanguage, branch.detectedBuildTool),
    language: branch.detectedLanguage,
    buildTool: branch.detectedBuildTool,
    runtimeVersion: branch.detectedRuntime || defaults.runtimeVersion,
    buildCommand: defaults.buildCommand,
    testCommand: defaults.testCommand,
    workingDirectory: defaults.workingDirectory,
    deploymentEnvironment: defaults.deploymentEnvironment,
    envVariables: [
      { key: 'APP_ENV', value: branch.name === 'main' ? 'production' : 'non-prod' },
    ],
    jenkinsfilePath: branch.jenkinsfilePath || defaultJenkinsfilePath || 'Jenkinsfile',
    overwriteConfirmed: branch.overwriteConfirmed || false,
    dockerImageTag: defaults.dockerImageTag,
    securityOverride: {
      enabled: false,
      sonarQubeScan: globalSecurity.sonarQubeScan,
      sonarQubeQualityGate: globalSecurity.sonarQubeQualityGate,
      trivyFsScan: globalSecurity.trivyFsScan,
      trivyFsTarget: globalSecurity.trivyFsTarget,
      trivyFsReportName: globalSecurity.trivyFsReportName,
      trivyImageScan: globalSecurity.trivyImageScan,
      trivyImageTarget: `${containerization.registryUrl}/${containerization.repository}:${defaults.dockerImageTag}`,
      trivyImageReportName: globalSecurity.trivyImageReportName,
    },
    artifactPublishing: defaults.artifactPublishing,
    stages: [],
    nodes: [],
  };
}

export function scanRepositoryBranches(
  provider: 'GitHub' | 'GitLab' | 'Bitbucket',
  repoUrl: string,
  defaultJenkinsfilePath = 'Jenkinsfile',
  options?: {
    applicationType?: ApplicationType;
    infraProvider?: InfraProvider;
    workingDirectory?: string;
    varFile?: string;
  }
): DiscoveredBranch[] {
  const cleanUrl = repoUrl.trim().toLowerCase();
  const now = Date.now();
  const ago = (mins: number) => new Date(now - mins * 60_000).toISOString();

  const authorPool =
    provider === 'GitLab'
      ? ['Marcus Vance', 'Priya Nair', 'Elena Rostova']
      : ['Elena Rostova', 'Devon Brooks', 'Nandini Rao'];

  if (options?.applicationType === 'Infrastructure') {
    const prov: InfraProvider = options.infraProvider || 'Terraform';
    const isCfn = prov === 'CloudFormation';
    const baseDir = (options.workingDirectory?.trim() || (isCfn ? 'infra' : 'terraform/prod')).replace(/\/+$/, '');
    const tfVarsLabel = options.varFile?.trim() || 'terraform.tfvars';

    const iacMain = isCfn ? `${baseDir}/template.yaml` : `${baseDir}/main.tf`;
    const iacStaging = isCfn ? 'infra/staging/template.yaml' : 'terraform/staging/main.tf';
    const iacDev = isCfn ? 'infra/dev/template.yaml' : 'terraform/dev/main.tf';
    const iacMod = isCfn ? 'infra/modules/vpc.yaml' : 'modules/vpc/main.tf';
    const iacEks = isCfn ? 'infra/eks/cluster.yaml' : 'terraform/eks/main.tf';
    const iacIam = isCfn ? 'infra/iam/policies.yaml' : 'terraform/iam/main.tf';
    const runtimeLabel = isCfn ? 'CFN' : tfVarsLabel ? `HCL · ${tfVarsLabel}` : 'HCL';

    return [
      {
        name: 'main',
        lastCommit: '9a4f12c8d30e',
        lastAuthor: authorPool[0],
        updatedAt: ago(18),
        hasExistingJenkinsfile: false,
        jenkinsfilePath: defaultJenkinsfilePath || 'Jenkinsfile',
        detectedBuildFile: iacMain,
        detectedLanguage: 'Java',
        detectedBuildTool: 'Maven',
        detectedRuntime: runtimeLabel,
        detectedInfraProvider: prov,
        detectedIacFiles: iacMain,
      },
      {
        name: 'staging',
        lastCommit: '4e18b7a2c901',
        lastAuthor: authorPool[1],
        updatedAt: ago(75),
        hasExistingJenkinsfile: true,
        overwriteConfirmed: false,
        jenkinsfilePath: defaultJenkinsfilePath || 'Jenkinsfile',
        detectedBuildFile: iacStaging,
        detectedLanguage: 'Java',
        detectedBuildTool: 'Maven',
        detectedRuntime: runtimeLabel,
        detectedInfraProvider: prov,
        detectedIacFiles: iacStaging,
      },
      {
        name: 'develop',
        lastCommit: '7c220fa918bb',
        lastAuthor: authorPool[2],
        updatedAt: ago(190),
        hasExistingJenkinsfile: false,
        jenkinsfilePath: defaultJenkinsfilePath || 'Jenkinsfile',
        detectedBuildFile: iacDev,
        detectedLanguage: 'Java',
        detectedBuildTool: 'Maven',
        detectedRuntime: runtimeLabel,
        detectedInfraProvider: prov,
        detectedIacFiles: iacDev,
      },
      {
        name: 'feature/vpc-module',
        lastCommit: 'b3910e447d10',
        lastAuthor: authorPool[0],
        updatedAt: ago(320),
        hasExistingJenkinsfile: false,
        jenkinsfilePath: defaultJenkinsfilePath || 'Jenkinsfile',
        detectedBuildFile: iacMod,
        detectedLanguage: 'Java',
        detectedBuildTool: 'Maven',
        detectedRuntime: runtimeLabel,
        detectedInfraProvider: prov,
        detectedIacFiles: iacMod,
      },
      {
        name: 'feature/eks-cluster',
        lastCommit: 'd021ff781a44',
        lastAuthor: authorPool[1],
        updatedAt: ago(680),
        hasExistingJenkinsfile: false,
        jenkinsfilePath: defaultJenkinsfilePath || 'Jenkinsfile',
        detectedBuildFile: iacEks,
        detectedLanguage: 'Java',
        detectedBuildTool: 'Maven',
        detectedRuntime: runtimeLabel,
        detectedInfraProvider: prov,
        detectedIacFiles: iacEks,
      },
      {
        name: 'hotfix/iam-policy',
        lastCommit: '1f88a90c3e71',
        lastAuthor: authorPool[2],
        updatedAt: ago(1420),
        hasExistingJenkinsfile: false,
        jenkinsfilePath: defaultJenkinsfilePath || 'Jenkinsfile',
        detectedBuildFile: iacIam,
        detectedLanguage: 'Java',
        detectedBuildTool: 'Maven',
        detectedRuntime: runtimeLabel,
        detectedInfraProvider: prov,
        detectedIacFiles: iacIam,
      },
    ];
  }

  const isPythonHeavy = cleanUrl.includes('ml') || cleanUrl.includes('fraud') || cleanUrl.includes('python');
  const isNodeHeavy = cleanUrl.includes('web') || cleanUrl.includes('frontend') || cleanUrl.includes('ui');

  const primaryLang: BranchLanguage = isPythonHeavy ? 'Python' : isNodeHeavy ? 'Node.js' : 'Java';
  const primaryTool: BranchBuildTool = isPythonHeavy
    ? 'Poetry'
    : isNodeHeavy
    ? 'npm'
    : 'Maven';
  const primaryRuntime = isPythonHeavy ? '3.12' : isNodeHeavy ? '20' : '21';
  const primaryFile = getBuildFileForTool(primaryLang, primaryTool);

  return [
    {
      name: 'main',
      lastCommit: '9a4f12c8d30e',
      lastAuthor: authorPool[0],
      updatedAt: ago(18),
      hasExistingJenkinsfile: false,
      jenkinsfilePath: defaultJenkinsfilePath || 'Jenkinsfile',
      detectedBuildFile: primaryFile,
      detectedLanguage: primaryLang,
      detectedBuildTool: primaryTool,
      detectedRuntime: primaryRuntime,
    },
    {
      name: 'develop',
      lastCommit: '4e18b7a2c901',
      lastAuthor: authorPool[1],
      updatedAt: ago(75),
      hasExistingJenkinsfile: true, // Demonstrates safe conflict-handling prompt on pre-existing Jenkinsfile
      overwriteConfirmed: false,
      jenkinsfilePath: defaultJenkinsfilePath || 'Jenkinsfile',
      detectedBuildFile: 'build.gradle.kts',
      detectedLanguage: 'Java',
      detectedBuildTool: 'Gradle',
      detectedRuntime: '21',
    },
    {
      name: 'feature/login',
      lastCommit: '7c220fa918bb',
      lastAuthor: authorPool[2],
      updatedAt: ago(190),
      hasExistingJenkinsfile: false,
      jenkinsfilePath: defaultJenkinsfilePath || 'Jenkinsfile',
      detectedBuildFile: 'requirements.txt',
      detectedLanguage: 'Python',
      detectedBuildTool: 'pip',
      detectedRuntime: '3.11',
    },
    {
      name: 'feature/payment',
      lastCommit: 'b3910e447d10',
      lastAuthor: authorPool[0],
      updatedAt: ago(320),
      hasExistingJenkinsfile: false,
      jenkinsfilePath: defaultJenkinsfilePath || 'Jenkinsfile',
      detectedBuildFile: 'pom.xml',
      detectedLanguage: 'Java',
      detectedBuildTool: 'Maven',
      detectedRuntime: '21',
    },
    {
      name: 'release/1.0',
      lastCommit: 'd021ff781a44',
      lastAuthor: authorPool[1],
      updatedAt: ago(680),
      hasExistingJenkinsfile: false,
      jenkinsfilePath: defaultJenkinsfilePath || 'Jenkinsfile',
      detectedBuildFile: 'package.json',
      detectedLanguage: 'Node.js',
      detectedBuildTool: 'npm',
      detectedRuntime: '20',
    },
    {
      name: 'hotfix/auth-patch',
      lastCommit: '1f88a90c3e71',
      lastAuthor: authorPool[2],
      updatedAt: ago(1420),
      hasExistingJenkinsfile: false,
      jenkinsfilePath: defaultJenkinsfilePath || 'Jenkinsfile',
      detectedBuildFile: primaryFile,
      detectedLanguage: primaryLang,
      detectedBuildTool: primaryTool,
      detectedRuntime: primaryRuntime,
    },
  ];
}

export function matchesGlobPattern(branchName: string, patternExpr: string): boolean {
  const trimmed = patternExpr.trim();
  if (!trimmed) return false;
  const tokens = trimmed
    .split(/[,\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  return tokens.some((token) => {
    const escaped = token
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.');
    const regex = new RegExp(`^${escaped}$`, 'i');
    return regex.test(branchName);
  });
}

export function filterBranchesByPatterns(
  branches: DiscoveredBranch[],
  includePattern: string,
  excludePattern: string
): DiscoveredBranch[] {
  return branches.filter((b) => {
    const included = includePattern.trim()
      ? matchesGlobPattern(b.name, includePattern)
      : true;
    const excluded = excludePattern.trim()
      ? matchesGlobPattern(b.name, excludePattern)
      : false;
    return included && !excluded;
  });
}

function escapeGroovySingle(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function escapeGroovyDouble(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function formatGroovyString(val: string): string {
  return val.includes('${') ? `"${escapeGroovyDouble(val)}"` : `'${escapeGroovySingle(val)}'`;
}

function formatGroovyEnvValue(val: string): string {
  const isMultiline = val.includes('\n');
  const hasJenkinsInterpolation = /\$\{[A-Za-z0-9_.]+\}/.test(val);
  if (isMultiline) {
    if (hasJenkinsInterpolation) {
      const escaped = val
        .replace(/\\/g, '\\\\')
        .replace(/"""/g, '\\"\\"\\"')
        .replace(/\$(?!\{[A-Za-z0-9_.]+\})/g, '\\$');
      return `"""${escaped}"""`;
    }
    const escaped = val.replace(/\\/g, '\\\\').replace(/'''/g, "\\'\\'\\'");
    return `'''${escaped}'''`;
  }
  if (hasJenkinsInterpolation) {
    const escaped = val
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\$(?!\{[A-Za-z0-9_.]+\})/g, '\\$');
    return `"${escaped}"`;
  }
  return `'${escapeGroovySingle(val)}'`;
}

function toStepCommandEnvName(stepType: string, usedNames: Set<string>): string {
  const base = stepType
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .toUpperCase();
  const primary = `${base}_CMD`;
  if (!usedNames.has(primary)) {
    usedNames.add(primary);
    return primary;
  }
  let idx = 2;
  while (usedNames.has(`${base}_${idx}_CMD`)) {
    idx += 1;
  }
  const unique = `${base}_${idx}_CMD`;
  usedNames.add(unique);
  return unique;
}

interface DockerEnvDefaults {
  imageName: string;
  imageTag: string;
  harborUrl: string;
  harborCredentials: string;
}

function renderStepGroovyLines(
  step: PipelineStep,
  branchCfg?: BranchBuildConfig,
  pipeline?: Pipeline,
  setupToolsInStage?: Set<string>,
  dockerDefaults?: DockerEnvDefaults | null,
  registerCommandEnv?: (stepType: string, commandValue: string) => string,
  registerStageEnv?: (key: string, value: string) => void
): string[] {
  if (!step.enabled) {
    return [`// Step "${step.name}" is disabled`];
  }

  const c = step.config;
  const mb = pipeline?.multibranchConfig;
  const preview = generateStepCommandPreview(step);

  const formatInlineSh = (cmd: string): string => {
    const trimmed = cmd.trim();
    if (trimmed.includes('\n')) {
      return `sh '''\n${trimmed}\n'''`;
    }
    if (/\$\{[A-Za-z0-9_.]+\}/.test(trimmed)) {
      const escaped = trimmed
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/\$(?!\{[A-Za-z0-9_.]+\})/g, '\\$');
      return `sh "${escaped}"`;
    }
    return `sh '${escapeGroovySingle(trimmed)}'`;
  };

  if (step.type === 'GradleBuild' || step.type === 'YarnInstall') {
    const dir =
      (c.workingDirectory && c.workingDirectory.trim() !== '.' ? c.workingDirectory.trim() : '') ||
      branchCfg?.workingDirectory ||
      '.';
    const resolvedCommand =
      getInlineCommand(step).trim() || branchCfg?.buildCommand || preview.command;
    const execLine = formatInlineSh(resolvedCommand);
    if (dir !== '.') {
      return [`dir('${escapeGroovySingle(dir)}') {`, `  ${execLine}`, '}'];
    }
    return [execLine];
  }

  if (step.type === 'TrivyFSScan' || step.type === 'TrivyImageScan') {
    const scanType = c.scanType || (step.type === 'TrivyImageScan' ? 'image' : 'fs');
    const secOverride = branchCfg?.securityOverride.enabled ? branchCfg.securityOverride : null;
    const globalSec = mb?.globalSecurity;
    if (scanType === 'fs') {
      const enabled = secOverride ? secOverride.trivyFsScan : globalSec?.trivyFsScan ?? true;
      if (!enabled) return [`// Trivy FS Scan skipped for branch ${branchCfg?.branch || ''}`];
    } else {
      const enabled = secOverride ? secOverride.trivyImageScan : globalSec?.trivyImageScan ?? true;
      if (!enabled) return [`// Trivy Image Scan skipped for branch ${branchCfg?.branch || ''}`];
    }
    const target = c.target || '.';
    const report = c.reportName || `trivy-${scanType}-report.html`;
    const jsonReport = `trivy-${scanType}-report.json`;
    const sevFlag = c.severityThreshold ? `--severity ${c.severityThreshold}` : '';
    const exitFlag = c.failOnCritical ? '--exit-code 1' : '';
    const primaryCmd = getInlineCommand(step).trim() || `trivy ${scanType} --format table -o ${report} ${target}`;
    const jsonCmd = `trivy ${scanType} --format json --output ${jsonReport} ${sevFlag} ${exitFlag} ${target}`.replace(/\s{2,}/g, ' ').trim();
    return [
      "container('trivy') {",
      `  ${formatInlineSh(primaryCmd)}`,
      `  ${formatInlineSh(jsonCmd)}`,
      '}',
      `archiveArtifacts artifacts: '${escapeGroovySingle(jsonReport)},${escapeGroovySingle(report)}', allowEmptyArchive: true`,
    ];
  }

  if (step.type === 'SonarQubeScan') {
    const secOverride = branchCfg?.securityOverride.enabled ? branchCfg.securityOverride : null;
    if (secOverride && !secOverride.sonarQubeScan) {
      return [`// SonarQube Scan skipped by branch override`];
    }
    const projectKey =
      c.projectKey ||
      (mb
        ? `${mb.globalSecurity.sonarQubeProjectKeyPrefix}-${sanitizeBranchSlug(branchCfg?.branch || 'main')}`
        : pipeline?.identifier || 'service-key');
    const projectName = c.projectName || pipeline?.name || projectKey;
    const inlineCmd = getInlineCommand({
      ...step,
      config: {
        ...c,
        projectKey,
        projectName,
        sourceDirectory: c.sourceDirectory || 'src/',
      },
    }).trim();
    const runner = c.scannerConfig || 'sonar-scanner';
    const shLine = `sh '${escapeGroovySingle(inlineCmd)}'`;
    const innerLines =
      runner === 'sonar-scanner'
        ? [
            `withSonarQubeEnv('sonar-server') {`,
            `  withEnv(["PATH+SONAR=\${tool 'SonarScanner'}/bin"]) {`,
            `    ${shLine}`,
            `  }`,
            `}`,
          ]
        : [
            `withSonarQubeEnv('sonar-server') {`,
            `  ${shLine}`,
            `}`,
          ];
    const dir =
      (c.workingDirectory && c.workingDirectory.trim() !== '.' ? c.workingDirectory.trim() : '') ||
      branchCfg?.workingDirectory ||
      '.';
    if (dir !== '.') {
      return [`dir('${escapeGroovySingle(dir)}') {`, ...innerLines.map((l) => `  ${l}`), '}'];
    }
    return innerLines;
  }

  if (step.type === 'QualityGate') {
    const secOverride = branchCfg?.securityOverride.enabled ? branchCfg.securityOverride : null;
    if (secOverride && !secOverride.sonarQubeQualityGate) {
      return [`// SonarQube Quality Gate skipped by branch override`];
    }
    const rawTimeout = String(c.qualityGateTimeout || '5m').trim();
    const timeoutMins = parseInt(rawTimeout, 10) || 5;
    const inlineCmd = getInlineCommand(step).trim() || `waitForQualityGate abortPipeline: ${c.failOnQualityGateError !== false}`;
    return [
      `timeout(time: ${timeoutMins}, unit: 'MINUTES') {`,
      `  ${inlineCmd}`,
      `}`,
    ];
  }

  if (
    step.type === 'MavenDeployNexus' ||
    step.type === 'NodePublish' ||
    step.type === 'GradlePublishNexus' ||
    step.type === 'PythonPublish' ||
    step.type === 'UploadGenericArtifact' ||
    step.type === 'DownloadGenericArtifact'
  ) {
    const pub = branchCfg?.artifactPublishing;
    if (
      branchCfg &&
      pub &&
      !pub.enabled &&
      !c.nexusRepo &&
      step.type !== 'UploadGenericArtifact' &&
      step.type !== 'DownloadGenericArtifact'
    ) {
      return [`echo 'Artifact publishing disabled for branch ${escapeGroovySingle(branchCfg.branch)}'`];
    }
    const publishCmd = getInlineCommand(step, [], pub);
    const credId = normalizeJenkinsCredentialId(
      c.uploadCredentialsRef || c.repoCredentialsRef || pub?.credentialsRef,
      'nexus-credentials'
    );

    let finalCmd = publishCmd;
    if (step.type === 'MavenDeployNexus') {
      const rawSettings = (c.mavenSettingsXml || '').trim();
      const usesGeneratedSettings =
        !rawSettings || rawSettings === 'settings.xml' || rawSettings === 'nexus-config';
      if (usesGeneratedSettings) {
        const repoId = (c.nexusRepo?.trim() || 'maven-releases').replace(/[^A-Za-z0-9_.-]/g, '');
        const serverIds = Array.from(new Set(['maven-releases', 'maven-snapshots', repoId].filter(Boolean)));
        const serversXml = serverIds
          .map(
            (id) =>
              `<server><id>${id}</id><username>\${env.NEXUS_USER}</username><password>\${env.NEXUS_PASS}</password></server>`
          )
          .join('');
        const settingsXmlPayload = `<settings><servers>${serversXml}</servers></settings>`;
        const mvnCmdWithSettings = publishCmd.replace(/^mvn\b/, 'mvn -s "$MAVEN_SETTINGS"');
        const createTemp = `MAVEN_SETTINGS=$(mktemp); trap 'rm -f "$MAVEN_SETTINGS"' EXIT; printf '%s\\n' '${settingsXmlPayload}' > "$MAVEN_SETTINGS"`;
        finalCmd =
          rawSettings === 'settings.xml'
            ? `if [ -f "settings.xml" ]; then MAVEN_SETTINGS="settings.xml"; else ${createTemp}; fi; ${mvnCmdWithSettings}`
            : `${createTemp}; ${mvnCmdWithSettings}`;
      }
    } else if (publishCmd.includes('NEXUS_NETRC')) {
      finalCmd = `NEXUS_NETRC=$(mktemp); trap 'rm -f "$NEXUS_NETRC"' EXIT; printf 'default login %s password %s\\n' "$NEXUS_USER" "$NEXUS_PASS" > "$NEXUS_NETRC"; ${publishCmd}`;
    }

    const formatNexusSh = (cmd: string): string => {
      const trimmed = cmd.trim();
      const withoutEnvTokens = trimmed.replace(/\$\{env\.(?:NEXUS_USER|NEXUS_PASS)\}/g, '');
      if (/\$\{[A-Za-z0-9_.]+\}/.test(withoutEnvTokens)) {
        const escaped = trimmed
          .replace(/\\/g, '\\\\')
          .replace(/"/g, '\\"')
          .replace(/\$\{env\.(NEXUS_USER|NEXUS_PASS)\}/g, '\\${env.$1}')
          .replace(/\$(?!\\?\{[A-Za-z0-9_.]+\})/g, '\\$');
        return `sh "${escaped}"`;
      }
      return `sh '${escapeGroovySingle(trimmed)}'`;
    };

    const execLine = formatNexusSh(finalCmd);
    if (credId) {
      return [
        `withCredentials([usernamePassword(credentialsId: '${escapeGroovySingle(credId)}', usernameVariable: 'NEXUS_USER', passwordVariable: 'NEXUS_PASS')]) {`,
        `  ${execLine}`,
        '}',
      ];
    }
    return [execLine];
  }

  if (step.type === 'DockerBuildAndTag' || step.type === 'ContainerImageBuild') {
    const cont = mb?.containerization;
    if (cont && !cont.enableDockerBuildAndTag && !c.imageName) {
      return [`echo 'Docker Build & Tag skipped by pipeline configuration'`];
    }
    const imgName = c.imageName || cont?.imageName || pipeline?.identifier || 'app-image';
    const imgTag = c.imageTag || branchCfg?.dockerImageTag || '${BUILD_NUMBER}';
    const dockerfile = c.dockerfilePath?.trim() || 'Dockerfile';
    const context = c.buildContext?.trim() || '.';
    const hasPushStep = (pipeline?.stages || []).some((st) =>
      (st.steps || []).some((s) => s.enabled !== false && s.type === 'DockerPush')
    ) || (branchCfg?.stages || []).some((st) =>
      (st.steps || []).some((s) => s.enabled !== false && s.type === 'DockerPush')
    );
    if (hasPushStep) {
      return [
        `echo 'Kaniko build configured: ${escapeGroovySingle(imgName)}:${escapeGroovySingle(imgTag)} (dockerfile=${escapeGroovySingle(dockerfile)}, context=${escapeGroovySingle(context)}) — executed in Docker Push step'`,
      ];
    }
    const buildCmd = `/kaniko/executor --dockerfile=${dockerfile} --context=${context} --destination=${imgName}:${imgTag} --no-push`;
    return [
      `container('kaniko') {`,
      `  sh '${escapeGroovySingle(buildCmd)}'`,
      `}`,
    ];
  }

  if (step.type === 'DockerPush') {
    const cont = mb?.containerization;
    if (cont && !cont.enableDockerPush && !c.registryUrl && !c.imageName) {
      return [`echo 'Docker Push skipped by pipeline configuration'`];
    }
    const regUrl = (c.registryUrl || cont?.registryUrl || 'docker.io')
      .replace(/^https?:\/\//, '')
      .replace(/\/+$/, '');
    const customRepo = c.repository && c.repository !== 'myapp' ? c.repository : '';
    const repo = customRepo || c.imageName || cont?.repository || pipeline?.identifier || 'platform/app';
    const imgTag = c.imageTag || branchCfg?.dockerImageTag || '${BUILD_NUMBER}';
    const credId = (c.credentialsRef || cont?.credentialsRef || 'harbor-credentials')
      .replace(/^<\+secrets\.getValue\("([^"]+)"\)>$/, '$1');
    const allBranchSteps = [
      ...(pipeline?.stages || []).flatMap((st) => st.steps || []),
      ...(branchCfg?.stages || []).flatMap((st) => st.steps || []),
    ];
    const buildStepCfg = allBranchSteps.find(
      (s) => s.enabled !== false && (s.type === 'DockerBuildAndTag' || s.type === 'ContainerImageBuild')
    )?.config;
    const mergedCfg = {
      ...buildStepCfg,
      ...c,
      registryUrl: regUrl,
      repository: repo,
      imageName: repo,
      imageTag: imgTag,
    };
    const kanikoCmd = getInlineCommand({ ...step, config: mergedCfg }).trim();
    return [
      `container('kaniko') {`,
      `  withCredentials([usernamePassword(credentialsId: '${escapeGroovySingle(credId)}', usernameVariable: 'DOCKER_USER', passwordVariable: 'DOCKER_PASS')]) {`,
      `    sh '''`,
      `      mkdir -p /kaniko/.docker`,
      `      AUTH=$(printf '%s:%s' "$DOCKER_USER" "$DOCKER_PASS" | base64 | tr -d '\\n')`,
      `      printf '{"auths":{"%s":{"auth":"%s"}}}\\n' "${escapeGroovySingle(regUrl)}" "$AUTH" > /kaniko/.docker/config.json`,
      `      ${escapeGroovySingle(kanikoCmd)}`,
      `    '''`,
      `  }`,
      `}`,
    ];
  }

  // Approvals
  if (
    step.type === 'ManualApproval' ||
    step.type === 'EnvironmentApproval' ||
    step.type === 'DeploymentApproval'
  ) {
    return [
      `input message: '${escapeGroovySingle(c.approvalMessage || `Approve ${step.name}?`)}', submitter: '${escapeGroovySingle((c.approvers || ['sre-lead']).join(','))}'`,
    ];
  }

  // Generic / Deployment / Terraform / CloudFormation / Ansible / Custom (sourced from /inline-commands.json & placed in env variables)
  const usesChdirFlag =
    step.type === 'TerraformInit' ||
    step.type === 'TerraformFormat' ||
    step.type === 'TerraformValidate' ||
    step.type === 'TerraformPlan' ||
    step.type === 'TerraformApply' ||
    step.type === 'TerraformDestroy';

  const isInfraPipeline = pipeline?.applicationType === 'Infrastructure';
  const effectiveStep: PipelineStep =
    isInfraPipeline && branchCfg
      ? {
          ...step,
          config: {
            ...c,
            ...(usesChdirFlag && !c.workingDirectory && branchCfg.workingDirectory
              ? { workingDirectory: branchCfg.workingDirectory }
              : {}),
            ...(step.type === 'IaCSecurityScanning' && !c.sourceDirectory && branchCfg.workingDirectory
              ? { sourceDirectory: branchCfg.workingDirectory }
              : {}),
            ...(!c.varFileMode && branchCfg.varFileMode
              ? { varFileMode: branchCfg.varFileMode }
              : {}),
            ...(c.varFile === undefined && branchCfg.varFile !== undefined
              ? { varFile: branchCfg.varFile }
              : {}),
            ...(!c.awsRegion && branchCfg.awsRegion ? { awsRegion: branchCfg.awsRegion } : {}),
            ...(!c.cfnRegion && branchCfg.awsRegion ? { cfnRegion: branchCfg.awsRegion } : {}),
          },
        }
      : step;
  const effectivePreview = effectiveStep === step ? preview : generateStepCommandPreview(effectiveStep);

  const dir = usesChdirFlag ? undefined : c.workingDirectory;
  const fullScriptOrCmd =
    (step.type === 'ShellScript' ||
      step.type === 'CustomBuildScript' ||
      step.type === 'CustomSecurityScript' ||
      step.type === 'CustomScript') &&
    c.script?.trim()
      ? c.script.trim()
      : effectivePreview.command;
  const cmdLine = fullScriptOrCmd.includes('\n')
    ? `sh '''\n${fullScriptOrCmd}\n'''`
    : /\$\{[A-Za-z0-9_.]+\}/.test(fullScriptOrCmd)
    ? `sh "${fullScriptOrCmd.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$(?!\{[A-Za-z0-9_.]+\})/g, '\\$')}"`
    : `sh '${escapeGroovySingle(fullScriptOrCmd)}'`;

  const requiresAwsCreds =
    step.type === 'TerraformInit' ||
    step.type === 'TerraformPlan' ||
    step.type === 'TerraformApply' ||
    step.type === 'TerraformDestroy' ||
    step.type === 'CloudFormationValidate' ||
    step.type === 'CloudFormationPackage' ||
    step.type === 'CloudFormationChangeSet' ||
    step.type === 'CloudFormationDeploy' ||
    step.type === 'CloudFormationDelete';

  let wrappedLines: string[] =
    dir && dir !== '.'
      ? [`dir('${escapeGroovySingle(dir)}') {`, `  ${cmdLine}`, '}']
      : [cmdLine];

  if (requiresAwsCreds) {
    const infraDefaults = pipeline?.infraAwsDefaults || mb?.infraAwsDefaults;
    const awsAuthMode =
      c.awsAuthMode || branchCfg?.awsAuthMode || infraDefaults?.awsAuthMode || 'jenkins_aws_credentials';
    const rawCred =
      c.awsCredentialsId?.trim() ||
      branchCfg?.awsCredentialsId?.trim() ||
      infraDefaults?.awsCredentialsId?.trim() ||
      c.awsConnectorRef?.trim() ||
      branchCfg?.awsConnectorRef?.trim() ||
      infraDefaults?.awsConnectorRef?.trim() ||
      '';
    const awsCredId = rawCred.replace(/^<\+secrets\.getValue\("([^"]+)"\)>$/, '$1');
    const pipelineCredId = (
      branchCfg?.awsCredentialsId?.trim() ||
      infraDefaults?.awsCredentialsId?.trim() ||
      branchCfg?.awsConnectorRef?.trim() ||
      infraDefaults?.awsConnectorRef?.trim() ||
      ''
    ).replace(/^<\+secrets\.getValue\("([^"]+)"\)>$/, '$1');
    const awsRegion = (
      c.awsRegion ||
      c.cfnRegion ||
      branchCfg?.awsRegion ||
      infraDefaults?.awsRegion ||
      ''
    ).trim();

    if (awsRegion && registerStageEnv) {
      registerStageEnv('AWS_DEFAULT_REGION', awsRegion);
      registerStageEnv('AWS_REGION', awsRegion);
    }

    if (awsAuthMode !== 'iam_instance_role' && awsCredId) {
      const credExpr =
        pipelineCredId && awsCredId === pipelineCredId
          ? `"${'${AWS_CREDENTIALS_ID}'}"`
          : `'${escapeGroovySingle(awsCredId)}'`;
      wrappedLines = [
        `withCredentials([[$class: 'AmazonWebServicesCredentialsBinding', credentialsId: ${credExpr}, accessKeyVariable: 'AWS_ACCESS_KEY_ID', secretKeyVariable: 'AWS_SECRET_ACCESS_KEY']]) {`,
        ...wrappedLines.map((l) => `  ${l}`),
        '}',
      ];
    }
  }

  return wrappedLines;
}

export interface ResolvedBranchStageEntry {
  nodeId: string;
  source: 'local' | 'shared';
  sharedStageId?: string;
  enabled: boolean;
  stage: PipelineStage;
}

export function resolveBranchStageSequence(
  pipeline: Pipeline,
  branchName: string
): ResolvedBranchStageEntry[] {
  const mb = pipeline.multibranchConfig;
  if (!mb) {
    return pipeline.stages.map((stage) => ({
      nodeId: stage.id,
      source: 'local',
      enabled: true,
      stage,
    }));
  }

  const branchCfg = mb.branchConfigs[branchName];
  if (!branchCfg) {
    return [];
  }

  // Independent per-branch stage list (new Jenkins Multibranch branch workspace model)
  if (Array.isArray(branchCfg.stages)) {
    return branchCfg.stages.map((stage) => ({
      nodeId: stage.id,
      source: 'local',
      enabled: true,
      stage,
    }));
  }

  // Legacy fallback only if older persisted data had nodes[]
  if (Array.isArray(branchCfg.nodes)) {
    const resolved: ResolvedBranchStageEntry[] = [];
    for (const node of branchCfg.nodes) {
      if (node.kind === 'local') {
        resolved.push({
          nodeId: node.id,
          source: 'local',
          enabled: true,
          stage: node.stage,
        });
      } else {
        const shared = (mb.sharedStages || []).find((s) => s.id === node.sharedStageId);
        if (!shared) continue;
        resolved.push({
          nodeId: node.id,
          source: 'shared',
          sharedStageId: shared.id,
          enabled: node.enabled !== false,
          stage: node.parallelGroupId
            ? { ...shared, parallelGroupId: node.parallelGroupId }
            : shared,
        });
      }
    }
    return resolved;
  }

  return [];
}

export function getEffectiveBranchStages(
  pipeline: Pipeline,
  branchName: string
): PipelineStage[] {
  return resolveBranchStageSequence(pipeline, branchName)
    .filter((entry) => entry.enabled)
    .map((entry) => entry.stage);
}

function renderStageGroovy(
  stage: PipelineStage,
  branchCfg: BranchBuildConfig | undefined,
  pipeline: Pipeline,
  sourceNote?: string,
  dockerDefaults?: DockerEnvDefaults | null
): string {
  const lines: string[] = [];
  if (sourceNote) {
    lines.push(`    // ${sourceNote}`);
  }
  lines.push(`    stage('${escapeGroovySingle(stage.name)}') {`);

  const setupToolsInStage = new Set<string>();
  const usedEnvNames = new Set<string>(
    stage.envVariables.map((v) => v.key.trim()).filter(Boolean)
  );
  const stageCommandEnvs: Array<{ key: string; value: string }> = [];
  const registerCommandEnv = (stepType: string, commandValue: string): string => {
    const envKey = toStepCommandEnvName(stepType, usedEnvNames);
    stageCommandEnvs.push({ key: envKey, value: commandValue });
    return envKey;
  };
  const registerStageEnv = (key: string, value: string): void => {
    const cleanKey = key.trim();
    if (!cleanKey || usedEnvNames.has(cleanKey)) return;
    usedEnvNames.add(cleanKey);
    stageCommandEnvs.push({ key: cleanKey, value });
  };

  const renderedStepsLines: string[] = [];
  if (stage.steps.length === 0) {
    renderedStepsLines.push(
      `        echo 'Stage "${escapeGroovySingle(stage.name)}" configured with no steps yet'`
    );
  } else {
    stage.steps.forEach((step) => {
      renderedStepsLines.push(`        // Step: ${step.name} (${step.type})`);
      let stepLines = renderStepGroovyLines(
        step,
        branchCfg,
        pipeline,
        setupToolsInStage,
        dockerDefaults,
        registerCommandEnv,
        registerStageEnv
      );
      if ((step.type === 'TrivyFSScan' || step.type === 'TrivyImageScan') && !stepLines.some((l) => l.includes("container('trivy')")) && !stepLines.every((l) => l.trim().startsWith('//'))) {
        stepLines = ["container('trivy') {", ...stepLines.map((l) => `  ${l}`), "}"];
      }
      if (step.type.startsWith('Python') && !stepLines.some((l) => l.includes("container('python')"))) {
        stepLines = [`container('python') {`, ...stepLines.map((sl) => `  ${sl}`), `}`];
      } else if (
        (step.type.startsWith('Npm') || step.type.startsWith('Node') || step.type === 'YarnInstall') &&
        !stepLines.some((l) => l.includes("container('node')"))
      ) {
        stepLines = [`container('node') {`, ...stepLines.map((sl) => `  ${sl}`), `}`];
      }
      const validVars = (step.envVariables || []).filter((v) => v.key.trim());
      if (validVars.length > 0) {
        const plainVars = validVars.filter((v) => !v.isSecret);
        const secretVars = validVars.filter((v) => v.isSecret);
        if (plainVars.length > 0) {
          const envPairs = plainVars
            .map((v) => `'${escapeGroovySingle(v.key.trim())}=${escapeGroovySingle(v.value)}'`)
            .join(', ');
          stepLines = [
            `withEnv([${envPairs}]) {`,
            ...stepLines.map((sl) => `  ${sl}`),
            `}`,
          ];
        }
        if (secretVars.length > 0) {
          const bindings = secretVars
            .map((v) => {
              const secretId = normalizeJenkinsCredentialId(v.value);
              return `string(credentialsId: '${escapeGroovySingle(secretId)}', variable: '${escapeGroovySingle(v.key.trim())}')`;
            })
            .join(', ');
          stepLines = [
            `withCredentials([${bindings}]) {`,
            ...stepLines.map((sl) => `  ${sl}`),
            `}`,
          ];
        }
      }
      stepLines.forEach((sl) => renderedStepsLines.push(`        ${sl}`));
    });
  }

  if (stage.envVariables.length > 0 || stageCommandEnvs.length > 0) {
    lines.push('      environment {');
    stage.envVariables.forEach((v) => {
      if (v.isSecret) {
        const secretId = normalizeJenkinsCredentialId(v.value);
        lines.push(`        ${v.key} = credentials('${escapeGroovySingle(secretId)}')`);
      } else {
        lines.push(`        ${v.key} = '${escapeGroovySingle(v.value)}'`);
      }
    });
    stageCommandEnvs.forEach((cmdEnv) => {
      lines.push(`        ${cmdEnv.key} = ${formatGroovyEnvValue(cmdEnv.value)}`);
    });
    lines.push('      }');
  }

  lines.push('      steps {');
  lines.push(...renderedStepsLines);
  lines.push('      }');
  lines.push('    }');
  return lines.join('\n');
}

function resolveDockerEnvDefaults(
  resolvedSequence: ResolvedBranchStageEntry[],
  branchCfg: BranchBuildConfig | undefined,
  pipeline: Pipeline
): DockerEnvDefaults | null {
  const allSteps = resolvedSequence.flatMap((entry) => entry.stage.steps || []);
  const buildStep = allSteps.find(
    (s) => s.type === 'DockerBuildAndTag' || s.type === 'ContainerImageBuild'
  );
  const pushStep = allSteps.find((s) => s.type === 'DockerPush');
  if (!buildStep && !pushStep) return null;

  const cont = pipeline.multibranchConfig?.containerization;
  const pushCfg = pushStep?.config || {};
  const buildCfg = buildStep?.config || {};

  const customRepo =
    pushCfg.repository && pushCfg.repository !== 'myapp' ? pushCfg.repository : '';
  const imageName =
    customRepo ||
    pushCfg.imageName ||
    buildCfg.imageName ||
    cont?.repository ||
    cont?.imageName ||
    pipeline.identifier ||
    'myapp';
  const imageTag =
    buildCfg.imageTag ||
    pushCfg.imageTag ||
    branchCfg?.dockerImageTag ||
    '${BUILD_NUMBER}';
  const harborUrl = (pushCfg.registryUrl || cont?.registryUrl || 'docker.io')
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '');
  const harborCredentials = normalizeJenkinsCredentialId(
    pushCfg.credentialsRef || cont?.credentialsRef,
    'harbor-credentials'
  );

  return {
    imageName,
    imageTag,
    harborUrl,
    harborCredentials,
  };
}

export function generateExecutableJenkinsfile(
  pipeline: Pipeline,
  branchName?: string
): string {
  const mode = pipeline.pipelineMode || (pipeline.multibranchConfig ? 'Multibranch' : 'SingleBranch');
  const branch =
    branchName ||
    pipeline.singleBranch ||
    pipeline.singleBranchRepo?.branch ||
    pipeline.multibranchConfig?.selectedBranches[0] ||
    'main';
  const branchCfg = pipeline.multibranchConfig?.branchConfigs[branch];
  const version = (pipeline.currentConfigVersion || 0) + 1;
  const resolvedSequence = resolveBranchStageSequence(pipeline, branch);
  const dockerDefaults = resolveDockerEnvDefaults(resolvedSequence, branchCfg, pipeline);
  const allActiveSteps = resolvedSequence
    .filter((e) => e.enabled)
    .flatMap((e) => e.stage.steps || [])
    .filter((s) => s.enabled !== false);
  const hasPythonStep = allActiveSteps.some((s) => s.type.startsWith('Python'));
  const hasNodeStep = allActiveSteps.some(
    (s) => s.type.startsWith('Npm') || s.type.startsWith('Node') || s.type === 'YarnInstall'
  );
  const hasJavaStep = allActiveSteps.some(
    (s) =>
      s.type === 'MavenBuild' ||
      s.type === 'GradleBuild' ||
      s.type === 'MavenDeployNexus' ||
      s.type === 'GradlePublishNexus'
  );
  const langLower = (branchCfg?.language || '').toLowerCase();
  const toolLower = (branchCfg?.buildTool || '').toLowerCase();
  const agentLabel =
    hasPythonStep || (!hasJavaStep && !hasNodeStep && (langLower === 'python' || toolLower === 'pip' || toolLower === 'poetry'))
      ? 'python-agent'
      : hasNodeStep || (!hasJavaStep && (langLower.includes('node') || langLower === 'javascript' || langLower === 'typescript' || toolLower === 'npm' || toolLower === 'yarn'))
      ? 'nodejs-agent'
      : hasJavaStep || langLower === 'java' || toolLower === 'maven' || toolLower === 'gradle' || allActiveSteps.some((s) => s.type === 'DockerBuildAndTag' || s.type === 'ContainerImageBuild' || s.type === 'DockerPush')
      ? 'java-agent'
      : null;
  const activeEntries = resolvedSequence.filter((entry) => entry.enabled);
  const activeSteps = activeEntries.flatMap((entry) =>
    (entry.stage.steps || []).filter((s) => s.enabled !== false)
  );
  const usesMaven = activeSteps.some(
    (s) =>
      s.type === 'MavenBuild' ||
      s.type === 'MavenDeployNexus' ||
      (s.type === 'SonarQubeScan' && s.config?.scannerConfig === 'maven')
  );
  const sonarStep = activeSteps.find(
    (s) => s.type === 'SonarQubeScan' || s.type === 'QualityGate'
  );
  const usesSonar = Boolean(sonarStep);

  const envMap = new Map<string, { value: string; isSecret?: boolean }>();
  pipeline.variables.forEach((v) => {
    if (v.key.trim()) envMap.set(v.key.trim(), { value: v.value, isSecret: v.isSecret });
  });
  branchCfg?.envVariables.forEach((v) => {
    if (v.key.trim()) envMap.set(v.key.trim(), { value: v.value, isSecret: v.isSecret });
  });
  if (dockerDefaults) {
    if (!envMap.has('IMAGE_NAME')) envMap.set('IMAGE_NAME', { value: dockerDefaults.imageName });
    if (!envMap.has('IMAGE_TAG')) envMap.set('IMAGE_TAG', { value: dockerDefaults.imageTag });
    if (!envMap.has('HARBOR_URL')) envMap.set('HARBOR_URL', { value: dockerDefaults.harborUrl });
    if (!envMap.has('HARBOR_CREDENTIALS')) {
      envMap.set('HARBOR_CREDENTIALS', { value: dockerDefaults.harborCredentials });
    }
  }
  envMap.set('PIPELINE_NAME', { value: pipeline.name });
  envMap.set('PIPELINE_MODE', { value: mode });
  envMap.set('TARGET_BRANCH', { value: branch });
  if (usesSonar) {
    const sonarCredId = normalizeJenkinsCredentialId(
      sonarStep?.config?.credentialsRef,
      'sonarqube-token'
    );
    if (!envMap.has('SONARQUBE_SERVER')) {
      envMap.set('SONARQUBE_SERVER', { value: 'sonar-server' });
    }
    if (!envMap.has('SONAR_TOKEN')) {
      envMap.set('SONAR_TOKEN', { value: sonarCredId, isSecret: true });
    }
  }
  if (pipeline.applicationType === 'Infrastructure') {
    const awsDefs = pipeline.infraAwsDefaults || pipeline.multibranchConfig?.infraAwsDefaults;
    const effectiveProvider =
      branchCfg?.infraProvider ||
      pipeline.infraProvider ||
      pipeline.multibranchConfig?.infraProvider ||
      'Terraform';
    envMap.set('INFRA_PROVIDER', { value: effectiveProvider });
    const effectiveAuthMode = branchCfg?.awsAuthMode || awsDefs?.awsAuthMode;
    const defaultCredId = (
      branchCfg?.awsCredentialsId?.trim() ||
      awsDefs?.awsCredentialsId?.trim() ||
      branchCfg?.awsConnectorRef?.trim() ||
      awsDefs?.awsConnectorRef?.trim() ||
      ''
    ).replace(/^<\+secrets\.getValue\("([^"]+)"\)>$/, '$1');
    if (
      effectiveAuthMode !== 'iam_instance_role' &&
      defaultCredId &&
      !envMap.has('AWS_CREDENTIALS_ID')
    ) {
      envMap.set('AWS_CREDENTIALS_ID', { value: defaultCredId });
    }
    const defaultRegion = (branchCfg?.awsRegion || awsDefs?.awsRegion || '').trim();
    if (defaultRegion && !envMap.has('AWS_DEFAULT_REGION')) {
      envMap.set('AWS_DEFAULT_REGION', { value: defaultRegion });
    }
    if (defaultRegion && !envMap.has('AWS_REGION')) {
      envMap.set('AWS_REGION', { value: defaultRegion });
    }
    if (branchCfg?.deploymentEnvironment && !envMap.has('DEPLOY_ENV')) {
      envMap.set('DEPLOY_ENV', { value: branchCfg.deploymentEnvironment });
    }
  }
  if (branchCfg && pipeline.applicationType !== 'Infrastructure') {
    envMap.set('APP_LANGUAGE', { value: branchCfg.language });
    envMap.set('BUILD_TOOL', { value: branchCfg.buildTool });
    envMap.set('RUNTIME_VERSION', { value: branchCfg.runtimeVersion });
    envMap.set('DEPLOY_ENV', { value: branchCfg.deploymentEnvironment });
    envMap.set('DOCKER_IMAGE_TAG', { value: branchCfg.dockerImageTag });
  }

  const header = [
    `// ============================================================================`,
    `// Auto-Generated Jenkinsfile by Self-Service CI/CD PaaS (Config v${version})`,
    `// Command Templates: inline-commands.json (Direct Inline CLI Execution)`,
    `// Pipeline: ${pipeline.name} (${pipeline.identifier}) | Mode: ${mode} | Branch: ${branch}`,
    `// ============================================================================`,
    ``,
    `pipeline {`,
    ...(agentLabel
      ? [`  agent {`, `    label '${agentLabel}'`, `  }`]
      : [`  agent any`]),
    ...(usesMaven ? [``, `  tools {`, `    maven 'maven3'`, `  }`] : []),
    ``,
    `  options {`,
    `    timestamps()`,
    `    disableConcurrentBuilds()`,
    `    timeout(time: 60, unit: 'MINUTES')`,
    `  }`,
    ``,
    `  environment {`,
    ...Array.from(envMap.entries()).map(([k, info]) => {
      if (info.isSecret) {
        const secretId = normalizeJenkinsCredentialId(info.value);
        return `    ${k} = credentials('${escapeGroovySingle(secretId)}')`;
      }
      return `    ${k} = "${escapeGroovyDouble(info.value)}"`;
    }),
    `  }`,
    ``,
    `  stages {`,
  ];

  const stageSnippets = resolvedSequence.map((entry) => {
    const note = entry.stage.templateRef
      ? `Instantiated from Stage Template "${entry.stage.templateRef.templateName}" for branch "${branch}"`
      : `Branch Stage for "${branch}"`;
    return renderStageGroovy(entry.stage, branchCfg, pipeline, note, dockerDefaults);
  });

  const stagesBlock =
    activeEntries.length > 0
      ? stageSnippets.join('\n\n')
      : [
          `    stage('Configure Stages for ${escapeGroovySingle(branch)}') {`,
          `      steps {`,
          `        echo 'Add stages or apply a Stage Template for "${escapeGroovySingle(branch)}" in Pipeline Studio and save.'`,
          `      }`,
          `    }`,
        ].join('\n');

  const footer = [
    `  }`,
    ``,
    `  post {`,
    `    always {`,
    `      echo "Completed ${escapeGroovyDouble(pipeline.name)} on branch ${escapeGroovyDouble(branch)} (Config v${version})"`,
    `    }`,
    `  }`,
    `}`,
  ];

  return [...header, stagesBlock, ...footer].join('\n');
}

export interface ProvisioningPipelineResult {
  updatedPipeline: Pipeline;
  updatedJob: JenkinsMultibranchJob;
  conflicts: GeneratedJenkinsfileRecord[];
  committedCount: number;
  skippedUnchangedCount: number;
  versionCreated: number;
}

export function generateCommitAndProvisionJenkins(
  pipeline: Pipeline,
  existingJob?: JenkinsMultibranchJob,
  confirmedOverwriteBranches: string[] = [],
  targetBranch?: string
): ProvisioningPipelineResult {
  const nowIso = new Date().toISOString();
  const mode = pipeline.pipelineMode || (pipeline.multibranchConfig ? 'Multibranch' : 'SingleBranch');
  const prevCommittedHashes = existingJob?.committedHashes || {};
  const prevGenerated = pipeline.generatedJenkinsfiles || {};
  const nextVersion = (pipeline.currentConfigVersion || 0) + 1;

  const allBranches: string[] =
    mode === 'Multibranch' && pipeline.multibranchConfig
      ? pipeline.multibranchConfig.selectedBranches
      : [
          pipeline.singleBranch ||
            pipeline.singleBranchRepo?.branch ||
            pipeline.gitSource?.branch ||
            'main',
        ];

  // When saving inside a specific branch workspace, only regenerate & commit that branch's Jenkinsfile!
  const targetBranches: string[] =
    mode === 'Multibranch' && targetBranch && allBranches.includes(targetBranch)
      ? [targetBranch]
      : allBranches;

  const generatedMap: Record<string, GeneratedJenkinsfileRecord> = { ...prevGenerated };
  const conflicts: GeneratedJenkinsfileRecord[] = [];
  const nextCommittedHashes: Record<string, string> = { ...prevCommittedHashes };
  const logs: string[] = [];
  let committedCount = 0;
  let skippedUnchangedCount = 0;

  for (const branch of targetBranches) {
    const branchCfg = pipeline.multibranchConfig?.branchConfigs[branch];
    const discovered = pipeline.multibranchConfig?.discoveredBranches.find(
      (d) => d.name === branch
    );
    const jfPath =
      branchCfg?.jenkinsfilePath ||
      pipeline.multibranchConfig?.defaultJenkinsfilePath ||
      pipeline.singleBranchRepo?.jenkinsfilePath ||
      'Jenkinsfile';

    const content = generateExecutableJenkinsfile(
      { ...pipeline, currentConfigVersion: nextVersion - 1 },
      branch
    );
    const contentHash = computeContentHash(content);

    const hadPreExisting = Boolean(discovered?.hasExistingJenkinsfile);
    const alreadyConfirmed =
      confirmedOverwriteBranches.includes(branch) ||
      Boolean(branchCfg?.overwriteConfirmed) ||
      Boolean(discovered?.overwriteConfirmed) ||
      Boolean(prevGenerated[branch]?.overwriteConfirmed) ||
      Boolean(prevCommittedHashes[branch]);

    if (hadPreExisting && !alreadyConfirmed) {
      const conflictRec: GeneratedJenkinsfileRecord = {
        branch,
        jenkinsfilePath: jfPath,
        content,
        contentHash,
        status: 'ConflictDetected',
        conflictMessage: `Pre-existing Jenkinsfile found at "${jfPath}" on branch "${branch}". Explicit confirmation is required before overwriting.`,
        overwriteConfirmed: false,
      };
      generatedMap[branch] = conflictRec;
      conflicts.push(conflictRec);
      logs.push(
        `[${nowIso}] Conflict paused on "${branch}" (${jfPath}) — awaiting user overwrite confirmation.`
      );
      continue;
    }

    if (prevCommittedHashes[branch] === contentHash && prevGenerated[branch]?.commitSha) {
      generatedMap[branch] = {
        ...prevGenerated[branch],
        status: 'Committed',
        overwriteConfirmed: alreadyConfirmed,
      };
      skippedUnchangedCount++;
      logs.push(
        `[${nowIso}] Branch "${branch}" Jenkinsfile hash (${contentHash}) unchanged — skipped duplicate commit.`
      );
      continue;
    }

    const commitSha = computeContentHash(`${branch}:${contentHash}:${nowIso}`) + 'a4c9';
    generatedMap[branch] = {
      branch,
      jenkinsfilePath: jfPath,
      content,
      contentHash,
      commitSha,
      committedAt: nowIso,
      status: 'Committed',
      overwriteConfirmed: alreadyConfirmed,
    };
    nextCommittedHashes[branch] = contentHash;
    committedCount++;
    logs.push(
      `[${nowIso}] Generated & pushed ${jfPath} to "${branch}" (commit ${commitSha.slice(0, 8)}, hash ${contentHash}).`
    );
  }

  const combinedHash = computeContentHash(
    allBranches.map((b) => `${b}:${generatedMap[b]?.contentHash || ''}`).join('|')
  );

  const mb = pipeline.multibranchConfig;
  const stageCount = mb
    ? targetBranches.reduce((acc, b) => acc + getEffectiveBranchStages(pipeline, b).length, 0)
    : pipeline.stages.length;
  const stepCount = mb
    ? targetBranches.reduce(
        (acc, b) =>
          acc +
          getEffectiveBranchStages(pipeline, b).reduce((sAcc, st) => sAcc + st.steps.length, 0),
        0
      )
    : pipeline.stages.reduce((acc, s) => acc + s.steps.length, 0);

  const scopeLabel = targetBranch ? `branch "${targetBranch}": ` : '';
  const newVersionRecord: PipelineConfigVersion = {
    version: nextVersion,
    savedAt: nowIso,
    savedBy: 'Elena Rostova',
    contentHash: combinedHash,
    summary: `${scopeLabel}${stageCount} stage(s), ${stepCount} step(s) · ${committedCount} committed, ${conflicts.length} conflict(s)`,
    stageCount,
    stepCount,
    generatedJenkinsfiles: generatedMap,
  };

  // Update branch configs overwriteConfirmed flags if confirmed
  let nextMultibranch = pipeline.multibranchConfig;
  if (nextMultibranch && confirmedOverwriteBranches.length > 0) {
    const updatedBranchConfigs = { ...nextMultibranch.branchConfigs };
    const updatedDiscovered = nextMultibranch.discoveredBranches.map((d) =>
      confirmedOverwriteBranches.includes(d.name) ? { ...d, overwriteConfirmed: true } : d
    );
    confirmedOverwriteBranches.forEach((b) => {
      if (updatedBranchConfigs[b]) {
        updatedBranchConfigs[b] = { ...updatedBranchConfigs[b], overwriteConfirmed: true };
      }
    });
    nextMultibranch = {
      ...nextMultibranch,
      discoveredBranches: updatedDiscovered,
      branchConfigs: updatedBranchConfigs,
    };
  }

  // Create/Update Jenkins Job AFTER commits
  const isMultibranch = mode === 'Multibranch' && Boolean(nextMultibranch);
  const parentJobName = isMultibranch ? `mb-${pipeline.identifier}` : pipeline.identifier;
  const repoUrl =
    nextMultibranch?.repoUrl ||
    pipeline.singleBranchRepo?.repoUrl ||
    pipeline.gitSource?.repoUrl ||
    'https://github.com/acme-cloud/service.git';
  const provider =
    nextMultibranch?.provider || pipeline.singleBranchRepo?.provider || 'GitHub';
  const credentialsRef =
    nextMultibranch?.credentialsRef ||
    pipeline.singleBranchRepo?.credentialsRef ||
    '<+secrets.getValue("github_enterprise_pat")>';

  const childJobs: JenkinsChildJob[] = allBranches.map((branchName) => {
    const existingChild = existingJob?.childJobs.find((c) => c.branch === branchName);
    const rec = generatedMap[branchName];
    const encoded = encodeURIComponent(branchName);
    const fullJobPath = isMultibranch
      ? `jenkins/job/${parentJobName}/job/${encoded}`
      : `jenkins/job/${parentJobName}`;

    if (targetBranch && branchName !== targetBranch && existingChild) {
      return existingChild;
    }

    return {
      branch: branchName,
      jobName: isMultibranch ? encoded : parentJobName,
      fullJobPath,
      jenkinsfilePath: rec?.jenkinsfilePath || existingChild?.jenkinsfilePath || 'Jenkinsfile',
      lastCommitSha: rec?.commitSha || existingChild?.lastCommitSha,
      lastIndexedAt: nowIso,
      status:
        rec?.status === 'ConflictDetected'
          ? 'ConflictPaused'
          : rec?.status === 'Committed'
          ? 'Indexed'
          : existingChild?.status || 'PendingCommit',
    };
  });

  if (isMultibranch) {
    if (targetBranch) {
      logs.push(
        `[${nowIso}] Triggered Jenkins Multibranch indexing for branch job "${targetBranch}" under parent "${parentJobName}".`
      );
    } else {
      logs.push(
        `[${nowIso}] Configured Jenkins Multibranch parent job "${parentJobName}" & triggered branch indexing (${childJobs.filter((c) => c.status === 'Indexed').length}/${childJobs.length} branch jobs indexed).`
      );
    }
  } else {
    logs.push(
      `[${nowIso}] Configured Jenkins Pipeline job "${parentJobName}" tracking branch "${targetBranches[0]}" (${childJobs[0]?.jenkinsfilePath}).`
    );
  }

  const updatedJob: JenkinsMultibranchJob = {
    id: existingJob?.id || pipeline.jenkinsJobId || createId('jmb'),
    pipelineId: pipeline.id,
    jobKind: isMultibranch ? 'Multibranch' : 'Pipeline',
    parentJobName,
    repoUrl,
    provider,
    credentialsRef,
    branch: isMultibranch ? undefined : targetBranches[0],
    includePattern: nextMultibranch?.includePattern || '*',
    excludePattern: nextMultibranch?.excludePattern || '',
    futureBranchDiscovery: nextMultibranch?.futureBranchDiscovery ?? false,
    futureBranchPatterns: nextMultibranch?.futureBranchPatterns || [],
    defaultJenkinsfilePath:
      nextMultibranch?.defaultJenkinsfilePath ||
      pipeline.singleBranchRepo?.jenkinsfilePath ||
      'Jenkinsfile',
    lastIndexedAt: nowIso,
    indexingStatus: conflicts.length > 0 && committedCount === 0 ? 'WaitingCommit' : 'Indexed',
    childJobs,
    committedHashes: nextCommittedHashes,
    indexingLog: existingJob ? [...logs, ...existingJob.indexingLog].slice(0, 30) : logs,
  };

  const prevVersions = pipeline.configVersions || [];
  const updatedPipeline: Pipeline = {
    ...pipeline,
    multibranchConfig: nextMultibranch,
    jenkinsJobId: updatedJob.id,
    currentConfigVersion: nextVersion,
    configVersions: [newVersionRecord, ...prevVersions].slice(0, 20),
    generatedJenkinsfiles: generatedMap,
    updatedAt: nowIso,
    lastSavedAt: nowIso,
  };

  return {
    updatedPipeline,
    updatedJob,
    conflicts,
    committedCount,
    skippedUnchangedCount,
    versionCreated: nextVersion,
  };
}

export function triggerJenkinsReindex(
  pipeline: Pipeline,
  existingJob: JenkinsMultibranchJob | undefined,
  simulatedNewBranch?: string,
  stageTemplates: StageTemplate[] = []
): { updatedPipeline: Pipeline; updatedJob: JenkinsMultibranchJob; autoOnboardedBranch?: string } {
  if (!pipeline.multibranchConfig) {
    throw new Error('Pipeline does not have multibranch configuration.');
  }
  const mb = JSON.parse(JSON.stringify(pipeline.multibranchConfig)) as NonNullable<
    Pipeline['multibranchConfig']
  >;
  const nowIso = new Date().toISOString();
  let autoOnboardedBranch: string | undefined;

  if (simulatedNewBranch && simulatedNewBranch.trim()) {
    const cleanBranch = simulatedNewBranch.trim();
    const matchesFuture =
      mb.futureBranchDiscovery &&
      mb.futureBranchPatterns.some((pat) => matchesGlobPattern(cleanBranch, pat));

    const alreadyExists = mb.discoveredBranches.some((b) => b.name === cleanBranch);
    if (!alreadyExists) {
      const isInfra = pipeline.applicationType === 'Infrastructure';
      const infraProv: InfraProvider =
        mb.infraProvider || pipeline.infraProvider || 'Terraform';
      const lower = cleanBranch.toLowerCase();
      const detectedLang: BranchLanguage = lower.includes('py') || lower.includes('ml')
        ? 'Python'
        : lower.startsWith('release/') || lower.includes('ui') || lower.includes('web')
        ? 'Node.js'
        : 'Java';
      const detectedTool: BranchBuildTool =
        detectedLang === 'Python'
          ? 'pip'
          : detectedLang === 'Node.js'
          ? 'npm'
          : lower.includes('gradle')
          ? 'Gradle'
          : 'Maven';
      const detectedRuntime = isInfra
        ? infraProv === 'CloudFormation'
          ? 'CFN'
          : `HCL · ${mb.infraAwsDefaults?.varFile || 'terraform.tfvars'}`
        : detectedLang === 'Python'
        ? '3.11'
        : detectedLang === 'Node.js'
        ? '20'
        : '21';
      const infraFile =
        infraProv === 'CloudFormation'
          ? 'infra/template.yaml'
          : `${mb.infraAwsDefaults?.workingDirectory?.trim() || 'terraform/dev'}/main.tf`;

      const discovered: DiscoveredBranch = {
        name: cleanBranch,
        lastCommit: Math.random().toString(16).slice(2, 14),
        lastAuthor: 'Elena Rostova',
        updatedAt: nowIso,
        hasExistingJenkinsfile: false,
        jenkinsfilePath: mb.defaultJenkinsfilePath || 'Jenkinsfile',
        detectedBuildFile: isInfra ? infraFile : getBuildFileForTool(detectedLang, detectedTool),
        detectedLanguage: detectedLang,
        detectedBuildTool: detectedTool,
        detectedRuntime,
        ...(isInfra ? { detectedInfraProvider: infraProv, detectedIacFiles: infraFile } : {}),
      };
      mb.discoveredBranches.unshift(discovered);

      if (matchesFuture) {
        if (!mb.selectedBranches.includes(cleanBranch)) {
          mb.selectedBranches.push(cleanBranch);
        }
        const newCfg = createBranchBuildConfigFromDiscovered(
          discovered,
          mb.defaultJenkinsfilePath,
          pipeline.name,
          mb.globalSecurity,
          mb.containerization,
          {
            applicationType: pipeline.applicationType,
            infraProvider: infraProv,
            awsDefaults: mb.infraAwsDefaults,
          }
        );
        // Apply any configured default Stage Templates as independent branch copies
        if (mb.defaultTemplateIds && mb.defaultTemplateIds.length > 0 && stageTemplates.length > 0) {
          newCfg.stages = mb.defaultTemplateIds
            .map((tplId) => stageTemplates.find((t) => t.id === tplId))
            .filter((t): t is StageTemplate => Boolean(t))
            .flatMap((tpl) => {
              const instantiated = instantiateStagesFromTemplateFolder(tpl, {
                appName: pipeline.name,
                branchName: cleanBranch,
                buildNumber: '1',
                environment: newCfg.deploymentEnvironment,
              });
              if (!isInfra) return instantiated;
              return instantiated.map((st) => ({
                ...st,
                steps: st.steps.map((step) =>
                  applyInfraDefaultsToStep(step, mb.infraAwsDefaults, {
                    repoUrl: mb.repoUrl,
                    branch: cleanBranch,
                  })
                ),
              }));
            });
        }
        mb.branchConfigs[cleanBranch] = newCfg;
        autoOnboardedBranch = cleanBranch;
      }
    }
  }

  mb.lastScannedAt = nowIso;
  const preparedPipeline: Pipeline = {
    ...pipeline,
    multibranchConfig: mb,
    updatedAt: nowIso,
  };

  // Strictly: Generate Jenkinsfile -> Commit & Push -> Trigger Jenkins Branch Indexing
  const provisioned = generateCommitAndProvisionJenkins(
    preparedPipeline,
    existingJob,
    [],
    autoOnboardedBranch
  );
  if (autoOnboardedBranch) {
    const detectedLabel =
      mb.branchConfigs[autoOnboardedBranch]?.detectedBuildFile ||
      (pipeline.applicationType === 'Infrastructure' ? 'main.tf' : 'pom.xml');
    provisioned.updatedJob.indexingLog.unshift(
      `[${nowIso}] Future Branch Onboarding: detected "${autoOnboardedBranch}" (${detectedLabel}) -> generated Jenkinsfile -> committed & pushed -> triggered Jenkins branch indexing.`
    );
  }

  return {
    updatedPipeline: provisioned.updatedPipeline,
    updatedJob: provisioned.updatedJob,
    autoOnboardedBranch,
  };
}

export function buildExecutionConfigSnapshot(
  pipeline: Pipeline,
  branch: string,
  executionNumber: number,
  jenkinsJob?: JenkinsMultibranchJob
): ExecutionConfigSnapshot {
  const nowIso = new Date().toISOString();
  const mode = pipeline.pipelineMode || (pipeline.multibranchConfig ? 'Multibranch' : 'SingleBranch');
  const genRecord = pipeline.generatedJenkinsfiles?.[branch];

  if (!pipeline.multibranchConfig) {
    return {
      snapshotId: createId('snap'),
      version: executionNumber,
      configVersion: pipeline.currentConfigVersion || 1,
      capturedAt: nowIso,
      pipelineMode: mode,
      branch,
      jenkinsJobPath: jenkinsJob ? `jenkins/job/${jenkinsJob.parentJobName}` : undefined,
      jenkinsfilePath:
        genRecord?.jenkinsfilePath || pipeline.singleBranchRepo?.jenkinsfilePath || 'Jenkinsfile',
      generatedJenkinsfileHash: genRecord?.contentHash,
      jenkinsfileCommitSha: genRecord?.commitSha,
      effectiveSecurity: {
        overrideApplied: false,
        sonarQubeScan: pipeline.stages.some((s) =>
          s.steps.some((st) => st.type === 'SonarQubeScan')
        ),
        sonarQubeQualityGate: pipeline.stages.some((s) =>
          s.steps.some((st) => st.type === 'QualityGate')
        ),
        trivyFsScan: pipeline.stages.some((s) => s.steps.some((st) => st.type === 'TrivyFSScan')),
        trivyFsTarget: '.',
        trivyFsReportName: 'trivy-fs-report.html',
        trivyImageScan: pipeline.stages.some((s) =>
          s.steps.some((st) => st.type === 'TrivyImageScan')
        ),
        trivyImageTarget: '',
        trivyImageReportName: 'trivy-image-report.html',
      },
    };
  }

  const mb = pipeline.multibranchConfig;
  const branchCfg = mb.branchConfigs[branch];
  const childJob = jenkinsJob?.childJobs.find((c) => c.branch === branch);
  const sec = mb.globalSecurity;
  const ov = branchCfg?.securityOverride;
  const overrideApplied = Boolean(ov?.enabled);

  const imageTag =
    branchCfg?.dockerImageTag || computeBranchDockerTag(branch, mb.containerization.tagStrategy);
  const resolvedDockerImage = mb.containerization.enableDockerBuildAndTag
    ? `${mb.containerization.registryUrl}/${mb.containerization.repository}:${imageTag}`
    : undefined;

  const effectiveStages = getEffectiveBranchStages(pipeline, branch);
  const hasSonar = effectiveStages.some((s) => s.steps.some((st) => st.type === 'SonarQubeScan'));
  const hasQGate = effectiveStages.some((s) => s.steps.some((st) => st.type === 'QualityGate'));
  const hasTrivyFs = effectiveStages.some((s) => s.steps.some((st) => st.type === 'TrivyFSScan'));
  const hasTrivyImg = effectiveStages.some((s) =>
    s.steps.some((st) => st.type === 'TrivyImageScan')
  );

  return {
    snapshotId: createId('snap'),
    version: executionNumber,
    configVersion: pipeline.currentConfigVersion || 1,
    capturedAt: nowIso,
    pipelineMode: 'Multibranch',
    branch,
    jenkinsJobPath:
      childJob?.fullJobPath || `jenkins/job/mb-${pipeline.identifier}/job/${encodeURIComponent(branch)}`,
    jenkinsfilePath: branchCfg?.jenkinsfilePath || mb.defaultJenkinsfilePath,
    generatedJenkinsfileHash: genRecord?.contentHash,
    jenkinsfileCommitSha: genRecord?.commitSha || childJob?.lastCommitSha,
    resolvedLanguage: branchCfg?.language,
    resolvedBuildTool: branchCfg?.buildTool,
    resolvedRuntime: branchCfg?.runtimeVersion,
    resolvedBuildCommand: branchCfg?.buildCommand,
    resolvedTestCommand: branchCfg?.testCommand,
    resolvedWorkingDirectory: branchCfg?.workingDirectory,
    resolvedDockerImage,
    effectiveSecurity: {
      overrideApplied,
      sonarQubeScan: overrideApplied ? ov!.sonarQubeScan : hasSonar || sec.sonarQubeScan,
      sonarQubeQualityGate: overrideApplied
        ? ov!.sonarQubeQualityGate
        : hasQGate || sec.sonarQubeQualityGate,
      trivyFsScan: overrideApplied ? ov!.trivyFsScan : hasTrivyFs || sec.trivyFsScan,
      trivyFsTarget: overrideApplied ? ov!.trivyFsTarget : sec.trivyFsTarget,
      trivyFsReportName: overrideApplied ? ov!.trivyFsReportName : sec.trivyFsReportName,
      trivyImageScan: overrideApplied ? ov!.trivyImageScan : hasTrivyImg || sec.trivyImageScan,
      trivyImageTarget: overrideApplied
        ? ov!.trivyImageTarget
        : resolvedDockerImage || `${mb.containerization.imageName}:${imageTag}`,
      trivyImageReportName: overrideApplied ? ov!.trivyImageReportName : sec.trivyImageReportName,
    },
    artifactPublishing: branchCfg?.artifactPublishing,
  };
}


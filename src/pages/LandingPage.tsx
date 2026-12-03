import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, GitBranch, Layers, Lock, Server, ShieldCheck, Terminal } from 'lucide-react';

export const LandingPage: React.FC = () => {
  return (
    <div className="min-h-screen bg-[#0B0D12] text-[#E6ECF5] flex flex-col">
      {/* 3-Zone Header */}
      <header className="h-16 border-b border-[#1E2332] bg-[#0E1118]/95 backdrop-blur sticky top-0 z-30">
        <div className="max-w-7xl mx-auto h-full px-6 flex items-center justify-between gap-6">
          <Link to="/" className="flex items-center gap-2.5 shrink-0">
            <div className="w-8 h-8 rounded-lg bg-[#0278D5] flex items-center justify-center text-white font-bold text-sm tracking-tight">
              DF
            </div>
            <span className="text-base font-bold text-white tracking-tight whitespace-nowrap">
              DevForge
            </span>
          </Link>

          <nav className="hidden md:flex items-center gap-7 text-sm text-[#9BA5BA]">
            <a href="#platform" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              Platform
            </a>
            <a href="#capabilities" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              Capabilities
            </a>
            <a href="#architecture" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              Architecture
            </a>
            <a href="#subscription" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              Subscription
            </a>
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <Link
              to="/login"
              className="px-4 py-2 rounded-md border border-[#283044] bg-[#121620] hover:bg-[#192030] text-xs font-semibold text-[#D5DAE6] transition-colors whitespace-nowrap shrink-0"
            >
              Sign In
            </Link>
            <Link
              to="/register"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0278D5] hover:bg-[#008CEB] text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
            >
              <span>Subscribe Now</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <main className="flex-1">
        <section id="platform" className="border-b border-[#1A1F2D]">
          <div className="max-w-7xl mx-auto px-6 py-20 lg:py-24 grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
            <div className="lg:col-span-7 space-y-6">
              <p className="text-xs font-semibold uppercase tracking-[0.14em] text-[#38C6F4]">
                Dedicated Single-Tenant CI/CD Control Plane
              </p>
              <h1 className="text-4xl sm:text-5xl font-bold text-white tracking-tight leading-[1.12]">
                Production Jenkins &amp; Argo CD Workspaces, Provisioned Per Customer.
              </h1>
              <p className="text-base text-[#9BA5BA] leading-relaxed max-w-2xl">
                Register an account, activate your dedicated CI/CD SaaS subscription, and let automated Ansible infrastructure workflows provision an isolated Jenkins, Argo CD, SonarQube, and Nexus toolchain with zero shared build queues or credential cross-talk.
              </p>

              <div className="pt-2 flex flex-wrap items-center gap-4">
                <Link
                  to="/register"
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-md bg-[#0278D5] hover:bg-[#008CEB] text-sm font-semibold text-white transition-colors whitespace-nowrap shrink-0"
                >
                  <span>Start Dedicated Workspace</span>
                  <ArrowRight className="w-4 h-4" />
                </Link>
                <Link
                  to="/login"
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-md border border-[#2B3347] bg-[#121620] hover:bg-[#191F2E] text-sm font-semibold text-[#E2E8F0] transition-colors whitespace-nowrap shrink-0"
                >
                  <span>Customer Login</span>
                </Link>
              </div>
            </div>

            <div className="lg:col-span-5">
              <div className="rounded-xl border border-[#23293A] bg-[#121620] p-6 space-y-4">
                <div className="flex items-center justify-between border-b border-[#1E2434] pb-3">
                  <span className="text-xs font-semibold uppercase tracking-wider text-[#8C96AA]">
                    Dedicated Toolchain Stack
                  </span>
                  <span className="text-xs font-mono text-[#38C6F4]">Ansible-Managed</span>
                </div>
                <div className="space-y-3 text-sm">
                  <div className="flex items-center justify-between py-2 border-b border-[#1A2030]">
                    <span className="font-medium text-white">Jenkins CI Controller</span>
                    <span className="text-xs font-mono text-[#9BA5BA]">Isolated Namespace</span>
                  </div>
                  <div className="flex items-center justify-between py-2 border-b border-[#1A2030]">
                    <span className="font-medium text-white">Argo CD GitOps Engine</span>
                    <span className="text-xs font-mono text-[#9BA5BA]">Per-Tenant Control Plane</span>
                  </div>
                  <div className="flex items-center justify-between py-2 border-b border-[#1A2030]">
                    <span className="font-medium text-white">SonarQube &amp; Trivy Analysis</span>
                    <span className="text-xs font-mono text-[#9BA5BA]">Quality Gates</span>
                  </div>
                  <div className="flex items-center justify-between py-2">
                    <span className="font-medium text-white">Nexus Artifact Repository</span>
                    <span className="text-xs font-mono text-[#9BA5BA]">Maven / PyPI / npm</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Capabilities Grid */}
        <section id="capabilities" className="border-b border-[#1A1F2D]">
          <div className="max-w-7xl mx-auto px-6 py-16 space-y-10">
            <div className="max-w-2xl space-y-2">
              <h2 className="text-2xl font-bold text-white tracking-tight">
                Visual Pipeline Authoring Backed by Real Git &amp; Jenkins Execution
              </h2>
              <p className="text-sm text-[#8C96AA]">
                Every stage designed in Pipeline Studio compiles to a declarative Jenkinsfile, commits cleanly to GitHub, and runs inside your dedicated Jenkins environment.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              <div className="rounded-lg border border-[#222838] bg-[#11151F] p-6 space-y-3">
                <GitBranch className="w-5 h-5 text-[#38C6F4]" />
                <h3 className="text-base font-semibold text-white">Single &amp; Multibranch Pipelines</h3>
                <p className="text-xs text-[#8C96AA] leading-relaxed">
                  Connect GitHub repositories, inspect real branch build files, compose independent per-branch stages or Stage Templates, and open Pull Requests automatically on protected branches.
                </p>
              </div>
              <div className="rounded-lg border border-[#222838] bg-[#11151F] p-6 space-y-3">
                <Layers className="w-5 h-5 text-[#38C6F4]" />
                <h3 className="text-base font-semibold text-white">Dedicated Argo CD GitOps</h3>
                <p className="text-xs text-[#8C96AA] leading-relaxed">
                  Manage repositories, external Kubernetes clusters, AppProjects, Applications, and ApplicationSets synced directly to your isolated Argo CD server.
                </p>
              </div>
              <div className="rounded-lg border border-[#222838] bg-[#11151F] p-6 space-y-3">
                <ShieldCheck className="w-5 h-5 text-[#38C6F4]" />
                <h3 className="text-base font-semibold text-white">Strict Tenant Isolation</h3>
                <p className="text-xs text-[#8C96AA] leading-relaxed">
                  Subscription IDs resolve exclusively to dedicated namespaces, encrypted credentials, webhook HMAC validation, and isolated build execution.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Architecture */}
        <section id="architecture" className="border-b border-[#1A1F2D]">
          <div className="max-w-7xl mx-auto px-6 py-16 grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="rounded-lg border border-[#222838] bg-[#11151F] p-6 space-y-2">
              <Server className="w-5 h-5 text-[#9BA5BA]" />
              <h3 className="text-sm font-semibold text-white">1. Ansible Infrastructure Automation</h3>
              <p className="text-xs text-[#8C96AA] leading-relaxed">
                Asynchronous workers execute provider Ansible playbooks against Kubernetes or VM inventories, validating live tool APIs before activation.
              </p>
            </div>
            <div className="rounded-lg border border-[#222838] bg-[#11151F] p-6 space-y-2">
              <Terminal className="w-5 h-5 text-[#9BA5BA]" />
              <h3 className="text-sm font-semibold text-white">2. Live Provisioning Telemetry</h3>
              <p className="text-xs text-[#8C96AA] leading-relaxed">
                Server-Sent Events stream sanitized step transitions and Ansible execution logs while masking tokens, keys, and internal network addresses.
              </p>
            </div>
            <div className="rounded-lg border border-[#222838] bg-[#11151F] p-6 space-y-2">
              <Lock className="w-5 h-5 text-[#9BA5BA]" />
              <h3 className="text-sm font-semibold text-white">3. Encrypted Secret Vault</h3>
              <p className="text-xs text-[#8C96AA] leading-relaxed">
                Jenkins tokens, Argo CD bearer tokens, GitHub PATs, and webhook secrets are encrypted server-side and never exposed to client browsers.
              </p>
            </div>
          </div>
        </section>

        {/* Single Subscription Plan */}
        <section id="subscription" className="py-16">
          <div className="max-w-3xl mx-auto px-6">
            <div className="rounded-xl border border-[#263047] bg-[#121620] p-8 flex flex-col sm:flex-row sm:items-center justify-between gap-6">
              <div className="space-y-2">
                <div className="text-xs font-semibold uppercase tracking-wider text-[#38C6F4]">
                  Single Enterprise SaaS Plan
                </div>
                <h2 className="text-2xl font-bold text-white">Dedicated CI/CD &amp; GitOps Stack</h2>
                <p className="text-xs text-[#8C96AA] leading-relaxed max-w-md">
                  Includes dedicated Jenkins controller, Argo CD instance, SonarQube, Nexus repository, unlimited single &amp; multibranch pipelines, and automated webhook ingress.
                </p>
              </div>
              <div className="shrink-0 flex flex-col items-start sm:items-end gap-3">
                <div className="text-2xl font-bold text-white tabular-nums">
                  Dedicated Instance
                </div>
                <Link
                  to="/register"
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-md bg-[#0278D5] hover:bg-[#008CEB] text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
                >
                  <span>Subscribe Now</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#1A1F2D] py-6 px-6 text-xs text-[#6B768C]">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-3">
          <span>DevForge Multi-Tenant CI/CD SaaS Platform</span>
          <span>Isolated Jenkins · Argo CD · Ansible Automation</span>
        </div>
      </footer>
    </div>
  );
};

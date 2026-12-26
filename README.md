[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

# HackCell Desktop — v0.1

The HackCell AI pentesting agent as a desktop app (Tauri v2). Same
playground as the web app — AI chat, live CVE lookup, code review,
pentest planner — plus the one thing a browser cannot do: run the
scan tools on your own machine.

- AI chat talks to the live HackCell API. The Groq key lives
  server-side, so the desktop app never ships a key.
- CVE lookup reads the NVD directly (public API, no key).
- Code review runs in the app, nothing leaves the machine.
- Run scan on this machine (planner, after a plan is generated):
  runs subfinder, httpx, nmap, nuclei with live progress and a
  Markdown report. Allowlisted targets only; non-destructive flags.

## Guardrails (v0.1)

- Allowlist only — scanme.nmap.org in v0.1. Anything else is refused
  before any tool runs.
- Non-destructive flags only. No exploitation, no DoS, no brute force.
- Human confirmation required (the authorisation checkbox in the
  planner) before any scan.
- Every step reports its real result; nothing is faked.

## Tools required (for the scan button)

Install on your machine and make sure they are on PATH:

- subfinder (projectdiscovery on GitHub)
- httpx (projectdiscovery on GitHub)
- nmap (nmap.org download page)
- nuclei (projectdiscovery on GitHub, plus `nuclei -update-templates` once)

Without them the chat, CVE lookup and code review still work — only
the scan button refuses, and says which tools are missing.

## Build

Prerequisites: Rust (stable, via rustup) + Node 20.

```
npm install
npm run tauri build
```

Linux also needs the Tauri system libraries:

```
sudo apt update
sudo apt install -y libwebkit2gtk-4.1-dev libayatana-appindicator3-dev \
  librsvg2-dev patchelf libssl-dev build-essential
```

Installers land in `src-tauri/target/release/bundle/` (.msi/.exe on
Windows via NSIS, .deb/.AppImage on Linux).

## Windows .exe (no Windows machine needed)

`.github/workflows/build.yml` builds the Windows installer (NSIS) and
the Linux packages on every push to `main` via GitHub Actions, and
uploads them as artifacts. Push this folder to a repo, enable Actions,
and download the `hackcell-windows` artifact.

## Layout

- `src/` — the playground UI (copied from the web app, API base
  pointed at the live site, desktop-only scan button wired in).
- `src-tauri/src/main.rs` — Rust backend: `check_tools`, `run_scan`
  (allowlist, subfinder, httpx, nmap -sT, nuclei, report).
- `src-tauri/tauri.conf.json` — app metadata (HackCell 0.1.0,
  uk.co.hackthepalnte.hackcell).

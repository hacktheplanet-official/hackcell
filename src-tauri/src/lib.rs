// HackCell desktop backend (Tauri v2).
//
// The frontend is the same playground as the web app (AI chat via the live
// HackCell API, CVE lookup, code review, pentest planner). The backend adds
// the one thing a browser cannot do: run the scan tools on this machine.
//
// Guardrails (same as the Python CLI v0.1):
// - allowlist only — scanme.nmap.org in v0.1. Anything else is refused
//   before any tool runs.
// - non-destructive flags only. No exploitation, no DoS, no brute force.
// - human confirmation required (the frontend passes confirmed=true only
//   after the authorisation checkbox in the planner).
// - every step reports its real result (exit code / timeout / skip);
//   nothing is faked. The Markdown report carries the raw tool output.
use serde::Serialize;
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

const ALLOWLIST: &[&str] = &["scanme.nmap.org"];
const SUBFINDER_TIMEOUT: u64 = 300;
const HTTPX_TIMEOUT: u64 = 300;
const NMAP_TIMEOUT: u64 = 600;
const NUCLEI_TIMEOUT: u64 = 900;

const TOOLS: &[&str] = &["subfinder", "httpx", "nmap", "nuclei"];

#[derive(Serialize, Clone)]
struct ProgressPayload {
    step: String,
    status: String,
}

#[derive(Serialize, Clone)]
struct StepResult {
    command: Vec<String>,
    status: String,
    stdout: String,
    stderr: String,
}

fn tool_path(name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
        #[cfg(windows)]
        {
            let exe = dir.join(format!("{name}.exe"));
            if exe.is_file() {
                return Some(exe);
            }
        }
    }
    None
}

#[tauri::command]
fn check_tools() -> HashMap<String, bool> {
    TOOLS
        .iter()
        .map(|t| (t.to_string(), tool_path(t).is_some()))
        .collect()
}

/// Run one tool command with a hard timeout. Never panics on failure:
/// a failed / timed-out / missing step is reported as a result.
fn run_step(cmd: &[String], timeout_secs: u64, cwd: &Path) -> StepResult {
    let mut child = match Command::new(&cmd[0])
        .args(&cmd[1..])
        .current_dir(cwd)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(c) => c,
        Err(e) => {
            return StepResult {
                command: cmd.to_vec(),
                status: "spawn failed".to_string(),
                stdout: String::new(),
                stderr: e.to_string(),
            }
        }
    };

    // Drain both pipes on threads so a chatty tool cannot deadlock
    // against a full pipe buffer while we wait for it to exit.
    let mut out_pipe = child.stdout.take();
    let mut err_pipe = child.stderr.take();
    let out_handle = thread::spawn(move || {
        let mut s = String::new();
        if let Some(mut p) = out_pipe.take() {
            let _ = p.read_to_string(&mut s);
        }
        s
    });
    let err_handle = thread::spawn(move || {
        let mut s = String::new();
        if let Some(mut p) = err_pipe.take() {
            let _ = p.read_to_string(&mut s);
        }
        s
    });

    let start = Instant::now();
    let mut timed_out = false;
    let mut exit_code: Option<i32> = None;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                exit_code = status.code();
                break;
            }
            Ok(None) => {
                if start.elapsed() > Duration::from_secs(timeout_secs) {
                    let _ = child.kill();
                    let _ = child.wait();
                    timed_out = true;
                    break;
                }
                thread::sleep(Duration::from_millis(150));
            }
            Err(e) => {
                return StepResult {
                    command: cmd.to_vec(),
                    status: "wait failed".to_string(),
                    stdout: String::new(),
                    stderr: e.to_string(),
                }
            }
        }
    }
    let stdout = out_handle.join().unwrap_or_default();
    let stderr = err_handle.join().unwrap_or_default();
    if timed_out {
        return StepResult {
            command: cmd.to_vec(),
            status: "TIMED OUT".to_string(),
            stdout,
            stderr: format!("killed after {timeout_secs}s"),
        };
    }
    StepResult {
        command: cmd.to_vec(),
        status: format!("exit {}", exit_code.unwrap_or(-1)),
        stdout,
        stderr,
    }
}

fn build_report(host: &str, steps: &[StepResult], workdir: &Path) -> String {
    let mut out = String::new();
    out.push_str(&format!("# HackCell report — {host}\n\n"));
    out.push_str("- Mode: DESKTOP (tools ran on this machine)\n");
    out.push_str("- Scope: target was in the allowlist at scan time.\n\n");
    out.push_str("## Planned steps\n\n");
    for s in steps {
        out.push_str(&format!("- `{}`\n", s.command.join(" ")));
    }
    out.push_str("\n## Tool output (evidence)\n\n");
    for s in steps {
        out.push_str(&format!("### `$ {}`\n\n", s.command.join(" ")));
        out.push_str(&format!("- Status: **{}**\n\n", s.status));
        if !s.stdout.trim().is_empty() {
            out.push_str("**stdout:**\n\n```\n");
            out.push_str(s.stdout.trim());
            out.push_str("\n```\n\n");
        }
        if !s.stderr.trim().is_empty() {
            out.push_str("**stderr:**\n\n```\n");
            out.push_str(s.stderr.trim());
            out.push_str("\n```\n\n");
        }
    }
    out.push_str("## Findings\n\n");
    let nuclei_file = workdir.join("nuclei.txt");
    let nuclei_out = std::fs::read_to_string(&nuclei_file).unwrap_or_default();
    let findings: Vec<&str> = nuclei_out.lines().filter(|l| !l.trim().is_empty()).collect();
    if findings.is_empty() {
        out.push_str("No findings recorded — see the tool output above for what each tool actually returned.\n");
    } else {
        for f in findings {
            out.push_str(&format!("- {f}\n"));
        }
    }
    out.push_str("\n## Notes\n\nAuthorised testing only. Do not scan a target you do not own or do not have written permission to test.\n");
    out
}

#[tauri::command]
fn run_scan(target: String, confirmed: bool, app: AppHandle) -> Result<String, String> {
    if !confirmed {
        return Err("Authorisation confirmation is required before any scan.".to_string());
    }
    let host = target.trim().to_lowercase();
    if !ALLOWLIST.contains(&host.as_str()) {
        return Err(format!(
            "REFUSED — {host} is not in the allowlist. Only allowlisted targets may be scanned (scanme.nmap.org)."
        ));
    }
    let missing: Vec<&str> = TOOLS
        .iter()
        .copied()
        .filter(|t| tool_path(t).is_none())
        .collect();
    if !missing.is_empty() {
        return Err(format!(
            "Missing tools on this machine: {}. Install subfinder, httpx, nmap and nuclei first (see README).",
            missing.join(", ")
        ));
    }

    let workdir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("reports")
        .join(format!("run-{}", host.replace('.', "-")));
    std::fs::create_dir_all(&workdir).map_err(|e| e.to_string())?;

    let emit = |step: &str, status: &str| {
        let _ = app.emit(
            "scan-progress",
            ProgressPayload {
                step: step.to_string(),
                status: status.to_string(),
            },
        );
    };

    let mut steps: Vec<StepResult> = Vec::new();

    emit("subfinder", "running…");
    let sub = run_step(
        &[
            "subfinder".into(),
            "-d".into(),
            host.clone(),
            "-silent".into(),
            "-o".into(),
            "subdomains.txt".into(),
        ],
        SUBFINDER_TIMEOUT,
        &workdir,
    );
    emit("subfinder", &sub.status);
    steps.push(sub);

    let subs = std::fs::read_to_string(workdir.join("subdomains.txt")).unwrap_or_default();
    if !subs.lines().any(|l| !l.trim().is_empty()) {
        emit("httpx", "skipped — no subdomains found");
        steps.push(StepResult {
            command: vec!["httpx".to_string()],
            status: "skipped".to_string(),
            stdout: String::new(),
            stderr: "Skipped: subfinder returned no subdomains, so httpx had no input.".to_string(),
        });
    } else {
        emit("httpx", "running…");
        let hx = run_step(
            &[
                "httpx".into(),
                "-l".into(),
                "subdomains.txt".into(),
                "-silent".into(),
                "-status-code".into(),
                "-title".into(),
                "-no-color".into(),
                "-timeout".into(),
                "20".into(),
                "-retries".into(),
                "0".into(),
                "-o".into(),
                "httpx.txt".into(),
            ],
            HTTPX_TIMEOUT,
            &workdir,
        );
        emit("httpx", &hx.status);
        steps.push(hx);
    }

    emit("nmap", "running…");
    let nm = run_step(
        &[
            "nmap".into(),
            "-sV".into(),
            "-sT".into(),
            "-Pn".into(),
            "--top-ports".into(),
            "1000".into(),
            "-oN".into(),
            "nmap.txt".into(),
            host.clone(),
        ],
        NMAP_TIMEOUT,
        &workdir,
    );
    emit("nmap", &nm.status);
    steps.push(nm);

    emit("nuclei", "running…");
    let nu = run_step(
        &[
            "nuclei".into(),
            "-target".into(),
            host.clone(),
            "-severity".into(),
            "low,medium,high,critical".into(),
            "-tags".into(),
            "cve".into(),
            "-silent".into(),
            "-no-color".into(),
            "-o".into(),
            "nuclei.txt".into(),
        ],
        NUCLEI_TIMEOUT,
        &workdir,
    );
    emit("nuclei", &nu.status);
    steps.push(nu);

    let report = build_report(&host, &steps, &workdir);
    let report_path = workdir.join(format!("{host}-report.md"));
    std::fs::write(&report_path, &report).map_err(|e| e.to_string())?;
    emit("done", "report written");
    Ok(report)
}

/// Silent background update check (desktop only).
///
/// Runs once at startup in a background task. If an update is available the
/// user is asked with a native dialog; on "Yes" the update is downloaded,
/// installed and the app restarts. Every failure path (offline, no release
/// published yet, bad signature, download error, user said No) fails
/// silently — startup and the app itself are never affected.
#[cfg(desktop)]
fn check_for_updates(app: AppHandle) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    use tauri_plugin_updater::UpdaterExt;

    let _ = tauri::async_runtime::spawn(async move {
        let Ok(updater) = app.updater() else {
            return;
        };
        let Ok(Some(update)) = updater.check().await else {
            return;
        };
        let version = update.version.clone();
        let mut msg = format!(
            "A new version of HackCell is available (v{version}).\n\nUpdate now? The app will download the update and restart to install it."
        );
        if let Some(notes) = update.body.as_deref().filter(|b| !b.trim().is_empty()) {
            let short: String = notes.chars().take(300).collect();
            msg = format!(
                "A new version of HackCell is available (v{version}).\n\n{short}\n\nUpdate now? The app will download the update and restart to install it."
            );
        }
        let app2 = app.clone();
        app.dialog()
            .message(msg)
            .title("HackCell Update")
            .buttons(MessageDialogButtons::YesNo)
            .kind(MessageDialogKind::Info)
            .show(move |confirmed| {
                if !confirmed {
                    return;
                }
                let _ = tauri::async_runtime::spawn(async move {
                    if update
                        .download_and_install(|_, _| {}, || {})
                        .await
                        .is_ok()
                    {
                        app2.restart();
                    }
                    // Install failed: stay silent. The user can retry next launch.
                });
            });
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![check_tools, run_scan])
        .setup(|app| {
            #[cfg(desktop)]
            check_for_updates(app.handle().clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running HackCell");
}

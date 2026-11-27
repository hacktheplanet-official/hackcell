/* HackCell chat — offline-first. Real data only:
   - CVE: live NVD API 2.0 (direct, CORS-open; /api/cve proxy as fallback)
   - Code review: client-side static pattern check, labelled as such
   - Pentest planner: methodology template grounded in the v0.1 pipeline
   Live AI answers need a Groq key (not connected) — /api/status reports it. */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var thread = $('thread'), welcome = $('welcome'), threadComposer = $('thread-composer');
  var input = $('chat-input'), input2 = $('chat-input-2');
  var LS_KEY = 'hackcell.chats.v1';
  var MODEL_KEY = 'hackcell.model.v1';

  var chats = loadChats();
  var currentId = null;
  var liveAI = false;

  /* ---------- desktop build ----------
     In the Tauri desktop app the API calls go to the live HackCell site:
     the Groq key lives server-side, so the desktop app never ships a key.
     In the browser build API_BASE is '' (same-origin /api). */
  var API_BASE = (window.__TAURI__ ? 'https://hackcell.hackthepalnte.co.uk' : '');
  function api(path) { return API_BASE + path; }
  function isDesktop() { return !!(window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke); }

  /* ---------- small helpers ---------- */
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function md(src) {
    // Minimal markdown: code fences, headings, bold, italic, inline code,
    // links, lists, paragraphs. Segments HackCell itself generates as HTML
    // (severity pills, callout boxes) are stashed before escaping so they
    // render as markup, not literal text.
    var blocks = [];
    function stash(html) { blocks.push(html); return '\u0000' + (blocks.length - 1) + '\u0000'; }
    src = src.replace(/```(\w*)\n?([\s\S]*?)```/g, function (m, lang, code) {
      return stash('<pre><code>' + esc(code.replace(/\n$/, '')) + '</code></pre>');
    });
    src = src.replace(/<span class="sev[^"]*">[^<]*<\/span>/g, function (m) { return stash(m); });
    src = src.replace(/<div class="callout[^"]*">[\s\S]*?<\/div>/g, function (m) { return stash(m); });
    src = src.replace(/`([^`\n]+)`/g, function (m, code) {
      return stash('<code>' + esc(code) + '</code>');
    });
    src = src.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, function (m, text, url) {
      return stash('<a href="' + esc(url) + '" target="_blank" rel="noopener">' + esc(text) + '</a>');
    });
    var out = esc(src);
    out = out.replace(/^### (.*)$/gm, '<h3>$1</h3>')
             .replace(/^## (.*)$/gm, '<h2>$1</h2>')
             .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
             .replace(/_([^_\n]+)_/g, '<em>$1</em>');
    var lines = out.split('\n'), html = '', inList = null;
    lines.forEach(function (line) {
      var li = line.match(/^\s*[-*] (.*)$/);
      var ol = line.match(/^\s*\d+\. (.*)$/);
      var tag = null;
      if (li) { if (inList !== 'ul') { if (inList) html += '</' + inList + '>'; html += '<ul>'; inList = 'ul'; } html += '<li>' + li[1] + '</li>'; return; }
      if (ol) { if (inList !== 'ol') { if (inList) html += '</' + inList + '>'; html += '<ol>'; inList = 'ol'; } html += '<li>' + ol[1] + '</li>'; return; }
      if (inList) { html += '</' + inList + '>'; inList = null; }
      if (/^\s*$/.test(line)) return;
      if (/^<h[23]>/.test(line) || /^\u0000\d+\u0000$/.test(line)) { html += line; return; }
      html += '<p>' + line + '</p>';
    });
    if (inList) html += '</' + inList + '>';
    html = html.replace(/\u0000(\d+)\u0000/g, function (m, i) { return blocks[+i]; });
    return html;
  }
  function scrollBottom() {
    var area = $('chat-area');
    area.scrollTop = area.scrollHeight;
  }
  function el(html) {
    var d = document.createElement('div');
    d.innerHTML = html;
    return d.firstChild;
  }

  /* ---------- chat store ---------- */
  function loadChats() {
    try { return JSON.parse(localStorage.getItem(LS_KEY) || '[]'); } catch (e) { return []; }
  }
  function saveChats() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(chats.slice(0, 30))); } catch (e) {}
  }
  function newChat(title) {
    var c = { id: 'c' + Date.now(), title: title || 'New chat', created: Date.now(), messages: [] };
    chats.unshift(c);
    currentId = c.id;
    saveChats();
    renderRecents();
    showWelcome();
    thread.innerHTML = '';
    return c;
  }
  function currentChat() {
    return chats.find(function (c) { return c.id === currentId; });
  }
  function setTitleFrom(text) {
    var c = currentChat();
    if (c && (c.title === 'New chat' || !c.title)) {
      c.title = text.length > 48 ? text.slice(0, 48) + '…' : text;
      saveChats();
      renderRecents();
    }
  }
  function renderRecents() {
    var list = $('recents-list');
    list.innerHTML = '';
    $('recents-empty').style.display = chats.length ? 'none' : 'block';
    chats.forEach(function (c) {
      var b = el('<button class="side-item" data-id="' + c.id + '"><span class="side-ico">◷</span><span class="side-title"></span><span class="side-del" title="Delete chat">×</span></button>');
      b.querySelector('.side-title').textContent = c.title;
      b.addEventListener('click', function (e) {
        if (e.target.classList.contains('side-del')) {
          chats = chats.filter(function (x) { return x.id !== c.id; });
          saveChats(); renderRecents();
          if (currentId === c.id) { currentId = null; showWelcome(); }
          return;
        }
        openChat(c.id);
      });
      list.appendChild(b);
    });
  }
  function openChat(id) {
    var c = chats.find(function (x) { return x.id === id; });
    if (!c) return;
    currentId = id;
    showThread();
    thread.innerHTML = '';
    c.messages.forEach(function (m) {
      if (m.kind === 'html') appendHtml(m.role, m.html);
      else appendMsg(m.role, m.text);
    });
    renderRecents();
    scrollBottom();
  }

  /* ---------- view switching ---------- */
  function showWelcome() {
    welcome.classList.remove('hidden');
    thread.classList.add('hidden');
    threadComposer.classList.add('hidden');
  }
  function showThread() {
    welcome.classList.add('hidden');
    thread.classList.remove('hidden');
    threadComposer.classList.remove('hidden');
  }

  /* ---------- message rendering ---------- */
  function appendMsg(role, text) {
    var d = el('<div class="msg ' + role + '"><div class="msg-role">' + (role === 'user' ? 'You' : 'HackCell') + '</div><div class="msg-body"></div></div>');
    d.querySelector('.msg-body').innerHTML = role === 'user' ? esc(text) : md(text);
    thread.appendChild(d);
    scrollBottom();
    return d;
  }
  function appendHtml(role, html) {
    var d = el('<div class="msg ' + role + '"><div class="msg-role">' + (role === 'user' ? 'You' : 'HackCell') + '</div><div class="msg-body"></div></div>');
    d.querySelector('.msg-body').innerHTML = html;
    thread.appendChild(d);
    scrollBottom();
    return d;
  }
  function record(role, text, kind, html) {
    var c = currentChat();
    if (!c) return;
    c.messages.push(kind === 'html' ? { role: role, kind: 'html', html: html } : { role: role, text: text });
    saveChats();
  }
  function say(text) { record('assistant', text); return appendMsg('assistant', text); }
  function sayHtml(html) { record('assistant', null, 'html', html); return appendHtml('assistant', html); }
  function sayTyping() {
    var d = el('<div class="msg assistant"><div class="msg-role">HackCell</div><div class="msg-body"><span class="typing">Working…</span></div></div>');
    thread.appendChild(d); scrollBottom();
    return d;
  }

  /* ---------- theme (dark is the default) ---------- */
  var THEME_KEY = 'hackcell.theme.v1';
  var themeToggle = $('theme-toggle');
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    try { localStorage.setItem(THEME_KEY, theme); } catch (e) {}
    if (themeToggle) {
      themeToggle.textContent = theme === 'light' ? '\u263E' : '\u2600';
      themeToggle.title = theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme';
      themeToggle.setAttribute('aria-label', themeToggle.title);
    }
  }
  var savedTheme = 'dark';
  try { savedTheme = localStorage.getItem(THEME_KEY) || 'dark'; } catch (e) {}
  if (savedTheme !== 'light' && savedTheme !== 'dark') savedTheme = 'dark';
  applyTheme(savedTheme);
  if (themeToggle) themeToggle.addEventListener('click', function () {
    applyTheme(document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light');
  });

  /* ---------- status ---------- */
  fetch(api('/api/status')).then(function (r) { return r.json(); }).then(function (s) {
    liveAI = !!s.groqConfigured;
    $('status-text').textContent = liveAI ? 'Live AI connected' : 'Offline mode';
    $('status-pill').classList.toggle('live', liveAI);
    $('status-pill').classList.toggle('offline', !liveAI);
    $('model-note').textContent = liveAI ? 'live' : 'offline — needs Groq key';
    if (liveAI) {
      var wf = $('welcome-foot');
      if (wf) wf.textContent = 'Live AI connected (Groq). Ask anything in the box above — or use the three entries: the CVE lookup reads the live NVD database, the code check is a static pattern scan, and the pentest planner is methodology, not scan output.';
    }
  }).catch(function () { /* static preview: offline is the honest default */ });

  /* ---------- model selector ---------- */
  var modelSelect = $('model-select');
  try { modelSelect.value = localStorage.getItem(MODEL_KEY) || 'gpt-oss-120b'; } catch (e) {}
  if (!modelSelect.value) modelSelect.value = 'gpt-oss-120b';
  modelSelect.addEventListener('change', function () {
    try { localStorage.setItem(MODEL_KEY, modelSelect.value); } catch (e) {}
    var name = modelSelect.options[modelSelect.selectedIndex].text;
    if (!liveAI) {
      say('**' + name + '** is selected, but live AI answers are not connected yet — they need a free Groq key set in the Pages project. Until then I run in offline mode: the three entries on the home screen still work with real data (live NVD lookup, static code patterns, and the pentest planner).');
    } else {
      say('**' + name + '** selected. Live AI answers are on.');
    }
  });

  /* ---------- sidebar ---------- */
  function setSidebar(open) {
    $('sidebar').classList.toggle('closed', !open);
    $('main').classList.toggle('sidebar-hidden', !open);
  }
  $('sidebar-toggle').addEventListener('click', function () { setSidebar(false); });
  $('sidebar-open').addEventListener('click', function () { setSidebar(true); });
  if (window.innerWidth <= 860) setSidebar(false);
  $('new-chat-btn').addEventListener('click', function () {
    newChat();
    if (window.innerWidth <= 860) setSidebar(false);
  });
  document.querySelector('.project-item').addEventListener('click', function () {
    newChat('HackCell v0.1 CLI');
    showThread();
    say('## HackCell v0.1 CLI\n\nThe terminal-first build the chat UI is based on. Pipeline:\n\n1. **Allowlist check** — only targets listed in `allowlist.txt` may be scanned (starts with `scanme.nmap.org`, Nmap\'s own authorised test host).\n2. **Subdomain enum** — subfinder.\n3. **Liveness** — httpx.\n4. **Port / service scan** — nmap.\n5. **CVE scan** — nuclei.\n6. **Markdown report** — every finding carries evidence.\n\nDry run by default; `--execute` only for allowlisted targets, after an interactive `yes`. No exploitation, no DoS, no destructive modules in v0.1.\n\nWant a scoped plan for a target of your own? Use **Plan a pentest** from the home screen.');
  });

  /* ---------- modals ---------- */
  var backdrop = $('modal-backdrop'), modalBody = $('modal-body');
  function openModal(html) {
    modalBody.innerHTML = html;
    backdrop.classList.remove('hidden');
  }
  function closeModal() { backdrop.classList.add('hidden'); }
  $('modal-close').addEventListener('click', closeModal);
  backdrop.addEventListener('click', function (e) { if (e.target === backdrop) closeModal(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeModal(); });
  document.querySelectorAll('.top-btn:not(#theme-toggle)').forEach(function (b) {
    b.addEventListener('click', function () {
      var kind = b.getAttribute('data-modal');
      if (kind === 'cli') {
        openModal('<h2>CLI Setup</h2><p>The HackCell v0.1 CLI is the terminal build this chat is based on. Python 3.12, standard library only; the external tools are free.</p><pre>cd hackcell-v01\npython3 -m hackcell.cli check-tools\npython3 -m hackcell.cli scan scanme.nmap.org        # dry run, safe\npython3 -m hackcell.cli scan example.com            # refused: not allowlisted</pre><p><strong>Authorised testing only.</strong> Only targets listed in <code>allowlist.txt</code> may ever be scanned. The CLI refuses anything else before running a single tool.</p>');
      } else if (kind === 'desktop') {
        openModal('<h2>Desktop App</h2><p>Not built yet. HackCell v0.1 is a CLI plus this web chat preview. A desktop app is on the roadmap — nothing to download right now, and this page will not pretend otherwise.</p>');
      } else {
        openModal('<h2>Try 24h for $1</h2><p>Billing is not set up yet — there is nothing to pay for. Everything in this preview is free while HackCell is in development: the pentest planner, the code pattern check, and the live CVE lookup all work now, no account and no card.</p>');
      }
    });
  });

  /* ---------- composer ---------- */
  function autoresize(t) { t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 220) + 'px'; }
  [input, input2].forEach(function (t) {
    t.addEventListener('input', function () { autoresize(t); });
    t.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendCurrent(t); }
    });
  });
  $('send-btn').addEventListener('click', function () { sendCurrent(input); });
  $('send-btn-2').addEventListener('click', function () { sendCurrent(input2); });

  function sendCurrent(t) {
    var text = t.value.trim();
    if (!text) return;
    t.value = ''; t.style.height = 'auto';
    if (!currentChat()) newChat();
    showThread();
    record('user', text);
    appendMsg('user', text);
    setTitleFrom(text);
    route(text);
  }

  function askAI(text) {
    var typing = sayTyping();
    var history = [];
    var c = currentChat();
    if (c) {
      c.messages.slice(-10).forEach(function (m) {
        if (typeof m.text !== 'string') return; // skip HTML flow panels
        history.push({ role: m.role === 'user' ? 'user' : 'assistant', content: m.text });
      });
    }
    fetch(api('/api/chat'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: modelSelect.value, messages: history })
    }).then(function (r) { return r.json(); }).then(function (d) {
      typing.remove();
      if (d.text) { say(d.text); return; }
      say('**Live AI did not return an answer.**\n\n' + (d.error ? esc(d.error) : 'Empty response. Try again in a moment.'));
    }).catch(function (err) {
      typing.remove();
      say('**Could not reach the live AI.**\n\n' + esc(err.message) + '\n\nThe offline tools still work: plan a pentest, explain a CVE, or review code.');
    });
  }

  function route(text) {
    var cve = text.match(/CVE-\d{4}-\d{4,7}/i);
    var lower = text.toLowerCase();
    if (cve) { explainCVE(cve[0].toUpperCase()); return; }
    if (/\b(pentest|pen test|plan a (test|scan)|scope)\b/.test(lower)) { startPentestFlow(); return; }
    if (/\b(review|audit|check)\b.*\b(code|vulnerab)/.test(lower) || /```/.test(text) || /function |def |<script|SELECT .* FROM/i.test(text)) { startCodeFlow(text); return; }
    if (/\bcve\b/.test(lower)) { startCVEFlow(); return; }
    if (liveAI) { askAI(text); return; }
    say('I am running in **offline mode** — live AI answers need a free Groq key, which is not connected yet. What I can do right now, with real data:\n\n- **Plan a pentest** — give me a target and scope and I will build a scope document, recon steps and a test checklist from the v0.1 pipeline.\n- **Explain a CVE** — paste a CVE ID (for example `CVE-2024-21893`) and I will look it up live in the NVD database.\n- **Review code for vulnerabilities** — paste code and I will run a static pattern check (labelled as such — it is not AI output).\n\nType one of those, or tap a card on the home screen.');
  }

  /* ---------- entry cards ---------- */
  document.querySelectorAll('.entry-card').forEach(function (card) {
    card.addEventListener('click', function () {
      var entry = card.getAttribute('data-entry');
      newChat(card.querySelector('.card-title').textContent);
      showThread();
      if (entry === 'pentest') startPentestFlow();
      else if (entry === 'code') startCodeFlow();
      else startCVEFlow();
    });
  });

  /* ================================================================
     (1) PLAN A PENTEST
     ================================================================ */
  function startPentestFlow() {
    var d = sayHtml(
      '<h2>Plan a pentest</h2>' +
      '<p>Tell me the target and the scope. I generate a scope document, recon steps and a test checklist from the HackCell v0.1 pipeline (allowlist → subfinder → httpx → nmap → nuclei → Markdown report). This is methodology — no scan is run from this page.</p>' +
      '<div class="flow-panel">' +
        '<div class="field"><label for="pt-target">Target (domain or IP)</label>' +
        '<input type="text" id="pt-target" placeholder="e.g. scanme.nmap.org" autocomplete="off">' +
        '<div class="hint">Use a target you own, or the authorised test host scanme.nmap.org.</div></div>' +
        '<div class="field"><label>In scope</label>' +
        '<label class="check-row"><input type="checkbox" id="pt-sub" checked> Subdomain enumeration (subfinder)</label>' +
        '<label class="check-row"><input type="checkbox" id="pt-live" checked> Liveness / HTTP probing (httpx)</label>' +
        '<label class="check-row"><input type="checkbox" id="pt-ports" checked> Port &amp; service scan (nmap)</label>' +
        '<label class="check-row"><input type="checkbox" id="pt-cve" checked> CVE / misconfiguration scan (nuclei)</label></div>' +
        '<div class="field"><label for="pt-notes">Notes / out-of-scope (optional)</label>' +
        '<input type="text" id="pt-notes" placeholder="e.g. production API is out of scope; no DoS testing"></div>' +
        '<label class="check-row"><input type="checkbox" id="pt-auth"> I confirm I own this target or have written authorisation to test it.</label>' +
        '<div class="btn-row"><button class="btn" id="pt-go">Generate plan</button></div>' +
      '</div>');
    d.querySelector('#pt-go').addEventListener('click', function () {
      var target = d.querySelector('#pt-target').value.trim();
      var auth = d.querySelector('#pt-auth').checked;
      if (!target) { alert('Enter a target first.'); return; }
      if (!/^([a-zA-Z0-9.-]+\.[a-zA-Z]{2,}|(\d{1,3}\.){3}\d{1,3})$/.test(target)) { alert('That does not look like a domain or IPv4 address.'); return; }
      if (!auth) { alert('Authorisation is required before any plan is generated. Tick the confirmation box — or test scanme.nmap.org, the authorised test host.'); return; }
      var scope = {
        sub: d.querySelector('#pt-sub').checked,
        live: d.querySelector('#pt-live').checked,
        ports: d.querySelector('#pt-ports').checked,
        cve: d.querySelector('#pt-cve').checked
      };
      var notes = d.querySelector('#pt-notes').value.trim();
      generatePentestPlan(target, scope, notes);
    });
  }

  function generatePentestPlan(target, scope, notes) {
    var steps = [];
    var n = 1;
    steps.push('**Step ' + (n++) + ' — Allowlist check.** Confirm `' + target + '` is listed in `allowlist.txt`. If it is not, stop: the scan is refused before any tool runs.');
    if (scope.sub) steps.push('**Step ' + (n++) + ' — Subdomain enumeration (subfinder).** `subfinder -d ' + target + ' -o subdomains.txt`. Collect every subdomain in scope; drop anything outside the agreed scope.');
    if (scope.live) steps.push('**Step ' + (n++) + ' — Liveness & HTTP probing (httpx).** `httpx -l subdomains.txt -o live.txt`. Keep only live hosts; record status code, title and tech stack for each.');
    if (scope.ports) steps.push('**Step ' + (n++) + ' — Port & service scan (nmap).** `nmap -sV -sC -iL live.txt -oA nmap-' + target.replace(/\./g, '-') + '`. Non-destructive flags only — no DoS, no brute force.');
    if (scope.cve) steps.push('**Step ' + (n++) + ' — CVE & misconfiguration scan (nuclei).** `nuclei -l live.txt -o nuclei.txt`. Every finding must carry evidence (tool output + request/response).');
    steps.push('**Step ' + (n++) + ' — Markdown report.** One report per target: scope, tools and flags used, findings with severity + evidence, remediation. No finding without evidence.');
    var checklist = [
      'Written authorisation on file before any tool runs',
      'Target is in `allowlist.txt` (scope guardrail)',
      'Out-of-scope hosts excluded from every tool input file',
      'Non-destructive flags only — no exploitation, no DoS',
      'Human approval before each phase (human-in-the-loop)',
      'Every finding has evidence attached',
      'Report written to `reports/` as Markdown',
      'Retest window agreed with the target owner'
    ];
    var doc =
      '## Pentest plan — ' + target + '\n\n' +
      '<div class="callout"><strong>Authorisation required.</strong> This plan is methodology only. Do not run any step against a target you do not own or have written permission to test. HackCell v0.1 refuses non-allowlisted targets by design.</div>\n\n' +
      '### Scope\n\n' +
      '- **Target:** `' + target + '`\n' +
      '- **Subdomain enum:** ' + (scope.sub ? 'in scope (subfinder)' : 'out of scope') + '\n' +
      '- **Liveness probing:** ' + (scope.live ? 'in scope (httpx)' : 'out of scope') + '\n' +
      '- **Port / service scan:** ' + (scope.ports ? 'in scope (nmap)' : 'out of scope') + '\n' +
      '- **CVE scan:** ' + (scope.cve ? 'in scope (nuclei)' : 'out of scope') + '\n' +
      (notes ? '- **Notes:** ' + notes + '\n' : '') +
      '- **Explicitly out of scope:** exploitation, DoS / load testing, social engineering, and anything not listed above.\n\n' +
      '### Recon steps\n\n' + steps.join('\n') + '\n\n' +
      '### Test checklist\n\n' + checklist.map(function (c) { return '- ☐ ' + c; }).join('\n') + '\n\n' +
      '### Suggested CLI run\n\nDry run first — it prints the plan and runs nothing:\n\n```\npython3 -m hackcell.cli scan ' + target + '\n```\n\nReal run, asks for confirmation first:\n\n```\npython3 -m hackcell.cli scan ' + target + ' --execute\n```';
    var msgEl = say(doc);
    var btnRow = el('<div class="btn-row"><button class="btn ghost">Download plan (.md)</button></div>');
    msgEl.querySelector('.msg-body').appendChild(btnRow);
    btnRow.querySelector('button').addEventListener('click', function () {
      var plain = doc.replace(/<[^>]+>/g, '');
      var blob = new Blob([plain], { type: 'text/markdown' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'pentest-plan-' + target.replace(/[^a-zA-Z0-9-]/g, '-') + '.md';
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
    });
    /* Desktop only: run the plan's scan on this machine (tools must be
       installed locally; allowlisted targets only; non-destructive). */
    if (isDesktop()) {
      var runRow = el('<div class="btn-row"><button class="btn">Run scan on this machine</button></div>');
      msgEl.querySelector('.msg-body').appendChild(runRow);
      runRow.querySelector('button').addEventListener('click', function () { runDesktopScan(target); });
    }
  }

  /* Desktop scan: invokes the Tauri backend, shows live step progress,
     then renders the Markdown report with a download button. */
  function runDesktopScan(target) {
    if (!isDesktop()) return;
    var body = say('**Desktop scan — ' + esc(target) + '**\n\nStarting…\n\nRunning the tools on your machine: subfinder → httpx → nmap → nuclei. Allowlisted targets only; non-destructive flags.');
    var bodyEl = body.querySelector('.msg-body');
    var lines = [];
    var renderProgress = function () {
      bodyEl.innerHTML = md('**Desktop scan — ' + esc(target) + '**\n\n' + lines.map(function (l) { return '- ' + l; }).join('\n'));
      scrollBottom();
    };
    var unlisten = null;
    window.__TAURI__.event.listen('scan-progress', function (e) {
      var p = e.payload || {};
      lines.push('**' + esc(p.step || 'step') + ':** ' + esc(p.status || ''));
      renderProgress();
    }).then(function (u) { unlisten = u; });
    window.__TAURI__.core.invoke('run_scan', { target: target, confirmed: true }).then(function (report) {
      if (unlisten) unlisten();
      bodyEl.innerHTML = md(report);
      var dl = el('<div class="btn-row"><button class="btn ghost">Download report (.md)</button></div>');
      bodyEl.appendChild(dl);
      dl.querySelector('button').addEventListener('click', function () {
        var blob = new Blob([report], { type: 'text/markdown' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'hackcell-report-' + target.replace(/[^a-zA-Z0-9-]/g, '-') + '.md';
        a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
      });
      scrollBottom();
    }).catch(function (err) {
      if (unlisten) unlisten();
      bodyEl.innerHTML = md('**Desktop scan refused or failed.**\n\n' + esc(String(err && err.message ? err.message : err)) + '\n\nCheck that subfinder, httpx, nmap and nuclei are installed on this machine, and that the target is allowlisted (scanme.nmap.org, or a target you own and added to the allowlist).');
      scrollBottom();
    });
  }

  /* Desktop only: open external links in the system browser. */
  if (isDesktop()) {
    document.addEventListener('click', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('a[href^="http"]') : null;
      if (!a) return;
      e.preventDefault();
      if (window.__TAURI__.opener && window.__TAURI__.opener.open) {
        window.__TAURI__.opener.open(a.href);
      } else {
        window.open(a.href, '_blank');
      }
    });
  }

  /* ================================================================
     (2) EXPLAIN A CVE — live NVD lookup
     ================================================================ */
  function startCVEFlow() {
    var d = sayHtml(
      '<h2>Explain a CVE</h2>' +
      '<p>Enter a CVE ID. I look it up live in the <strong>National Vulnerability Database</strong> (NVD API 2.0) and show the real description, CVSS severity, CWE and references — plus detection and remediation guidance derived from that record. If NVD is unreachable I will say so; CVE details are never invented.</p>' +
      '<div class="flow-panel">' +
        '<div class="field"><label for="cve-id">CVE ID</label>' +
        '<input type="text" id="cve-id" placeholder="e.g. CVE-2024-21893" autocomplete="off">' +
        '<div class="hint">Format: CVE-YYYY-NNNNN. Example: CVE-2024-21893 (Ivanti Connect Secure SSRF).</div></div>' +
        '<div class="btn-row"><button class="btn" id="cve-go">Look up</button></div>' +
      '</div>');
    var go = function () {
      var id = d.querySelector('#cve-id').value.trim().toUpperCase();
      if (!/^CVE-\d{4}-\d{4,7}$/.test(id)) { alert('Enter a valid CVE ID, e.g. CVE-2024-21893.'); return; }
      explainCVE(id);
    };
    d.querySelector('#cve-go').addEventListener('click', go);
    d.querySelector('#cve-id').addEventListener('keydown', function (e) { if (e.key === 'Enter') go(); });
  }

  function fetchCVE(id) {
    var direct = 'https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=' + encodeURIComponent(id);
    return fetch(direct).then(function (r) {
      if (!r.ok) throw new Error('NVD returned HTTP ' + r.status);
      return r.json();
    }).catch(function () {
      // Fallback: same-origin Pages Function proxy (avoids any CORS/rate-limit edge).
      return fetch(api('/api/cve?cveId=') + encodeURIComponent(id)).then(function (r) {
        if (!r.ok) throw new Error('NVD proxy returned HTTP ' + r.status);
        return r.json();
      });
    });
  }

  function explainCVE(id) {
    var typing = sayTyping();
    fetchCVE(id).then(function (data) {
      typing.remove();
      var vulns = (data && data.vulnerabilities) || [];
      if (!vulns.length) {
        say('**' + id + ' was not found in the NVD.**\n\nEither the ID is mistyped, or NVD has no record for it yet (newly reserved CVEs can take time to appear). Double-check the ID and try again — I will not guess at CVE details.');
        return;
      }
      var cve = vulns[0].cve;
      var desc = (cve.descriptions || []).find(function (x) { return x.lang === 'en'; });
      var descText = desc ? desc.value : 'No English description published by NVD.';
      var metrics = cve.metrics || {};
      var cvss31 = (metrics.cvssMetricV31 || [])[0];
      var cvss30 = (metrics.cvssMetricV30 || [])[0];
      var cvss2 = (metrics.cvssMetricV2 || [])[0];
      var sev = cvss31 || cvss30 || cvss2;
      var sevRow = sev
        ? '| ' + (cvss31 ? 'CVSS 3.1' : cvss30 ? 'CVSS 3.0' : 'CVSS 2.0') + ' | **' + sev.cvssData.baseScore + ' ' + (sev.cvssData.baseSeverity || '') + '** | `' + sev.cvssData.vectorString + '` |'
        : '| CVSS | _Not scored by NVD yet_ | — |';
      var cwes = (cve.weaknesses || []).map(function (w) {
        return (w.description || []).map(function (x) { return x.value; }).join(', ');
      }).filter(Boolean).join(', ') || 'Not assigned';
      var refs = (cve.references || []).slice(0, 8).map(function (r) {
        var tags = (r.tags || []).join(', ');
        return '- [' + (r.url.length > 80 ? r.url.slice(0, 80) + '…' : r.url) + '](' + r.url + ')' + (tags ? ' — ' + tags : '');
      }).join('\n') || '_No references listed by NVD._';
      var cpes = [];
      (cve.configurations || []).forEach(function (cfg) {
        (cfg.nodes || []).forEach(function (node) {
          (node.cpeMatch || []).forEach(function (m) {
            if (m.criteria) cpes.push(m.criteria);
          });
        });
      });
      var affected = cpes.slice(0, 6).map(function (c) { return '- `' + c + '`'; }).join('\n') || '_NVD lists no CPE configuration for this record._';
      var out =
        '## ' + cve.id + '\n\n' +
        '| Field | Value |\n|---|---|\n' +
        '| Status | ' + (cve.vulnStatus || '—') + ' |\n' +
        '| Published | ' + (cve.published || '—').slice(0, 10) + ' |\n' +
        '| Last modified | ' + (cve.lastModified || '—').slice(0, 10) + ' |\n' +
        '| CWE | ' + cwes + ' |\n' +
        '| Source | ' + (cve.sourceIdentifier || '—') + ' |\n\n' +
        '### Description\n\n' + descText + '\n\n' +
        '### Severity\n\n| Version | Score | Vector |\n|---|---|---|\n' + sevRow + '\n\n' +
        '### Affected products (CPE)\n\n' + affected + '\n\n' +
        '### Detection\n\n' +
        '- Match your installed software versions against the CPE list above; anything at or below the vulnerable version is exposed.\n' +
        '- For a live check, see whether nuclei ships a template for this CVE (`nuclei -t cves/' + cve.published.slice(0, 4) + '/' + cve.id + '.yaml`) and run it against in-scope hosts — only against targets you are authorised to test.\n' +
        '- Check vendor advisories in the references below for the exact affected versions and any detection signatures.\n\n' +
        '### Remediation\n\n' +
        '- Apply the vendor patch from the references below — patching is the fix for almost every CVE; there is no generic code change that fixes a named CVE.\n' +
        '- If no patch exists yet: restrict access to the affected service, disable the vulnerable component if possible, and monitor vendor advisories for a fix.\n' +
        '- After patching, re-scan with nuclei to confirm the finding is gone, and record the evidence in your report.\n\n' +
        '### References\n\n' + refs + '\n\n' +
        '_Source: NVD API 2.0, fetched live just now. Guidance above is general remediation practice derived from this record — not a vendor advisory._';
      say(out);
    }).catch(function (err) {
      typing.remove();
      say('**Could not reach the NVD for ' + id + '.**\n\n' + esc(err.message) + '\n\nThe NVD API is free but rate-limited (5 requests per 30 seconds without a key). Wait a few seconds and try again. I will not invent CVE details — if the lookup fails, there is no answer to give.');
    });
  }

  /* ================================================================
     (3) REVIEW CODE — client-side static pattern check
     ================================================================ */
  var RULES = [
    { id: 'eval', sev: 'Critical', re: /\beval\s*\(|new\s+Function\s*\(/, title: 'Dynamic code execution — eval() / new Function()', fix: 'Never execute strings as code. Use JSON.parse for data, or a strict allowlist + switch for behaviour.' },
    { id: 'innerHTML', sev: 'High', re: /\.innerHTML\s*=|document\.write\s*\(|dangerouslySetInnerHTML/, title: 'Unsafe HTML injection — innerHTML / document.write', fix: 'Use textContent / createElement, or a sanitiser (e.g. DOMPurify) before inserting any user-controlled string as HTML.' },
    { id: 'sql-concat', sev: 'High', re: /(SELECT|INSERT|UPDATE|DELETE|WHERE)[\s\S]{0,120}?\+|\+\s*['"`][\s\S]{0,80}?(SELECT|FROM|WHERE)/i, title: 'Possible SQL injection — query built by string concatenation', fix: 'Use parameterised queries / prepared statements (e.g. db.query("SELECT … WHERE id = ?", [id])). Never concatenate user input into SQL.' },
    { id: 'shell', sev: 'Critical', re: /os\.system\s*\(|subprocess\.(call|run|Popen)\s*\([^)]*shell\s*=\s*True|child_process\.exec\s*\(|execSync\s*\(/, title: 'Command injection — shell execution with possible user input', fix: 'Avoid shell=True / exec with strings. Use execFile/spawn with an argument array, and validate input against an allowlist.' },
    { id: 'secret', sev: 'High', re: /(api[_-]?key|password|passwd|secret|access[_-]?token)\s*[:=]\s*['"][^'"]{6,}['"]/i, title: 'Hardcoded secret', fix: 'Move secrets to environment variables or a secret manager. Rotate any secret that was committed, and add it to .gitignore.' },
    { id: 'pickle', sev: 'High', re: /pickle\.loads?\s*\(|yaml\.load\s*\(\s*[^,)]*\)|marshal\.loads?\s*\(/, title: 'Unsafe deserialisation — pickle / yaml.load', fix: 'Use yaml.safe_load, and never unpickle data from untrusted sources. Prefer JSON for untrusted input.' },
    { id: 'crypto-weak', sev: 'Medium', re: /md5\s*\(|sha1\s*\(|DES\.|RC4|createCipher\s*\(/, title: 'Weak cryptography — MD5 / SHA-1 / legacy cipher', fix: 'Use SHA-256 or better for hashing, bcrypt/argon2 for passwords, and AES-GCM for encryption.' },
    { id: 'http', sev: 'Low', re: /https?:\/\/[^\s'"]+|requests\.get\s*\(\s*['"]http:\/\//, title: 'Plain HTTP URL', fix: 'Use HTTPS everywhere. Plain HTTP exposes data and credentials in transit.' },
    { id: 'xss-reflect', sev: 'Medium', re: /res\.send\s*\(\s*req\.(query|params|body)|echo\s+\$_(GET|POST|REQUEST)|print\s*\(\s*request\.(args|form)/, title: 'Possible reflected XSS — user input sent back unescaped', fix: 'Escape output for its context (HTML-encode), or use a framework template engine that escapes by default.' },
    { id: 'ssrf', sev: 'High', re: /(requests|fetch|axios|urllib|http\.get)\s*\(\s*[a-zA-Z_$][\w$]*\s*\)/, title: 'Possible SSRF — request URL comes from a variable', fix: 'Validate the URL against an allowlist of hosts/schemes, block private IP ranges, and never pass raw user input as a fetch URL.' },
    { id: 'nosql', sev: 'Medium', re: /\$where|\$ne|\$gt|find\s*\(\s*req\.body/, title: 'Possible NoSQL injection', fix: 'Validate and type-check query inputs; never pass req.body directly into a MongoDB query object.' },
    { id: 'random', sev: 'Low', re: /Math\.random\s*\(\)|random\.random\s*\(\)/, title: 'Insecure randomness used', fix: 'For tokens, keys or anything security-sensitive use crypto.randomBytes / secrets, not Math.random.' }
  ];

  function startCodeFlow(prefill) {
    var d = sayHtml(
      '<h2>Review code for vulnerabilities</h2>' +
      '<p>Paste code below. I run a <strong>static pattern check</strong> in your browser — it flags dangerous sinks (eval, innerHTML, SQL concatenation, hardcoded secrets, shell execution, weak crypto, and more) with severity and a fix for each.</p>' +
      '<div class="callout info"><strong>Pattern check — not AI review.</strong> This is a fixed set of rules running locally; it can miss real flaws and can flag safe code. AI review needs the Groq key, which is not connected yet. Nothing you paste leaves your browser.</div>' +
      '<div class="flow-panel">' +
        '<div class="field"><label for="code-input">Code to review</label>' +
        '<textarea id="code-input" placeholder="Paste code here…" spellcheck="false"></textarea></div>' +
        '<div class="btn-row"><button class="btn" id="code-go">Run pattern check</button></div>' +
      '</div>');
    var ta = d.querySelector('#code-input');
    if (prefill) ta.value = prefill;
    var go = function () {
      var code = ta.value;
      if (!code.trim()) { alert('Paste some code first.'); return; }
      reviewCode(code);
    };
    d.querySelector('#code-go').addEventListener('click', go);
  }

  function reviewCode(code) {
    var lines = code.split('\n');
    var findings = [];
    RULES.forEach(function (rule) {
      var m = rule.re.exec(code);
      if (!m) return;
      var idx = m.index;
      var lineNo = code.slice(0, idx).split('\n').length;
      var lineText = (lines[lineNo - 1] || '').trim().slice(0, 120);
      findings.push({ rule: rule, line: lineNo, snippet: lineText });
    });
    var order = { Critical: 0, High: 1, Medium: 2, Low: 3 };
    findings.sort(function (a, b) { return order[a.rule.sev] - order[b.rule.sev]; });
    var counts = {};
    findings.forEach(function (f) { counts[f.rule.sev] = (counts[f.rule.sev] || 0) + 1; });
    var summary = Object.keys(counts).sort(function (a, b) { return order[a] - order[b]; })
      .map(function (s) { return counts[s] + ' ' + s.toLowerCase(); }).join(', ');
    var out;
    if (!findings.length) {
      out = '## Code review — pattern check\n\n**No matches found.** None of the ' + RULES.length + ' patterns matched the ' + lines.length + ' lines you pasted.\n\nThat is not a clean bill of health — this check only looks for known dangerous patterns. It cannot see logic flaws, auth bugs, or business-logic issues. AI review (needs the Groq key) would go deeper.';
    } else {
      out = '## Code review — pattern check\n\n**' + findings.length + ' finding' + (findings.length > 1 ? 's' : '') + ' (' + summary + ')** in ' + lines.length + ' lines, from ' + RULES.length + ' static rules.\n\n' +
        findings.map(function (f, i) {
          return '### ' + (i + 1) + '. ' + f.rule.title + '<span class="sev sev-' + f.rule.sev.toLowerCase() + '">' + f.rule.sev + '</span>\n\n' +
            '- **Line ' + f.line + ':** `' + f.snippet.replace(/`/g, "'") + '`\n' +
            '- **Fix:** ' + f.rule.fix + '\n';
        }).join('\n') +
        '\n<div class="callout info"><strong>Pattern check — not AI review.</strong> These are fixed rules running in your browser. Verify each finding by hand before acting on it, and re-run after fixing.</div>';
    }
    say(out);
  }

  /* ---------- init ---------- */
  renderRecents();
  showWelcome();
})();

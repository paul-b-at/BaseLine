// patchproof dashboard. Plain browser JS, no dependencies.
// All event data reaches the DOM through textContent / text nodes, never innerHTML.
"use strict";

(() => {
  const $ = (id) => document.getElementById(id);

  // h(tag, props, ...children): strings become text nodes, so data is never parsed as HTML.
  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === "class") el.className = v;
        else el.setAttribute(k, v === true ? "" : String(v));
      }
    }
    for (const c of children.flat(Infinity)) {
      if (c === null || c === undefined || c === false) continue;
      el.append(c instanceof Node ? c : String(c));
    }
    return el;
  }

  const STEPS = [
    ["found", "Found"],
    ["red", "Red test"],
    ["patched", "Patched"],
    ["green", "Green"],
    ["checks", null], // rendered as three pills: suite, typecheck, rescan
    ["committed", "Committed"],
  ];
  const CHECKS = [
    ["suite", "Suite"],
    ["typecheck", "Typecheck"],
    ["rescan", "Rescan"],
    ["oracle", "Own test"], // only for Grok-written fixes: patchproof's independent test
  ];
  const OPTIONAL_CHECKS = new Set(["oracle"]);
  const SEVERITY_LABEL = { critical: "Critical", high: "High", medium: "Medium" };
  // Finding carries no risk weight, so the bar uses these until each card reports its real points.
  const RULE_WEIGHT = { "hardcoded-secret": 9, "admin-route-no-auth": 8, "insecure-cors-headers": 4, "sql-injection": 9 };
  const SEVERITY_WEIGHT = { critical: 9, high: 8, medium: 4 };
  const SHORT_NAME = {
    "sql-injection": "SQL injection",
    "admin-route-no-auth": "Admin auth",
    "insecure-cors-headers": "CORS",
    "hardcoded-secret": "Leaked key",
  };
  const SOURCE_LABEL = { grok: "Grok Build", template: "Template fallback", planted: "Planted bad patch (demo)" };
  const GOAL_SECONDS = 90;

  let run = newRun();
  let running = false;
  let recordingPath = null;

  function newRun() {
    return {
      startTs: null,
      endTs: null,
      replay: false,
      findings: new Map(), // findingId -> card state
      riskBefore: null,
      riskNow: null,
      weightsExact: false,
      final: null,
      pr: null,
      prSkipped: null,
      summary: null,
      error: null,
    };
  }

  // ---------------------------------------------------------------- run-level UI

  function setStatus(text) {
    $("status").textContent = text;
  }

  function setRunning(value) {
    running = value;
    const btn = $("run");
    btn.disabled = value;
    btn.textContent = value ? "Running…" : "Run audit";
    for (const input of document.querySelectorAll('#controls input, #controls select')) input.disabled = value;
    if (!value && run.startTs && !run.endTs) run.endTs = Date.now();
    applyMode();
  }

  function resetRun() {
    run = newRun();
    $("cards").replaceChildren();
    $("risk-bar").replaceChildren();
    $("risk-before").textContent = "–";
    $("risk-now").textContent = "–";
    $("risk-now").className = "risk-now";
    $("risk-label").textContent = "risk points";
    $("final").hidden = true;
    $("todo").hidden = true;
    $("todo").open = false;
    $("error").hidden = true;
    $("replay-banner").hidden = true;
    $("empty").hidden = false;
    $("branch").textContent = "";
    $("elapsed").textContent = "0.0";
    $("timer").className = "timer";
    setStatus(running ? "Starting…" : "Ready.");
  }

  function showError(message) {
    $("error").hidden = false;
    $("error-msg").textContent = message;
    // A live run that stopped (no network, GitHub or Grok down): offer the recording.
    $("error-fallback").hidden = run.replay || !recordingPath;
  }

  async function replayInstead() {
    if (running) return;
    const input = document.querySelector('input[name="mode"][value="replay"]');
    if (input) input.checked = true;
    localStorage.setItem("patchproof.mode", "replay");
    applyMode();
    $("controls").requestSubmit();
  }

  function tick() {
    if (run.startTs) {
      const s = ((run.endTs ?? Date.now()) - run.startTs) / 1000;
      $("elapsed").textContent = Math.max(0, s).toFixed(1);
      const t = $("timer");
      t.classList.toggle("over", s > GOAL_SECONDS);
      t.classList.toggle("ticking", !run.endTs);
    }
    if (run.endTs) return;
    for (const c of run.findings.values()) {
      if (c.attempt && c.attempt.phase === "writing") showWorking(c);
    }
  }

  // ---------------------------------------------------------------- risk meter

  function estimateWeight(f) {
    const fromMeta = Number(f.meta && f.meta.weight);
    if (Number.isFinite(fromMeta) && fromMeta > 0) return fromMeta;
    return RULE_WEIGHT[f.ruleId] ?? SEVERITY_WEIGHT[f.severity] ?? 5;
  }

  function buildRiskBar() {
    const bar = $("risk-bar");
    bar.replaceChildren();
    for (const c of run.findings.values()) {
      const fill = h("div", { class: "seg-fill" });
      const label = h("span", { class: "seg-label" });
      const seg = h("div", { class: `seg sev-${c.finding.severity}` }, fill, label);
      seg.style.flexGrow = String(c.weight);
      c.seg = { seg, fill, label };
      bar.append(seg);
      updateSegment(c);
    }
  }

  function updateSegment(c) {
    if (!c.seg) return;
    const name = SHORT_NAME[c.finding.ruleId] || c.finding.title;
    const showNums = run.weightsExact || c.cardData;
    const after = c.committed ? (c.residual ?? 0) : c.weight;
    c.seg.seg.style.flexGrow = String(c.weight);
    c.seg.fill.style.width = `${c.weight > 0 ? (after / c.weight) * 100 : 0}%`;
    c.seg.seg.classList.toggle("fixed", c.committed);
    c.seg.seg.classList.toggle("residual", c.committed && after > 0);
    if (c.committed) c.seg.label.textContent = showNums ? `✓ ${name} ${c.weight} → ${after}` : `✓ ${name}`;
    else c.seg.label.textContent = showNums ? `${name} ${c.weight}` : name;
  }

  function renderRisk() {
    $("risk-before").textContent = run.riskBefore ?? "–";
    $("risk-now").textContent = run.riskNow ?? "–";
    const now = $("risk-now");
    const all = [...run.findings.values()];
    const settled = all.length > 0 && all.every((c) => c.committed || c.failed);
    now.className = "risk-now" + (run.riskNow === null ? "" : settled ? " settled" : run.riskNow < run.riskBefore ? " dropping" : " hot");
    const notes = all.filter((c) => c.committed && c.residual > 0 && c.residualNote).map((c) => c.residualNote);
    $("risk-label").textContent =
      run.riskBefore === null ? "risk points" : notes.length ? `risk points left. ${notes.join(" ")}` : run.riskNow === 0 ? "risk points left" : "risk points";
  }

  // ---------------------------------------------------------------- cards

  function buildCard(f) {
    const r = {};
    r.steps = {};
    r.checks = {};
    const stepItems = STEPS.map(([key, label]) => {
      let li;
      if (key === "checks") {
        li = h(
          "li",
          { class: "step step-checks pending" },
          CHECKS.map(([ck, cl], i) => {
            const pill = h("span", { class: "pill pending" }, h("span", { class: "dot", "aria-hidden": "true" }), cl);
            r.checks[ck] = pill;
            if (i === 0) return pill;
            const plus = h("span", { class: "plus", "aria-hidden": "true" }, "+");
            if (OPTIONAL_CHECKS.has(ck)) {
              pill.hidden = true;
              plus.hidden = true;
              r.optionalPlus = r.optionalPlus || {};
              r.optionalPlus[ck] = plus;
            }
            return [plus, pill];
          }),
        );
      } else {
        li = h("li", { class: `step step-${key} pending` }, h("span", { class: "dot", "aria-hidden": "true" }), label);
      }
      r.steps[key] = li;
      return li;
    });

    r.risk = h("span", { class: "card-risk" });
    r.badge = h("span", { class: "badge", hidden: true });
    r.attempts = h("ul", { class: "attempts" });
    r.status = h("p", { class: "card-status" }, "Waiting to start");
    r.red = h("div", { class: "test test-red", hidden: true });
    r.green = h("div", { class: "test test-green", hidden: true });
    r.proof = h("section", { class: "proof", "aria-label": "The attack, before and after", hidden: true });
    r.residual = h("p", { class: "residual", role: "note", hidden: true });
    r.diffSummary = h("summary", null, "Show the diff");
    r.diffBody = h("pre", { class: "diff-body" });
    r.diff = h("details", { class: "diff", hidden: true }, r.diffSummary, r.diffBody);

    r.root = h(
      "article",
      { class: `card sev-${f.severity}`, "aria-label": f.title },
      h(
        "header",
        { class: "card-head" },
        h("span", { class: `sev sev-${f.severity}` }, SEVERITY_LABEL[f.severity] || f.severity),
        h("h3", { class: "card-title" }, f.title),
        r.risk,
      ),
      h("p", { class: "card-loc" }, h("span", { class: "cwe" }, f.cwe), h("code", { class: "loc" }, `${f.file}:${f.line}`)),
      h("pre", { class: "snippet" }, f.snippet),
      h("p", { class: "why" }, f.why),
      r.proof,
      h("ol", { class: "steps", "aria-label": "Proof pipeline" }, stepItems),
      r.status,
      h("div", { class: "card-source" }, r.badge, r.attempts),
      r.red,
      r.green,
      r.residual,
      r.diff,
    );
    return r;
  }

  function setStep(c, key, state) {
    const li = c.r.steps[key];
    li.classList.remove("pending", "active", "done", "fail");
    li.classList.add(state);
  }

  function setCheck(c, key, state, title) {
    const pill = c.r.checks[key];
    if (!pill) return;
    if (OPTIONAL_CHECKS.has(key)) {
      const show = state !== "pending";
      pill.hidden = !show;
      if (c.r.optionalPlus && c.r.optionalPlus[key]) c.r.optionalPlus[key].hidden = !show;
    }
    pill.classList.remove("pending", "done", "fail");
    pill.classList.add(state);
    if (title) pill.title = title;
  }

  function resetPipeline(c) {
    for (const [key] of STEPS) setStep(c, key, "pending");
    for (const [ck] of CHECKS) setCheck(c, ck, "pending", "");
    setStep(c, "found", "done");
    setStep(c, "red", "active");
    c.r.red.hidden = true;
    c.r.green.hidden = true;
    c.r.proof.hidden = true;
    c.proof = null;
    c.checks = {};
  }

  function activeStepToFail(c) {
    for (const [key] of STEPS) {
      if (c.r.steps[key].classList.contains("active")) {
        setStep(c, key, "fail");
        return;
      }
    }
  }

  function setCardState(c, state) {
    c.r.root.classList.remove("working", "proven", "committed", "failed", "rejected");
    if (state) c.r.root.classList.add(state);
  }

  function setCardStatus(c, ...parts) {
    c.r.status.replaceChildren(...parts.map((p) => (p instanceof Node ? p : String(p))));
  }

  function showWorking(c) {
    const secs = Math.max(0, Math.floor((Date.now() - c.attempt.startTs) / 1000));
    const what =
      c.attempt.source === "grok"
        ? "Grok Build is writing a test and a patch"
        : c.attempt.source === "planted"
          ? "Trying a deliberately wrong patch, planted for this demo"
          : "Template fallback is writing the fix";
    setCardStatus(c, `${what}… ${secs} s`);
  }

  function renderCardRisk(c) {
    if (c.cardData) {
      const { before, after } = c.cardData.risk;
      c.r.risk.replaceChildren(h("span", { class: "cr-before" }, before), " → ", h("span", { class: after > 0 ? "cr-after cr-residual" : "cr-after" }, after));
    } else {
      c.r.risk.replaceChildren(h("span", { class: "cr-before" }, run.weightsExact ? c.weight : ""));
    }
    c.r.risk.title = "Risk points for this finding";
  }

  function renderBadge(c, source) {
    c.r.badge.hidden = false;
    c.r.badge.className = `badge badge-${source}`;
    c.r.badge.textContent = SOURCE_LABEL[source] || source;
  }

  function renderAttempts(c) {
    c.r.attempts.replaceChildren(
      ...c.history.map((a) => {
        const name = `${SOURCE_LABEL[a.source] || a.source}, attempt ${a.attempt}`;
        if (a.state === "rejected") {
          const why = a.reason ? a.reason.charAt(0).toUpperCase() + a.reason.slice(1) : "";
          return h("li", { class: "att rejected" }, h("span", { class: "att-name" }, `${name}: rejected.`), " ", h("span", { class: "att-reason" }, why));
        }
        if (a.state === "accepted") {
          const t = typeof a.ms === "number" ? ` in ${(a.ms / 1000).toFixed(1)} s` : "";
          return h("li", { class: "att accepted" }, `${name}: accepted${t}`);
        }
        if (a.state === "stopped") return h("li", { class: "att stopped" }, `${name}: stopped`);
        return h("li", { class: "att running" }, `${name}: working`);
      }),
    );
  }

  function renderTest(el, report, kind) {
    el.hidden = false;
    let head;
    if (kind === "red") {
      head = report.ok
        ? "Before the patch: the test passed, so it proves nothing"
        : `Before the patch: ${report.failed} of ${report.total} failing, as expected`;
    } else {
      head = report.ok
        ? `After the patch: ${report.passed} of ${report.total} passing`
        : `After the patch: still ${report.failed} of ${report.total} failing`;
    }
    const pre = h("pre", { class: "test-lines" });
    for (const line of report.lines || []) {
      const cls = /^\s*(✖|not ok)/.test(line) ? "fail" : /^\s*(✔|ok\b)/.test(line) ? "pass" : "detail";
      pre.append(h("span", { class: `tl ${cls}` }, line), "\n");
    }
    el.replaceChildren(h("p", { class: "test-head" }, head), pre);
  }

  // Text with `code` spans, as DOM nodes.
  function rich(text) {
    return String(text).split("`").map((part, i) => (i % 2 ? h("code", null, part) : part));
  }

  // What is left for a person to do: leftover risk, new settings, findings to fix by hand.
  function renderTodo(e) {
    const items = e.items || [];
    $("todo").hidden = !items.length;
    const left = e.riskLeft > 0 ? `: ${e.riskLeft} risk point${e.riskLeft === 1 ? "" : "s"} left` : "";
    $("todo-title").textContent = `Still to do${left}`;
    $("todo-brief").replaceChildren(...items.map((item, i) => h("span", { class: "todo-chip" }, `${i + 1}. ${item.title}`)));
    $("todo-list").replaceChildren(
      ...items.map((item) =>
        h(
          "li",
          { class: `todo-item todo-${item.kind}` },
          h("h3", null, item.title, item.risk ? h("span", { class: "todo-risk" }, `${item.risk} risk point${item.risk === 1 ? "" : "s"}`) : null),
          h("p", { class: "todo-why" }, rich(item.why)),
          h(
            "ol",
            { class: "todo-steps" },
            (item.steps || []).map((s) =>
              h(
                "li",
                { class: s.optional ? "optional" : null },
                s.optional ? h("span", { class: "todo-opt" }, "Optional") : null,
                s.optional ? " " : null,
                rich(s.text),
                s.command ? h("pre", { class: "todo-cmd" }, s.command) : null,
                s.note ? h("p", { class: "todo-note" }, s.note) : null,
              ),
            ),
          ),
        ),
      ),
    );
  }

  // The attack, before and after: one real request against the original and the patched code.
  function proofRow(label, result) {
    if (!result) {
      return h("div", { class: "proof-row waiting" }, h("span", { class: "proof-when" }, label), h("span", { class: "proof-result" }, "waiting for the patch…"));
    }
    return h(
      "div",
      { class: `proof-row ${result.exploited ? "exploited" : "blocked"}` },
      h("span", { class: "proof-when" }, label),
      h("span", { class: "proof-verdict" }, result.exploited ? "Attack works" : "Attack blocked"),
      h("span", { class: "proof-result" }, h("b", null, result.status), " · ", result.detail),
    );
  }

  function renderProof(c) {
    const p = c.proof;
    if (!p || !p.request) return;
    const el = c.r.proof;
    el.hidden = false;
    const head = h("p", { class: "proof-head" }, h("span", { class: "proof-label" }, "The attack"), " ", p.attack, ": ", h("code", null, p.request));
    const rows = [proofRow("Before", p.before), proofRow("With the patch", p.after)];
    const kids = [head, ...rows];
    if (p.command) {
      const btn = h("button", { type: "button", class: "proof-copy" }, "Copy command");
      btn.addEventListener("click", () => {
        const done = () => {
          btn.textContent = "Copied";
          setTimeout(() => (btn.textContent = "Copy command"), 1500);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(p.command).then(done, () => {});
      });
      kids.push(h("p", { class: "proof-try" }, "Try it yourself: ", h("code", null, p.command), " ", btn));
    }
    el.replaceChildren(...kids);
  }

  function renderDiff(c, diff, filesChanged) {
    const body = c.r.diffBody;
    body.replaceChildren();
    let adds = 0;
    let dels = 0;
    let files = 0;
    let inHeader = false;
    for (const line of String(diff || "").replace(/\n$/, "").split("\n")) {
      let cls = "ctx";
      if (line.startsWith("diff --git")) {
        cls = "meta";
        inHeader = true;
        files++;
      } else if (inHeader && line.startsWith("@@")) {
        cls = "hunk";
        inHeader = false;
      } else if (inHeader) {
        cls = line.startsWith("---") || line.startsWith("+++") ? "file" : "meta";
      } else if (line.startsWith("@@")) cls = "hunk";
      else if (line.startsWith("+")) {
        cls = "add";
        adds++;
      } else if (line.startsWith("-")) {
        cls = "del";
        dels++;
      }
      body.append(h("span", { class: `dl ${cls}` }, line || " "));
    }
    const n = (filesChanged && filesChanged.length) || files;
    c.r.diffSummary.textContent = `Show the diff: ${n} ${n === 1 ? "file" : "files"}, +${adds} −${dels}`;
    c.r.diff.hidden = false;
  }

  function finishChecksStep(c) {
    const results = CHECKS.filter(([ck]) => !OPTIONAL_CHECKS.has(ck) || c.checks[ck]).map(([ck]) => c.checks[ck]);
    if (results.some((r) => r && !r.ok)) setStep(c, "checks", "fail");
    else if (results.every((r) => r && r.ok)) setStep(c, "checks", "done");
    else setStep(c, "checks", "active");
  }

  function progressStatus() {
    const all = [...run.findings.values()];
    const proven = all.filter((c) => c.cardData).length;
    const failed = all.filter((c) => c.failed).length;
    let s = `${proven} of ${all.length} fixes proven`;
    if (failed) s += `, ${failed} not fixed`;
    return s;
  }

  // ---------------------------------------------------------------- final banner

  function renderFinal() {
    if (!run.final && !run.pr && !run.prSkipped) {
      $("final").hidden = true;
      return;
    }
    $("final").hidden = false;
    const list = $("final-checks");
    list.replaceChildren();
    const row = (ok, label, detail) =>
      h("li", { class: ok ? "fc ok" : "fc bad" }, h("span", { class: "fc-mark", "aria-hidden": "true" }, ok ? "✓" : "✗"), h("span", { class: "fc-label" }, label), h("span", { class: "fc-detail" }, detail));
    if (run.final) {
      const f = run.final;
      list.append(
        row(f.suite.ok, f.suite.ok ? "Whole suite green" : "Suite failing", f.suite.summary),
        row(f.typecheck.ok, f.typecheck.ok ? "Typecheck clean" : "Typecheck errors", f.typecheck.summary),
        row(f.remainingFindings === 0, `Remaining findings: ${f.remainingFindings}`, `Risk ${run.riskBefore ?? "?"} → ${f.riskAfter}`),
      );
    }
    $("final").classList.toggle("bad", list.querySelector(".fc.bad") !== null);
    const pr = $("final-pr");
    pr.replaceChildren();
    if (run.pr) {
      const url = String(run.pr.url || "");
      const safe = /^https:\/\/[^\s]+$/.test(url);
      const link = h(
        safe ? "a" : "span",
        safe ? { class: "pr-link", href: url, target: "_blank", rel: "noopener noreferrer" } : { class: "pr-link" },
        h("span", { class: "pr-num" }, `Open pull request #${run.pr.number}`),
        h("span", { class: "pr-url" }, url.replace(/^https:\/\//, "")),
      );
      pr.append(link);
    } else if (run.prSkipped) {
      pr.append(h("p", { class: "pr-skipped" }, `No pull request opened: ${run.prSkipped}`));
    } else if (!run.endTs) {
      pr.append(h("p", { class: "pr-pending" }, "Pushing the branch and opening the pull request…"));
    }
  }

  // ---------------------------------------------------------------- events

  function getCard(id) {
    return run.findings.get(id);
  }

  function onEvent(e) {
    switch (e.type) {
      case "run.start": {
        run.startTs = e.ts;
        run.replay = !!e.replay;
        $("empty").hidden = true;
        $("replay-banner").hidden = !run.replay;
        if (run.replay) refreshState();
        const opts = run.replay ? "Replaying a recorded run" : `Live run, Grok ${e.grok ? "on" : "off"}, pull request ${e.pr ? "on" : "off"}`;
        setStatus(`${opts}. Checking the repository…`);
        break;
      }
      case "preflight": {
        $("branch").textContent = e.branch ? ` on branch ${e.branch} from ${e.base}` : "";
        if (e.ok) setStatus(`Preflight passed. ${(e.notes || []).slice(0, 2).join(". ")}. Scanning…`);
        else {
          setStatus("Preflight failed.");
          showError(["Preflight failed:", ...(e.notes || [])].join("\n"));
        }
        break;
      }
      case "scan.done": {
        $("empty").hidden = true;
        run.riskBefore = e.riskBefore;
        run.riskNow = e.riskBefore;
        const cards = $("cards");
        cards.replaceChildren();
        run.findings.clear();
        let sum = 0;
        for (const f of e.findings) {
          const c = { finding: f, weight: estimateWeight(f), residual: null, residualNote: null, history: [], attempt: null, checks: {}, cardData: null, committed: false, failed: false };
          sum += c.weight;
          c.r = buildCard(f);
          setStep(c, "found", "done");
          run.findings.set(f.id, c);
          cards.append(c.r.root);
        }
        run.weightsExact = sum === e.riskBefore;
        for (const c of run.findings.values()) renderCardRisk(c);
        buildRiskBar();
        renderRisk();
        const n = e.findings.length;
        setStatus(n === 0 ? `No findings in ${e.filesScanned} files. Nothing to fix.` : `Found ${n} ${n === 1 ? "flaw" : "flaws"} in ${e.filesScanned} files (${e.ms} ms). Fixing them in parallel…`);
        break;
      }
      case "fix.start": {
        const c = getCard(e.findingId);
        if (!c) break;
        setStep(c, "red", "active");
        setCardStatus(c, "Starting…");
        setCardState(c, "working");
        break;
      }
      case "fix.attempt": {
        const c = getCard(e.findingId);
        if (!c) break;
        for (const a of c.history) if (a.state === "running") a.state = "stopped";
        c.attempt = { source: e.source, attempt: e.attempt, startTs: e.ts, phase: "writing" };
        c.history.push({ source: e.source, attempt: e.attempt, state: "running" });
        resetPipeline(c);
        renderBadge(c, e.source);
        renderAttempts(c);
        setCardState(c, "working");
        showWorking(c);
        break;
      }
      case "fix.reject": {
        const c = getCard(e.findingId);
        if (!c) break;
        const a = [...c.history].reverse().find((x) => x.source === e.source && x.attempt === e.attempt);
        if (a) Object.assign(a, { state: "rejected", reason: e.reason });
        else c.history.push({ source: e.source, attempt: e.attempt, state: "rejected", reason: e.reason });
        c.attempt = null;
        activeStepToFail(c);
        renderAttempts(c);
        setCardState(c, "rejected");
        setCardStatus(c, `${SOURCE_LABEL[e.source] || e.source} attempt rejected: ${e.reason}`);
        break;
      }
      case "test.red": {
        const c = getCard(e.findingId);
        if (!c) break;
        if (c.attempt) c.attempt.phase = "verifying";
        const proves = !e.report.ok;
        setStep(c, "red", proves ? "done" : "fail");
        if (proves) setStep(c, "patched", "active");
        renderTest(c.r.red, e.report, "red");
        setCardStatus(c, proves ? "The new test fails on the current code, as it should. Applying the patch…" : "The new test passes on the unpatched code, so it proves nothing.");
        break;
      }
      case "proof": {
        const c = getCard(e.findingId);
        if (!c) break;
        c.proof = c.proof || {};
        c.proof.attack = e.attack;
        c.proof.request = e.request;
        c.proof.command = e.command;
        c.proof[e.phase] = e.result;
        renderProof(c);
        break;
      }
      case "test.green": {
        const c = getCard(e.findingId);
        if (!c) break;
        if (c.attempt) c.attempt.phase = "verifying";
        setStep(c, "patched", "done");
        setStep(c, "green", e.report.ok ? "done" : "fail");
        if (e.report.ok) setStep(c, "checks", "active");
        renderTest(c.r.green, e.report, "green");
        setCardStatus(c, e.report.ok ? "The same test passes with the patch. Running the whole suite, the type check and a rescan…" : "The test still fails with the patch.");
        break;
      }
      case "verify": {
        const c = getCard(e.findingId);
        if (!c) break;
        c.checks[e.check] = e.result;
        setCheck(c, e.check, e.result.ok ? "done" : "fail", e.result.summary);
        finishChecksStep(c);
        setCardStatus(c, e.result.summary);
        break;
      }
      case "card": {
        const card = e.card;
        const c = getCard(card.findingId);
        if (!c) break;
        c.cardData = card;
        c.attempt = null;
        c.weight = card.risk.before;
        c.residual = card.risk.after;
        c.residualNote = card.residualNote || null;
        c.history = (card.attempts || []).map((a) => ({ source: a.source, attempt: a.attempt, state: a.ok ? "accepted" : "rejected", reason: a.reason, ms: a.ms }));
        renderBadge(c, card.source);
        renderAttempts(c);
        setStep(c, "found", "done");
        setStep(c, "red", card.red.ok ? "fail" : "done");
        setStep(c, "patched", "done");
        setStep(c, "green", card.green.ok ? "done" : "fail");
        renderTest(c.r.red, card.red, "red");
        renderTest(c.r.green, card.green, "green");
        if (card.proof) {
          c.proof = card.proof;
          renderProof(c);
        }
        for (const [ck] of CHECKS) {
          const res = card[ck];
          if (res) {
            c.checks[ck] = res;
            const summary = res.summary || (ck === "oracle" ? `patchproof's own test: ${res.passed}/${res.total} passing` : "");
            setCheck(c, ck, res.ok ? "done" : "fail", summary);
          }
        }
        finishChecksStep(c);
        if (!c.committed) setStep(c, "committed", "active");
        renderDiff(c, card.diff, card.filesChanged);
        if (c.residualNote) {
          c.r.residual.hidden = false;
          c.r.residual.replaceChildren(h("span", { class: "residual-mark", "aria-hidden": "true" }, "⚠"), " ", c.residualNote);
        }
        renderCardRisk(c);
        updateSegment(c);
        if (!c.committed) {
          setCardState(c, "proven");
          setCardStatus(c, `Proven in ${(card.durationMs / 1000).toFixed(1)} s. Waiting to commit.`);
        }
        setStatus(`${progressStatus()}.`);
        break;
      }
      case "fix.failed": {
        const c = getCard(e.findingId);
        if (!c) break;
        c.failed = true;
        c.attempt = null;
        for (const a of c.history) if (a.state === "running") a.state = "stopped";
        renderAttempts(c);
        activeStepToFail(c);
        setCardState(c, "failed");
        setCardStatus(c, `Not fixed: ${e.reason}`);
        renderRisk();
        setStatus(`${progressStatus()}.`);
        break;
      }
      case "commit": {
        const c = getCard(e.findingId);
        if (c) {
          const prev = run.riskNow;
          c.committed = true;
          if (!c.cardData && typeof prev === "number") c.residual = Math.max(0, c.weight - (prev - e.riskAfter));
          setStep(c, "committed", "done");
          setCardState(c, "committed");
          setCardStatus(c, "Committed ", h("code", { class: "sha" }, e.sha), `: ${e.message}`);
        }
        run.riskNow = e.riskAfter;
        if (c) updateSegment(c);
        renderRisk();
        const all = [...run.findings.values()];
        setStatus(`Committed ${all.filter((x) => x.committed).length} of ${all.filter((x) => !x.failed).length} proven fixes.`);
        break;
      }
      case "final": {
        run.final = e;
        run.riskNow = e.riskAfter;
        renderRisk();
        renderFinal();
        setStatus(e.suite.ok && e.typecheck.ok ? "Final checks passed on the combined branch." : "Final checks failed on the combined branch.");
        break;
      }
      case "todo": {
        renderTodo(e);
        break;
      }
      case "pr.created": {
        run.pr = e;
        renderFinal();
        setStatus(`Opened pull request #${e.number} from ${e.branch}.`);
        break;
      }
      case "pr.skipped": {
        run.prSkipped = e.reason;
        renderFinal();
        setStatus(`No pull request opened: ${e.reason}`);
        break;
      }
      case "log": {
        setStatus(e.level === "info" ? e.message : `${e.level === "warn" ? "Warning" : "Error"}: ${e.message}`);
        break;
      }
      case "run.error": {
        run.error = e.message;
        showError(e.message);
        setStatus("The run stopped with an error.");
        break;
      }
      case "run.done": {
        run.endTs = e.ts;
        run.summary = e.summary;
        for (const c of run.findings.values()) {
          if (c.attempt) {
            c.attempt = null;
            for (const a of c.history) if (a.state === "running") a.state = "stopped";
            renderAttempts(c);
            setCardStatus(c, "Stopped before this fix finished.");
          }
        }
        const s = e.summary;
        if (typeof s.riskAfter === "number") run.riskNow = s.riskAfter;
        if (run.riskBefore === null && typeof s.riskBefore === "number") run.riskBefore = s.riskBefore;
        renderRisk();
        renderFinal();
        tick();
        const secs = (s.durationMs / 1000).toFixed(1);
        const fixed = `${s.fixed} of ${s.findings} fixed`;
        if (run.error) setStatus(`The run ended with an error after ${secs} s. ${fixed}.`);
        else if (run.replay) setStatus(`Replay finished. The recorded run took ${secs} s: ${fixed}.`);
        else setStatus(`Done in ${secs} s: ${fixed}.`);
        break;
      }
      default:
        break;
    }
  }

  function handle(msg) {
    if (!msg || typeof msg.type !== "string") return;
    if (msg.type === "reset") resetRun();
    else if (msg.type === "status") setRunning(!!msg.running);
    else onEvent(msg);
  }

  // ---------------------------------------------------------------- server

  let source = null;
  let retryTimer = null;

  function connect() {
    if (source) source.close();
    source = new EventSource("/api/events");
    source.onopen = () => {
      $("conn").hidden = true;
    };
    source.onmessage = (m) => {
      let msg;
      try {
        msg = JSON.parse(m.data);
      } catch {
        return;
      }
      try {
        handle(msg);
      } catch (err) {
        console.error("patchproof: could not render event", msg, err);
      }
    };
    source.onerror = () => {
      $("conn").hidden = false;
      if (source.readyState === EventSource.CLOSED) {
        clearTimeout(retryTimer);
        retryTimer = setTimeout(connect, 2000);
      }
    };
  }

  async function refreshState() {
    try {
      const res = await fetch("/api/state", { cache: "no-store" });
      const s = await res.json();
      $("product").textContent = s.productName;
      $("target").textContent = s.targetName;
      $("empty-target").textContent = s.targetName;
      document.title = `${s.productName}: ${s.targetName}`;
      recordingPath = s.recording;
      $("replay-src").textContent = recordingPath
        ? `Played back from ${recordingPath}. Nothing is being changed right now.`
        : "This is a playback of an earlier run, not a live one.";
    } catch {
      // The SSE connection banner already tells the user the server is unreachable.
    }
  }

  function currentMode() {
    const checked = document.querySelector('input[name="mode"]:checked');
    return checked ? checked.value : "live";
  }

  function applyMode() {
    const mode = currentMode();
    document.body.classList.toggle("mode-live", mode === "live");
    document.body.classList.toggle("mode-replay", mode === "replay");
    for (const el of document.querySelectorAll(".live-only input")) el.disabled = running || mode !== "live";
    $("opt-sabotage").disabled = running;
    for (const el of document.querySelectorAll(".replay-only select")) el.disabled = running || mode !== "replay";
  }

  async function startRun(ev) {
    ev.preventDefault();
    if (running) return;
    const mode = currentMode();
    const body =
      mode === "live"
        ? { mode, grok: $("opt-grok").checked, pr: $("opt-pr").checked, sabotage: $("opt-sabotage").checked }
        : { mode, speed: Number($("opt-speed").value) || 1, sabotage: $("opt-sabotage").checked };
    const btn = $("run");
    btn.disabled = true;
    try {
      const res = await fetch("/api/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.status === 409) {
        setStatus("A run is already in progress. Wait for it to finish.");
      } else if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setStatus(`Could not start the run: ${data.error || `HTTP ${res.status}`}`);
        btn.disabled = running;
      }
    } catch {
      setStatus("Could not reach the dashboard server.");
      btn.disabled = running;
    }
  }

  function init() {
    const saved = localStorage.getItem("patchproof.mode");
    if (saved === "replay" || saved === "live") {
      const input = document.querySelector(`input[name="mode"][value="${saved}"]`);
      if (input) input.checked = true;
    }
    for (const input of document.querySelectorAll('input[name="mode"]')) {
      input.addEventListener("change", () => {
        localStorage.setItem("patchproof.mode", currentMode());
        applyMode();
      });
    }
    $("controls").addEventListener("submit", startRun);
    $("error-replay").addEventListener("click", replayInstead);
    applyMode();
    refreshState();
    connect();
    setInterval(tick, 100);
  }

  init();
})();

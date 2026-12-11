(function () {
  "use strict";

  var SVG_NS = "http://www.w3.org/2000/svg";

  function $(id) { return document.getElementById(id); }
  var view = $("cview"), statusEl = $("cstatus"), clockEl = $("clock");
  var modeBtn = $("mode-toggle"), kickerEl = $("site-kicker"), titleEl = $("site-title");
  var themeBtn = $("theme-toggle");
  if (!view || !statusEl) return;

  function applyTheme(theme) {
    var isLight = theme === "light";
    if (isLight) {
      document.documentElement.setAttribute("data-theme", "light");
    } else {
      document.documentElement.removeAttribute("data-theme");
    }
    var metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute("content", isLight ? "#f5f1e6" : "#050505");
    }
    if (themeBtn) {
      var label = isLight ? "Switch to dark theme" : "Switch to light theme";
      themeBtn.setAttribute("aria-label", label);
      themeBtn.setAttribute("title", label);
    }
  }

  applyTheme(document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark");

  var systemLight = window.matchMedia ? window.matchMedia("(prefers-color-scheme: light)") : null;
  if (systemLight && systemLight.addEventListener) {
    systemLight.addEventListener("change", function (e) {
      try { if (localStorage.getItem("sentinel-theme")) return; } catch (err) {}
      applyTheme(e.matches ? "light" : "dark");
    });
  }

  if (themeBtn) {
    themeBtn.addEventListener("click", function () {
      var next = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
      applyTheme(next);
      try {
        localStorage.setItem("sentinel-theme", next);
      } catch (e) {}
    });
  }

  var SITE_TITLE = "MAHEN MAHINDARATNE // PORTFOLIO";
  var SITE_KICKER = "SYSTEMS · INFRASTRUCTURE · LINUX";
  var IS_LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);
  var IDLE_MS = 30 * 60 * 1000, WARN_MS = 2 * 60 * 1000;
  var portfolioNode = $("portfolio");

  var S = {
    mode: "portfolio", csrf: "", me: null, health: null, tf: null,
    pendingMsg: null, tfBox: null, auditBox: null, tfDd: null,
    sessionsBox: null, idleBox: null, gen: 0
  };

  function tickClock() {
    if (!clockEl) return;
    var now = new Date();
    clockEl.textContent = now.toISOString().slice(11, 19) + " UTC";
  }
  tickClock();
  setInterval(tickClock, 1000);

  function h(tag, props) {
    var e = document.createElement(tag);
    props = props || {};
    Object.keys(props).forEach(function (k) {
      if (k === "class") e.className = props[k];
      else if (k === "text") e.textContent = props[k];
      else e.setAttribute(k, props[k]);
    });
      for (var i = 2; i < arguments.length; i++) {
        var c = arguments[i];
        if (c == null) continue;
        e.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
      }
      return e;
  }

  function field(label, id, input) {
    return h("div", { class: "field" }, h("label", { for: id, text: label }), input);
  }
  function msgBox() { return h("div", { class: "msg", hidden: "" }); }
  function show(box, tone, text) { box.hidden = false; box.className = "msg " + tone; box.textContent = text; }
  function badge(text, tone) { return h("span", { class: "badge " + (tone || ""), text: text }); }
  function btn(text, cls, type) { return h("button", { class: "btn " + (cls || ""), type: type || "button", text: text }); }
  function spaced(s) { return s.replace(/(.{4})/g, "$1 ").trim(); }

  function copy(text, button) {
    function done() {
      var o = button.textContent;
      button.textContent = "Copied";
      setTimeout(function () { button.textContent = o; }, 1300);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fallback);
    } else {
      fallback();
    }
    function fallback() {
      var t = document.createElement("textarea");
      t.value = text;
      document.body.appendChild(t);
      t.select();
      try { document.execCommand("copy"); } catch (e) {}
      document.body.removeChild(t);
      done();
    }
  }

  function api(method, path, body, noCsrf) {
    var headers = {}, opts = { method: method, credentials: "same-origin", headers: headers };
    if (method !== "GET") {
      headers["Content-Type"] = "application/json";
      if (S.csrf && !noCsrf) headers["X-CSRF-Token"] = S.csrf;
      opts.body = JSON.stringify(body || {});
    }
    var gen = S.gen;
    return fetch(path, opts)
    .then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        return { status: res.status, data: data };
      });
    })
    .catch(function () {
      return { status: 0, data: { error: "Server unreachable." } };
    })
    .then(function (r) {
      // The visitor left this screen while the request was in flight: never resolve.
      if (gen !== S.gen) return new Promise(function () {});
      if (S.mode === "home" && r.status === 401 && path !== "/api/auth/logout") {
        signedOut("Your session ended. Sign in again.");
        return new Promise(function () {});
      }
      if (S.mode === "home" && r.status >= 200 && r.status < 300) markActivity();
      return r;
    });
  }

  function feature(name) {
    return !!(S.health && S.health.features && S.health.features[name]);
  }

  function signedOut(text) {
    S.gen++;
    S.csrf = "";
    S.me = null;
    S.tf = null;
    S.pendingMsg = text ? { tone: "warn", text: text } : null;
    S.mode = "signin";
    render();
  }

  function markActivity() {
    try { localStorage.setItem("sentinel-activity", String(Date.now())); } catch (e) {}
    S.lastActivity = Date.now();
  }

  function idleLeft() {
    var last = S.lastActivity || Date.now();
    try { last = Math.max(last, Number(localStorage.getItem("sentinel-activity")) || 0); } catch (e) {}
    return IDLE_MS - (Date.now() - last);
  }

  setInterval(function () {
    if (S.mode !== "home" || !S.idleBox) return;
    var left = idleLeft();
    if (left <= 0) {
      api("POST", "/api/auth/logout", {}).then(function () {
        signedOut("Signed out after 30 minutes of inactivity.");
      });
      return;
    }
    S.idleBox.hidden = left > WARN_MS;
    var secs = Math.ceil(left / 1000);
    S.idleBox.firstChild.textContent = "Idle timeout in " + Math.floor(secs / 60) + ":" + ("0" + (secs % 60)).slice(-2);
  }, 1000);

  function syncHeaderMeta() {
    var isConsole = S.mode !== "portfolio";
    if (kickerEl) kickerEl.textContent = isConsole ? "SENTINEL AUTHENTICATION ENGINE" : SITE_KICKER;
    if (titleEl) titleEl.textContent = isConsole ? "MAHEN MAHINDARATNE // CONSOLE" : SITE_TITLE;
      document.title = isConsole ? "MAHEN MAHINDARATNE // CONSOLE" : SITE_TITLE;
    if (modeBtn) modeBtn.textContent = isConsole ? "← Portfolio" : "Auth Console";
  }

  function setStatus() {
    var cls = "", txt = "Checking connection…";
    if (S.mode === "portfolio") { cls = "ok"; txt = "Portfolio · Public"; }
    else if (S.mode === "down") { cls = "bad"; txt = "Offline"; }
    else if (S.mode === "unconfigured") { cls = "warn"; txt = "Configuration required"; }
    else if (S.mode === "signin" || S.mode === "code") { cls = "ok"; txt = "Online · Signed out"; }
    else if (S.mode === "home") { cls = "ok"; txt = "Authenticated · " + S.me.username; }
    statusEl.className = "cstatus " + cls;
    statusEl.textContent = txt;
  }

  function render() {
    document.body.classList.toggle("is-authed", S.mode === "home");
    syncHeaderMeta();
    setStatus();
    view.textContent = "";
    S.tfBox = null;
    S.auditBox = null;
    S.tfDd = null;
    S.sessionsBox = null;
    S.idleBox = null;
    var views = {
      portfolio: viewPortfolio,
      signin: viewSignin,
      code: viewCode,
      home: viewHome,
      unconfigured: viewUnconfigured,
      down: viewDown
    };
    var f = views[S.mode];
    view.appendChild(f ? f() : upperLeftCard(h("p", { class: "muted", text: "Initializing…" })));
    if (S.mode === "home") {
      renderTf();
      loadAudit();
      loadSessions();
    }
  }

  function viewPortfolio() { return portfolioNode; }

  function upperLeftCard(panel) {
    return h("div", { class: "auth-upper-left" }, h("div", { class: "auth-box" }, panel));
  }

  function unavailableCard() {
    return upperLeftCard(h("div", { class: "cpanel" },
      h("div", { class: "brief-line", text: "Sentinel console" }),
      h("h3", { text: "Console unavailable" }),
      h("p", { class: "muted small", text: "The live console is not available right now. The portfolio page has a recorded walkthrough." }),
      h("div", { class: "row-actions" }, h("a", { class: "btn primary", href: "#demo", text: "Watch walkthrough" }))
    ));
  }

  function viewDown() {
    if (!IS_LOCAL) return unavailableCard();
    var retry = btn("Retry connection", "primary");
    retry.addEventListener("click", connectConsole);
    return upperLeftCard(h("div", { class: "cpanel" },
      h("div", { class: "brief-line", text: "Connection failure" }),
      h("h3", { text: "Cannot reach Sentinel" }),
      h("p", { class: "muted small", text: "Start the local server from the project directory:" }),
      h("p", {}, h("code", { text: ".venv/bin/python -m sentinel.dev" })),
      h("div", { class: "row-actions" }, retry)
    ));
  }

  function viewUnconfigured() {
    if (!IS_LOCAL) return unavailableCard();
    var p = h("div", { class: "cpanel" },
      h("div", { class: "brief-line", text: "Startup check" }),
      h("h3", { text: "Configuration required" })
    );
    var problems = S.health && S.health.problems;
    if (problems && problems.length) {
      p.appendChild(h("p", { class: "muted small", text: "Missing or invalid environment variables:" }));
      var ul = h("ul", { class: "side-notes" });
      problems.forEach(function (x) { ul.appendChild(h("li", { text: x })); });
      p.appendChild(ul);
      p.appendChild(h("p", { class: "muted small", text: "Generate credentials and restart:" }));
      p.appendChild(h("p", {}, h("code", { text: ".venv/bin/python scripts/setup_env.py --write" })));
    } else {
      p.appendChild(h("p", { class: "muted small", text: "Required environment settings are missing." }));
    }
    return upperLeftCard(p);
  }

  function viewSignin() {
    var msg = msgBox();
    if (S.pendingMsg) { show(msg, S.pendingMsg.tone, S.pendingMsg.text); S.pendingMsg = null; }
    var u = h("input", { id: "c-user", type: "text", autocomplete: "username", spellcheck: "false", placeholder: "username", required: "" });
    var p = h("input", { id: "c-pass", type: "password", autocomplete: "current-password", placeholder: "••••••••••••", required: "" });
    var go = btn("Sign in", "primary", "submit");
    var form = h("form", {},
                 field("Username", "c-user", u),
                 field("Password", "c-pass", p),
                 h("div", { class: "row-actions" }, go),
                 msg
    );
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      go.disabled = true;
      api("POST", "/api/auth/login", { username: u.value, password: p.value }).then(function (r) {
        go.disabled = false;
        p.value = "";
        var d = r.data;
        if (r.status === 200 && d.status === "ok") {
          S.csrf = d.csrf;
          return enterHome();
        }
        if (r.status === 200 && d.status === "2fa") {
          S.mode = "code";
          return render();
        }
        show(msg, r.status === 429 ? "warn" : "bad", d.error || "Access denied.");
      });
    });

    if (feature("passkeys") && window.PublicKeyCredential) {
      var pk = btn("Use a passkey", "");
      pk.addEventListener("click", function () { passkeyLogin(msg, pk); });
      form.insertBefore(h("div", { class: "row-actions" }, pk), msg);
    }

    return upperLeftCard(h("div", { class: "cpanel" },
                           h("div", { class: "brief-line", text: "Primary verification" }),
                           h("h3", { text: "Authenticate" }),
                           form
    ));
  }

  function viewCode() {
    var msg = msgBox();
    var c = h("input", { id: "c-code", type: "text", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "20", spellcheck: "false", placeholder: "000 000", required: "" });
    var go = btn("Verify code", "primary", "submit");
    var back = btn("Cancel", "");
    back.addEventListener("click", function () { S.mode = "signin"; render(); });
    var form = h("form", {},
                 field("Authenticator or recovery code", "c-code", c),
                 h("div", { class: "row-actions" }, go, back),
                 msg
    );
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      go.disabled = true;
      api("POST", "/api/auth/verify", { code: c.value }).then(function (r) {
        go.disabled = false;
        var d = r.data;
        if (r.status === 200) {
          S.csrf = d.csrf;
          return enterHome();
        }
        c.value = "";
        if (d.restart) {
          S.pendingMsg = { tone: "warn", text: d.error || "Sign in again." };
          S.mode = "signin";
          return render();
        }
        show(msg, "bad", d.error || "Code rejected.");
      });
    });
    return upperLeftCard(h("div", { class: "cpanel" },
                           h("div", { class: "brief-line", text: "Second factor challenge" }),
                           h("h3", { text: "Verification code" }),
                           h("p", { class: "muted small", text: "Enter a 6-digit authenticator code or single-use recovery code." }),
                           form
    ));
  }

  function enterHome() {
    return api("GET", "/api/auth/me").then(function (m) {
      if (!m.data.authed) { S.mode = "signin"; return render(); }
      S.me = m.data;
      S.csrf = m.data.csrf || S.csrf;
      S.mode = "home";
      S.tf = null;
      markActivity();
      render();
    });
  }

  function viewHome() {
    var me = S.me;
    var out = btn("Sign out", "primary");
    out.addEventListener("click", function () {
      api("POST", "/api/auth/logout", {}).then(function (r) {
        if (r.status === 200 || r.status === 401) return signedOut("");
        out.textContent = "Sign out failed. Retry";
      });
    });

    S.tfDd = h("dd", {});
    paintTf();

    var session = h("div", { class: "cpanel panel-session" },
                    h("div", { class: "brief-line", text: "Active session" }),
                    h("h3", { text: "Account overview" }),
                    h("dl", { class: "kv" },
                      h("dt", { text: "Account" }), h("dd", { text: me.username }),
                      h("dt", { text: "2FA status" }), S.tfDd,
                      h("dt", { text: "Session limits" }), h("dd", { text: "30m idle · 8h max" })
                    ),
                    h("div", { class: "row-actions" }, out)
    );

    if (me.needs2fa) {
      var warn = h("div", { class: "msg warn", text: "Two-factor authentication is required by server policy." });
      session.insertBefore(warn, session.children[2]);
    }

    var stay = btn("Stay signed in", "");
    stay.addEventListener("click", function () {
      api("GET", "/api/auth/me").then(function (m) {
        if (!m.data.authed) return signedOut("Your session ended. Sign in again.");
        S.idleBox.hidden = true;
      });
    });
    S.idleBox = h("div", { class: "msg warn", role: "alert", hidden: "" }, h("div", {}), h("div", { class: "row-actions" }, stay));
    session.appendChild(S.idleBox);

    S.tfBox = h("div", { class: "cpanel panel-2fa" });

    var leftCol = h("div", { class: "home-left-col" }, session, S.tfBox);
    if (feature("password")) leftCol.appendChild(passwordPanel());
    if (feature("passkeys") && window.PublicKeyCredential) leftCol.appendChild(passkeyPanel());

    var refresh = btn("Refresh log", "");
    refresh.addEventListener("click", loadAudit);
    S.auditBox = h("div", {});
    var auditPanel = h("div", { class: "cpanel wide panel-audit" },
                       h("div", { class: "brief-line", text: "Integrity ledger" }),
                       h("h3", { text: "Audit log" }),
                       h("div", { class: "row-actions" }, refresh),
                       S.auditBox
    );

    var main = h("div", { class: "home-audit-col home-left-col" }, auditPanel);
    if (feature("sessions")) {
      S.sessionsBox = h("div", {});
      main.appendChild(h("div", { class: "cpanel panel-session" },
        h("div", { class: "brief-line", text: "Where you are signed in" }),
        h("h3", { text: "Active sessions" }),
        S.sessionsBox
      ));
    }
    return h("div", { class: "home-split" }, leftCol, main);
  }

  function paintTf() {
    if (!S.tfDd) return;
    S.tfDd.textContent = "";
    S.tfDd.appendChild(badge(S.me.twofa ? "Enabled" : "Disabled", S.me.twofa ? "ok" : ""));
  }

  function renderTf() {
    var b = S.tfBox;
    if (!b) return;
    b.textContent = "";
    b.appendChild(h("div", { class: "brief-line", text: "Secondary factor" }));
    b.appendChild(h("h3", { text: "Two-factor authentication" }));
    var msg = msgBox();
    var tf = S.tf;

    if (tf && tf.step === "codes") {
      b.appendChild(h("div", { class: "msg ok", text: "Two-factor enabled. Store these single-use recovery codes securely." }));
      var grid = h("div", { class: "codes" });
      tf.codes.forEach(function (c) { grid.appendChild(h("code", { text: c })); });
      var cp = btn("Copy codes", ""), done = btn("Done", "primary");
      cp.addEventListener("click", function () { copy(tf.codes.join("\n"), cp); });
      done.addEventListener("click", function () { S.tf = null; enterHome(); });
      b.appendChild(grid);
      b.appendChild(h("div", { class: "row-actions" }, cp, done));
      return;
    }

    if (tf && tf.step === "enable") {
      b.appendChild(h("p", { class: "muted small", text: "Scan with your authenticator app, or enter the setup key:" }));
      var cpk = btn("Copy key", "");
      cpk.addEventListener("click", function () { copy(tf.secret, cpk); });
      var qr = qrSvg(tf.uri || otpauthUri(tf.secret));
      if (qr) b.appendChild(qr);
      b.appendChild(h("div", { class: "secretbox mono", text: spaced(tf.secret) }));
      b.appendChild(h("div", { class: "row-actions" }, cpk));
      var code = h("input", { id: "c-en", type: "text", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "10", required: "" });
      var go = btn("Enable 2FA", "primary", "submit"), cancel = btn("Cancel", "");
      cancel.addEventListener("click", function () { S.tf = null; renderTf(); });
      var form = h("form", {},
                   field("Verification code", "c-en", code),
                   h("div", { class: "row-actions" }, go, cancel),
                   msg
      );
      form.addEventListener("submit", function (e) {
        e.preventDefault();
        go.disabled = true;
        api("POST", "/api/auth/2fa/enable", { code: code.value }).then(function (r) {
          go.disabled = false;
          if (r.status === 200) {
            S.me.twofa = true;
            S.me.needs2fa = false;
            paintTf();
            loadAudit();
            S.tf = { step: "codes", codes: r.data.recoveryCodes };
            return renderTf();
          }
          code.value = "";
          show(msg, "bad", r.data.error || "Activation failed.");
        });
      });
      b.appendChild(form);
      return;
    }

    if (tf && tf.step === "pw") {
      var pw = h("input", { id: "c-tp", type: "password", autocomplete: "current-password", required: "" });
      var go2 = btn("Continue", "primary", "submit"), cancel2 = btn("Cancel", "");
      cancel2.addEventListener("click", function () { S.tf = null; renderTf(); });
      var f2 = h("form", {},
                 h("p", { class: "muted small", text: "Confirm your password to generate a setup key." }),
                 field("Password", "c-tp", pw),
                 h("div", { class: "row-actions" }, go2, cancel2),
                 msg
      );
      f2.addEventListener("submit", function (e) {
        e.preventDefault();
        go2.disabled = true;
        api("POST", "/api/auth/2fa/setup", { password: pw.value }).then(function (r) {
          go2.disabled = false;
          pw.value = "";
          if (r.status === 200) {
            S.tf = { step: "enable", secret: r.data.secret, uri: r.data.uri };
            return renderTf();
          }
          show(msg, r.status === 429 ? "warn" : "bad", r.data.error || "Setup failed.");
        });
      });
      b.appendChild(f2);
      return;
    }

    if (S.me.twofa) {
      if (S.me.require2fa) {
        b.appendChild(h("p", { class: "muted small", text: "Two-factor authentication is enforced by server policy." }));
        return;
      }
      var pw3 = h("input", { id: "c-dp", type: "password", autocomplete: "current-password", required: "" });
      var cd = h("input", { id: "c-dc", type: "text", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "20", required: "" });
      var go3 = btn("Disable 2FA", "", "submit");
      var f3 = h("form", {},
                 h("p", { class: "muted small", text: "Enter your password and a current or recovery code to disable two-factor authentication." }),
                 field("Password", "c-dp", pw3),
                 field("Code", "c-dc", cd),
                 h("div", { class: "row-actions" }, go3),
                 msg
      );
      f3.addEventListener("submit", function (e) {
        e.preventDefault();
        go3.disabled = true;
        api("POST", "/api/auth/2fa/disable", { password: pw3.value, code: cd.value }).then(function (r) {
          go3.disabled = false;
          pw3.value = "";
          cd.value = "";
          if (r.status === 200) return enterHome();
          show(msg, r.status === 429 ? "warn" : "bad", r.data.error || "Disable failed.");
        });
      });
      b.appendChild(f3);
      return;
    }

    var start = btn("Configure 2FA", "primary");
    start.addEventListener("click", function () { S.tf = { step: "pw" }; renderTf(); });
    b.appendChild(h("p", { class: "muted small", text: "Require a time-based one-time code from an authenticator app on sign-in." }));
    b.appendChild(h("div", { class: "row-actions" }, start));
  }

  function loadAudit() {
    var box = S.auditBox;
    if (!box) return;
    return api("GET", "/api/auth/audit").then(function (r) {
      if (box !== S.auditBox) return;
      box.textContent = "";
      if (r.status === 403) {
        box.appendChild(h("p", { class: "muted small", text: "Restricted until two-factor authentication is active." }));
        return;
      }
      if (r.status !== 200) {
        box.appendChild(h("p", { class: "muted small", text: r.data.error || "Audit log unavailable." }));
        return;
      }
      box.appendChild(h("p", {}, badge(r.data.chainOk ? "Chain verified" : "Chain compromised", r.data.chainOk ? "ok" : "bad")));
      if (!r.data.rows.length) {
        box.appendChild(h("p", { class: "muted small", text: "No entries recorded." }));
        return;
      }
      box.appendChild(auditTable(r.data.rows));
    });
  }

  function csvCell(v) {
    var t = String(v == null ? "" : v);
    if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; // stop spreadsheet formula injection
    return '"' + t.replace(/"/g, '""') + '"';
  }

  function exportCsv(rows) {
    var lines = [["ts", "event", "ip", "detail"]].concat(rows.map(function (r) {
      return [r.ts, r.event, r.ip, r.detail];
    })).map(function (line) { return line.map(csvCell).join(","); });
    var url = URL.createObjectURL(new Blob([lines.join("\r\n")], { type: "text/csv" }));
    var a = h("a", { href: url, download: "audit-log.csv" });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function auditTable(rows) {
    var PAGE = 15, page = 0, shown = rows;
    var search = h("input", { type: "search", placeholder: "Search log", "aria-label": "Search audit log" });
    var pick = h("select", { "aria-label": "Filter by event" }, h("option", { value: "", text: "All events" }));
    rows.map(function (r) { return r.event; })
      .filter(function (v, n, all) { return all.indexOf(v) === n; })
      .sort()
      .forEach(function (v) { pick.appendChild(h("option", { value: v, text: v })); });
    var csv = btn("Export CSV", ""), prev = btn("Newer", ""), next = btn("Older", "");
    var count = h("span", { class: "muted small" });
    var tbody = h("tbody", {});

    function paint() {
      var pages = Math.max(1, Math.ceil(shown.length / PAGE));
      tbody.textContent = "";
      shown.slice(page * PAGE, (page + 1) * PAGE).forEach(function (row) {
        tbody.appendChild(h("tr", {},
          h("td", { class: "mono", text: row.ts }),
          h("td", { text: row.event }),
          h("td", { class: "mono", text: row.ip }),
          h("td", { text: row.detail })
        ));
      });
      count.textContent = shown.length + " entries · page " + (page + 1) + " of " + pages;
      prev.disabled = page === 0;
      next.disabled = page >= pages - 1;
      csv.disabled = !shown.length;
    }
    function filter() {
      var q = search.value.trim().toLowerCase();
      shown = rows.filter(function (r) {
        return (!pick.value || r.event === pick.value) &&
          (!q || [r.ts, r.event, r.ip, r.detail].join(" ").toLowerCase().indexOf(q) !== -1);
      });
      page = 0;
      paint();
    }
    search.addEventListener("input", filter);
    pick.addEventListener("change", filter);
    prev.addEventListener("click", function () { page--; paint(); });
    next.addEventListener("click", function () { page++; paint(); });
    csv.addEventListener("click", function () { exportCsv(shown); });
    paint();

    var table = h("table", { class: "atable" },
      h("thead", {}, h("tr", {},
        h("th", { text: "Timestamp (UTC)" }), h("th", { text: "Event" }),
        h("th", { text: "Address" }), h("th", { text: "Detail" })
      )),
      tbody
    );
    return h("div", {},
      h("div", { class: "toolbar" }, search, pick, csv),
      h("div", { class: "atable-wrap" }, table),
      h("div", { class: "toolbar" }, prev, next, count)
    );
  }

  function loadSessions() {
    var box = S.sessionsBox;
    if (!box) return;
    api("GET", "/api/auth/sessions").then(function (r) {
      if (box !== S.sessionsBox) return;
      box.textContent = "";
      var msg = msgBox();
      if (r.status !== 200) {
        box.appendChild(h("p", { class: "muted small", text: r.data.error || "Sessions unavailable." }));
        return;
      }
      r.data.sessions.forEach(function (x) {
        var side = x.current ? badge("This device", "ok") : btn("Revoke", "");
        if (!x.current) {
          side.addEventListener("click", function () {
            side.disabled = true;
            api("POST", "/api/auth/sessions/revoke", { id: x.id }).then(function (res) {
              if (res.status === 200) { loadSessions(); return loadAudit(); }
              side.disabled = false;
              show(msg, "bad", res.data.error || "Revoke failed.");
            });
          });
        }
        box.appendChild(h("div", { class: "session-row" },
          h("div", {},
            h("div", { text: x.agent || "Unknown device" }),
            h("div", { class: "muted small mono", text: x.ip + " · last seen " + x.lastSeen })
          ),
          side
        ));
      });
      var all = btn("Sign out everywhere", "");
      all.addEventListener("click", function () {
        all.disabled = true;
        api("POST", "/api/auth/sessions/revoke-all", {}).then(function (res) {
          if (res.status === 200) return signedOut("Signed out on every device.");
          all.disabled = false;
          show(msg, "bad", res.data.error || "Request failed.");
        });
      });
      box.appendChild(h("div", { class: "row-actions" }, all));
      box.appendChild(msg);
    });
  }

  function passwordPanel() {
    function pw(id, auto) { return h("input", { id: id, type: "password", autocomplete: auto, required: "" }); }
    var cur = pw("p-cur", "current-password"), nw = pw("p-new", "new-password"), again = pw("p-rep", "new-password");
    var go = btn("Change password", "", "submit"), msg = msgBox();
    var form = h("form", {},
      field("Current password", "p-cur", cur),
      field("New password", "p-new", nw),
      field("Repeat new password", "p-rep", again),
      h("div", { class: "row-actions" }, go),
      msg
    );
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (nw.value !== again.value) return show(msg, "bad", "New passwords do not match.");
      if (nw.value.length < 12) return show(msg, "bad", "Use at least 12 characters.");
      go.disabled = true;
      api("POST", "/api/auth/password", { current: cur.value, "new": nw.value }).then(function (r) {
        go.disabled = false;
        if (r.status !== 200) return show(msg, r.status === 429 ? "warn" : "bad", r.data.error || "Change failed.");
        if (r.data.csrf) S.csrf = r.data.csrf;
        form.reset();
        show(msg, "ok", "Password changed.");
        loadSessions();
        loadAudit();
      });
    });
    return h("div", { class: "cpanel" },
      h("div", { class: "brief-line", text: "Credentials" }),
      h("h3", { text: "Password" }),
      form
    );
  }

  // WebAuthn: the server sends and receives binary fields as base64url strings.
  function fromB64u(t) {
    var bin = atob(t.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(bin, function (c) { return c.charCodeAt(0); });
  }
  function toB64u(buf) {
    if (!buf) return null;
    return btoa(String.fromCharCode.apply(null, new Uint8Array(buf)))
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function decodeOptions(o) {
    o.challenge = fromB64u(o.challenge);
    if (o.user) o.user.id = fromB64u(o.user.id);
    ["excludeCredentials", "allowCredentials"].forEach(function (k) {
      (o[k] || []).forEach(function (c) { c.id = fromB64u(c.id); });
    });
    return o;
  }
  function encodeCredential(c) {
    var out = {};
    ["clientDataJSON", "attestationObject", "authenticatorData", "signature", "userHandle"].forEach(function (k) {
      if (c.response[k]) out[k] = toB64u(c.response[k]);
    });
    return { id: c.id, rawId: toB64u(c.rawId), type: c.type, response: out };
  }

  function passkeyLogin(msg, button) {
    button.disabled = true;
    function fail(text) { button.disabled = false; show(msg, "bad", text); }
    api("POST", "/api/auth/passkey/login/options", {}).then(function (r) {
      if (r.status !== 200) return fail(r.data.error || "Passkey sign-in unavailable.");
      return navigator.credentials.get({ publicKey: decodeOptions(r.data.publicKey) }).then(function (c) {
        return api("POST", "/api/auth/passkey/login/verify", { credential: encodeCredential(c) }).then(function (v) {
          if (v.status !== 200) return fail(v.data.error || "Passkey rejected.");
          S.csrf = v.data.csrf;
          return enterHome();
        });
      });
    }).catch(function () { fail("Passkey sign-in was cancelled or failed."); });
  }

  function passkeyPanel() {
    var pw = h("input", { id: "k-pw", type: "password", autocomplete: "current-password", required: "" });
    var go = btn("Add passkey", "", "submit"), msg = msgBox();
    var form = h("form", {}, field("Password", "k-pw", pw), h("div", { class: "row-actions" }, go), msg);
    function fail(text) { go.disabled = false; show(msg, "bad", text); }
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      go.disabled = true;
      api("POST", "/api/auth/passkey/register/options", { password: pw.value }).then(function (r) {
        pw.value = "";
        if (r.status !== 200) return fail(r.data.error || "Could not start registration.");
        return navigator.credentials.create({ publicKey: decodeOptions(r.data.publicKey) }).then(function (c) {
          return api("POST", "/api/auth/passkey/register/verify", { credential: encodeCredential(c) }).then(function (v) {
            if (v.status !== 200) return fail(v.data.error || "Registration rejected.");
            go.disabled = false;
            show(msg, "ok", "Passkey added.");
            loadAudit();
          });
        });
      }).catch(function () { fail("Passkey setup was cancelled or failed."); });
    });
    return h("div", { class: "cpanel" },
      h("div", { class: "brief-line", text: "Passwordless" }),
      h("h3", { text: "Passkeys" }),
      form
    );
  }

  function otpauthUri(secret) {
    return "otpauth://totp/" + encodeURIComponent("Sentinel:" + S.me.username) +
      "?secret=" + encodeURIComponent(secret.replace(/\s/g, "")) + "&issuer=Sentinel";
  }

  // Drawn locally so the setup secret never leaves the browser.
  function qrSvg(text) {
    if (!window.qrcode) return null;
    var q = window.qrcode(0, "M");
    q.addData(text);
    q.make();
    var n = q.getModuleCount(), d = "";
    for (var y = 0; y < n; y++) {
      for (var x = 0; x < n; x++) {
        if (q.isDark(y, x)) d += "M" + (x + 4) + " " + (y + 4) + "h1v1h-1z";
      }
    }
    var svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 " + (n + 8) + " " + (n + 8));
    svg.setAttribute("class", "qr");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "QR code for authenticator setup");
    var bg = document.createElementNS(SVG_NS, "rect");
    bg.setAttribute("width", "100%");
    bg.setAttribute("height", "100%");
    bg.setAttribute("fill", "#fff");
    var path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    path.setAttribute("fill", "#000");
    svg.appendChild(bg);
    svg.appendChild(path);
    return svg;
  }

  function connectConsole() {
    S.gen++;
    S.mode = "loading";
    render();
    api("GET", "/api/health").then(function (r) {
      if (r.status === 0 || r.data.configured === undefined) { S.mode = "down"; return render(); }
      S.health = r.data;
      if (!r.data.configured) { S.mode = "unconfigured"; return render(); }
      return api("GET", "/api/auth/me").then(function (m) {
        if (m.data.authed) { S.me = m.data; S.csrf = m.data.csrf; S.mode = "home"; markActivity(); }
        else { S.mode = "signin"; }
        render();
      });
    });
  }

  // The URL hash is the single source of truth for which view is showing.
  function route() {
    if (window.location.hash === "#console") {
      if (S.mode === "portfolio") connectConsole();
      return;
    }
    if (S.mode !== "portfolio") {
      S.gen++;
      S.mode = "portfolio";
      render();
    }
    var target = window.location.hash && $(window.location.hash.slice(1));
    if (target) target.scrollIntoView();
  }
  window.addEventListener("hashchange", route);
  window.addEventListener("popstate", route);

  if (modeBtn) {
    modeBtn.addEventListener("click", function () {
      if (S.mode === "portfolio") {
        window.location.hash = "#console";
      } else {
        window.history.pushState(null, "", window.location.pathname + window.location.search);
        route();
      }
    });
  }

  function loadJson(path) {
    return fetch(path).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
  }

  loadJson("/assets/feed.json").then(function (feed) {
    var box = $("latest"), list = $("latest-list");
    if (!box || !list || !feed || !feed.items || !feed.items.length) return;
    feed.items.forEach(function (item) {
      if (!/^https:\/\//.test(item.url)) return;
      list.appendChild(h("li", {},
        h("a", { href: item.url, target: "_blank", rel: "noopener noreferrer", text: item.title }),
        h("span", { class: "muted small", text: " · " + item.source + " · " + item.date })
      ));
    });
    box.hidden = false;
  });

  loadJson("/assets/version.json").then(function (v) {
    var el = $("version");
    if (el && v && v.commit) el.textContent = "Build " + v.commit + " · " + v.built;
  });

    var privacyOpen = $("privacy-open");
    var privacyClose = $("privacy-close");
    var privacyModal = $("privacy-modal");

    if (privacyOpen && privacyModal) {
      privacyOpen.addEventListener("click", function () {
        if (typeof privacyModal.showModal === "function") {
          privacyModal.showModal();
        } else {
          privacyModal.setAttribute("open", "");
        }
      });
    }

    if (privacyClose && privacyModal) {
      privacyClose.addEventListener("click", function () {
        if (typeof privacyModal.close === "function") {
          privacyModal.close();
        } else {
          privacyModal.removeAttribute("open");
        }
      });
    }

    if (privacyModal) {
      privacyModal.addEventListener("click", function (e) {
        if (e.target === privacyModal && typeof privacyModal.close === "function") {
          privacyModal.close();
        }
      });
    }

  render();
  route();
})();

(function () {
  "use strict";

  function $(id) { return document.getElementById(id); }
  var view = $("cview"), statusEl = $("cstatus"), clockEl = $("clock");
  var modeBtn = $("mode-toggle"), kickerEl = $("site-kicker"), titleEl = $("site-title");
  if (!view || !statusEl) return;

  // Customize your portfolio content here
  var PORTFOLIO = {
    kicker: "SYSTEMS · INFRASTRUCTURE · LINUX",
    title: "MAHEN MAHINDARATNE // PORTFOLIO",
    roleBrief: "Profile & focus",
    heading: "Overview",
    summary: "Hands-on systems work, automation scripts, and self-hosted tooling built for clarity and reliability.",
    highlights: [
      "Linux environment administration, service automation, and custom tooling",
      "Clean, low-overhead interfaces with predictable behavior",
      "Practical problem-solving across operating systems and local workflows"
    ],
    projectsBrief: "Selected builds",
    projectsHeading: "Projects & work",
    projects: [
      {
        title: "Sentinel Authentication Engine",
        status: "Active",
        description: "Session-based operator console with two-factor authentication flows, recovery codes, and a live audit ledger.",
        stack: ["JavaScript", "CSS", "Session Auth", "2FA"],
        url: "#console",
        openConsole: true
      },
      {
        title: "Desktop & System Utilities",
        status: "Ongoing",
        description: "Custom desktop utilities, status monitors, and lightweight workflow helpers tuned for daily use.",
        stack: ["Python", "Linux", "Automation"],
        url: ""
      }
    ]
  };

  var S = {
    mode: "portfolio", csrf: "", me: null, health: null, tf: null,
    pendingMsg: null, tfBox: null, auditBox: null, tfDd: null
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
    return fetch(path, opts)
    .then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        return { status: res.status, data: data };
      });
    })
    .catch(function () {
      return { status: 0, data: { error: "Server unreachable. Confirm Sentinel is running." } };
    });
  }

  function syncHeaderMeta() {
    var isConsole = S.mode !== "portfolio";
    if (kickerEl) kickerEl.textContent = isConsole ? "SENTINEL AUTHENTICATION ENGINE" : PORTFOLIO.kicker;
    if (titleEl) titleEl.textContent = isConsole ? "MAHEN MAHINDARATNE // CONSOLE" : PORTFOLIO.title;
      document.title = isConsole ? "FIRST LIGHT · SENTINEL" : PORTFOLIO.title;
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
    }
  }

  function viewPortfolio() {
    var notes = h("ul", { class: "side-notes" });
    (PORTFOLIO.highlights || []).forEach(function (item) {
      notes.appendChild(h("li", { text: item }));
    });

    var profileCard = h("div", { class: "cpanel" },
                        h("div", { class: "brief-line", text: PORTFOLIO.roleBrief }),
                        h("h3", { text: PORTFOLIO.heading }),
                        h("p", { class: "muted small", text: PORTFOLIO.summary }),
                        notes
    );

    var leftCol = h("div", { class: "home-left-col" }, profileCard);

    var projectCards = h("div", { class: "project-list" });
    (PORTFOLIO.projects || []).forEach(function (proj) {
      var tags = h("div", { class: "tag-row" });
      (proj.stack || []).forEach(function (t) {
        tags.appendChild(h("code", { text: t }));
      });

      var actions = h("div", { class: "row-actions" });
      if (proj.openConsole) {
        var openBtn = btn("Launch Console", "");
        openBtn.addEventListener("click", connectConsole);
        actions.appendChild(openBtn);
      } else if (proj.url) {
        actions.appendChild(h("a", {
          class: "btn",
          href: proj.url,
          target: "_blank",
          rel: "noopener noreferrer",
          text: "View project"
        }));
      }

      projectCards.appendChild(h("div", { class: "project-card" },
                                 h("div", { class: "project-head" },
                                   h("h4", { class: "project-title", text: proj.title }),
                                   proj.status ? badge(proj.status, "ok") : null
                                 ),
                                 h("p", { class: "muted small", text: proj.description }),
                                 tags,
                                 actions.childNodes.length ? actions : null
      ));
    });

    var mainPanel = h("div", { class: "cpanel wide" },
                      h("div", { class: "brief-line", text: PORTFOLIO.projectsBrief }),
                      h("h3", { text: PORTFOLIO.projectsHeading }),
                      projectCards
    );

    return h("div", { class: "home-split" }, leftCol, h("div", { class: "home-audit-col" }, mainPanel));
  }

  function upperLeftCard(panel) {
    return h("div", { class: "auth-upper-left" }, h("div", { class: "auth-box" }, panel));
  }

  function viewDown() {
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
      render();
    });
  }

  function viewHome() {
    var me = S.me;
    var out = btn("Sign out", "primary");
    out.addEventListener("click", function () {
      api("POST", "/api/auth/logout", {}).then(function () {
        S.csrf = "";
        S.me = null;
        S.tf = null;
        S.mode = "signin";
        render();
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

    S.tfBox = h("div", { class: "cpanel panel-2fa" });

    var leftCol = h("div", { class: "home-left-col" }, session, S.tfBox);

    var refresh = btn("Refresh log", "");
    refresh.addEventListener("click", loadAudit);
    S.auditBox = h("div", {});
    var auditPanel = h("div", { class: "cpanel wide panel-audit" },
                       h("div", { class: "brief-line", text: "Integrity ledger" }),
                       h("h3", { text: "Audit log" }),
                       h("div", { class: "row-actions" }, refresh),
                       S.auditBox
    );

    return h("div", { class: "home-split" }, leftCol, h("div", { class: "home-audit-col" }, auditPanel));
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
      b.appendChild(h("p", { class: "muted small", text: "Enter this setup key into your authenticator app:" }));
      var cpk = btn("Copy key", "");
      cpk.addEventListener("click", function () { copy(tf.secret, cpk); });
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
            S.tf = { step: "enable", secret: r.data.secret };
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
      var tbody = h("tbody", {});
      r.data.rows.slice(0, 15).forEach(function (row) {
        tbody.appendChild(h("tr", {},
                            h("td", { class: "mono", text: row.ts }),
                            h("td", { text: row.event }),
                            h("td", { class: "mono", text: row.ip }),
                            h("td", { text: row.detail })
        ));
      });
      var table = h("table", { class: "atable" },
                    h("thead", {}, h("tr", {},
                                     h("th", { text: "Timestamp (UTC)" }),
                                     h("th", { text: "Event" }),
                                     h("th", { text: "Address" }),
                                     h("th", { text: "Detail" })
                    )),
                    tbody
      );
      box.appendChild(h("div", { class: "atable-wrap" }, table));
    });
  }

  function connectConsole() {
    S.mode = "loading";
    render();
    api("GET", "/api/health").then(function (r) {
      if (r.status === 0) { S.mode = "down"; return render(); }
      S.health = r.data;
      if (!r.data.configured) { S.mode = "unconfigured"; return render(); }
      return api("GET", "/api/auth/me").then(function (m) {
        if (m.data.authed) { S.me = m.data; S.csrf = m.data.csrf; S.mode = "home"; }
        else { S.mode = "signin"; }
        render();
      });
    });
  }

  if (modeBtn) {
    modeBtn.addEventListener("click", function () {
      if (S.mode === "portfolio") {
        if (window.location.hash !== "#console") window.location.hash = "#console";
        connectConsole();
      } else {
        if (window.location.hash === "#console") window.location.hash = "";
        S.mode = "portfolio";
        render();
      }
    });
  }

  if (window.location.hash === "#console") {
    connectConsole();
  } else {
    render();
  }
})();

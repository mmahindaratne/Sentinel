(function () {
    "use strict";

    function $(id) { return document.getElementById(id); }

    var CONSENT_KEY = "sentinel-telemetry-consent";
    var modal = $("fp-modal");
    var consentBox = $("fp-consent");
    var toggleBtn = $("fp-toggle");
    var agreeBtn = $("fp-agree");
    var declineBtn = $("fp-decline");
    var policyBtn = $("fp-consent-policy");
    var privacyAgreeBtn = $("privacy-agree");
    var privacyDeclineBtn = $("privacy-decline");
    var privacyModal = $("privacy-modal");
    var initialized = false;

    if (!modal) return;

    function readConsent() {
        try {
            return localStorage.getItem(CONSENT_KEY);
        } catch (e) {
            return null;
        }
    }

    function writeConsent(value) {
        try {
            localStorage.setItem(CONSENT_KEY, value);
        } catch (e) {}
    }

    function closePrivacyModal() {
        if (!privacyModal) return;
        if (typeof privacyModal.close === "function") {
            privacyModal.close();
        } else {
            privacyModal.removeAttribute("open");
        }
    }

    function openPrivacyModal() {
        if (!privacyModal) return;
        if (typeof privacyModal.showModal === "function") {
            privacyModal.showModal();
        } else {
            privacyModal.setAttribute("open", "");
        }
    }

    function acceptTelemetry() {
        writeConsent("accepted");
        if (consentBox) consentBox.hidden = true;
        modal.hidden = false;
        closePrivacyModal();
        if (!initialized) {
            initialized = true;
            initTelemetry();
        }
    }

    function declineTelemetry() {
        writeConsent("declined");
        if (consentBox) consentBox.hidden = true;
        modal.hidden = true;
        closePrivacyModal();
    }

    if (toggleBtn) {
        toggleBtn.addEventListener("click", function () {
            var collapsed = modal.classList.toggle("is-collapsed");
            toggleBtn.textContent = collapsed ? "+" : "−";
            toggleBtn.setAttribute("aria-expanded", String(!collapsed));
        });
    }

    if (agreeBtn) agreeBtn.addEventListener("click", acceptTelemetry);
    if (declineBtn) declineBtn.addEventListener("click", declineTelemetry);
    if (privacyAgreeBtn) privacyAgreeBtn.addEventListener("click", acceptTelemetry);
    if (privacyDeclineBtn) privacyDeclineBtn.addEventListener("click", declineTelemetry);
    if (policyBtn) policyBtn.addEventListener("click", openPrivacyModal);

    function setText(id, val) {
        var el = $(id);
        if (el) {
            el.textContent = val;
            el.title = val;
        }
    }

    function sha256(str) {
        if (window.crypto && window.crypto.subtle && window.TextEncoder) {
            var buf = new TextEncoder().encode(str);
            return window.crypto.subtle.digest("SHA-256", buf).then(function (hashBuf) {
                var bytes = new Uint8Array(hashBuf);
                var hex = "";
                for (var i = 0; i < bytes.length; i++) {
                    hex += ("0" + bytes[i].toString(16)).slice(-2);
                }
                return hex;
            });
        }
        var h = 0x811c9dc5;
        for (var i = 0; i < str.length; i++) {
            h ^= str.charCodeAt(i);
            h += (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24);
        }
        return Promise.resolve(("0000000" + (h >>> 0).toString(16)).slice(-8));
    }

    function getOS() {
        var ua = navigator.userAgent || "";
        var platform = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || "Unknown";
        if (/Linux/.test(platform) || /Linux/.test(ua)) {
            if (/Android/.test(ua)) return "Android";
            return "Linux (" + platform + ")";
        }
        if (/Win/.test(platform)) return "Windows";
        if (/Mac/.test(platform)) return "macOS";
        if (/iPhone|iPad|iPod/.test(ua)) return "iOS";
        return platform;
    }

    function getCanvasFingerprint() {
        try {
            var canvas = document.createElement("canvas");
            canvas.width = 240;
            canvas.height = 40;
            var ctx = canvas.getContext("2d");
            if (!ctx) return "Unsupported";

            ctx.textBaseline = "top";
            ctx.font = "14px 'Segoe UI', Arial, sans-serif";
            ctx.fillStyle = "#b8943c";
            ctx.fillRect(0, 0, 120, 40);
            ctx.fillStyle = "#050505";
            ctx.fillText("Sentinel::FP_Probe_0x9A", 6, 6);
            ctx.strokeStyle = "rgba(168, 50, 45, 0.75)";
            ctx.beginPath();
            ctx.arc(180, 20, 14, 0, Math.PI * 2);
            ctx.stroke();

            return canvas.toDataURL();
        } catch (e) {
            return "Blocked";
        }
    }

    function getWebGLInfo() {
        try {
            var canvas = document.createElement("canvas");
            var gl = canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
            if (!gl) return "Unavailable";

            var dbg = gl.getExtension("WEBGL_debug_renderer_info");
            if (dbg) {
                var renderer = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL);
                return renderer || gl.getParameter(gl.RENDERER) || "WebGL 1.0";
            }
            return gl.getParameter(gl.RENDERER) || "Masked";
        } catch (e) {
            return "Blocked";
        }
    }

    function probeNetwork() {
        var t0 = performance.now();
        return fetch("https://ipapi.co/json/", { cache: "no-store" })
        .then(function (res) {
            var rtt = Math.round(performance.now() - t0);
            if (!res.ok) throw new Error("HTTP " + res.status);
            return res.json().then(function (data) {
                var locParts = [data.city, data.region_code, data.country_code].filter(Boolean);
                return {
                    ip: data.ip || "Unknown",
                    geo: locParts.length ? locParts.join(", ") : "Unknown",
                                   latency: rtt + " ms"
                };
            });
        })
        .catch(function () {
            var t1 = performance.now();
            return fetch("https://api.ipify.org?format=json", { cache: "no-store" })
            .then(function (r) {
                var rtt2 = Math.round(performance.now() - t1);
                return r.json().then(function (d) {
                    return {
                        ip: d.ip || "Blocked",
                        geo: Intl.DateTimeFormat().resolvedOptions().timeZone || "Unavailable",
                                     latency: rtt2 + " ms"
                    };
                });
            })
            .catch(function () {
                return {
                    ip: "Blocked (Client)",
                   geo: Intl.DateTimeFormat().resolvedOptions().timeZone || "Unavailable",
                   latency: "N/A"
                };
            });
        });
    }

    function initTelemetry() {
        var os = getOS();
        var cores = navigator.hardwareConcurrency ? navigator.hardwareConcurrency + " threads" : "Unknown";
        var webgl = getWebGLInfo();
        var ua = navigator.userAgent || "Unknown";
        var canvasData = getCanvasFingerprint();

        setText("fp-os", os);
        setText("fp-cores", cores);
        setText("fp-webgl", webgl);
        setText("fp-ua", ua);

        Promise.all([
            sha256(canvasData),
                    probeNetwork()
        ]).then(function (results) {
            var canvasHash = results[0];
            var net = results[1];

            setText("fp-canvas", canvasHash.slice(0, 16) + "…");
            setText("fp-ip", net.ip);
            setText("fp-geo", net.geo);
            setText("fp-lat", net.latency);

            var compositeSignal = [
                os,
                cores,
                webgl,
                ua,
                canvasHash,
                screen.width + "x" + screen.height + "x" + screen.colorDepth,
                Intl.DateTimeFormat().resolvedOptions().timeZone || ""
            ].join("|");

            return sha256(compositeSignal);
        }).then(function (masterHash) {
            setText("fp-hash", masterHash.slice(0, 24) + "…");
            var hashEl = $("fp-hash");
            if (hashEl) hashEl.title = masterHash;
        });
    }

    var savedConsent = readConsent();
    if (savedConsent === "accepted") {
        modal.hidden = false;
        initialized = true;
        initTelemetry();
    } else if (savedConsent !== "declined" && consentBox) {
        consentBox.hidden = false;
    }
})();

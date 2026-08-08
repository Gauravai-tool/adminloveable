(function () {
  if (window.__lovasiriPayloadExecuted) return;
  window.__lovasiriPayloadExecuted = true;

  const currentScript = document.currentScript;
  const EXT_BASE = currentScript && currentScript.src ? currentScript.src.replace(/[^/]*$/, "") : "";
  const EXT_VERSION = "12.4";
  const CORE_VERSION = "13.99";
  const PAGE_SOURCE = "LOVASIRI_PAGE_PAYLOAD";
  const BRIDGE_SOURCE = "LOVASIRI_EXTENSION_BRIDGE";
  const FINGERPRINT_KEY = "lovasiri_client_fingerprint";

  let seq = 0;
  const pending = new Map();
  const storageListeners = [];

  window.addEventListener("message", function (event) {
    if (event.source !== window) return;
    const msg = event.data || {};
    if (msg.source !== BRIDGE_SOURCE) return;
    if (msg.event === "storage.changed") {
      storageListeners.slice().forEach((fn) => {
        try {
          fn(msg.changes || {}, msg.area || "local");
        } catch (_) {}
      });
      return;
    }
    if (!msg.id || !pending.has(msg.id)) return;
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.result);
    else p.reject(new Error(msg.error || "bridge_error"));
  });

  function bridge(type, payload, timeoutMs) {
    const id = "ls" + ++seq + "-" + Date.now();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("bridge_timeout:" + type));
      }, timeoutMs || 30000);
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      window.postMessage(Object.assign({ source: PAGE_SOURCE, id, type }, payload || {}), "*");
    });
  }

  function callbackOrPromise(promise, cb) {
    if (typeof cb === "function") {
      promise.then((value) => cb(value)).catch(() => cb(undefined));
      return undefined;
    }
    return promise;
  }

  /** Human wording for backend refusal reasons, so the modal never guesses. */
  const ACTIVATION_ERRORS = {
    invalid_license: "Invalid license key.",
    license_expired: "This license has expired.",
    license_disabled: "This license has been disabled.",
    license_revoked: "This license has been revoked.",
    license_deleted: "This license no longer exists.",
    device_limit: "This license has reached its device limit. Ask your admin to reset devices.",
    device_mismatch: "This license is registered to a different device.",
    build_revoked: "This extension build is no longer supported. Please download the latest version.",
    unknown_build: "This extension build is not recognised. Please download the latest version.",
    no_build_config: "This extension build is misconfigured. Please download the latest version.",
    network: "Could not reach the licensing server. Check your connection and try again.",
    server_unreachable: "Could not reach the licensing server. Check your connection and try again.",
    server_error: "The licensing server returned an error. Please try again shortly.",
  };

  const chromeShim = {
    runtime: {
      id: "lovasiri",
      lastError: null,
      getURL: (path) => EXT_BASE + String(path || "").replace(/^\//, ""),
      getManifest: () => ({ name: "GA Premium", version: EXT_VERSION, manifest_version: 3 }),
      sendMessage: (message, cb) =>
        callbackOrPromise(
          bridge("runtime.sendMessage", { message })
            .then((result) => {
              chromeShim.runtime.lastError = null;
              return result;
            })
            .catch((err) => {
              chromeShim.runtime.lastError = { message: err.message || String(err) };
              if (typeof cb === "function") return undefined;
              throw err;
            }),
          cb,
        ),
      onMessage: { addListener: function () {} },
    },
    storage: {
      local: {
        get: (keys, cb) => callbackOrPromise(bridge("storage.get", { keys }), cb),
        set: (items, cb) =>
          callbackOrPromise(
            bridge("storage.set", { items: items || {} }).then(() => undefined),
            cb,
          ),
        remove: (keys, cb) =>
          callbackOrPromise(
            bridge("storage.remove", { keys }).then(() => undefined),
            cb,
          ),
      },
      onChanged: {
        addListener: (fn) => {
          if (typeof fn === "function") storageListeners.push(fn);
        },
        removeListener: (fn) => {
          const i = storageListeners.indexOf(fn);
          if (i >= 0) storageListeners.splice(i, 1);
        },
      },
    },
  };
  window.chrome = Object.assign({}, window.chrome || {}, chromeShim);
  window.chrome.runtime = chromeShim.runtime;
  window.chrome.storage = chromeShim.storage;

  function storageGet(keys) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(keys, (res) => resolve(res || {}));
      } catch (_) {
        resolve({});
      }
    });
  }

  function storageSet(items) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.set(items || {}, () => resolve());
      } catch (_) {
        resolve();
      }
    });
  }

  async function sha256Hex(raw) {
    const encoder = new TextEncoder();
    const data = encoder.encode(raw);
    const hashBuffer = await crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  async function generateHardwareFingerprint() {
    const components = [];
    try {
      components.push(
        "screen:" + screen.width + "x" + screen.height,
        "depth:" + screen.colorDepth,
        "pixelRatio:" + window.devicePixelRatio,
      );
    } catch (_) {}
    try {
      components.push("platform:" + navigator.platform);
      components.push("cores:" + (navigator.hardwareConcurrency || "unknown"));
      components.push("memory:" + (navigator.deviceMemory || "unknown"));
      components.push("maxTouchPoints:" + (navigator.maxTouchPoints || 0));
      components.push("langs:" + (navigator.languages || [navigator.language]).join(","));
    } catch (_) {}
    try {
      components.push("tz:" + Intl.DateTimeFormat().resolvedOptions().timeZone);
    } catch (_) {}
    try {
      const canvas = document.createElement("canvas");
      const gl = canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
      if (gl) {
        const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
        if (debugInfo) {
          components.push("gpu:" + gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL));
          components.push("gpuVendor:" + gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL));
        }
        components.push("glVersion:" + gl.getParameter(gl.VERSION));
        components.push("maxTexture:" + gl.getParameter(gl.MAX_TEXTURE_SIZE));
        components.push("maxViewport:" + gl.getParameter(gl.MAX_VIEWPORT_DIMS).join(","));
      }
    } catch (_) {}
    try {
      const canvas = document.createElement("canvas");
      canvas.width = 200;
      canvas.height = 50;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.textBaseline = "top";
        ctx.font = "14px 'Arial'";
        ctx.fillStyle = "#f60";
        ctx.fillRect(125, 1, 62, 20);
        ctx.fillStyle = "#069";
        ctx.fillText("QLFingerprint", 2, 15);
        ctx.fillStyle = "rgba(102, 204, 0, 0.7)";
        ctx.fillText("QLFingerprint", 4, 17);
        components.push("canvas:" + canvas.toDataURL().substring(0, 100));
      }
    } catch (_) {}
    try {
      const audioCtx = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(1, 44100, 44100);
      const oscillator = audioCtx.createOscillator();
      oscillator.type = "triangle";
      oscillator.frequency.setValueAtTime(10000, audioCtx.currentTime);
      const compressor = audioCtx.createDynamicsCompressor();
      compressor.threshold.setValueAtTime(-50, audioCtx.currentTime);
      compressor.knee.setValueAtTime(40, audioCtx.currentTime);
      compressor.ratio.setValueAtTime(12, audioCtx.currentTime);
      compressor.attack.setValueAtTime(0, audioCtx.currentTime);
      compressor.release.setValueAtTime(0.25, audioCtx.currentTime);
      oscillator.connect(compressor);
      compressor.connect(audioCtx.destination);
      oscillator.start(0);
      const audioBuffer = await new Promise((resolve, reject) => {
        audioCtx.startRendering().then(resolve).catch(reject);
        setTimeout(() => reject(new Error("timeout")), 1000);
      });
      const audioData = audioBuffer.getChannelData(0);
      let audioHash = 0;
      for (let i = 4500; i < 5000; i++) audioHash += Math.abs(audioData[i]);
      components.push("audio:" + audioHash.toFixed(6));
    } catch (_) {}
    try {
      const testFonts = [
        "monospace",
        "sans-serif",
        "serif",
        "Courier New",
        "Georgia",
        "Helvetica",
        "Times New Roman",
        "Trebuchet MS",
        "Verdana",
        "Impact",
        "Comic Sans MS",
        "Segoe UI",
        "Tahoma",
        "Calibri",
        "Consolas",
        "Lucida Console",
        "Palatino Linotype",
      ];
      const canvas = document.createElement("canvas");
      canvas.width = 500;
      canvas.height = 50;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        const baseWidths = {};
        const baseFonts = ["monospace", "sans-serif", "serif"];
        const testStr = "mmmmmmmmmmlli";
        baseFonts.forEach((bf) => {
          ctx.font = "72px " + bf;
          baseWidths[bf] = ctx.measureText(testStr).width;
        });
        const detected = [];
        testFonts.forEach((font) => {
          let found = false;
          baseFonts.forEach((bf) => {
            ctx.font = "72px '" + font + "'," + bf;
            if (ctx.measureText(testStr).width !== baseWidths[bf]) found = true;
          });
          if (found) detected.push(font);
        });
        components.push("fonts:" + detected.join("|"));
      }
    } catch (_) {}
    return sha256Hex(components.join("||"));
  }

  let fingerprintPromise = null;
  async function ensureFingerprint() {
    if (fingerprintPromise) return fingerprintPromise;
    fingerprintPromise = (async () => {
      const stored = await storageGet(["ql_hw_fingerprint"]);
      if (stored.ql_hw_fingerprint) return stored.ql_hw_fingerprint;
      let fp = "";
      try {
        fp = await generateHardwareFingerprint();
      } catch (_) {}
      if (!fp) {
        try {
          fp = localStorage.getItem(FINGERPRINT_KEY) || "";
        } catch (_) {}
      }
      if (!fp) fp = crypto.randomUUID ? crypto.randomUUID() : Date.now() + "-" + Math.random().toString(36).slice(2);
      await storageSet({ ql_hw_fingerprint: fp, ql_device_id: fp });
      try {
        localStorage.setItem(FINGERPRINT_KEY, fp);
      } catch (_) {}
      return fp;
    })();
    return fingerprintPromise;
  }

  function injectScriptUrl(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error("script_load_failed:" + src));
      document.head.appendChild(s);
    });
  }

  function injectCode(code) {
    code = rebrandCoreText(code);
    console.log("[GA Premium] injectCode: " + (code ? code.length : 0) + " bytes");
    let loaded = false;
    function afterInject() {
      // Suppress the core bundle's own activation modal right after a fresh activation
      if (window.__qlActivationJustHappened) {
        try {
          const tryOverride = (attempt) => {
            if (typeof window._qlShowLicenseModal === "function") {
              const orig = window._qlShowLicenseModal;
              window._qlShowLicenseModal = function () {
                console.log("[GA Premium] Activation modal suppressed (already activated via shell).");
              };
              setTimeout(() => {
                try {
                  window._qlShowLicenseModal = orig;
                } catch (_) {}
                window.__qlActivationJustHappened = false;
              }, 8000);
            } else if (attempt < 30) {
              setTimeout(() => tryOverride(attempt + 1), 100);
            }
          };
          tryOverride(0);
        } catch (_) {}
      }
      // Diagnostic: if no core UI appears after 2.5s, warn in console
      setTimeout(() => {
        const ok =
          document.getElementById("ql-launcher") ||
          document.getElementById("ql-floating") ||
          document.getElementById("qlL-license-modal");
        if (!ok)
          console.warn(
            "[GA Premium] core injected but did not render the UI. Check that chrome.storage.local.ql_license_valid=true.",
          );
        else console.log("[GA Premium] core UI rendered:", ok.id);
      }, 2500);
    }
    const runInline = () => {
      if (loaded) return;
      loaded = true;
      try {
        const s2 = document.createElement("script");
        s2.textContent = code;
        (document.head || document.documentElement).appendChild(s2);
        s2.remove();
        console.log("[GA Premium] inline script injected");
      } catch (e) {
        console.error("[GA Premium] inline inject failed:", e && e.message);
      }
      afterInject();
    };
    const blob = new Blob([code], { type: "application/javascript" });
    const url = URL.createObjectURL(blob);
    const s = document.createElement("script");
    s.src = url;
    s.onerror = () => {
      console.warn("[GA Premium] blob script blocked (CSP?), trying inline...");
      URL.revokeObjectURL(url);
      runInline();
    };
    s.onload = () => {
      URL.revokeObjectURL(url);
      loaded = true;
      console.log("[GA Premium] blob script loaded");
      afterInject();
    };
    document.head.appendChild(s);
  }

  function showLoginShell() {
    if (document.getElementById("lovasiri-activation-overlay") || document.getElementById("ql-launcher")) return;

    const ICON_URL = EXT_BASE + "icons/icon128.png";

    const style = document.createElement("style");
    style.textContent = [
      "#lovasiri-activation-overlay{position:fixed;inset:0;background:rgba(0,0,0,.72);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);z-index:2147483647;display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;animation:lsFadeIn .25s ease}",
      "@keyframes lsFadeIn{from{opacity:0}to{opacity:1}}",
      "@keyframes lsSlideUp{from{opacity:0;transform:translateY(12px) scale(.98)}to{opacity:1;transform:none}}",
      "#lovasiri-activation-overlay *{box-sizing:border-box}",
      "#lovasiri-activation-modal{position:relative;width:380px;max-width:calc(100vw - 32px);background:linear-gradient(180deg,#161616 0%,#0d0d0d 100%);border:1px solid rgba(255,255,255,.08);border-radius:18px;padding:28px;color:#fff;box-shadow:0 30px 80px rgba(0,0,0,.6),0 0 0 1px rgba(26,108,255,.05);animation:lsSlideUp .3s cubic-bezier(.16,1,.3,1)}",
      "#lovasiri-activation-modal .ls-close{position:absolute;top:14px;right:14px;width:30px;height:30px;border-radius:8px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.06);color:#9a9a9a;display:flex;align-items:center;justify-content:center;cursor:pointer;font-size:16px;line-height:1;transition:all .15s}",
      "#lovasiri-activation-modal .ls-close:hover{background:rgba(255,255,255,.08);color:#fff}",
      "#lovasiri-activation-modal .ls-logo{width:64px;height:64px;border-radius:14px;display:block;margin:0 0 18px;object-fit:cover;background:#000;box-shadow:0 8px 22px rgba(26,108,255,.25)}",
      "#lovasiri-activation-modal h2{margin:0 0 8px;font-size:22px;font-weight:700;letter-spacing:-.01em;color:#fff}",
      "#lovasiri-activation-modal .ls-sub{margin:0 0 22px;font-size:13.5px;line-height:1.5;color:#9a9a9a}",
      "#lovasiri-activation-modal .ls-label{display:block;margin:0 0 8px;font-size:11px;font-weight:600;letter-spacing:.12em;color:#8a8a8a;text-transform:uppercase}",
      "#lovasiri-activation-modal .ls-input{width:100%;padding:13px 14px;background:#0a0505;border:1px solid rgba(26,108,255,.55);border-radius:10px;color:#fff;font-size:13.5px;font-family:'SF Mono',Menlo,Consolas,monospace;letter-spacing:.05em;outline:none;transition:border-color .15s,box-shadow .15s}",
      "#lovasiri-activation-modal .ls-input::placeholder{color:#5a3030}",
      "#lovasiri-activation-modal .ls-input:focus{border-color:#1a6cff;box-shadow:0 0 0 3px rgba(26,108,255,.18)}",
      "#lovasiri-activation-modal .ls-save{display:flex;align-items:center;gap:9px;margin:14px 0 18px;font-size:13px;color:#cfcfcf;cursor:pointer;user-select:none}",
      "#lovasiri-activation-modal .ls-save input{appearance:none;-webkit-appearance:none;width:16px;height:16px;border-radius:4px;border:1px solid rgba(255,255,255,.25);background:#0a0a0a;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;position:relative;flex-shrink:0;transition:all .15s}",
      "#lovasiri-activation-modal .ls-save input:checked{background:#1a6cff;border-color:#1a6cff}",
      "#lovasiri-activation-modal .ls-save input:checked::after{content:'';position:absolute;left:4px;top:1px;width:5px;height:9px;border:solid #fff;border-width:0 2px 2px 0;transform:rotate(45deg)}",
      "#lovasiri-activation-modal .ls-btn{width:100%;padding:14px;border:0;border-radius:10px;background:linear-gradient(180deg,#1a6cff 0%,#1457d4 100%);color:#fff;font-size:14.5px;font-weight:700;letter-spacing:.01em;cursor:pointer;box-shadow:0 8px 24px rgba(26,108,255,.35),inset 0 1px 0 rgba(255,255,255,.15);transition:transform .1s,box-shadow .15s}",
      "#lovasiri-activation-modal .ls-btn:hover:not(:disabled){transform:translateY(-1px);box-shadow:0 12px 28px rgba(26,108,255,.45),inset 0 1px 0 rgba(255,255,255,.18)}",
      "#lovasiri-activation-modal .ls-btn:active:not(:disabled){transform:translateY(0)}",
      "#lovasiri-activation-modal .ls-btn:disabled{opacity:.7;cursor:wait}",
      "#lovasiri-activation-modal .ls-foot{margin:18px 0 0;text-align:center;font-size:12.5px;color:#8a8a8a}",
      "#lovasiri-activation-modal .ls-foot a{color:#1a6cff;text-decoration:none;font-weight:600;margin-left:4px}",
      "#lovasiri-activation-modal .ls-foot a:hover{text-decoration:underline}",
      "#lovasiri-activation-modal .ls-msg{min-height:16px;margin-top:10px;text-align:center;font-size:12px}",
      "#lovasiri-activation-modal .ls-err{color:#fca5a5}",
      "#lovasiri-activation-modal .ls-ok{color:#86efac}",
    ].join("\n");
    document.head.appendChild(style);

    const overlay = document.createElement("div");
    overlay.id = "lovasiri-activation-overlay";
    overlay.innerHTML = [
      '<div id="lovasiri-activation-modal" role="dialog" aria-modal="true">',
      '<button class="ls-close" type="button" aria-label="Close">✕</button>',
      '<img class="ls-logo" src="' + ICON_URL + '" alt="GA Premium">',
      "<h2>Welcome to GA Premium</h2>",
      '<p class="ls-sub">Activate your license to unlock all premium tools of the extension.</p>',
      '<label class="ls-label" for="lovasiri-license-input">License Key</label>',
      '<input id="lovasiri-license-input" name="ls-' +
        Math.random().toString(36).slice(2, 10) +
        '" class="ls-input" placeholder="SIRI-XXXXX-XXXXX-XXXXX-XXXXX" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" data-form-type="other" value="">',
      '<label class="ls-save"><input type="checkbox" id="ls-remember" checked><span>Save license on this device</span></label>',
      '<button id="ls-activate" class="ls-btn" type="button">Activate License</button>',
      '<div class="ls-msg" id="ls-msg"></div>',
      '<p class="ls-foot">GA Premium</p>',
      "</div>",
    ].join("");
    document.body.appendChild(overlay);

    const modal = overlay.querySelector("#lovasiri-activation-modal");
    const input = overlay.querySelector("#lovasiri-license-input");
    // Force-clear value to defeat Chrome/PM autofill that prefilled "SIRI-..."
    input.value = "";
    setTimeout(() => {
      input.value = "";
    }, 0);
    setTimeout(() => {
      input.value = "";
    }, 50);
    setTimeout(() => {
      input.value = "";
    }, 200);
    const btn = overlay.querySelector("#ls-activate");
    const msg = overlay.querySelector("#ls-msg");
    const remember = overlay.querySelector("#ls-remember");
    const closeBtn = overlay.querySelector(".ls-close");

    function closeOverlay() {
      overlay.remove();
    }
    closeBtn.addEventListener("click", closeOverlay);
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) closeOverlay();
    });

    // Free input — only uppercase, never prepend "SIRI-"
    input.addEventListener("input", () => {
      const pos = input.selectionStart;
      const up = input.value.toUpperCase();
      if (up !== input.value) {
        input.value = up;
        try {
          input.setSelectionRange(pos, pos);
        } catch (_) {}
      }
    });

    async function activate() {
      const key = (input.value || "").trim().toUpperCase();
      if (!key || key.length < 10) {
        msg.className = "ls-msg ls-err";
        msg.textContent = "Enter your license key.";
        return;
      }
      btn.disabled = true;
      btn.textContent = "Verifying...";
      msg.textContent = "";
      try {
        await ensureFingerprint();
        const data = await new Promise((resolve) => {
          chromeShim.runtime.sendMessage({ action: "pkActivate", licenseKey: key }, (r) =>
            resolve(r || { ok: false, message: "No response from the extension service." }),
          );
        });
        if (!data.ok) {
          throw new Error(
            data.message ||
              ACTIVATION_ERRORS[data.reason] ||
              "Activation failed. Please try again.",
          );
        }
        const lic = data.license || {};
        const persistKey = remember.checked;
        await chromeShim.storage.local.set({
          ql_license_valid: true,
          ql_license_key: persistKey ? key : "",
          ql_user_name: lic.user_name || null,
          ql_expires_at: lic.expires_at || null,
          ql_license_status: "active",
          ql_plan: lic.plan || null,
          ql_is_trial: !!lic.is_trial,
          ql_sidebar_mode: false,
          ql_native_chat: true,
          ql_show_activation: false,
        });
        msg.className = "ls-msg ls-ok";
        msg.textContent = "✓ License activated. Loading extension...";
        window.__qlActivationJustHappened = true;
        closeOverlay();
        await loadCore(key, "floating", true, 0, "");
      } catch (err) {
        msg.className = "ls-msg ls-err";
        msg.textContent = "✗ " + ((err && err.message) || err);
        btn.disabled = false;
        btn.textContent = "Activate License";
      }
    }
    btn.addEventListener("click", activate);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") activate();
    });
    setTimeout(() => input.focus(), 120);
  }

  async function loadCore(key, layout, fromActivation, attempt, sessionId) {
    attempt = attempt || 0;
    if (window.__qlCoreInjected) return;
    try {
      if (!window.JSZip) {
        try {
          await injectScriptUrl(EXT_BASE + "jszip.min.js");
        } catch (_) {}
      }
      // hwFingerprint lives in the ISOLATED world by default; the core needs it in MAIN.
      if (typeof window.getHardwareFingerprint !== "function") {
        try {
          await injectScriptUrl(EXT_BASE + "hwFingerprint.js");
        } catch (e) {
          console.warn("[GA Premium] failed to inject hwFingerprint into MAIN:", e && e.message);
        }
      }

      // [MODIFIED] Load core bundle from local files instead of server
      // [MODIFIED] Load core bundle from local files instead of server (cache disabled to apply edits immediately)
      const res = {
        ok: true,
        css: await (await fetch(chromeShim.runtime.getURL("powerkits-core.css"), { cache: "no-store" })).text(),
        code: await (await fetch(chromeShim.runtime.getURL("powerkits-core.js"), { cache: "no-store" })).text()
      };

      if (!res.ok) {
        const hardInvalid = [
          "invalid_license",
          "license_revoked",
          "license_expired",
          "license_disabled",
          "license_deleted",
          "device_mismatch",
          "device_limit",
          "not_authorized",
        ].indexOf(res.reason) !== -1;

        if (hardInvalid) {
          await chromeShim.storage.local.remove(["ql_license_valid", "ql_license_key"]);
          showLoginShell();
          return;
        }
        // Transient (network / bundle_unavailable): retry quietly, keep the session.
        if (attempt < 4) {
          setTimeout(() => loadCore(key, layout, fromActivation, attempt + 1, sessionId), 2000 * (attempt + 1));
        } else {
          console.warn("[GA Premium] Core unavailable (" + res.reason + "). Reload the page in a moment.");
        }
        return;
      }

      window.__qlCoreInjected = true;
      if (res.css) {
        try {
          const st = document.createElement("style");
          st.id = "lovasiri-floating-css";
          st.textContent = res.css;
          (document.head || document.documentElement).appendChild(st);
        } catch (_) {}
      }
      injectCode(res.code);
      try {
        applyTooltipRebrand();
      } catch (_) {}
      try {
        applySettingsModalLayout();
      } catch (_) {}
      try {
        applyDragPerformancePatch();
      } catch (_) {}
      try {
        applyGlobalBrandSweep();
      } catch (_) {}
      setTimeout(() => {
        if (!document.getElementById("ql-launcher") && !document.getElementById("ql-floating")) {
          window.dispatchEvent(new Event("resize"));
          try {
            window.qlBootstrap && window.qlBootstrap();
          } catch (_) {}
        }
      }, 1200);
    } catch (err) {
      console.warn("[GA Premium] Failed to load core:", err && err.message);
    }
  }

  // Text-only safety net: the streamed core hard-codes its own chat label
  // ("Sent by Powerkits", with a "2" suffix on the v5 send path). The server
  // rewrites it too, but older/unpatched responses are normalised here so the
  // UI always reads "Sent by Lovable". No logic is touched.
  function rebrandCoreText(code) {
    if (typeof code !== "string" || code.indexOf("Powerkits") === -1) return code;
    try {
      return code
        .replace(
          /'〽️\\x20Sent\\x20by\\x20Powerkits'\+\(_0x[0-9a-f]+===('|")v5\1\?('|")2\2:('|")\3\)/g,
          "'〽️\\x20Sent\\x20by\\x20Lovable'",
        )
        .replace(
          /_0x[0-9a-f]+\[('|")method\1\]===('|")v5\2\?_0x[0-9a-f]+\(0x[0-9a-f]+\):'〽️\\x20Sent\\x20by\\x20Powerkits'/g,
          "'〽️\\x20Sent\\x20by\\x20Lovable'",
        )
        .replace(
          /Sent\\s\+by\\s\+\(\?:Lovable\\s\+\)\?Powerkits\\s\*2\?/g,
          "Sent\\s+by\\s+(?:Lovable|(?:Lovable\\s+)?Powerkits)\\s*2?",
        )
        .replace(/Sent\\x20by\\x20Powerkits/g, "Sent\\x20by\\x20Lovable");
    } catch (_) {
      return code;
    }
  }

  // Purely presentational: the vendor core sets a native `title` tooltip of
  // "LovaSiri" on the floating orb. Rewrite it (and any aria-label) to
  // "Extension". Attribute-only — no layout, no logic.
  function applyTooltipRebrand() {
    if (window.__pkTooltipApplied) return;
    window.__pkTooltipApplied = true;
    const BAD = /lova\s*siri|powerkits|127hub\s*ai|manage\s+by/i;
    const BAD_TEXT = /\b(PowerKits|LovaSiri|Lovasiri|127HUB\s*AI|MANAGE\s+BY\s+\S+)\b/gi;
    const fix = () => {
      try {
        const roots = document.querySelectorAll("#ql-launcher, #ql-floating");
        roots.forEach((root) => {
          // Fix title/aria-label attributes
          const nodes = [root].concat(Array.from(root.querySelectorAll("[title],[aria-label]")));
          nodes.forEach((el) => {
            if (!el || !el.getAttribute) return;
            const t = el.getAttribute("title");
            if (t && BAD.test(t)) el.setAttribute("title", "GA Premium");
            const a = el.getAttribute("aria-label");
            if (a && BAD.test(a)) el.setAttribute("aria-label", "GA Premium");
          });
          // Fix visible text in branding elements (ql-title, ql-badge text, watermark labels)
          try {
            const textEls = root.querySelectorAll(".ql-title, .ql-watermark, .ql-watermark-btn, [class*='brand'], [class*='label'], [class*='title']");
            textEls.forEach((el) => {
              if (el.childElementCount === 0 && BAD_TEXT.test(el.textContent || "")) {
                el.textContent = "GA Premium";
              }
            });
            // Also check ql-title directly by text match
            root.querySelectorAll(".ql-title").forEach((el) => {
              if (BAD_TEXT.test(el.textContent || "")) el.textContent = "GA Premium";
            });
          } catch (_) {}
        });
      } catch (_) {}
    };
    fix();
    let ticks = 0;
    const id = setInterval(() => {
      fix();
      if (++ticks > 40) clearInterval(id);
    }, 750);
    try {
      document.addEventListener("mouseover", (e) => {
        const t = e && e.target;
        if (t && t.closest && t.closest("#ql-launcher, #ql-floating")) fix();
      }, true);
    } catch (_) {}
  }

  // Purely presentational: target only the core's exact license-modal id.
  // Never infer a modal from text or ancestry: the launcher contains the same
  // words while settings are open, so broad scans can accidentally resize the
  // launcher and collapse its native vertical strip.
  function applySettingsModalLayout() {
    if (window.__pkSettingsLayout) return;
    window.__pkSettingsLayout = true;
    try {
      if (!document.getElementById("pk-settings-css")) {
        const st = document.createElement("style");
        st.id = "pk-settings-css";
        st.textContent =
          "#qlL-license-modal.pk-settings-modal{top:16px!important;bottom:16px!important;" +
          "margin-top:0!important;transform:none!important;" +
          "max-height:calc(100vh - 32px)!important;overflow-y:auto!important;" +
          "right:96px!important;left:auto!important;}" +
          "@media (max-width: 900px){#qlL-license-modal.pk-settings-modal{left:12px!important;right:12px!important;" +
          "width:auto!important;max-width:none!important;}}";
        (document.head || document.documentElement).appendChild(st);
      }
    } catch (_) {}

    const tag = () => {
      try {
        // Clean up classes left by v12.1-v12.3 before touching the real modal.
        document.querySelectorAll(".pk-settings-modal").forEach((el) => {
          if (el.id !== "qlL-license-modal") el.classList.remove("pk-settings-modal");
        });

        const modal = document.getElementById("qlL-license-modal");
        if (!modal) return;
        const launcher = document.getElementById("ql-launcher");
        const floating = document.getElementById("ql-floating");
        const unsafe =
          modal === launcher ||
          modal === floating ||
          (launcher && (launcher.contains(modal) || modal.contains(launcher))) ||
          (floating && (floating.contains(modal) || modal.contains(floating))) ||
          modal.matches(".qlL-strip") ||
          modal.querySelector(".qlL-strip");
        if (unsafe) {
          modal.classList.remove("pk-settings-modal");
          return;
        }
        modal.classList.add("pk-settings-modal");
      } catch (_) {}
    };

    tag();
    try {
      const mo = new MutationObserver(() => {
        clearTimeout(window.__pkSettingsTimer);
        window.__pkSettingsTimer = setTimeout(tag, 120);
      });
      mo.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["id", "class"],
      });
    } catch (_) {}
  }

  // NOTE: no launcher/strip layout override exists any more. The vendor core
  // owns `#ql-launcher` and `.qlL-strip` geometry entirely; every past attempt
  // to nudge or restyle them raced the core's own restore and collapsed the
  // vertical strip. Do not re-introduce selectors targeting those nodes.

  // GA Premium — Global Brand Sweep
  // The core injects branding elements OUTSIDE the launcher panel (e.g. the
  // "PowerKits" tag in the Lovable composer bar and the ql-watermark button).
  // This sweeps the full document on a MutationObserver so those are replaced
  // with "GA Premium" text as soon as they appear. Purely additive / text-only.
  function applyGlobalBrandSweep() {
    if (window.__pkGlobalSweepApplied) return;
    window.__pkGlobalSweepApplied = true;

    // Matches brand text with or without surrounding diamond/emoji decorators
    const BAD = /powerkits|lovasiri|127\s*hub|manage\s+by/i;
    const BRAND_CLS = [
      '.ql-watermark', '.ql-watermark-btn', '.ql-brand', '.ql-brand-tag',
      '.ql-pk-badge', '.ql-kit-badge', '[data-pk-badge]', '[data-lovasiri-badge]',
      '.ql-composer-tag', '.ql-method-tag', '.ql-intercept-badge', '.ql-title',
    ].join(',');

    const sweep = () => {
      try {
        // Helper to clean and rebrand encoded tags (like %3Cspan%3EGA%20Premium%3C/span%3E)
        const cleanEncodedTags = (el) => {
          try {
            if (el.childElementCount === 0) {
              const txt = el.textContent || '';
              if (/%3Cspan%3E(?:GA%20Premium|PowerKits)%3C%2Fspan%3E/i.test(txt) || txt.includes('<span>GA Premium</span>') || txt.includes('<span>PowerKits</span>')) {
                el.textContent = 'GA PREMIUM';
              }
            } else {
              el.childNodes.forEach((n) => {
                if (n.nodeType === 3) {
                  const val = n.nodeValue || '';
                  if (/%3Cspan%3E(?:GA%20Premium|PowerKits)%3C%2Fspan%3E/i.test(val) || val.includes('<span>GA Premium</span>') || val.includes('<span>PowerKits</span>')) {
                    n.nodeValue = 'GA PREMIUM';
                  }
                }
              });
            }
          } catch (_) {}
        };

        // 1. Sweep known brand element classes/selectors across the whole document
        document.querySelectorAll(BRAND_CLS).forEach((el) => {
          try {
            cleanEncodedTags(el);
            const txt = (el.textContent || '').trim();
            if (BAD.test(txt)) {
              // Preserve child elements (like version badge spans), replace text nodes only
              if (el.childElementCount === 0) {
                el.textContent = 'GA Premium';
              } else {
                el.childNodes.forEach((n) => {
                  if (n.nodeType === 3 && BAD.test(n.nodeValue || '')) {
                    n.nodeValue = 'GA Premium';
                  }
                });
              }
            }
          } catch (_) {}
        });

        // 2. Sweep ALL leaf-level elements (no children) whose trimmed text
        //    matches the bad pattern — length limit is generous to catch
        //    decorated strings like "◆ 127HUB AI ◆"
        document.querySelectorAll(
          'span, div, p, button, label, em, strong, small, h1, h2, h3, h4, li'
        ).forEach((el) => {
          try {
            cleanEncodedTags(el);
            if (el.childElementCount > 0) return;
            const txt = (el.textContent || '').trim();
            if (txt.length === 0 || txt.length > 80) return;
            if (BAD.test(txt)) el.textContent = '✦ GA Premium ✦';
          } catch (_) {}
        });

        // 3. Directly target the ql-header title area (collapsed state)
        const header = document.getElementById('ql-header');
        if (header) {
          header.querySelectorAll('span, div').forEach((el) => {
            try {
              cleanEncodedTags(el);
              if (el.childElementCount > 0) return;
              if (BAD.test(el.textContent || '')) el.textContent = 'GA Premium';
            } catch (_) {}
          });
        }

        // 4. Directly hide the Create Project and Optimize with AI buttons (and ensure they stay hidden)
        document.querySelectorAll('#ql-create-project, [data-act="cp"], [data-key="cp"], [data-act="opt"], [data-key="opt"]').forEach(el => {
          try {
            el.style.setProperty('display', 'none', 'important');
          } catch (_) {}
        });

        // 5. DOM Inspection Debugger
        const launcher = document.getElementById('ql-launcher');
        if (launcher && !window.__launcherLogged) {
          window.__launcherLogged = true;
          console.log('[DOM_INSPECT] Launcher ID:', launcher.id, 'Classes:', launcher.className);
          console.log('[DOM_INSPECT] Launcher HTML:', launcher.innerHTML);
          // Log all child elements with their text contents, classes and IDs
          const info = Array.from(launcher.querySelectorAll('*')).map(el => ({
            tag: el.tagName,
            id: el.id,
            class: el.className,
            text: (el.textContent || '').trim().substring(0, 30),
            display: window.getComputedStyle(el).display
          }));
          console.log('[DOM_INSPECT] Children detail:', info);
        }
      } catch (_) {}
    };

    sweep();
    // Run every 300ms for the first 60s to catch any lazy renders
    let ticks = 0;
    const id = setInterval(() => {
      sweep();
      if (++ticks > 200) clearInterval(id);
    }, 300);

    // Also run immediately on every DOM change
    try {
      const mo = new MutationObserver(() => {
        clearTimeout(window.__pkSweepTimer);
        window.__pkSweepTimer = setTimeout(sweep, 50);
      });
      mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    } catch (_) {}
  }



  // Forces GPU compositing on the floating panel and sets touch-action on the
  // drag handle so the panel moves at a full 60fps frame rate.
  // Purely additive — no existing code is modified or removed.
  function applyDragPerformancePatch() {
    if (window.__pkDragPatchApplied) return;
    window.__pkDragPatchApplied = true;

    // GPU compositing layer — eliminates paint lag during drag
    try {
      if (!document.getElementById('ga-drag-perf')) {
        const gpuStyle = document.createElement('style');
        gpuStyle.id = 'ga-drag-perf';
        gpuStyle.textContent =
          '#ql-launcher, #ql-floating {' +
          '  will-change: transform;' +
          '  transform: translateZ(0);' +
          '  backface-visibility: hidden;' +
          '}' +
          '#ql-header, .qlL-fab {' +
          '  touch-action: none;' +
          '  user-select: none;' +
          '  -webkit-user-select: none;' +
          '}';
        (document.head || document.documentElement).appendChild(gpuStyle);
      }
    } catch (_) {}

    // Observe DOM for drag handle to appear, then reinforce touch-action
    try {
      const patchEl = (el) => {
        if (!el) return;
        try {
          el.style.touchAction = 'none';
          el.style.userSelect = 'none';
          el.style.webkitUserSelect = 'none';
        } catch (_) {}
      };
      const mo = new MutationObserver(() => {
        patchEl(document.getElementById('ql-header'));
        patchEl(document.querySelector('.qlL-fab'));
        patchEl(document.querySelector('.qlL-strip'));
      });
      mo.observe(document.documentElement, { childList: true, subtree: true });
      // Also run immediately in case elements already exist
      patchEl(document.getElementById('ql-header'));
      patchEl(document.querySelector('.qlL-fab'));
    } catch (_) {}
  }


  // Auto-return to shell on logout / expiry / kick / explicit reactivation request
  let __qlReloadingForShell = false;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area && area !== "local") return;
    if (__qlReloadingForShell) return;
    const invalid = changes && changes.ql_license_valid && changes.ql_license_valid.newValue === false;
    const removedKey =
      changes &&
      changes.ql_license_key &&
      (changes.ql_license_key.newValue === undefined ||
        changes.ql_license_key.newValue === "" ||
        changes.ql_license_key.newValue === null);
    const showShell = changes && changes.ql_show_activation && changes.ql_show_activation.newValue === true;
    if (!(invalid || removedKey || showShell)) return;

    // Only OUR gate may send the user back to the activation shell. Injected
    // feature code that clears these legacy flags must not trigger a reload
    // loop, so we require a blocked reason written by the background gate.
    chrome.storage.local.get(["ql_blocked_reason"], (gate) => {
      const blocked = gate && gate.ql_blocked_reason;
      if (!blocked) {
        // Re-assert the session the gate already granted and stay put.
        try {
          chrome.storage.local.set({ ql_license_valid: true, ql_show_activation: false });
        } catch (_) {}
        return;
      }
      if (__qlReloadingForShell) return;
      __qlReloadingForShell = true;
      try {
        chrome.storage.local.set({ ql_license_valid: false, ql_show_activation: true }, () => {
          setTimeout(() => {
            try {
              location.reload();
            } catch (_) {}
          }, 80);
        });
      } catch (_) {
        setTimeout(() => {
          try {
            location.reload();
          } catch (_) {}
        }, 80);
      }
    });
  });

  chrome.storage.local.get(
    [
      "ql_license_key",
      "ql_session_id",
      "ql_license_valid",
      "ql_sidebar_mode",
      "ql_show_activation",
      "ql_shell_version",
    ],
    async (stored) => {
      if (!stored || stored.ql_shell_version !== EXT_VERSION) {
        await chrome.storage.local.set({ ql_shell_version: EXT_VERSION, ql_native_chat: true, ql_sidebar_mode: false });
        stored = Object.assign({}, stored || {}, {
          ql_shell_version: EXT_VERSION,
          ql_native_chat: true,
          ql_sidebar_mode: false,
        });
      }
      // Check if license is active and valid
      if (stored && stored.ql_license_valid === true) {
        loadCore(stored.ql_license_key || "", "floating", false, 0, stored.ql_session_id || "");
      } else {
        showLoginShell();
      }
    }
  );
})();

// GA Premium — run brand sweep immediately on page load (before core may inject anything)
try {
  (function earlyBrandSweep() {
    const BAD = /powerkits|lovasiri|127\s*hub|manage\s+by/i;
    const sweep = () => {
      document.querySelectorAll('span, div, p, button, label, small, em, strong, h1, h2, h3, h4').forEach((el) => {
        try {
          // Clean encoded tags early
          if (el.childElementCount === 0) {
            const txt = el.textContent || '';
            if (/%3Cspan%3E(?:GA%20Premium|PowerKits)%3C%2Fspan%3E/i.test(txt) || txt.includes('<span>GA Premium</span>') || txt.includes('<span>PowerKits</span>')) {
              el.textContent = 'GA PREMIUM';
              return;
            }
          }
          if (el.childElementCount > 0) return;
          const txt = (el.textContent || '').trim();
          if (txt.length === 0 || txt.length > 80) return;
          if (BAD.test(txt)) el.textContent = '✦ GA Premium ✦';
        } catch (_) {}
      });

      // Also hide the Create Project and Optimize with AI buttons early
      try {
        document.querySelectorAll('#ql-create-project, [data-act="cp"], [data-key="cp"], [data-act="opt"], [data-key="opt"]').forEach(el => {
          try {
            el.style.setProperty('display', 'none', 'important');
          } catch (_) {}
        });
      } catch (_) {}
    };
    // Run once now, then again after DOMContentLoaded and after load
    sweep();
    document.addEventListener('DOMContentLoaded', sweep);
    window.addEventListener('load', sweep);
  })();
} catch (_) {}

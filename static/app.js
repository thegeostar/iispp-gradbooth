(() => {
  const state = {
    sourceValue: "canon", // "canon", "canon:<port>", "webcam", "upload"
    viewMode: "live", // "live" | "original"
    boothStep: "shoot", // "shoot" | "frame"
    activeTab: "capture",
    departments: [
      "International Relations",
      "International Economics",
      "Political Science and Public Policy",
    ],
    frameTemplates: [],
    frameThemes: [],
    settings: {
      countdown_seconds: 3,
      frame_template: "grid_6",
      frame_theme: "iispp_ivory",
      share_include_originals: true,
      cloud_sync_url: "",
    },
    camera: { cameras: [] },
    sessions: [],
    activeSession: null,
    activePhotoId: null,
    selectedGraduateId: null,
    selectedTemplate: "grid_6",
    selectedTheme: "iispp_ivory",
    selectedPhotoIds: [],
    graduates: [],
    webcamStream: null,
    webcamDeviceId: "",
    webcamDevices: [],
    canonLiveActive: false,
    canonLivePort: "",
    canonLiveError: false,
    webUsbLiveBlobUrl: "",
    syncedBridgePhotoIds: new Set(),
    webcamAutoPreferred: false,
    initialViewSet: false,
    tetherPollId: null,
    statusPollId: null,
    syncPollId: null,
    bridgePollId: null,
    lastSessionsSig: "",
    capturing: false,
    burstRunning: false,
    burstAbort: false,
    qrSession: null,
    eventSource: null,
    shutterFlashTimer: null,
  };

  const IS_WINDOWS = /Windows/i.test(navigator.userAgent || "");
  const $ = (id) => document.getElementById(id);

  function debounce(fn, ms) {
    let timer = null;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), ms);
    };
  }

  function refreshSessionsIfVisible() {
    if (state.activeTab === "sessions") loadSessions();
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function setBtnLabel(labelId, fallbackId, text) {
    const el = $(labelId) || $(fallbackId);
    if (el) el.textContent = text;
  }

  function triggerShutterFlash() {
    const el = $("stage-shutter-flash");
    if (!el) return;
    el.classList.add("flash");
    requestAnimationFrame(() => {
      requestAnimationFrame(() => el.classList.remove("flash"));
    });
  }

  function showToast(message, type = "info") {
    const toast = document.createElement("div");
    toast.className = `toast ${type}`;
    toast.textContent = message;
    $("toast-container").appendChild(toast);
    setTimeout(() => toast.remove(), 3400);
  }

  function showLoginGate(message = "") {
    stopCanonLive();
    stopWebcam();
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }
    if (state.syncPollId) {
      clearInterval(state.syncPollId);
      state.syncPollId = null;
    }
    if (state.bridgePollId) {
      clearInterval(state.bridgePollId);
      state.bridgePollId = null;
    }
    $("app-shell")?.classList.add("hidden");
    $("team-login-screen")?.classList.remove("hidden");
    const errEl = $("login-error");
    if (errEl) {
      errEl.textContent = message;
      errEl.classList.toggle("hidden", !message);
    }
    $("login-password")?.focus();
  }

  async function api(url, options = {}) {
    try {
      return await window.GradBoothRuntime.request(url, options);
    } catch (err) {
      if (err.authRequired && !url.includes("/api/auth/")) {
        showLoginGate("Session locked. Enter the team password.");
      }
      throw err;
    }
  }

  function formatTime(isoStr) {
    if (!isoStr) return "";
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return isoStr;
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function currentMode() {
    if (state.sourceValue === "webcam") return "webcam";
    if (state.sourceValue === "upload") return "upload";
    return "canon";
  }

  function currentCameraPort() {
    if (state.sourceValue.startsWith("canon:")) {
      return state.sourceValue.slice("canon:".length);
    }
    return "";
  }

  function currentTemplateObj() {
    return (
      state.frameTemplates.find((t) => t.id === state.selectedTemplate) ||
      state.frameTemplates[0] || { id: "grid_6", name: "6 Photos · 2×3 Grid", slots: 6, cols: 2, rows: 3 }
    );
  }

  function populateDepartmentSelects() {
    const configs = [
      { id: "input-department", placeholder: "Department" },
      { id: "new-grad-department", placeholder: "Department" },
      { id: "sessions-department", placeholder: "All departments" },
    ];
    for (const cfg of configs) {
      const sel = $(cfg.id);
      if (!sel) continue;
      const current = sel.value;
      sel.innerHTML = `<option value="">${escapeHtml(cfg.placeholder)}</option>`;
      for (const dept of state.departments) {
        const opt = document.createElement("option");
        opt.value = dept;
        opt.textContent = dept;
        sel.appendChild(opt);
      }
      if (state.departments.includes(current)) sel.value = current;
    }
  }

  function populateSettingsFrameSelects() {
    const tplSel = $("set-default-template");
    if (tplSel && state.frameTemplates.length > 0) {
      tplSel.innerHTML = "";
      for (const t of state.frameTemplates) {
        const opt = document.createElement("option");
        opt.value = t.id;
        opt.textContent = t.name;
        tplSel.appendChild(opt);
      }
    }
    const thSel = $("set-default-theme");
    if (thSel && state.frameThemes.length > 0) {
      thSel.innerHTML = "";
      for (const th of state.frameThemes) {
        const opt = document.createElement("option");
        opt.value = th.id;
        opt.textContent = th.name;
        thSel.appendChild(opt);
      }
    }
  }

  // ------------------------------------------------------------------
  // Navigation & Modals
  // ------------------------------------------------------------------
  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll(".nav-tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tabName);
    });
    document.querySelectorAll(".tab-panel").forEach((panel) => {
      panel.classList.toggle("active", panel.id === `tab-${tabName}`);
    });
    if (tabName === "capture") {
      renderActivePreview();
    } else {
      stopCanonLive();
    }
    if (tabName === "sessions") loadSessions();
    if (tabName === "roster") loadGraduates();
  }

  function setBoothStep(step) {
    state.boothStep = step;
    $("btn-step-shoot").classList.toggle("active", step === "shoot");
    $("btn-step-frame").classList.toggle("active", step === "frame");
    $("booth-shoot-view").classList.toggle("hidden", step !== "shoot");
    $("booth-frame-view").classList.toggle("hidden", step !== "frame");

    if (step === "frame") {
      stopCanonLive();
      syncStudioSelectionFromSession();
      renderStudio();
    } else {
      state.viewMode = "live";
      renderActivePreview();
    }
  }

  function openModal(id) {
    $(id).classList.remove("hidden");
  }

  function closeModal(id) {
    $(id).classList.add("hidden");
  }

  function isAnyModalOpen() {
    return Array.from(document.querySelectorAll(".modal-backdrop")).some(
      (el) => !el.classList.contains("hidden")
    );
  }

  // ------------------------------------------------------------------
  // Status, Devices, Settings
  // ------------------------------------------------------------------
  function setSyncBadge(text, dotClass = "ok") {
    const dot = $("dot-sync");
    const label = $("label-sync");
    if (dot) dot.className = `status-dot ${dotClass}`;
    if (label) label.textContent = text;
  }

  async function loadStatus() {
    try {
      const data = await api("/api/status");
      state.camera = data.camera || {};
      state.settings = { ...state.settings, ...(data.settings || {}) };
      if (Array.isArray(data.departments) && data.departments.length > 0) {
        state.departments = data.departments;
      }
      if (Array.isArray(data.frame_templates)) {
        state.frameTemplates = data.frame_templates;
      }
      if (Array.isArray(data.frame_themes)) {
        state.frameThemes = data.frame_themes;
      }
      $("db-warning-banner")?.classList.toggle("hidden", data.db_configured !== false);
      populateDepartmentSelects();
      populateSettingsFrameSelects();
      renderDeviceStatus();
      renderStats(data.stats);
      syncSettingsControls();
    } catch (err) {
      if (!err.authRequired) showToast(err.message, "error");
    }
  }

  function renderDeviceStatus() {
    const cam = state.camera;
    const cameras = cam.cameras || [];
    const dot = $("dot-camera");
    const label = $("label-camera");
    const rt = window.GradBoothRuntime;
    const hasCanonSupport = rt.backend === "local-sqlite" || rt.bridgeConnected || rt.webUsbSupported;
    const watchActive = rt.isFolderWatchRunning() || Boolean(cam.folder_watch_running);

    if (cam.tether_running) {
      dot.className = "status-dot ok";
      label.textContent =
        (cam.tether_ports?.length || 0) > 1
          ? `Tether (${cam.tether_ports.length} cameras)`
          : "Tether active";
    } else if (cameras.length > 1) {
      dot.className = "status-dot ok";
      label.textContent = `${cameras.length} Canon cameras`;
    } else if (cameras.length === 1) {
      dot.className = "status-dot ok";
      label.textContent = cameras[0].label || cameras[0].model;
    } else if (watchActive) {
      dot.className = "status-dot ok";
      label.textContent = "Watching folder";
    } else if (currentMode() === "webcam") {
      dot.className = "status-dot ok";
      label.textContent = state.webcamStream ? "Webcam Ready" : "Webcam";
    } else {
      dot.className = "status-dot warn";
      label.textContent = hasCanonSupport
        ? rt.backend === "vercel-postgres"
          ? "Connect Camera"
          : cam.gphoto2_installed ? "No Canon USB" : "Webcam / Upload"
        : "Web Booth";
    }

    $("canon-hint-text").textContent =
      cam.hint || "Connect Canon M50 or 77D over USB, or switch to Webcam / Watch folder / Drag & drop";

    const sel = $("select-source");
    const prev = state.sourceValue;
    sel.innerHTML = "";

    if (cameras.length > 0) {
      for (const c of cameras) {
        const opt = document.createElement("option");
        opt.value = `canon:${c.port}`;
        opt.textContent = c.label || c.model;
        sel.appendChild(opt);
      }
      if (cameras.length > 1) {
        const allOpt = document.createElement("option");
        allOpt.value = "canon:all";
        allOpt.textContent = `All Canon (${cameras.length}) tether`;
        sel.appendChild(allOpt);
      }
    } else if (hasCanonSupport) {
      const opt = document.createElement("option");
      opt.value = "canon";
      opt.textContent = "Canon USB";
      sel.appendChild(opt);
    }

    const webOpt = document.createElement("option");
    webOpt.value = "webcam";
    webOpt.textContent = "Webcam";
    sel.appendChild(webOpt);

    const upOpt = document.createElement("option");
    upOpt.value = "upload";
    upOpt.textContent = "Upload photo";
    sel.appendChild(upOpt);

    if ([...sel.options].some((o) => o.value === prev)) {
      sel.value = prev;
    } else if (cameras.length > 0) {
      sel.value = `canon:${cameras[0].port}`;
    } else if (!hasCanonSupport) {
      sel.value = "webcam";
    } else {
      sel.value = sel.options[0].value;
    }
    state.sourceValue = sel.value;

    const connectUsbBtn = $("btn-connect-usb");
    if (connectUsbBtn) {
      connectUsbBtn.classList.toggle(
        "hidden",
        !(rt.backend === "vercel-postgres" && !rt.bridgeConnected && rt.webUsbSupported && currentMode() === "canon" && cameras.length === 0)
      );
    }
    const dockWinBridgeBtn = $("btn-dock-win-bridge");
    if (dockWinBridgeBtn) {
      dockWinBridgeBtn.classList.toggle(
        "hidden",
        !(IS_WINDOWS && rt.backend === "vercel-postgres" && !rt.bridgeConnected && currentMode() === "canon" && cameras.length === 0)
      );
    }
    const emptyWinBridgeBtn = $("btn-empty-win-bridge");
    if (emptyWinBridgeBtn) {
      emptyWinBridgeBtn.classList.toggle(
        "hidden",
        !(IS_WINDOWS && rt.backend === "vercel-postgres" && !rt.bridgeConnected && cameras.length === 0)
      );
    }
    const emptyCanonBtn = $("btn-empty-canon");
    if (emptyCanonBtn) {
      emptyCanonBtn.classList.toggle("hidden", !rt.webUsbSupported || cameras.length > 0);
    }

    const tetherBtn = $("btn-toggle-tether");
    const isCanon = currentMode() === "canon";
    tetherBtn.classList.toggle("hidden", !isCanon || !hasCanonSupport);
    tetherBtn.classList.toggle("active", Boolean(cam.tether_running));
    setBtnLabel("btn-toggle-tether-label", "btn-toggle-tether", cam.tether_running ? "Stop tether" : "Tether");
    tetherBtn.disabled = !(cam.gphoto2_installed || cam.webusb_connected);

    const watchBtn = $("btn-watch-folder");
    if (watchBtn) {
      watchBtn.classList.toggle("active", watchActive);
      setBtnLabel("btn-watch-folder-label", "btn-watch-folder", watchActive ? "Stop watching" : "Watch folder");
    }

    const webDevSel = $("select-webcam-device");
    if (webDevSel) {
      webDevSel.classList.toggle(
        "hidden",
        currentMode() !== "webcam" || state.webcamDevices.length < 1
      );
    }

    updateCaptureButton();
    if (!state.initialViewSet && canShowCanonLive()) {
      state.initialViewSet = true;
      state.viewMode = "live";
    } else if (!state.initialViewSet && currentMode() === "webcam" && !state.webcamStream && state.activeTab === "capture" && state.boothStep === "shoot") {
      state.initialViewSet = true;
      startWebcam(state.webcamDeviceId, { isAuto: true });
    }
    renderActivePreview();
  }

  function updateCaptureButton() {
    const mode = currentMode();
    const label = $("btn-capture-label");
    const btn = $("btn-capture");
    const countdownBtn = $("btn-countdown-cycle");
    const burstSel = $("select-burst");
    const rt = window.GradBoothRuntime;

    if (state.burstRunning) {
      label.textContent = "Stop burst";
      btn.disabled = false;
      countdownBtn.classList.add("hidden");
      burstSel.disabled = true;
      return;
    }
    burstSel.disabled = mode === "upload" || state.sourceValue === "canon:all";

    if (mode === "upload") {
      label.textContent = "Choose photos";
      countdownBtn.classList.add("hidden");
    } else if (state.sourceValue === "canon:all") {
      label.textContent = state.camera.tether_running ? "Tether active" : "Start dual tether";
      countdownBtn.classList.add("hidden");
    } else if (mode === "canon" && !state.camera.connected && rt.webUsbSupported && !state.camera.gphoto2_installed) {
      label.textContent = "Connect Canon USB";
      countdownBtn.classList.add("hidden");
    } else {
      const burstCount = Number(burstSel.value || 1);
      label.textContent = burstCount > 1 ? `Start ${burstCount}-shot burst` : "Take photo";
      countdownBtn.classList.remove("hidden");
    }
    btn.disabled = state.capturing;
  }

  function renderStats(stats) {
    if (!stats) return;
    $("badge-session-count").textContent = stats.total_sessions ?? 0;
    $("stats-summary-inline").textContent =
      `${stats.total_sessions ?? 0} sessions · ${stats.total_photos ?? 0} photos`;
  }

  function syncSettingsControls() {
    const s = state.settings;
    $("header-ceremony-title").textContent = s.ceremony_title || "IISPP Graduation Ceremony";
    $("set-ceremony-title").value = s.ceremony_title || "";
    $("set-ceremony-subtitle").value = s.ceremony_subtitle || "";
    $("set-countdown").value = String(s.countdown_seconds ?? 3);
    if ($("set-default-template") && s.frame_template) {
      $("set-default-template").value = s.frame_template;
    }
    if ($("set-default-theme") && s.frame_theme) {
      $("set-default-theme").value = s.frame_theme;
    }
    if ($("set-share-include-originals")) {
      $("set-share-include-originals").checked = s.share_include_originals !== false;
    }
    const isLocal = window.GradBoothRuntime.backend === "local-sqlite";
    $("local-cloud-sync-row")?.classList.toggle("hidden", !isLocal);
    if ($("set-cloud-sync-url")) {
      $("set-cloud-sync-url").value = s.cloud_sync_url || "";
    }
    if ($("set-bridge-url")) {
      $("set-bridge-url").value = window.GradBoothRuntime.bridgeUrl || "http://127.0.0.1:8000";
    }

    const sec = Number(s.countdown_seconds ?? 3);
    setBtnLabel("btn-countdown-label", "btn-countdown-cycle", sec > 0 ? `${sec}s` : "Instant");
  }

  // ------------------------------------------------------------------
  // Camera Live View (Canon MJPEG + Webcam)
  // ------------------------------------------------------------------
  function canShowCanonLive() {
    return (
      currentMode() === "canon" &&
      state.sourceValue !== "canon:all" &&
      Boolean(state.camera.connected) &&
      !state.camera.tether_running &&
      !state.capturing &&
      state.activeTab === "capture" &&
      state.boothStep === "shoot"
    );
  }

  function startCanonLive() {
    const port = currentCameraPort();
    const liveEl = $("canon-live-stream");
    const rt = window.GradBoothRuntime;

    if (port === "webusb" || (rt.isWebUsbConnected() && !rt.bridgeConnected && rt.backend === "vercel-postgres")) {
      if (state.canonLiveActive && state.canonLivePort === "webusb") return;
      state.canonLiveError = false;
      state.canonLiveActive = true;
      state.canonLivePort = "webusb";
      rt.startWebUsbLiveView((blob) => {
        if (!state.canonLiveActive || state.canonLivePort !== "webusb") return;
        const url = URL.createObjectURL(blob);
        if (state.webUsbLiveBlobUrl) URL.revokeObjectURL(state.webUsbLiveBlobUrl);
        state.webUsbLiveBlobUrl = url;
        liveEl.src = url;
      }).catch(() => {});
      return;
    }

    const streamUrl = rt.getLiveStreamUrl(port);
    if (!streamUrl) return;
    if (state.canonLiveActive && state.canonLivePort === port && liveEl.getAttribute("src")) {
      return;
    }
    state.canonLiveError = false;
    state.canonLiveActive = true;
    state.canonLivePort = port;
    liveEl.src = streamUrl;
  }

  function stopCanonLive() {
    const rt = window.GradBoothRuntime;
    if (rt.isWebUsbConnected() || state.canonLivePort === "webusb") {
      rt.stopWebUsbLiveView().catch(() => {});
    }
    if (state.webUsbLiveBlobUrl) {
      URL.revokeObjectURL(state.webUsbLiveBlobUrl);
      state.webUsbLiveBlobUrl = "";
    }
    const liveEl = $("canon-live-stream");
    if (liveEl && liveEl.getAttribute("src")) {
      liveEl.removeAttribute("src");
    }
    state.canonLiveActive = false;
    state.canonLivePort = "";
  }

  async function refreshWebcamDeviceList(activeStream = state.webcamStream, explicitDeviceId = false) {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videos = devices.filter((d) => d.kind === "videoinput");
      state.webcamDevices = videos;
      const sel = $("select-webcam-device");
      if (sel) {
        sel.innerHTML = "";
        videos.forEach((dev, idx) => {
          const opt = document.createElement("option");
          opt.value = dev.deviceId;
          opt.textContent = dev.label || `Camera ${idx + 1}`;
          sel.appendChild(opt);
        });
        const activeTrackId = activeStream?.getVideoTracks?.()?.[0]?.getSettings?.()?.deviceId || "";
        if (activeTrackId && videos.some((d) => d.deviceId === activeTrackId)) {
          state.webcamDeviceId = activeTrackId;
          sel.value = activeTrackId;
        } else if (state.webcamDeviceId && videos.some((d) => d.deviceId === state.webcamDeviceId)) {
          sel.value = state.webcamDeviceId;
        } else if (videos.length > 0) {
          state.webcamDeviceId = videos[0].deviceId;
          sel.value = state.webcamDeviceId;
        }
        sel.classList.toggle("hidden", currentMode() !== "webcam" || videos.length < 1);
      }

      if (!state.webcamAutoPreferred && !explicitDeviceId && activeStream && videos.length > 1) {
        const activeTrackId = activeStream.getVideoTracks?.()?.[0]?.getSettings?.()?.deviceId || "";
        const preferred = videos.find(
          (d) =>
            d.deviceId &&
            d.deviceId !== activeTrackId &&
            /canon|eos|cam\s*link|capture|hdmi|elgato|obs|usb\s*video/i.test(d.label || "")
        );
        if (preferred) {
          state.webcamAutoPreferred = true;
          state.webcamDeviceId = preferred.deviceId;
          startWebcam(preferred.deviceId, { explicit: true });
        }
      }
    } catch {
      // ignore enumeration errors
    }
  }

  async function startWebcam(deviceId = state.webcamDeviceId, options = {}) {
    const { isAuto = false, explicit = false } = options;
    const errEl = $("webcam-error");
    errEl.classList.add("hidden");
    if (!navigator.mediaDevices?.getUserMedia) {
      errEl.textContent = "Webcam requires localhost or HTTPS";
      errEl.classList.remove("hidden");
      return;
    }
    try {
      if (state.webcamStream) stopWebcam();
      const attemptConstraints = [];
      if (deviceId) {
        attemptConstraints.push({ deviceId: { exact: deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } });
        attemptConstraints.push({ deviceId: { exact: deviceId } });
      } else {
        attemptConstraints.push({ width: { ideal: 1920 }, height: { ideal: 1080 } });
      }
      attemptConstraints.push(true);

      let stream = null;
      let lastErr = null;
      for (const videoConstraint of attemptConstraints) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: videoConstraint,
            audio: false,
          });
          break;
        } catch (err) {
          lastErr = err;
          if (!/OverconstrainedError|NotFoundError|NotReadableError/i.test(err?.name || "")) {
            throw err;
          }
        }
      }
      if (!stream) throw lastErr || new Error("Webcam unavailable");

      state.webcamStream = stream;
      const videoEl = $("webcam-video");
      videoEl.srcObject = stream;
      videoEl.play().catch(() => {});
      state.viewMode = "live";
      await refreshWebcamDeviceList(stream, explicit);
      renderDeviceStatus();
    } catch (err) {
      if (isAuto && window.GradBoothRuntime.webUsbSupported) {
        errEl.textContent = "No webcam detected. Click 'Connect Canon USB', 'Watch folder', or 'Upload photos'.";
      } else {
        errEl.textContent = `Webcam unavailable: ${err.message}`;
      }
      errEl.classList.remove("hidden");
    }
  }

  function stopWebcam() {
    if (state.webcamStream) {
      state.webcamStream.getTracks().forEach((t) => t.stop());
      state.webcamStream = null;
    }
    $("webcam-video").srcObject = null;
  }

  function setSource(value) {
    state.sourceValue = value;
    state.canonLiveError = false;
    stopCanonLive();
    if (currentMode() === "webcam") {
      startWebcam();
    } else {
      stopWebcam();
      if (canShowCanonLive()) state.viewMode = "live";
    }
    renderDeviceStatus();
  }

  function setViewMode(mode) {
    state.viewMode = mode;
    if (mode === "live") {
      state.canonLiveError = false;
    } else {
      stopCanonLive();
    }
    renderActivePreview();
  }

  function renderActivePreview() {
    const sessionPhotos = state.activeSession?.photos || [];
    const photo =
      sessionPhotos.find((p) => p.id === state.activePhotoId) ||
      sessionPhotos[sessionPhotos.length - 1] ||
      null;

    const videoEl = $("webcam-video");
    const canonLiveEl = $("canon-live-stream");
    const imgEl = $("preview-image");
    const emptyEl = $("preview-empty");
    const togglesEl = $("stage-view-toggles");

    const showWebcamLive =
      currentMode() === "webcam" &&
      state.viewMode === "live" &&
      Boolean(state.webcamStream) &&
      state.boothStep === "shoot";
    const showCanonLive =
      !showWebcamLive &&
      state.viewMode === "live" &&
      canShowCanonLive() &&
      !state.canonLiveError;

    videoEl.classList.toggle("hidden", !showWebcamLive);
    canonLiveEl.classList.toggle("hidden", !showCanonLive);

    if (showCanonLive) {
      startCanonLive();
    } else {
      stopCanonLive();
    }

    const canLive = Boolean(state.webcamStream) || canShowCanonLive();
    $("btn-view-live").classList.toggle("hidden", !canLive);
    $("btn-view-live").classList.toggle("active", state.viewMode === "live");
    $("btn-view-original").classList.toggle("active", state.viewMode === "original");

    if (showWebcamLive) {
      imgEl.classList.add("hidden");
      emptyEl.classList.add("hidden");
      togglesEl.classList.toggle("hidden", !photo);
      if (videoEl.paused) videoEl.play().catch(() => {});
      $("preview-meta").textContent = "Live · Webcam";
    } else if (showCanonLive) {
      imgEl.classList.add("hidden");
      emptyEl.classList.add("hidden");
      togglesEl.classList.toggle("hidden", !photo);
      const cam = (state.camera.cameras || []).find((c) => c.port === currentCameraPort());
      const camName = cam?.label || cam?.model || "Canon USB";
      $("preview-meta").textContent = `Live · ${camName} (LCD + Screen · Camera shutter or Space)`;
    } else if (photo) {
      imgEl.src = photo.original_url;
      imgEl.classList.remove("hidden");
      emptyEl.classList.add("hidden");
      togglesEl.classList.toggle("hidden", !canLive);
      const idx = sessionPhotos.findIndex((p) => p.id === photo.id) + 1;
      $("preview-meta").textContent = `Shot #${idx} · ${photo.source}`;
    } else {
      imgEl.classList.add("hidden");
      emptyEl.classList.remove("hidden");
      togglesEl.classList.add("hidden");
      $("preview-meta").textContent = "Ready to shoot";
    }
  }

  // ------------------------------------------------------------------
  // Sessions (Clusters) Management
  // ------------------------------------------------------------------
  function currentGraduatePayload() {
    return {
      graduate_id: state.selectedGraduateId,
      student_id: $("input-student-id").value.trim(),
      student_name: $("input-student-name").value.trim(),
      department: $("input-department").value,
    };
  }

  function clearGraduateInputs() {
    state.selectedGraduateId = null;
    $("roster-quick-select").value = "";
    $("input-student-id").value = "";
    $("input-student-name").value = "";
    $("input-department").value = "";
  }

  function syncGraduateInputsFromSession(sess) {
    state.selectedGraduateId = sess?.graduate_id ? Number(sess.graduate_id) : null;
    $("roster-quick-select").value = "";
    $("input-student-id").value = sess?.student_id || "";
    $("input-student-name").value = sess?.student_name || "";
    $("input-department").value = sess?.department || "";
  }

  async function ensureActiveSession() {
    if (state.activeSession) return state.activeSession;
    return createNewSession(false);
  }

  async function createNewSession(switchToShoot = true) {
    clearGraduateInputs();
    const res = await api("/api/sessions", {
      method: "POST",
      body: JSON.stringify({
        frame_template: state.settings.frame_template || "grid_6",
        frame_theme: state.settings.frame_theme || "iispp_ivory",
      }),
    });
    state.activeSession = res.session;
    state.activePhotoId = null;
    state.selectedTemplate = res.session.frame_template || state.settings.frame_template || "grid_6";
    state.selectedTheme = res.session.frame_theme || state.settings.frame_theme || "iispp_ivory";
    state.selectedPhotoIds = [];
    renderStats(res.stats);
    renderSessionHeader();
    renderSessionStrip();
    if (switchToShoot) {
      setBoothStep("shoot");
      state.viewMode = "live";
      renderActivePreview();
    }
    refreshSessionsIfVisible();
    return res.session;
  }

  async function refreshActiveSession() {
    if (!state.activeSession?.id) return;
    const res = await api(`/api/sessions/${encodeURIComponent(state.activeSession.id)}`);
    state.activeSession = res.session;
    renderSessionHeader();
    renderSessionStrip();
    if (state.boothStep === "frame") {
      syncStudioSelectionFromSession();
      renderStudio();
    } else {
      renderActivePreview();
    }
  }

  async function syncTagToActiveSession() {
    if (!state.activeSession?.id) return;
    try {
      const payload = currentGraduatePayload();
      const res = await api(`/api/sessions/${encodeURIComponent(state.activeSession.id)}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      state.activeSession = res.session;
      renderSessionHeader();
      if (state.boothStep === "frame") debouncedCollagePreview();
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  function renderSessionHeader() {
    const sess = state.activeSession;
    const count = sess?.photos?.length || 0;
    const title = sess
      ? sess.student_name
        ? `Session #${sess.session_number} · ${sess.student_name}`
        : `Session #${sess.session_number}`
      : "New session";
    $("session-badge").textContent = title;
    $("session-shot-count").textContent = `${count} ${count === 1 ? "shot" : "shots"}`;
    const gotoBtn = $("btn-goto-frame");
    gotoBtn.disabled = count === 0;
    gotoBtn.classList.toggle("is-ready", count > 0);
    setBtnLabel("btn-goto-frame-label", "btn-goto-frame", count > 0 ? `Frame & QR (${count})` : "Frame & QR");
    $("btn-step-frame").disabled = count === 0;
  }

  function renderSessionStrip() {
    const strip = $("session-shots-strip");
    strip.innerHTML = "";
    const photos = state.activeSession?.photos || [];
    if (photos.length === 0) {
      strip.innerHTML = '<span class="meta-text">No shots yet. Press Space or click Take photo</span>';
      return;
    }
    photos.forEach((photo, idx) => {
      const wrap = document.createElement("div");
      wrap.className = `thumb-tile ${photo.id === state.activePhotoId ? "active" : ""}`;
      wrap.innerHTML = `
        <img src="${escapeHtml(photo.thumb_url)}" alt="Shot ${idx + 1}" loading="lazy" decoding="async" />
        <span class="thumb-badge">#${idx + 1}</span>
        <button class="thumb-del" type="button" title="Delete shot">&times;</button>
      `;
      wrap.addEventListener("click", (e) => {
        if (e.target.closest(".thumb-del")) return;
        state.activePhotoId = photo.id;
        setViewMode("original");
        renderSessionStrip();
      });
      wrap.querySelector(".thumb-del").addEventListener("click", async (e) => {
        e.stopPropagation();
        try {
          await api(`/api/photos/${encodeURIComponent(photo.id)}`, { method: "DELETE" });
          state.selectedPhotoIds = state.selectedPhotoIds.filter((id) => id !== photo.id);
          await refreshActiveSession();
          showToast("Shot removed");
        } catch (err) {
          showToast(err.message, "error");
        }
      });
      strip.appendChild(wrap);
    });
  }

  // ------------------------------------------------------------------
  // Countdown, Single Shot, and Real Photobooth Auto-Burst
  // ------------------------------------------------------------------
  async function runCountdown(seconds, burstLabel = "") {
    if (!seconds || seconds <= 0) return;
    const overlay = $("countdown-overlay");
    const numEl = $("countdown-number");
    const subEl = $("countdown-burst-label");
    if (burstLabel) {
      subEl.textContent = burstLabel;
      subEl.classList.remove("hidden");
    } else {
      subEl.classList.add("hidden");
    }
    overlay.classList.remove("hidden");
    try {
      for (let i = seconds; i >= 1; i -= 1) {
        if (state.burstAbort) break;
        numEl.textContent = String(i);
        await new Promise((r) => setTimeout(r, 1000));
      }
    } finally {
      overlay.classList.add("hidden");
    }
  }

  async function uploadPhotoBlobOrUrl(input, sessionId, source) {
    const rt = window.GradBoothRuntime;
    let bodyPayload;
    if (rt.backend === "vercel-postgres") {
      const compressed = await rt.compressForUpload(input);
      bodyPayload = { ...compressed };
    } else {
      const dataUrl = input instanceof Blob ? await rt.blobToDataUrl(input) : String(input);
      bodyPayload = { image_data: dataUrl };
    }
    return api("/api/capture/upload", {
      method: "POST",
      body: JSON.stringify({
        ...currentGraduatePayload(),
        session_id: sessionId,
        source,
        frame_enabled: false,
        auto_print: false,
        ...bodyPayload,
      }),
    });
  }

  async function takeSingleShot(session, burstLabel = "") {
    const mode = currentMode();
    const sec = Number(state.settings.countdown_seconds ?? 3);
    if (sec > 0) await runCountdown(sec, burstLabel);
    if (state.burstAbort) return null;

    let res;
    if (mode === "webcam") {
      const video = $("webcam-video");
      if (!state.webcamStream) {
        await startWebcam(state.webcamDeviceId, { explicit: false });
      }
      if (state.webcamStream && !video.videoWidth) {
        const waitDeadline = Date.now() + 1500;
        while (!video.videoWidth && Date.now() < waitDeadline) {
          await new Promise((r) => setTimeout(r, 50));
        }
      }
      if (!state.webcamStream || !video.videoWidth) {
        throw new Error("Webcam is not ready");
      }
      const canvas = $("webcam-canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext("2d").drawImage(video, 0, 0);
      const dataUrl = canvas.toDataURL("image/png");
      res = await uploadPhotoBlobOrUrl(dataUrl, session.id, "webcam");
    } else {
      res = await api("/api/capture", {
        method: "POST",
        body: JSON.stringify({
          ...currentGraduatePayload(),
          session_id: session.id,
          frame_enabled: false,
          auto_print: false,
          mode: "canon",
          camera_port: currentCameraPort(),
        }),
      });
    }

    if (res?.photo) {
      triggerShutterFlash();
      state.activePhotoId = res.photo.id;
      if (!state.activeSession.photos) state.activeSession.photos = [];
      state.activeSession.photos.push(res.photo);
      renderStats(res.stats);
      renderSessionHeader();
      renderSessionStrip();
    }
    return res?.photo || null;
  }

  async function capturePhoto() {
    if (state.burstRunning) {
      state.burstAbort = true;
      showToast("Stopping burst...");
      return;
    }

    const mode = currentMode();
    if (mode === "upload") {
      $("file-upload-input").click();
      return;
    }
    if (mode === "canon" && !state.camera.connected && window.GradBoothRuntime.webUsbSupported && !state.camera.gphoto2_installed) {
      await connectCanonUsb();
      return;
    }
    if (state.sourceValue === "canon:all") {
      if (!state.camera.tether_running) toggleTether();
      return;
    }
    if (state.capturing) return;

    const session = await ensureActiveSession();
    const totalShots = Math.max(1, Number($("select-burst").value || 1));

    state.capturing = true;
    state.burstRunning = totalShots > 1;
    state.burstAbort = false;
    updateCaptureButton();

    try {
      for (let i = 1; i <= totalShots; i += 1) {
        if (state.burstAbort) break;
        const burstLabel = totalShots > 1 ? `Shot ${i} of ${totalShots}` : "";
        // Ensure live view is visible during countdown
        state.viewMode = "live";
        if (mode === "canon" && canShowCanonLiveIgnoringCapture()) {
          startCanonLive();
          $("canon-live-stream").classList.remove("hidden");
          $("preview-image").classList.add("hidden");
          $("preview-empty").classList.add("hidden");
        }

        const photo = await takeSingleShot(session, burstLabel);
        if (!photo || state.burstAbort) break;

        // Flash captured photo briefly so seniors can check their pose
        $("preview-image").src = photo.original_url;
        $("preview-image").classList.remove("hidden");
        $("canon-live-stream").classList.add("hidden");
        $("webcam-video").classList.add("hidden");
        $("preview-empty").classList.add("hidden");

        if (i < totalShots) {
          await new Promise((r) => setTimeout(r, 1100));
        } else {
          await new Promise((r) => setTimeout(r, 700));
        }
      }

      if (totalShots > 1 && !state.burstAbort && (state.activeSession?.photos?.length || 0) >= totalShots) {
        showToast(`${totalShots} shots captured. Choose your frame`);
        const matchTpl = state.frameTemplates.find((t) => t.slots === totalShots);
        if (matchTpl) state.selectedTemplate = matchTpl.id;
        setBoothStep("frame");
      } else {
        state.viewMode = "live";
      }
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      state.capturing = false;
      state.burstRunning = false;
      state.burstAbort = false;
      updateCaptureButton();
      if (state.boothStep === "shoot") renderActivePreview();
      refreshSessionsIfVisible();
    }
  }

  function canShowCanonLiveIgnoringCapture() {
    return (
      currentMode() === "canon" &&
      state.sourceValue !== "canon:all" &&
      Boolean(state.camera.connected) &&
      !state.camera.tether_running &&
      state.activeTab === "capture" &&
      state.boothStep === "shoot"
    );
  }

  async function handleFileUploads(files) {
    if (!files || files.length === 0) return;
    const session = await ensureActiveSession();
    try {
      for (const file of Array.from(files)) {
        const res = await uploadPhotoBlobOrUrl(file, session.id, "upload");
        if (res.photo) {
          state.activePhotoId = res.photo.id;
          state.activeSession.photos.push(res.photo);
          renderStats(res.stats);
        }
      }
      renderSessionHeader();
      renderSessionStrip();
      renderActivePreview();
      refreshSessionsIfVisible();
      showToast(`Added ${files.length} photo(s) to session`);
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      $("file-upload-input").value = "";
    }
  }

  async function toggleTether() {
    try {
      const enable = !state.camera.tether_running;
      let sessionId = "";
      if (enable) {
        stopCanonLive();
        const sess = await ensureActiveSession();
        sessionId = sess.id;
      }
      const port = currentCameraPort();
      const payload = enable
        ? {
            enabled: true,
            camera_port: port || "all",
            session_id: sessionId,
            ...currentGraduatePayload(),
          }
        : { enabled: false };
      const res = await api("/api/camera/tether", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      state.camera = res.camera;
      renderDeviceStatus();
      if (state.camera.tether_running) {
        if (!state.tetherPollId) {
          state.tetherPollId = setInterval(refreshActiveSession, 1800);
        }
        showToast("Tether active: press camera shutter to add shots to this session");
      } else {
        if (state.tetherPollId) {
          clearInterval(state.tetherPollId);
          state.tetherPollId = null;
        }
        showToast("Tether stopped");
      }
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  // ------------------------------------------------------------------
  // Frame Studio (1, 2, 4, 6, 8 photo layouts + Themes + Photo Picker)
  // ------------------------------------------------------------------
  function syncStudioSelectionFromSession() {
    const sess = state.activeSession;
    if (!sess) return;
    const photos = sess.photos || [];
    const validIds = new Set(photos.map((p) => p.id));

    if (sess.frame_template && state.frameTemplates.some((t) => t.id === sess.frame_template)) {
      state.selectedTemplate = sess.frame_template;
    }
    if (sess.frame_theme && state.frameThemes.some((t) => t.id === sess.frame_theme)) {
      state.selectedTheme = sess.frame_theme;
    }

    const slots = currentTemplateObj().slots;
    let chosen = (state.selectedPhotoIds.length ? state.selectedPhotoIds : sess.selected_photo_ids || []).filter(
      (id) => validIds.has(id)
    );
    if (chosen.length === 0 && photos.length > 0) {
      chosen = photos.slice(0, slots).map((p) => p.id);
    }
    state.selectedPhotoIds = chosen.slice(0, slots);
  }

  function renderStudio() {
    renderTemplateGrid();
    renderThemeRow();
    renderPhotoPicker();
    updateCollagePreview();
  }

  function renderTemplateGrid() {
    const grid = $("frame-template-grid");
    grid.innerHTML = "";
    for (const tpl of state.frameTemplates) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `template-card ${tpl.id === state.selectedTemplate ? "active" : ""}`;

      const isLandscape = tpl.width > tpl.height;
      const miniW = isLandscape ? 54 : tpl.id === "strip_4" ? 24 : 38;
      const miniH = isLandscape ? 38 : tpl.id === "strip_4" ? 56 : 54;
      const cells = Array.from({ length: tpl.slots }, () => '<span class="template-mini-cell"></span>').join("");
      btn.innerHTML = `
        <div class="template-mini" style="width:${miniW}px;height:${miniH}px;grid-template-columns:repeat(${tpl.cols},1fr);grid-template-rows:repeat(${tpl.rows},1fr);">${cells}</div>
        <span class="template-label">${escapeHtml(tpl.name)}</span>
      `;
      btn.addEventListener("click", () => {
        state.selectedTemplate = tpl.id;
        const photos = state.activeSession?.photos || [];
        if (state.selectedPhotoIds.length > tpl.slots) {
          state.selectedPhotoIds = state.selectedPhotoIds.slice(0, tpl.slots);
        } else if (state.selectedPhotoIds.length < tpl.slots) {
          for (const p of photos) {
            if (state.selectedPhotoIds.length >= tpl.slots) break;
            if (!state.selectedPhotoIds.includes(p.id)) state.selectedPhotoIds.push(p.id);
          }
        }
        renderStudio();
      });
      grid.appendChild(btn);
    }
  }

  function renderThemeRow() {
    const row = $("frame-theme-row");
    row.innerHTML = "";
    for (const th of state.frameThemes) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `theme-chip ${th.id === state.selectedTheme ? "active" : ""}`;
      btn.innerHTML = `
        <span class="theme-swatch" style="background:${escapeHtml(th.swatch)};border-color:${escapeHtml(th.accent)};"></span>
        <span>${escapeHtml(th.name)}</span>
      `;
      btn.addEventListener("click", () => {
        state.selectedTheme = th.id;
        renderThemeRow();
        debouncedCollagePreview();
      });
      row.appendChild(btn);
    }
  }

  function renderPhotoPicker() {
    const picker = $("studio-photo-picker");
    picker.innerHTML = "";
    const photos = state.activeSession?.photos || [];
    const slots = currentTemplateObj().slots;
    picker.classList.toggle("is-full", state.selectedPhotoIds.length >= slots);
    $("frame-slot-summary").textContent = `${state.selectedPhotoIds.length} / ${slots} selected`;

    photos.forEach((photo, idx) => {
      const order = state.selectedPhotoIds.indexOf(photo.id);
      const isSelected = order !== -1;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `picker-tile ${isSelected ? "selected" : ""}`;
      btn.innerHTML = `
        <img src="${escapeHtml(photo.thumb_url)}" alt="Shot ${idx + 1}" loading="lazy" decoding="async" />
        <span class="picker-shot-num">#${idx + 1}</span>
        ${isSelected ? `<span class="picker-order">${order + 1}</span>` : ""}
      `;
      btn.addEventListener("click", () => {
        if (isSelected) {
          state.selectedPhotoIds = state.selectedPhotoIds.filter((id) => id !== photo.id);
        } else {
          if (state.selectedPhotoIds.length >= slots) {
            showToast(`This frame holds ${slots} photos. Deselect one or switch to a larger frame.`);
            return;
          }
          state.selectedPhotoIds.push(photo.id);
        }
        renderPhotoPicker();
        debouncedCollagePreview();
      });
      picker.appendChild(btn);
    });
  }

  const debouncedCollagePreview = debounce(updateCollagePreview, 120);

  function selectedFramePhotoUrls(sess, useThumbs = false) {
    const photos = sess?.photos || [];
    const byId = new Map(photos.map((p) => [p.id, p]));
    const slots = currentTemplateObj().slots;
    let ids = (state.selectedPhotoIds || []).filter((id) => byId.has(id));
    if (ids.length === 0) ids = photos.slice(0, slots).map((p) => p.id);
    return ids.slice(0, slots).map((id) => {
      const p = byId.get(id);
      return useThumbs ? p.thumb_url : p.original_url;
    });
  }

  async function updateCollagePreview() {
    const sess = state.activeSession;
    if (!sess) return;
    const img = $("collage-preview-img");
    const loading = $("collage-preview-loading");
    loading.classList.remove("hidden");
    try {
      if (window.GradBoothRuntime.backend === "local-sqlite") {
        const params = new URLSearchParams({
          template: state.selectedTemplate,
          theme: state.selectedTheme,
          photos: state.selectedPhotoIds.join(","),
          t: String(Date.now()),
        });
        img.onload = () => loading.classList.add("hidden");
        img.onerror = () => loading.classList.add("hidden");
        img.src = `./api/sessions/${encodeURIComponent(sess.id)}/preview?${params.toString()}`;
      } else {
        const tag = currentGraduatePayload();
        const dataUrl = await window.GradBoothRuntime.renderCollageDataUrl({
          photoUrls: selectedFramePhotoUrls(sess, currentTemplateObj().slots >= 4),
          templateId: state.selectedTemplate,
          themeId: state.selectedTheme,
          studentName: tag.student_name || sess.student_name,
          studentId: tag.student_id || sess.student_id,
          department: tag.department || sess.department,
          ceremonyTitle: state.settings.ceremony_title,
          ceremonySubtitle: state.settings.ceremony_subtitle,
          scale: 0.45,
          mimeType: "image/png",
        });
        img.onload = () => loading.classList.add("hidden");
        img.onerror = () => loading.classList.add("hidden");
        img.src = dataUrl;
      }
    } catch {
      loading.classList.add("hidden");
    }
  }

  async function generateCollageAndShowQR() {
    const sess = state.activeSession;
    if (!sess) return;
    if (state.selectedPhotoIds.length === 0) {
      showToast("Pick at least one photo for the frame", "error");
      return;
    }

    const btn = $("btn-generate-qr");
    const prevText = ($("btn-generate-qr-label") || btn).textContent;
    btn.disabled = true;
    setBtnLabel("btn-generate-qr-label", "btn-generate-qr", "Saving frame...");

    try {
      const tag = currentGraduatePayload();
      const body = {
        frame_template: state.selectedTemplate,
        frame_theme: state.selectedTheme,
        selected_photo_ids: state.selectedPhotoIds,
        student_name: tag.student_name,
        student_id: tag.student_id,
        department: tag.department,
      };
      if (window.GradBoothRuntime.backend !== "local-sqlite") {
        body.collage_data = await window.GradBoothRuntime.renderCollageDataUrl({
          photoUrls: selectedFramePhotoUrls(sess, false),
          templateId: state.selectedTemplate,
          themeId: state.selectedTheme,
          studentName: tag.student_name || sess.student_name,
          studentId: tag.student_id || sess.student_id,
          department: tag.department || sess.department,
          ceremonyTitle: state.settings.ceremony_title,
          ceremonySubtitle: state.settings.ceremony_subtitle,
          scale: 1.0,
          mimeType: "image/png",
        });
      }
      const res = await api(`/api/sessions/${encodeURIComponent(sess.id)}/collage`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      state.activeSession = res.session;
      renderStats(res.stats);
      renderSessionHeader();
      refreshSessionsIfVisible();
      showToast("Frame saved. QR ready");
      openQRModal(res.session);
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      btn.disabled = false;
      setBtnLabel("btn-generate-qr-label", "btn-generate-qr", prevText);
    }
  }

  function openQRModal(session) {
    state.qrSession = session;
    const title = session.student_name
      ? `${session.student_name} · Scan QR to download`
      : `Session #${session.session_number} · Scan QR to download`;
    $("qr-modal-title").textContent = title;
    $("qr-collage-img").src = session.collage_url || (session.photos?.[0]?.original_url ?? "");

    const badge = $("qr-source-badge");
    const note = $("qr-drive-note");
    const qrWrap = $("qr-svg-wrap");
    const urlText = $("qr-share-url-text");
    const copyBtn = $("btn-copy-share-url");

    if (session.share_url && session.qr_url) {
      badge.textContent = "Ready to scan";
      badge.className = "qr-badge";
      const baseQr = session.qr_url.startsWith("/") ? `.${session.qr_url}` : session.qr_url;
      $("qr-code-img").src = `${baseQr}&t=${Date.now()}`;
      qrWrap.classList.remove("hidden");
      urlText.textContent = session.share_url;
      urlText.classList.remove("hidden");
      note.classList.add("hidden");
      copyBtn.classList.remove("hidden");
    } else {
      badge.textContent = "Save frame first";
      badge.className = "qr-badge wifi";
      qrWrap.classList.add("hidden");
      urlText.classList.add("hidden");
      note.textContent = "Save the frame to generate the download link";
      note.classList.remove("hidden");
      copyBtn.classList.add("hidden");
    }

    const dl = $("link-download-collage");
    if (session.collage_url) {
      const baseCollage = session.collage_url.startsWith("/") ? `.${session.collage_url}` : session.collage_url;
      const sep = baseCollage.includes("?") ? "&" : "?";
      dl.href = `${baseCollage}${sep}download=1`;
      dl.download = `${session.id || "collage"}.png`;
      dl.classList.remove("hidden");
    } else {
      dl.classList.add("hidden");
    }

    openModal("modal-qr");
  }

  // ------------------------------------------------------------------
  // Sessions Cluster Gallery Tab
  // ------------------------------------------------------------------
  async function loadSessions(silent = false) {
    try {
      const q = encodeURIComponent($("sessions-search")?.value.trim() || "");
      const dept = encodeURIComponent($("sessions-department")?.value || "");
      const data = await api(`/api/sessions?q=${q}&department=${dept}`);
      const list = data.sessions || [];
      const sig = list.map((s) => `${s.id}:${s.photo_count}:${s.status}:${s.collage_url ? 1 : 0}:${s.updated_at || ""}`).join("|");
      state.sessions = list;
      renderStats(data.stats);
      if (!silent || sig !== state.lastSessionsSig) {
        state.lastSessionsSig = sig;
        renderSessionsGrid();
        if (state.activeSession?.id) {
          const updated = list.find((s) => s.id === state.activeSession.id);
          if (updated && updated.photo_count !== (state.activeSession.photos?.length || 0)) {
            state.activeSession = updated;
            renderSessionHeader();
            renderSessionStrip();
            if (state.boothStep === "frame") renderPhotoPicker();
          }
        }
      }
      setSyncBadge("Synced", "ok");
    } catch (err) {
      if (!silent && !err.authRequired) showToast(err.message, "error");
      if (silent) setSyncBadge("Sync retry", "warn");
    }
  }

  function renderSessionsGrid() {
    const grid = $("sessions-grid");
    const empty = $("sessions-empty");
    grid.innerHTML = "";
    if (state.sessions.length === 0) {
      empty.classList.remove("hidden");
      return;
    }
    empty.classList.add("hidden");

    for (const sess of state.sessions) {
      const card = document.createElement("article");
      card.className = "session-card";

      let mediaHtml = "";
      if (sess.collage_url) {
        mediaHtml = `<img src="${escapeHtml(sess.collage_url)}" alt="${escapeHtml(sess.label)}" loading="lazy" />`;
      } else if (sess.photos && sess.photos.length > 0) {
        const thumbs = sess.photos
          .slice(0, 4)
          .map((p) => `<img src="${escapeHtml(p.thumb_url)}" alt="Shot" loading="lazy" />`)
          .join("");
        mediaHtml = `<div class="session-mini-mosaic">${thumbs}</div>`;
      } else {
        mediaHtml = '<span class="meta-text">Empty session</span>';
      }

      const displayTitle = sess.student_name
        ? `#${sess.session_number} · ${sess.student_name}`
        : `Session #${sess.session_number}`;
      const statusDot = sess.collage_url ? "ok" : "warn";
      const badgeLabel = sess.collage_url ? "QR ready" : "Unframed";

      card.innerHTML = `
        <div class="session-card-media" data-act="open">${mediaHtml}</div>
        <div class="session-card-body">
          <div class="session-card-top">
            <span class="session-card-title">${escapeHtml(displayTitle)}</span>
            <span class="status-indicator"><span class="status-dot ${statusDot}"></span>${badgeLabel}</span>
          </div>
          <div class="meta-text tabular">${escapeHtml(
            [
              `${sess.photo_count} shots`,
              sess.department,
              formatTime(sess.created_at),
            ]
              .filter(Boolean)
              .join(" · ")
          )}</div>
          <div class="session-card-actions">
            <button class="btn btn-secondary btn-sm" data-act="open" type="button">Open</button>
            <button class="btn btn-primary btn-sm" data-act="qr" type="button" ${sess.photo_count === 0 ? "disabled" : ""}>QR</button>
            <button class="btn btn-danger btn-sm" data-act="del" type="button">Delete</button>
          </div>
        </div>
      `;

      card.querySelectorAll('[data-act="open"]').forEach((el) => {
        el.addEventListener("click", () => {
          state.activeSession = sess;
          activateSessionOnServer(sess.id);
          state.activePhotoId = sess.photos?.[sess.photos.length - 1]?.id || null;
          state.selectedTemplate = sess.frame_template || state.settings.frame_template || "grid_6";
          state.selectedTheme = sess.frame_theme || state.settings.frame_theme || "iispp_ivory";
          state.selectedPhotoIds = [...(sess.selected_photo_ids || [])];
          syncGraduateInputsFromSession(sess);
          renderSessionHeader();
          renderSessionStrip();
          switchTab("capture");
          setBoothStep(sess.photo_count > 0 ? "frame" : "shoot");
        });
      });

      card.querySelector('[data-act="qr"]').addEventListener("click", async () => {
        if (!sess.collage_url) {
          state.activeSession = sess;
          state.selectedTemplate = sess.frame_template || "grid_6";
          state.selectedTheme = sess.frame_theme || "iispp_ivory";
          syncStudioSelectionFromSession();
          await generateCollageAndShowQR(true);
          return;
        }
        openQRModal(sess);
      });

      card.querySelector('[data-act="del"]').addEventListener("click", async () => {
        if (!confirm(`Delete ${displayTitle} and all ${sess.photo_count} shots?`)) return;
        try {
          await api(`/api/sessions/${encodeURIComponent(sess.id)}`, { method: "DELETE" });
          if (state.activeSession?.id === sess.id) {
            state.activeSession = null;
            state.activePhotoId = null;
            renderSessionHeader();
            renderSessionStrip();
          }
          await loadSessions();
          showToast("Session deleted");
        } catch (err) {
          showToast(err.message, "error");
        }
      });

      grid.appendChild(card);
    }
  }

  // ------------------------------------------------------------------
  // Graduates Roster
  // ------------------------------------------------------------------
  async function loadGraduates() {
    try {
      const q = encodeURIComponent($("roster-search")?.value.trim() || "");
      const data = await api(`/api/graduates?q=${q}`);
      state.graduates = data.graduates || [];
      renderRosterSelect();
      renderRosterTable();
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  function renderRosterSelect() {
    const sel = $("roster-quick-select");
    sel.innerHTML = '<option value="">Add from roster (or walk-up)</option>';
    for (const g of state.graduates) {
      const opt = document.createElement("option");
      opt.value = String(g.id);
      opt.textContent = `${g.full_name} (${g.student_id})`;
      sel.appendChild(opt);
    }
    sel.value = "";
  }

  function renderRosterTable() {
    const tbody = $("roster-tbody");
    tbody.innerHTML = "";
    if (state.graduates.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="meta-text">No graduates added yet</td></tr>';
      return;
    }
    for (const g of state.graduates) {
      const tr = document.createElement("tr");
      const dotCls = g.status === "printed" ? "ok" : g.status === "photographed" ? "" : "warn";
      const statusLabel = g.status ? g.status.charAt(0).toUpperCase() + g.status.slice(1) : "Waiting";
      tr.innerHTML = `
        <td class="tabular mono">${escapeHtml(g.student_id)}</td>
        <td>${escapeHtml(g.full_name)}</td>
        <td>${escapeHtml(g.department)}</td>
        <td><span class="status-indicator"><span class="status-dot ${dotCls}"></span>${escapeHtml(statusLabel)}</span></td>
        <td>
          <div class="btn-group">
            <button class="btn btn-secondary btn-sm" data-act="pick" type="button">Start session</button>
            <button class="btn btn-danger btn-sm" data-act="del" type="button">Remove</button>
          </div>
        </td>
      `;
      tr.querySelector('[data-act="pick"]').addEventListener("click", async () => {
        await createNewSession(true);
        state.selectedGraduateId = Number(g.id);
        $("roster-quick-select").value = "";
        $("input-student-id").value = g.student_id || "";
        $("input-student-name").value = g.full_name || "";
        $("input-department").value = g.department || "";
        $("quick-tag-bar").classList.remove("hidden");
        setBtnLabel("btn-toggle-tag-bar-label", "btn-toggle-tag-bar", "Hide tag");
        await syncTagToActiveSession();
        switchTab("capture");
      });
      tr.querySelector('[data-act="del"]').addEventListener("click", async () => {
        try {
          await api(`/api/graduates/${g.id}`, { method: "DELETE" });
          loadGraduates();
        } catch (err) {
          showToast(err.message, "error");
        }
      });
      tbody.appendChild(tr);
    }
  }

  // ------------------------------------------------------------------
  // Event Wiring
  // ------------------------------------------------------------------
  function wireEvents() {
    document.querySelectorAll(".nav-tab").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    $("form-team-login")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = $("login-error");
      const btn = $("btn-login-submit");
      errEl.classList.add("hidden");
      btn.disabled = true;
      btn.textContent = "Unlocking...";
      try {
        await api("/api/auth/login", {
          method: "POST",
          body: JSON.stringify({ password: $("login-password").value }),
        });
        $("login-password").value = "";
        await unlockBooth();
      } catch (err) {
        errEl.textContent = err.message || "Incorrect password";
        errEl.classList.remove("hidden");
      } finally {
        btn.disabled = false;
        btn.textContent = "Unlock booth";
      }
    });

    $("btn-lock-booth")?.addEventListener("click", async () => {
      await api("/api/auth/logout", { method: "POST", body: "{}" }).catch(() => {});
      showLoginGate("");
    });

    $("btn-refresh-devices").addEventListener("click", async () => {
      state.canonLiveError = false;
      if (window.GradBoothRuntime.backend === "vercel-postgres") {
        await window.GradBoothRuntime.checkBridge();
      }
      await loadStatus();
      if (window.GradBoothRuntime.bridgeConnected && !state.eventSource) {
        connectEventStream();
      }
      showToast("Camera refreshed");
    });

    $("btn-sync-now")?.addEventListener("click", async () => {
      setSyncBadge("Syncing...", "warn");
      await Promise.all([loadSessions(false), loadGraduates()]);
      showToast("Synced with database");
    });

    $("select-webcam-device")?.addEventListener("change", (e) => {
      state.webcamDeviceId = e.target.value;
      startWebcam(state.webcamDeviceId, { explicit: true });
    });

    if (navigator.mediaDevices?.addEventListener) {
      navigator.mediaDevices.addEventListener("devicechange", () => {
        refreshWebcamDeviceList(state.webcamStream, true);
      });
    }

    $("btn-connect-usb")?.addEventListener("click", connectCanonUsb);
    $("btn-empty-canon")?.addEventListener("click", connectCanonUsb);

    $("btn-watch-folder")?.addEventListener("click", async () => {
      try {
        const res = await window.GradBoothRuntime.startBrowserFolderWatch(async (file, filename, folderName) => {
          const session = await ensureActiveSession();
          const uploaded = await uploadPhotoBlobOrUrl(file, session.id, `Folder (${folderName})`);
          if (uploaded?.photo) {
            triggerShutterFlash();
            state.activePhotoId = uploaded.photo.id;
            if (!state.activeSession.photos) state.activeSession.photos = [];
            state.activeSession.photos.push(uploaded.photo);
            renderStats(uploaded.stats);
            renderSessionHeader();
            renderSessionStrip();
            if (state.activeTab === "capture" && state.boothStep === "shoot") {
              renderActivePreview();
            }
            showToast(`Imported ${filename} from ${folderName}`);
          }
        });
        renderDeviceStatus();
        if (res.running) {
          showToast(`Watching "${res.folderName}" for new camera photos`);
        } else {
          showToast("Folder watch stopped");
        }
      } catch (err) {
        if (err.name !== "AbortError") showToast(err.message, "error");
      }
    });

    // Drag-and-drop image files onto the Booth stage
    const stageBox = $("stage-box");
    stageBox.addEventListener("dragover", (e) => {
      e.preventDefault();
      stageBox.classList.add("drag-over");
    });
    stageBox.addEventListener("dragleave", () => {
      stageBox.classList.remove("drag-over");
    });
    stageBox.addEventListener("drop", (e) => {
      e.preventDefault();
      stageBox.classList.remove("drag-over");
      const files = Array.from(e.dataTransfer?.files || []).filter((f) =>
        f.type.startsWith("image/") || /\.(jpe?g|png|webp)$/i.test(f.name)
      );
      if (files.length > 0) handleFileUploads(files);
    });

    $("btn-open-settings").addEventListener("click", () => openModal("modal-settings"));

    $("btn-step-shoot").addEventListener("click", () => setBoothStep("shoot"));
    $("btn-step-frame").addEventListener("click", () => setBoothStep("frame"));
    $("btn-goto-frame").addEventListener("click", () => setBoothStep("frame"));
    $("btn-back-to-shoot").addEventListener("click", () => setBoothStep("shoot"));

    $("btn-new-session").addEventListener("click", async () => {
      try {
        await createNewSession(true);
        showToast(`Started Session #${state.activeSession.session_number}`);
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("btn-fullscreen-stage").addEventListener("click", () => {
      const box = $("stage-box");
      if (!document.fullscreenElement) {
        box.requestFullscreen?.().catch(() => {});
      } else {
        document.exitFullscreen?.().catch(() => {});
      }
    });

    $("canon-live-stream").addEventListener("error", () => {
      if (!state.canonLiveActive) return;
      state.canonLiveError = true;
      stopCanonLive();
      renderActivePreview();
    });

    window.addEventListener("beforeunload", stopCanonLive);

    $("select-source").addEventListener("change", (e) => setSource(e.target.value));
    $("select-burst").addEventListener("change", updateCaptureButton);
    $("btn-toggle-tether").addEventListener("click", toggleTether);

    $("btn-countdown-cycle").addEventListener("click", async () => {
      const order = [0, 3, 5];
      const cur = Number(state.settings.countdown_seconds ?? 3);
      const next = order[(order.indexOf(cur) + 1) % order.length];
      state.settings.countdown_seconds = next;
      syncSettingsControls();
      await api("/api/settings", {
        method: "PATCH",
        body: JSON.stringify({ countdown_seconds: next }),
      }).catch(() => {});
    });

    $("btn-toggle-tag-bar").addEventListener("click", () => {
      const bar = $("quick-tag-bar");
      const hidden = bar.classList.toggle("hidden");
      setBtnLabel("btn-toggle-tag-bar-label", "btn-toggle-tag-bar", hidden ? "Tag senior / team" : "Hide tag");
    });

    $("btn-empty-webcam")?.addEventListener("click", () => {
      $("select-source").value = "webcam";
      setSource("webcam");
    });
    $("btn-empty-upload")?.addEventListener("click", () => $("file-upload-input").click());

    $("roster-quick-select").addEventListener("change", (e) => {
      const grad = state.graduates.find((g) => String(g.id) === e.target.value);
      if (grad) {
        const curNames = $("input-student-name").value.split(",").map((s) => s.trim()).filter(Boolean);
        const curIds = $("input-student-id").value.split(",").map((s) => s.trim()).filter(Boolean);
        const curDept = $("input-department").value;
        if (curNames.length === 0 && curIds.length === 0) {
          state.selectedGraduateId = Number(grad.id);
          $("input-student-name").value = grad.full_name || "";
          $("input-student-id").value = grad.student_id || "";
          $("input-department").value = grad.department || "";
        } else {
          state.selectedGraduateId = null;
          if (grad.full_name && !curNames.includes(grad.full_name)) curNames.push(grad.full_name);
          if (grad.student_id && !curIds.includes(grad.student_id)) curIds.push(grad.student_id);
          $("input-student-name").value = curNames.join(", ");
          $("input-student-id").value = curIds.join(", ");
          if (curDept && grad.department && curDept !== grad.department) {
            $("input-department").value = "";
          } else if (!curDept && grad.department) {
            $("input-department").value = grad.department;
          }
        }
        e.target.value = "";
      }
      syncTagToActiveSession();
    });

    ["input-student-name", "input-student-id", "input-department"].forEach((id) => {
      $(id).addEventListener("change", () => {
        if (id === "input-student-id") state.selectedGraduateId = null;
        syncTagToActiveSession();
      });
    });

    $("btn-clear-graduate").addEventListener("click", () => {
      clearGraduateInputs();
      syncTagToActiveSession();
    });

    $("file-upload-input").addEventListener("change", (e) => {
      handleFileUploads(e.target.files);
    });

    $("btn-capture").addEventListener("click", capturePhoto);
    $("btn-view-live").addEventListener("click", () => setViewMode("live"));
    $("btn-view-original").addEventListener("click", () => setViewMode("original"));

    $("btn-autopick-photos").addEventListener("click", () => {
      const photos = state.activeSession?.photos || [];
      const slots = currentTemplateObj().slots;
      state.selectedPhotoIds = photos.slice(0, slots).map((p) => p.id);
      renderPhotoPicker();
      debouncedCollagePreview();
    });

    $("btn-clear-selected").addEventListener("click", () => {
      state.selectedPhotoIds = [];
      renderPhotoPicker();
      debouncedCollagePreview();
    });

    $("btn-generate-qr").addEventListener("click", () => generateCollageAndShowQR());

    // QR modal actions
    $("btn-copy-share-url").addEventListener("click", async () => {
      const url = state.qrSession?.share_url;
      if (!url) return;
      try {
        await navigator.clipboard.writeText(url);
        showToast("Link copied");
      } catch {
        showToast("Copy link manually from text below", "error");
      }
    });

    $("btn-qr-next-senior").addEventListener("click", async () => {
      closeModal("modal-qr");
      await createNewSession(true);
      showToast(`Ready for Session #${state.activeSession.session_number}`);
    });

    // Sessions search & filter
    $("sessions-search").addEventListener("input", debounce(() => loadSessions(false), 180));
    $("sessions-department").addEventListener("change", () => loadSessions(false));

    // Settings
    $("form-settings").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const res = await api("/api/settings", {
          method: "PATCH",
          body: JSON.stringify({
            ceremony_title: $("set-ceremony-title").value,
            ceremony_subtitle: $("set-ceremony-subtitle").value,
            countdown_seconds: Number($("set-countdown").value || 0),
            frame_template: $("set-default-template").value,
            frame_theme: $("set-default-theme").value,
            share_include_originals: $("set-share-include-originals")?.checked ?? true,
            cloud_sync_url: $("set-cloud-sync-url")?.value.trim() || "",
          }),
        });
        state.settings = res.settings;
        syncSettingsControls();
        closeModal("modal-settings");
        showToast("Settings saved");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("btn-check-bridge")?.addEventListener("click", async () => {
      const msgEl = $("bridge-status-text");
      const urlVal = $("set-bridge-url")?.value.trim() || "http://127.0.0.1:8000";
      msgEl.textContent = "Checking local bridge...";
      const res = await window.GradBoothRuntime.checkBridge(urlVal);
      if (res.connected) {
        msgEl.textContent = `Connected to local Canon bridge at ${res.url}`;
        await loadStatus();
        connectEventStream();
        showToast("Local Canon bridge connected");
      } else {
        msgEl.textContent = `No local bridge found at ${res.url}. Run Start_Photo_Booth first, or use Watch folder / Webcam.`;
      }
    });

    // Roster
    $("form-add-graduate").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await api("/api/graduates", {
          method: "POST",
          body: JSON.stringify({
            student_id: $("new-grad-id").value,
            full_name: $("new-grad-name").value,
            department: $("new-grad-department").value,
          }),
        });
        $("new-grad-id").value = "";
        $("new-grad-name").value = "";
        $("new-grad-department").value = "";
        await loadGraduates();
        showToast("Graduate added");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("roster-search").addEventListener("input", debounce(loadGraduates, 180));
    $("btn-open-csv-modal").addEventListener("click", () => openModal("modal-csv"));
    $("csv-file-picker").addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        $("csv-paste-area").value = String(reader.result || "");
      };
      reader.readAsText(file);
    });
    $("form-csv-import").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const res = await api("/api/graduates", {
          method: "POST",
          body: JSON.stringify({ csv: $("csv-paste-area").value }),
        });
        closeModal("modal-csv");
        $("csv-paste-area").value = "";
        await loadGraduates();
        showToast(`Imported ${res.added} graduate(s)`);
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    document.querySelectorAll(".modal-close").forEach((btn) => {
      btn.addEventListener("click", () => closeModal(btn.dataset.close));
    });
    document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) backdrop.classList.add("hidden");
      });
    });

    document.addEventListener("keydown", (e) => {
      if (e.code === "Escape") {
        if (state.burstRunning) {
          state.burstAbort = true;
          return;
        }
        if (isAnyModalOpen()) {
          document.querySelectorAll(".modal-backdrop:not(.hidden)").forEach((el) => el.classList.add("hidden"));
          return;
        }
      }
      if (isAnyModalOpen()) return;
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (state.activeTab !== "capture" || state.boothStep !== "shoot") return;

      if (e.code === "Space" && !$("btn-capture").disabled) {
        e.preventDefault();
        capturePhoto();
      }
    });
  }

  async function handleCameraShutterBlob(blob, label = "Canon USB") {
    const session = await ensureActiveSession();
    const res = await uploadPhotoBlobOrUrl(blob, session.id, label);
    if (!res?.photo) return;

    triggerShutterFlash();
    state.activePhotoId = res.photo.id;
    if (!state.activeSession.photos) state.activeSession.photos = [];
    if (!state.activeSession.photos.some((p) => p.id === res.photo.id)) {
      state.activeSession.photos.push(res.photo);
      state.activeSession.photo_count = state.activeSession.photos.length;
    }
    renderStats(res.stats);
    renderSessionHeader();
    renderSessionStrip();

    if (state.activeTab === "capture" && state.boothStep === "frame") {
      renderPhotoPicker();
    } else if (state.activeTab === "capture" && state.boothStep === "shoot" && !state.burstRunning) {
      const previewEl = $("preview-image");
      previewEl.src = res.photo.original_url;
      previewEl.classList.remove("hidden");
      $("canon-live-stream").classList.add("hidden");
      $("webcam-video").classList.add("hidden");
      $("preview-empty").classList.add("hidden");
      if (state.shutterFlashTimer) clearTimeout(state.shutterFlashTimer);
      state.shutterFlashTimer = setTimeout(() => {
        state.shutterFlashTimer = null;
        if (state.boothStep === "shoot" && state.viewMode === "live") {
          renderActivePreview();
        }
      }, 900);
    }
    showToast(`Shot #${state.activeSession.photos.length} captured from ${label}`);
  }

  function onWebUsbDisconnect() {
    stopCanonLive();
    showToast("Canon USB disconnected");
    loadStatus().catch(() => {});
  }

  async function connectCanonUsb() {
    const rt = window.GradBoothRuntime;
    const errEl = $("webcam-error");
    errEl?.classList.add("hidden");
    try {
      if (rt.backend === "vercel-postgres" && !rt.bridgeConnected) {
        const bridge = await rt.checkBridge();
        if (bridge.connected) {
          await loadStatus();
          connectEventStream();
          showToast("Local Canon bridge connected");
          return;
        }
      }
      await rt.connectWebUsb(handleCameraShutterBlob, onWebUsbDisconnect);
      state.sourceValue = "canon:webusb";
      state.viewMode = "live";
      state.canonLiveError = false;
      await loadStatus();
      renderDeviceStatus();
      showToast("Canon USB connected");
    } catch (err) {
      if (err?.name === "NotFoundError") return;
      const msg = err?.message || "Could not connect Canon USB camera.";
      if (errEl) {
        errEl.textContent = msg;
        errEl.classList.remove("hidden");
      }
      showToast(msg, "error");
    }
  }

  function activateSessionOnServer(sessionId) {
    if (!sessionId) return;
    api(`/api/sessions/${encodeURIComponent(sessionId)}/activate`, {
      method: "POST",
      body: "{}",
    }).catch(() => {});
  }

  function connectEventStream() {
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }
    const evUrl = window.GradBoothRuntime.getEventStreamUrl();
    if (!evUrl) return;
    const es = new EventSource(evUrl);
    state.eventSource = es;
    es.onmessage = async (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.type !== "photo_added" || !msg.photo) return;

      const rt = window.GradBoothRuntime;
      if (rt.backend === "vercel-postgres" && rt.bridgeConnected) {
        if (state.syncedBridgePhotoIds.has(msg.photo.id)) return;
        state.syncedBridgePhotoIds.add(msg.photo.id);
        try {
          const blob = await rt.fetchBridgePhotoBlob(msg.photo.original_url);
          await handleCameraShutterBlob(blob, msg.photo.source || "Canon USB");
        } catch (err) {
          showToast(err.message || "Failed to sync camera shot", "error");
        }
        return;
      }

      renderStats(msg.stats);
      if (!state.activeSession || (state.activeSession.id !== msg.session_id && (state.activeSession.photos || []).length === 0)) {
        try {
          const fetched = await api(`/api/sessions/${encodeURIComponent(msg.session_id)}`);
          if (fetched?.session) {
            state.activeSession = fetched.session;
            syncGraduateInputsFromSession(fetched.session);
          }
        } catch {
          // ignore
        }
      }

      if (state.activeSession && state.activeSession.id === msg.session_id) {
        if (!state.activeSession.photos) state.activeSession.photos = [];
        if (!state.activeSession.photos.some((p) => p.id === msg.photo.id)) {
          state.activeSession.photos.push(msg.photo);
          state.activeSession.photo_count = state.activeSession.photos.length;
        }
        state.activePhotoId = msg.photo.id;
        triggerShutterFlash();
        renderSessionHeader();
        renderSessionStrip();

        if (state.activeTab === "capture" && state.boothStep === "frame") {
          renderPhotoPicker();
        } else if (state.activeTab === "capture" && state.boothStep === "shoot" && !state.burstRunning) {
          // Briefly show the camera-shutter shot, then return smoothly to live view
          const previewEl = $("preview-image");
          previewEl.src = msg.photo.original_url;
          previewEl.classList.remove("hidden");
          $("canon-live-stream").classList.add("hidden");
          $("preview-empty").classList.add("hidden");
          if (state.shutterFlashTimer) clearTimeout(state.shutterFlashTimer);
          state.shutterFlashTimer = setTimeout(() => {
            state.shutterFlashTimer = null;
            if (state.boothStep === "shoot" && state.viewMode === "live") {
              renderActivePreview();
            }
          }, 900);
        }
        showToast(`Shot #${state.activeSession.photos.length} captured from camera`);
      } else {
        refreshSessionsIfVisible();
      }
    };
  }

  async function unlockBooth() {
    $("team-login-screen")?.classList.add("hidden");
    $("app-shell")?.classList.remove("hidden");
    const rt = window.GradBoothRuntime;
    rt.setWebUsbCallbacks(handleCameraShutterBlob, onWebUsbDisconnect);
    connectEventStream();
    await Promise.all([loadStatus(), loadGraduates(), loadSessions(false)]);

    if (rt.backend === "local-sqlite" && !state.statusPollId) {
      state.statusPollId = setInterval(() => {
        if (state.activeTab === "capture" && !state.camera.connected && !state.capturing) {
          loadStatus().catch(() => {});
        }
      }, 5000);
    }

    // ponytail: 5s metadata poll; switch to Realtime/SSE if sub-second multi-booth sync needed
    if (rt.backend === "vercel-postgres" && !state.syncPollId) {
      state.syncPollId = setInterval(() => {
        if (!state.capturing) loadSessions(true);
      }, 5000);
    }

    if (rt.backend === "vercel-postgres" && !state.bridgePollId) {
      state.bridgePollId = setInterval(async () => {
        if (rt.bridgeConnected || rt.isWebUsbConnected() || state.capturing) return;
        const res = await rt.checkBridge();
        if (res.connected) {
          $("webcam-error")?.classList.add("hidden");
          await loadStatus();
          connectEventStream();
          showToast("Canon camera bridge connected");
        }
      }, 3000);
    }

    const latest = state.sessions[0];
    if (latest && latest.status !== "completed" && latest.photo_count > 0) {
      state.activeSession = latest;
      activateSessionOnServer(latest.id);
      state.selectedTemplate = latest.frame_template || state.settings.frame_template || "grid_6";
      state.selectedTheme = latest.frame_theme || state.settings.frame_theme || "iispp_ivory";
      state.selectedPhotoIds = [...(latest.selected_photo_ids || [])];
      syncGraduateInputsFromSession(latest);
      renderSessionHeader();
      renderSessionStrip();
      renderActivePreview();
    } else if (rt.dbConfigured) {
      await createNewSession(true);
    }
  }

  async function init() {
    const rt = window.GradBoothRuntime;
    populateDepartmentSelects();
    wireEvents();

    const auth = await rt.init();
    if (!auth.authenticated) {
      showLoginGate("");
      return;
    }
    await unlockBooth();
  }

  init();
})();

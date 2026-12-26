"use strict";

(() => {
  const { byId, cepBridge, extensionFolder, host, bind, report, readJson, writeJson } = window.FourthWallApp;
  const storageKey = "fourthwall.interpolation.v1";
  const cancelDetect = byId("cancel-detect");
  const tolerance = byId("repeat-tolerance");
  const exportFormat = byId("export-format");
  const exportFolderPath = byId("export-folder-path");
  const exportFolderReset = byId("export-folder-reset");
  const exportRenderNow = byId("export-render-now");
  const validFormats = ["avi", "h264", "jpeg", "png", "quicktime", "mp3", "wav"];
  const validTolerances = ["0", "0.5", "0.75", "2"];
  let settings = readJson(storageKey, {});
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) settings = {};

  function saveSettings() {
    try { writeJson(storageKey, settings); } catch (_) {}
  }

  function createProgressBar(cardId, labelId, statsId, trackId, fillId, unit) {
    const card = byId(cardId);
    const labelEl = byId(labelId);
    const statsEl = byId(statsId);
    const trackEl = byId(trackId);
    const fillEl = byId(fillId);
    let lastDraw = 0;

    function setLabel(text) {
      labelEl.textContent = text;
      trackEl.setAttribute("aria-label", text);
    }

    function setIndeterminate(text) {
      if (text) setLabel(text);
      trackEl.classList.add("indeterminate");
      trackEl.removeAttribute("aria-valuenow");
      trackEl.removeAttribute("aria-valuetext");
      fillEl.style.width = "";
      statsEl.textContent = "";
      lastDraw = 0;
    }

    function update(done, total, force = false) {
      const safeTotal = Math.max(1, Number(total) || 100);
      const clamped = Math.max(0, Math.min(done, safeTotal));
      const now = Date.now();
      if (!force && clamped < safeTotal && now - lastDraw < 50) return;
      lastDraw = now;
      const pct = Math.round((clamped / safeTotal) * 100);
      trackEl.classList.remove("indeterminate");
      trackEl.setAttribute("aria-valuemax", String(safeTotal));
      trackEl.setAttribute("aria-valuenow", String(clamped));
      trackEl.setAttribute("aria-valuetext", pct + "%" + (unit ? " (" + clamped + " of " + safeTotal + " " + unit + ")" : ""));
      fillEl.style.width = ((clamped / safeTotal) * 100).toFixed(1) + "%";
      statsEl.textContent = unit ? pct + "% · " + clamped + "/" + safeTotal : pct + "%";
    }

    function show(text) {
      setIndeterminate(text);
      card.hidden = false;
    }

    function hide() {
      card.hidden = true;
      setIndeterminate();
    }

    return { card, setLabel, setIndeterminate, update, show, hide };
  }

  const detectBar = createProgressBar(
    "detect-progress", "detect-progress-label", "detect-progress-stats", "detect-progress-track", "detect-progress-fill", "frames"
  );
  let activeScanJob = null;

  let engine;
  let installed = {};
  function getEngine() {
    if (!cepBridge || !window.cep_node) throw new Error("Open FourthWall in After Effects to scan footage.");
    if (!engine) engine = createFrameEngine(window.cep_node);
    return engine;
  }

  try { if (cepBridge && window.cep_node) installed = getEngine().installedTools(extensionFolder()); } catch (_) {}
  const ffmpeg = () => settings.executable || installed.ffmpeg || "ffmpeg";

  if (validTolerances.includes(settings.repeatTolerance)) tolerance.value = settings.repeatTolerance;
  tolerance.addEventListener("change", () => {
    settings.repeatTolerance = tolerance.value;
    saveSettings();
  });

  if (validFormats.includes(settings.exportFormat)) exportFormat.value = settings.exportFormat;
  exportFormat.addEventListener("change", () => {
    settings.exportFormat = exportFormat.value;
    saveSettings();
  });

  exportRenderNow.checked = Boolean(settings.exportRenderNow);
  exportRenderNow.addEventListener("change", () => {
    settings.exportRenderNow = exportRenderNow.checked;
    saveSettings();
  });

  function renderExportFolder() {
    const folder = typeof settings.exportFolder === "string" ? settings.exportFolder : "";
    exportFolderPath.textContent = folder || "Project / AE default";
    exportFolderPath.title = folder || "Saves next to the After Effects project or uses AE's default Output To location";
    exportFolderReset.disabled = !folder;
  }
  renderExportFolder();

  async function chooseFolder(current) {
    const fs = window.cep && window.cep.fs;
    if (fs && typeof fs.showOpenDialogEx === "function") {
      const result = fs.showOpenDialogEx(false, true, "Select Render Queue output folder", current, [], "", "");
      if (!result || result.err !== 0) throw new Error("After Effects could not open the folder picker.");
      return Array.isArray(result.data) ? result.data[0] || "" : result.data || "";
    }
    return decodeURIComponent(await host("chooseExportFolder", [encodeURIComponent(current || "")]));
  }

  bind("export-folder", async () => {
    const chosen = await chooseFolder(settings.exportFolder || "");
    if (!chosen) return "Output folder kept.";
    settings.exportFolder = chosen;
    saveSettings();
    renderExportFolder();
    return "Saved Output To folder.";
  });

  bind("export-folder-reset", () => {
    delete settings.exportFolder;
    saveSettings();
    renderExportFolder();
    return "Reset Output To to Project / AE default.";
  });

  async function readClip() {
    const token = await host("selectedClip");
    const parts = token.split("|");
    const clip = {
      token,
      path: decodeURIComponent(parts[0]),
      first: Number(parts[3]),
      count: Number(parts[4]),
      fps: Number(parts[5]),
      width: Number(parts[12]) || 640,
      height: Number(parts[13]) || 360
    };
    clip.signature = getEngine().signature(clip.path);
    return clip;
  }

  async function withProgress(bar, cancelBtn, action, label) {
    cancelBtn.disabled = false;
    bar.show(label);
    try { return await action(); }
    finally { bar.hide(); }
  }

  function verifySource(clip) {
    if (getEngine().signature(clip.path) !== clip.signature) {
      throw new Error("The source file changed during processing.");
    }
  }

  bind("detect-frames", async () => {
    const clip = await readClip();
    if (clip.count > 12000) throw new Error("Trim the layer to 12,000 source frames or fewer to detect repeats.");
    const exact = Number(tolerance.value) === 0;
    const job = getEngine().createJob();
    activeScanJob = job;
    try {
      const result = await withProgress(detectBar, cancelDetect, () => getEngine().detect(ffmpeg(), clip, Number(tolerance.value),
        count => detectBar.update(count, clip.count), job, msg => detectBar.setIndeterminate(msg)),
        exact ? "Scanning exact frames…" : "Analyzing frame motion…");
      verifySource(clip);
      if (result.total !== clip.count) throw new Error("Decoded frames differ from the After Effects trim. Try constant-frame-rate footage.");
      const message = await host("markDetectedFrames", [clip.token, result.kept]);
      return message.indexOf("Marked ") === 0 ? message + " Press U to reveal the Time Remap keys." : message;
    } finally {
      if (activeScanJob === job) activeScanJob = null;
    }
  }, "scan");

  cancelDetect.addEventListener("click", () => {
    if (detectBar.card.hidden || !activeScanJob) return;
    cancelDetect.disabled = true;
    activeScanJob.cancel();
  });
  window.addEventListener("pagehide", () => { if (engine) engine.cancel(); });

  bind("precompose-layers", () => host("precomposeLayers"));
  bind("regroup-frames", () => host("regroupFrames"));
  bind("split-scene", () => host("splitSceneNative"));
  bind("export-layers", () => host("exportRenderQueue", [
    exportFormat.value,
    encodeURIComponent(settings.exportFolder || ""),
    exportRenderNow.checked
  ]));
})();

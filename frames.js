"use strict";

(() => {
  const storageKey = "fourthwall.interpolation.v1";
  const cancelDetect = byId("cancel-detect");
  const tolerance = byId("repeat-tolerance");
  let settings = {};
  try { settings = JSON.parse(localStorage.getItem(storageKey)) || {}; } catch (_) {}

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
    if (!cepBridge || !window.cep_node) throw new Error("Open FourthWall in After Effects to process media.");
    if (!engine) engine = createFrameEngine(window.cep_node);
    return engine;
  }

  try { if (cepBridge && window.cep_node) installed = getEngine().installedTools(extensionFolder()); } catch (_) {}
  const ffmpeg = () => settings.executable || installed.ffmpeg || "ffmpeg";
  if (["0", "0.75", "2"].includes(settings.repeatTolerance)) tolerance.value = settings.repeatTolerance;

  tolerance.addEventListener("change", () => {
    settings.repeatTolerance = tolerance.value;
    try { localStorage.setItem(storageKey, JSON.stringify(settings)); } catch (_) {}
  });

  async function readClip() {
    const token = await host("selectedClip", [false, true]);
    const parts = token.split("|");
    const clip = {
      token,
      path: decodeURIComponent(parts[0]),
      first: Number(parts[3]),
      count: Number(parts[4]),
      fps: Number(parts[5]),
      precomp: parts[10] === "precomp",
      bits: Number(parts[11]),
      name: decodeURIComponent(parts[15] || ""),
      width: Number(parts[16]),
      height: Number(parts[17])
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
        exact ? "Scanning exact frames…" : "Detecting dead frames…");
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
  bind("split-scene", async () => {
    let clip;
    try {
      clip = await readClip();
    } catch (error) {
      if (/Time Remap|original speed|proxies|original frame rate/i.test(error.message)) {
        return host("splitSceneNative");
      }
      throw error;
    }
    if (clip.count < 2) throw new Error("Select a video clip with at least two frames.");
    const job = getEngine().createJob();
    activeScanJob = job;
    try {
      let lastDraw = 0;
      const cuts = await getEngine().detectCutsForSplit(ffmpeg(), clip, done => {
        const now = Date.now();
        if (done < clip.count && now - lastDraw < 60) return;
        lastDraw = now;
        const pct = Math.min(100, Math.round((done / clip.count) * 100));
        report("Scanning scene cuts… " + pct + "% (" + done + "/" + clip.count + ")");
      }, job, msg => report(msg));
      verifySource(clip);
      if (!cuts.length) return "No scene cuts detected in this clip.";
      return host("splitSceneAtCuts", [clip.token, cuts]);
    } finally {
      if (activeScanJob === job) activeScanJob = null;
    }
  }, "scan");
})();

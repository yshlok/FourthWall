"use strict";

(() => {
  const byId = id => document.getElementById(id);
  const cepBridge = window.__adobe_cep__;
  const panelStatus = byId("status");
  const panelStatusText = byId("status-text");
  const activeLanes = new Set();
  let hostQueue = Promise.resolve();

  function report(message, state = "ok") {
    const resolved = state === true ? "error" : state === false ? "ok" : state;
    panelStatusText.textContent = message;
    panelStatus.dataset.state = resolved;
  }

  function readJson(key, fallback) {
    try {
      const value = JSON.parse(localStorage.getItem(key));
      return value === null || value === undefined ? fallback : value;
    } catch (_) {
      return fallback;
    }
  }

  function writeJson(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  }

  function readList(key, valid) {
    const list = readJson(key, []);
    return Array.isArray(list) ? list.filter(valid) : [];
  }

  function extensionFolder() {
    if (!cepBridge || typeof cepBridge.getSystemPath !== "function") return "";
    try {
      return decodeURI(cepBridge.getSystemPath("extension") || "")
        .replace(/^file:\/\/\/(?=[A-Za-z]:[\\/])/i, "")
        .replace(/^file:\/\//i, "")
        .replace(/[\\/]+$/, "");
    } catch (_) {
      return "";
    }
  }

  function host(action, args = []) {
    if (!cepBridge || typeof cepBridge.evalScript !== "function") {
      return Promise.reject(new Error("FourthWall could not connect to After Effects."));
    }
    const runNext = () => new Promise((resolve, reject) => {
      const call = "FourthWall.run(" + JSON.stringify(action) + "," + JSON.stringify(args) + ")";
      const root = extensionFolder();
      // Use the installed folder if CEP did not initialize the manifest's host script.
      const load = root
        ? "$.evalFile(new File(" + JSON.stringify(root + "/host/fourthwall.jsx") + "));"
        : "";
      const script = "(function () { try { " +
        "if (typeof FourthWall === 'undefined' || typeof FourthWall.run !== 'function') { " + load + " } " +
        "return " + call + "; } catch (error) { return 'ERR:' + error.toString(); } }());";
      cepBridge.evalScript(script, result => {
        if (typeof result === "string" && result.indexOf("OK:") === 0) {
          resolve(result.slice(3));
        } else {
          reject(new Error(typeof result === "string" && result.indexOf("ERR:") === 0
            ? result.slice(4)
            : "After Effects did not respond. Close and reopen FourthWall."));
        }
      });
    });
    const task = hostQueue.then(runNext);
    hostQueue = task.catch(() => {});
    return task;
  }

  async function perform(button, action, lane = "ae") {
    if (activeLanes.has(lane)) return;
    activeLanes.add(lane);
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    report("Working…", "working");
    try {
      const message = await action();
      report(message || "Done.", "ok");
    } catch (error) {
      report((error && error.message) || String(error), "error");
    } finally {
      activeLanes.delete(lane);
      button.removeAttribute("aria-busy");
      button.disabled = false;
    }
  }

  function bind(id, action, lane = "ae") {
    const button = byId(id);
    button.addEventListener("click", () => perform(button, action, lane));
  }

  window.FourthWallApp = { byId, cepBridge, extensionFolder, host, bind, report, readJson, writeJson };

  // --- Tabs ---
  const tabs = Array.from(document.querySelectorAll('[role="tab"][data-view]'));
  function activateTab(button, moveFocus = false) {
    const view = button.dataset.view;
    tabs.forEach(tab => {
      const selected = tab === button;
      byId(tab.dataset.view).hidden = !selected;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
    });
    if (moveFocus) button.focus();
    if (view === "curves") drawGraph();
  }

  tabs.forEach((button, index) => {
    button.addEventListener("click", () => activateTab(button));
    button.addEventListener("keydown", event => {
      const offsets = { ArrowLeft: -1, ArrowRight: 1, Home: -index, End: tabs.length - 1 - index };
      if (!Object.prototype.hasOwnProperty.call(offsets, event.key)) return;
      event.preventDefault();
      const next = (index + offsets[event.key] + tabs.length) % tabs.length;
      activateTab(tabs[next], true);
    });
  });

  // --- Layers & Timeline Shortcuts ---
  document.querySelectorAll("[data-layer]").forEach(button => {
    button.addEventListener("click", () => perform(button, () =>
      host("create", [button.dataset.layer, byId("parent-layers").checked])));
  });
  document.querySelectorAll("[data-align]").forEach(button => {
    button.addEventListener("click", () => perform(button, () =>
      host("align", [button.dataset.align, byId("align-target").value])));
  });

  bind("clear-disk-cache", () => host("clearDiskCache"));
  bind("new-comp", () => host("newComp"));
  bind("comp-settings", () => host("compSettings"));
  bind("precomp-together", () => host("precomposeLayers", [false]));
  bind("precomp-separate", () => host("precomposeLayers", [true]));
  bind("unprecomp", () => host("unprecompose"));
  bind("sequence-layers", () => host("sequenceLayers"));
  bind("add-tracking", () => host("addTracking"));
  bind("set-overlay", () => host("setOverlay"));
  bind("audio-keyframes", () => host("audioKeyframes"));
  bind("frame-blending", () => host("enableFrameBlending"));
  bind("motion-blur", () => host("enableMotionBlur"));

  // --- Presets ---
  const presetKey = "fourthwall.ffx.v1";
  let presets = readList(presetKey, filePath => typeof filePath === "string" && /\.ffx$/i.test(filePath));
  const presetName = filePath => filePath.split(/[\\/]/).pop().replace(/\.ffx$/i, "");
  const stackEffects = byId("stack-effects");
  const arrangePresets = byId("arrange-presets");
  const presetSearch = byId("preset-search");
  let arrangingPresets = false;
  let draggedPreset = null;
  try { stackEffects.checked = localStorage.getItem("fourthwall.stackEffects") !== "false"; }
  catch (_) { stackEffects.checked = true; }

  function showPresetMode() {
    byId("preset-mode").textContent = stackEffects.checked
      ? "Keep existing effects and text animators."
      : "Clear effects and text animators on selected layers before applying.";
  }

  stackEffects.addEventListener("change", () => {
    try { localStorage.setItem("fourthwall.stackEffects", String(stackEffects.checked)); } catch (_) {}
    showPresetMode();
  });
  showPresetMode();

  function renderPresets(focusPath) {
    const list = byId("preset-list");
    const query = presetSearch.value.trim().toLowerCase();
    const matching = presets.filter(filePath => presetName(filePath).toLowerCase().includes(query));
    arrangePresets.disabled = !arrangingPresets && matching.length < 2;
    arrangePresets.textContent = arrangingPresets ? "Done" : "Arrange";
    arrangePresets.setAttribute("aria-pressed", String(arrangingPresets));
    list.textContent = "";
    if (!matching.length) {
      const empty = document.createElement("p");
      empty.className = "empty-state";
      empty.textContent = presets.length ? "No matching presets." : "Add .ffx files to create one-click shortcuts.";
      list.appendChild(empty);
    }
    function movePreset(from, to) {
      if (from === to || from < 0 || to < 0 || to >= matching.length) return;
      const nextOrder = matching.slice();
      const moved = nextOrder.splice(from, 1)[0];
      nextOrder.splice(to, 0, moved);
      const visiblePaths = new Set(matching);
      let index = 0;
      const next = presets.map(filePath => visiblePaths.has(filePath) ? nextOrder[index++] : filePath);
      try {
        writeJson(presetKey, next);
        presets = next;
        renderPresets(moved);
        report("Moved " + presetName(moved) + ".", "ok");
      } catch (_) {
        report("Could not save the preset order.", "error");
      }
    }
    matching.forEach((filePath, index) => {
      const item = document.createElement("div");
      item.className = "preset-item";
      const apply = document.createElement("button");
      apply.textContent = presetName(filePath);
      apply.title = filePath;
      apply.addEventListener("click", () => {
        if (!arrangingPresets) perform(apply, () =>
          host("applyPreset", [encodeURIComponent(filePath), !stackEffects.checked]));
      });
      const remove = document.createElement("button");
      remove.textContent = "×";
      remove.setAttribute("aria-label", "Remove shortcut for " + presetName(filePath));
      remove.addEventListener("click", () => perform(remove, () => {
        const next = presets.filter(preset => preset !== filePath);
        writeJson(presetKey, next);
        presets = next;
        renderPresets();
        return "Removed preset shortcut.";
      }));
      item.appendChild(apply);
      if (arrangingPresets) {
        item.classList.add("arranging");
        apply.draggable = true;
        apply.addEventListener("dragstart", event => {
          draggedPreset = filePath;
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", presetName(filePath));
        });
        apply.addEventListener("dragend", () => {
          draggedPreset = null;
          list.querySelectorAll(".drop-target").forEach(tile => tile.classList.remove("drop-target"));
        });
        apply.addEventListener("keydown", event => {
          const directions = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -2, ArrowDown: 2 };
          if (!Object.prototype.hasOwnProperty.call(directions, event.key)) return;
          event.preventDefault();
          movePreset(index, index + directions[event.key]);
        });
        item.addEventListener("dragover", event => {
          if (!draggedPreset || draggedPreset === filePath) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          item.classList.add("drop-target");
        });
        item.addEventListener("dragleave", event => {
          if (!item.contains(event.relatedTarget)) item.classList.remove("drop-target");
        });
        item.addEventListener("drop", event => {
          if (!draggedPreset) return;
          event.preventDefault();
          const from = matching.indexOf(draggedPreset);
          draggedPreset = null;
          item.classList.remove("drop-target");
          movePreset(from, index);
        });
      } else {
        item.appendChild(remove);
      }
      list.appendChild(item);
      if (filePath === focusPath) apply.focus();
    });
  }

  arrangePresets.addEventListener("click", () => {
    arrangingPresets = !arrangingPresets;
    renderPresets();
    report(arrangingPresets ? "Drag presets or use the arrow keys on a focused preset." : "Preset order saved.", "ok");
  });
  presetSearch.addEventListener("input", () => renderPresets());
  presetSearch.addEventListener("keydown", event => {
    if (event.key === "Escape" && presetSearch.value) {
      event.preventDefault();
      presetSearch.value = "";
      renderPresets();
    }
  });
  document.addEventListener("keydown", event => {
    if (event.key === "/" && !byId("presets").hidden && document.activeElement.tagName !== "INPUT") {
      event.preventDefault();
      presetSearch.focus();
    }
  });
  bind("add-preset", async () => {
    const result = await host("pickPresets");
    if (!result) return "No presets added.";
    const next = presets.slice();
    const onWindows = /Windows/i.test(navigator.userAgent);
    const pathKey = filePath => onWindows ? filePath.toLowerCase() : filePath;
    const known = new Set(next.map(pathKey));
    result.split("|").map(decodeURIComponent).forEach(filePath => {
      if (!known.has(pathKey(filePath))) {
        next.push(filePath);
        known.add(pathKey(filePath));
      }
    });
    const count = next.length - presets.length;
    if (!count) return "Those presets are already in the list.";
    writeJson(presetKey, next);
    presets = next;
    renderPresets();
    return "Added " + count + (count === 1 ? " shortcut." : " shortcuts.");
  });

  // --- Flow (Cubic Bezier Curve Editor) ---
  const curveKey = "fourthwall.curves.v1";
  const hiddenDefaultsKey = "fourthwall.curves.hiddenDefaults.v1";
  const builtIns = [
    { name: "Ease in & out", points: [0.42, 0, 0.58, 1] },
    { name: "Ease in", points: [0.42, 0, 1, 1] },
    { name: "Ease out", points: [0, 0, 0.58, 1] },
    { name: "Linear", points: [0.33, 0.33, 0.67, 0.67] }
  ];
  let hiddenDefaults = readList(hiddenDefaultsKey, name => typeof name === "string");
  let defaultCurves = builtIns.filter(entry => !hiddenDefaults.includes(entry.name));
  const curveSignature = values => values.map(point => Number(point.toFixed(6))).join("|");
  function validCurve(values) {
    return Array.isArray(values) && values.length === 4 && values.every(Number.isFinite) &&
      values[0] >= 0 && values[0] <= 1 && values[2] >= 0 && values[2] <= 1;
  }
  let saved = readList(curveKey, entry => entry && typeof entry.name === "string" && validCurve(entry.points));
  const knownCurves = new Set(defaultCurves.map(entry => curveSignature(entry.points)));
  const uniqueCurves = saved.filter(entry => {
    const signature = curveSignature(entry.points);
    if (knownCurves.has(signature)) return false;
    knownCurves.add(signature);
    return true;
  });
  if (uniqueCurves.length !== saved.length) {
    saved = uniqueCurves;
    try { writeJson(curveKey, saved); } catch (_) {}
  }
  const lastCurveKey = "fourthwall.curves.last.v1";
  const parsedLast = readJson(lastCurveKey, null);
  const savedLastCurve = validCurve(parsedLast) ? parsedLast.map(point => Number(point.toFixed(6))) : null;
  let points = (savedLastCurve || (defaultCurves[0] || saved[0] || builtIns[0]).points).slice();
  let selectedCurve = -1;
  const easeMode = "both";
  const fields = ["x1", "y1", "x2", "y2"].map(byId);
  const library = byId("curve-library");
  const deleteCurve = byId("delete-curve");
  const graph = byId("graph");
  const pen = graph.getContext("2d");
  const inset = 13;
  let drag = null;

  function removeSelectedCurve() {
    const index = selectedCurve;
    if (index < 0) return;
    try {
      if (index < defaultCurves.length) {
        const next = hiddenDefaults.concat(defaultCurves[index].name);
        writeJson(hiddenDefaultsKey, next);
        hiddenDefaults = next;
        defaultCurves = builtIns.filter(entry => !hiddenDefaults.includes(entry.name));
      } else {
        const next = saved.filter((_, i) => i !== index - defaultCurves.length);
        writeJson(curveKey, next);
        saved = next;
      }
      selectedCurve = -1;
      renderLibrary();
      const nearest = library.children[Math.min(index, library.children.length - 1)];
      (nearest || byId("save-curve")).focus();
      report("Deleted curve.", "ok");
    } catch (_) {
      report("Could not save changes to the curve library.", "error");
    }
  }

  deleteCurve.addEventListener("click", removeSelectedCurve);
  library.addEventListener("contextmenu", event => event.preventDefault());

  function selectCurve(index) {
    selectedCurve = index;
    deleteCurve.disabled = index < 0;
    Array.from(library.children).forEach((tile, i) =>
      tile.setAttribute("aria-pressed", String(i === index)));
  }

  function curveIndex(values) {
    const signature = curveSignature(values);
    return defaultCurves.concat(saved).findIndex(entry => curveSignature(entry.points) === signature);
  }

  function renderLibrary() {
    library.textContent = "";
    defaultCurves.concat(saved).forEach((entry, i) => {
      const tile = document.createElement("button");
      tile.className = "curve-tile";
      tile.title = entry.name;
      tile.setAttribute("aria-label", entry.name);
      const thumbnail = document.createElement("canvas");
      thumbnail.width = 56;
      thumbnail.height = 56;
      thumbnail.setAttribute("aria-hidden", "true");
      const preview = thumbnail.getContext("2d");
      if (preview) {
        const [a, b, c, d] = entry.points;
        const range = curveRange(entry.points);
        const y = value => 51 - 46 * (value - range[0]) / (range[1] - range[0]);
        preview.beginPath();
        preview.moveTo(5, y(0));
        preview.bezierCurveTo(5 + a * 46, y(b), 5 + c * 46, y(d), 51, y(1));
        preview.strokeStyle = "#86d5e1";
        preview.lineWidth = 2.5;
        preview.stroke();
      }
      tile.appendChild(thumbnail);
      tile.addEventListener("click", () => {
        points = entry.points.slice();
        selectCurve(i);
        syncCurve();
      });
      function selectForDeletion(event) {
        event.preventDefault();
        points = entry.points.slice();
        selectCurve(i);
        syncCurve();
        deleteCurve.focus();
      }
      tile.addEventListener("contextmenu", selectForDeletion);
      tile.addEventListener("keydown", event => {
        if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
          selectForDeletion(event);
        } else if (event.key === "Delete" || event.key === "Backspace") {
          event.preventDefault();
          selectCurve(i);
          removeSelectedCurve();
        }
      });
      library.appendChild(tile);
    });
    selectCurve(selectedCurve);
  }

  function curveRange(values) {
    return [Math.min(0, values[1], values[3]), Math.max(1, values[1], values[3])];
  }

  function plotPosition(x, y, width, height, range) {
    return [inset + x * (width - 2 * inset),
      height - inset - (y - range[0]) / (range[1] - range[0]) * (height - 2 * inset)];
  }

  function drawGraph() {
    const width = graph.clientWidth;
    const height = graph.clientHeight;
    if (!width || !height || !pen) return;
    const scale = window.devicePixelRatio || 1;
    const pixelsWide = Math.round(width * scale);
    const pixelsHigh = Math.round(height * scale);
    if (graph.width !== pixelsWide || graph.height !== pixelsHigh) {
      graph.width = pixelsWide;
      graph.height = pixelsHigh;
    }
    pen.setTransform(graph.width / width, 0, 0, graph.height / height, 0, 0);
    pen.clearRect(0, 0, width, height);
    const range = drag ? drag.range : curveRange(points);
    const at = (x, y) => plotPosition(x, y, width, height, range);
    const start = at(0, 0);
    const end = at(1, 1);
    const a = at(points[0], points[1]);
    const b = at(points[2], points[3]);
    pen.beginPath();
    for (let i = 0; i <= 5; i++) {
      const row = range[0] + (range[1] - range[0]) * i / 5;
      pen.moveTo(...at(i / 5, range[0]));
      pen.lineTo(...at(i / 5, range[1]));
      pen.moveTo(...at(0, row));
      pen.lineTo(...at(1, row));
    }
    pen.lineWidth = 1;
    pen.strokeStyle = "#363636";
    pen.stroke();
    if (range[0] < 0 || range[1] > 1) {
      pen.beginPath();
      pen.moveTo(...at(0, 0));
      pen.lineTo(...at(1, 0));
      pen.moveTo(...at(0, 1));
      pen.lineTo(...at(1, 1));
      pen.strokeStyle = "#4c4c4c";
      pen.stroke();
    }
    pen.beginPath();
    pen.moveTo(...start);
    pen.lineTo(...a);
    pen.moveTo(...end);
    pen.lineTo(...b);
    pen.strokeStyle = "#589daf";
    pen.stroke();
    pen.beginPath();
    pen.moveTo(...start);
    pen.bezierCurveTo(...a, ...b, ...end);
    pen.lineWidth = 2;
    pen.strokeStyle = "#edf7f9";
    pen.stroke();
    [a, b].forEach(([x, y], idx) => {
      if (drag && drag.handle === idx * 2) {
        pen.beginPath();
        pen.arc(x, y, 8, 0, 2 * Math.PI);
        pen.strokeStyle = "rgba(134, 213, 225, 0.45)";
        pen.lineWidth = 1.5;
        pen.stroke();
      }
      pen.beginPath();
      pen.arc(x, y, 5, 0, 2 * Math.PI);
      pen.fillStyle = "#86d5e1";
      pen.fill();
    });
  }

  function saveLastCurve(values) {
    try { writeJson(lastCurveKey, values); } catch (_) {}
  }

  function syncCurve() {
    fields.forEach((input, i) => {
      const value = points[i].toFixed(6);
      input.value = value.indexOf("e") >= 0 ? value : value.replace(/(\.\d\d)0+$|0+$/g, "$1");
      input.title = input.getAttribute("aria-label") + " " + input.value;
    });
    saveLastCurve(points);
    drawGraph();
  }

  function readCoordinates() {
    const next = fields.map(input => input.valueAsNumber);
    if (!validCurve(next)) {
      throw new Error("Enter four curve coordinates. X values must be between 0 and 1.");
    }
    return next.map(point => Number(point.toFixed(6)));
  }

  fields.forEach(input => {
    input.addEventListener("input", () => {
      selectCurve(-1);
      try {
        points = readCoordinates();
        saveLastCurve(points);
        drawGraph();
      } catch (_) {
        // Allow partial input while typing.
      }
    });
    input.addEventListener("change", () => {
      try {
        points = readCoordinates();
        selectCurve(curveIndex(points));
        syncCurve();
      } catch (error) {
        report(error.message, "error");
      }
    });
  });

  graph.addEventListener("pointerdown", event => {
    if (drag || event.button !== 0) return;
    const rect = graph.getBoundingClientRect();
    if (rect.width <= inset * 2 || rect.height <= inset * 2) return;
    const range = curveRange(points);
    const distances = [0, 2].map(i => {
      const [x, y] = plotPosition(points[i], points[i + 1], rect.width, rect.height, range);
      return (event.clientX - rect.left - x) ** 2 + (event.clientY - rect.top - y) ** 2;
    });
    drag = {
      handle: distances[0] <= distances[1] ? 0 : 2,
      pointer: event.pointerId,
      range,
      snapshot: points.slice(),
      prevSelected: selectedCurve
    };
    graph.setPointerCapture(event.pointerId);
    moveCurveHandle(event, rect);
  });

  function moveCurveHandle(event, rect) {
    const unit = value => Math.max(0, Math.min(1, value));
    const step = event.shiftKey ? 200 : 100;
    const y = unit((rect.bottom - inset - event.clientY) / (rect.height - 2 * inset));
    points[drag.handle] = Math.round(unit((event.clientX - rect.left - inset) / (rect.width - 2 * inset)) * step) / step;
    points[drag.handle + 1] = Math.round((drag.range[0] + y * (drag.range[1] - drag.range[0])) * step) / step;
    selectCurve(-1);
    syncCurve();
  }

  function endCurveDrag() {
    if (!drag) return;
    drag = null;
    drawGraph();
  }

  graph.addEventListener("pointermove", event => {
    if (drag && drag.pointer === event.pointerId) moveCurveHandle(event, graph.getBoundingClientRect());
  });
  graph.addEventListener("pointerup", endCurveDrag);
  graph.addEventListener("pointercancel", endCurveDrag);
  graph.addEventListener("lostpointercapture", endCurveDrag);
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && drag) {
      points = drag.snapshot;
      selectCurve(drag.prevSelected);
      drag = null;
      syncCurve();
      report("Cancelled curve drag.", "idle");
    }
  });
  window.addEventListener("resize", drawGraph);
  if (typeof ResizeObserver !== "undefined") {
    const graphResize = new ResizeObserver(drawGraph);
    graphResize.observe(graph);
  }

  byId("reverse-curve").addEventListener("click", () => {
    try {
      const [x1, y1, x2, y2] = readCoordinates();
      points = [
        Number((1 - x2).toFixed(6)),
        Number((1 - y2).toFixed(6)),
        Number((1 - x1).toFixed(6)),
        Number((1 - y1).toFixed(6))
      ];
      selectCurve(curveIndex(points));
      syncCurve();
      report("Reversed curve.", "ok");
    } catch (error) {
      report(error.message, "error");
    }
  });
  bind("apply-curve", () => host("applyCurve", readCoordinates().concat(easeMode)));
  bind("read-curve", async () => {
    const values = (await host("readCurve")).split("|").map(Number);
    if (!validCurve(values)) throw new Error("After Effects returned invalid curve values.");
    points = values;
    selectCurve(curveIndex(values));
    syncCurve();
    return "Read the selected keyframes.";
  });
  bind("save-curve", () => {
    const values = readCoordinates();
    const index = curveIndex(values);
    if (index >= 0) {
      points = defaultCurves.concat(saved)[index].points.slice();
      selectCurve(index);
      syncCurve();
      return "Selected the matching curve.";
    }
    const taken = new Set(saved.map(entry => entry.name));
    let number = 1;
    while (taken.has("Saved curve " + number)) number++;
    const next = saved.concat({ name: "Saved curve " + number, points: values });
    writeJson(curveKey, next);
    saved = next;
    selectedCurve = defaultCurves.length + saved.length - 1;
    renderLibrary();
    return "Saved curve.";
  });

  selectedCurve = curveIndex(points);
  renderLibrary();
  syncCurve();
  renderPresets();
  report(cepBridge ? "FourthWall 0.18.0 · Panel loaded" : "Panel preview. Timeline actions require After Effects.", "idle");
})();

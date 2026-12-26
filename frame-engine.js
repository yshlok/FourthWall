"use strict";

function createFrameEngine(node) {
  const fs = node.require("fs");
  const path = node.require("path");
  const os = node.require("os");
  const { spawn } = node.require("child_process");
  const runtime = node.require("process");
  const Buffer = node.Buffer;
  const cpuCount = Math.max(2, (typeof os.cpus === "function" && os.cpus().length) || 4);
  const decodeThreads = String(Math.min(8, cpuCount));
  const runners = new Set();

  function createRunner() {
    let active = null;
    let cancelled = false;
    const runner = {
      isRunning() { return Boolean(active); },
      setKill(kill) { active = { kill }; runners.add(runner); },
      clear() { active = null; runners.delete(runner); },
      isCancelled() { return cancelled; },
      reset() { cancelled = false; },
      cancel() {
        if (!active) return;
        cancelled = true;
        active.kill();
      }
    };
    return runner;
  }

  const defaultRunner = createRunner();

  function commandPath(command) {
    if (path.isAbsolute(command) || command !== "ffmpeg") return command;
    const file = command + (runtime.platform === "win32" ? ".exe" : "");
    const searchPath = runtime.env.Path || runtime.env.PATH || "";
    for (const entry of searchPath.split(path.delimiter)) {
      const directory = entry.replace(/^"|"$/g, "");
      if (!path.isAbsolute(directory)) continue;
      const candidate = path.join(directory, file);
      if (fs.existsSync(candidate)) return candidate;
    }
    throw new Error(command + " was not found on PATH.");
  }

  function installedTools(extension) {
    const data = runtime.env.APPDATA;
    const local = runtime.env.LOCALAPPDATA;
    if (runtime.platform !== "win32") return {};
    const candidates = [];
    if (extension && path.isAbsolute(extension)) candidates.push(path.join(extension, "bin"));
    if (typeof __dirname === "string" && path.isAbsolute(__dirname)) candidates.push(path.join(__dirname, "bin"));
    if (data && path.isAbsolute(data)) {
      candidates.push(path.join(data, "Adobe", "CEP", "extensions", "FourthWall", "bin"));
      candidates.push(path.join(data, "Adobe", "CEP", "extensions", "com.meyro.layerfy.panel", "bin"));
    }
    const ffmpegPaths = Array.from(new Set(candidates)).map(bin => path.join(bin, "ffmpeg.exe"));
    if (local && path.isAbsolute(local)) {
      ffmpegPaths.push(path.join(local, "Flowframes", "FlowframesData", "pkgs", "av", "ffmpeg.exe"));
    }
    let ffmpeg = ffmpegPaths.find(file => fs.existsSync(file));
    if (!ffmpeg) {
      try { ffmpeg = commandPath("ffmpeg"); } catch (_) {}
    }
    return { ffmpeg };
  }

  function run(command, args, onData, onProgress, label = "FFmpeg", cwd, runner = defaultRunner) {
    if (runner.isRunning()) return Promise.reject(new Error("A processing job is already running."));
    runner.reset();
    return new Promise((resolve, reject) => {
      const child = spawn(commandPath(command), args, { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      runner.setKill(() => child.kill());
      let log = "";
      let progress = "";
      let failure;
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", data => { log = (log + data).slice(-4000); });
      child.stdout.on("data", data => {
        try {
          if (onData) onData(data);
          if (onProgress) {
            progress += data.toString();
            const lines = progress.split("\n");
            progress = lines.pop();
            for (const line of lines) {
              const match = /^frame=\s*(\d+)\s*$/.exec(line);
              if (match) onProgress(Number(match[1]));
            }
          }
        } catch (error) {
          failure = error;
          child.kill();
        }
      });
      child.once("error", error => { failure = error; });
      child.once("close", code => {
        runner.clear();
        if (runner.isCancelled()) reject(new Error("Processing cancelled."));
        else if (failure && failure.code === "ENOENT") reject(new Error(label + " was not found."));
        else if (failure) reject(failure);
        else if (code !== 0) {
          const details = log.trim().split(/\r?\n/).slice(-12).join(" ");
          reject(new Error(label + " failed. " + (details || "Exit code " + code + ".")));
        } else resolve();
      });
    });
  }

  function inputArgs(clip, seek) {
    const args = ["-hide_banner", "-loglevel", "error", "-nostdin", "-filter_threads", decodeThreads, "-threads", decodeThreads];
    if (seek && seek.seekSec) args.push("-ss", seek.seekSec);
    return args.concat(["-i", clip.path, "-map", "0:v:0", "-an", "-sn", "-dn"]);
  }

  function trimFrames(clip, seek) {
    const start = seek && seek.seekSec ? 0 : clip.first;
    return "trim=start_frame=" + start + ":end_frame=" + (start + clip.count) + ",setpts=PTS-STARTPTS";
  }

  /** Fast stream-copy PTS scan so trims deep inside long files seek near clip.first without decoding from frame 0. */
  async function resolveSeek(command, clip, runner = defaultRunner, onSeek) {
    if (clip.first < 240 || !/\.(mp4|m4v|mov|mkv|webm|avi)$/i.test(clip.path)) {
      return null;
    }
    if (onSeek) onSeek("Seeking to clip trim…");
    let pending = "";
    let tb = 0;
    const pts = [];
    const limit = clip.first + clip.count + 32;
    const parseLine = line => {
      if (!tb) {
        const match = /^#tb 0:\s*(\d+)\/(\d+)/.exec(line);
        if (match) tb = Number(match[1]) / Number(match[2]);
      }
      if (!/^\s*0,/.test(line)) return;
      const value = Number(line.split(",")[2]);
      if (Number.isFinite(value)) pts.push(value);
    };
    await run(command, [
      "-hide_banner", "-loglevel", "error", "-nostdin",
      "-i", clip.path, "-map", "0:v:0", "-an", "-sn", "-dn",
      "-c:v", "copy", "-frames:v", String(limit),
      "-f", "framehash", "-hash", "crc32", "pipe:1"
    ], chunk => {
      const lines = (pending + chunk.toString()).split("\n");
      pending = lines.pop();
      lines.forEach(parseLine);
    }, null, "FFmpeg", undefined, runner);
    if (pending.trim()) parseLine(pending);
    if (!tb || pts.length <= clip.first) return null;
    pts.sort((a, b) => a - b);
    const midPts = (pts[clip.first - 1] + pts[clip.first]) / 2;
    const relSec = (midPts - pts[0]) * tb;
    if (!Number.isFinite(relSec) || relSec <= 0) return null;
    return { seekSec: relSec.toFixed(6) };
  }

  /** SHA-256 framehash check for exact duplicate detection on constant-frame-rate footage. */
  async function detectExact(command, clip, progress, runner = defaultRunner, onSeek) {
    const seek = await resolveSeek(command, clip, runner, onSeek);
    let pending = "";
    let previousHash = "";
    let total = 0;
    let lastReported = -1;
    const kept = [];
    const maxDrift = Math.min(2500, Math.max(1000, Math.round(500000 / clip.fps)));
    await run(command, inputArgs(clip, seek).concat([
      "-vf", trimFrames(clip, seek), "-c:v", "rawvideo", "-threads", "1", "-fps_mode", "passthrough",
      "-enc_time_base", "1/1000000", "-f", "framehash", "-hash", "sha256", "pipe:1"
    ]), chunk => {
      const lines = (pending + chunk.toString()).split("\n");
      pending = lines.pop();
      for (const line of lines) {
        if (!/^\s*0,/.test(line)) continue;
        const fields = line.split(",");
        const pts = Number(fields[2]);
        const hash = fields[5].trim();
        const expected = total * 1000000 / clip.fps;
        if (!Number.isFinite(pts) || Math.abs(pts - expected) > maxDrift) {
          throw new Error("The video timestamps do not match its declared frame rate. Use constant-frame-rate footage for exact detection.");
        }
        if (hash !== previousHash) kept.push(total);
        previousHash = hash;
        total++;
      }
      if (total !== lastReported) {
        lastReported = total;
        progress(total);
      }
    }, null, "FFmpeg", undefined, runner);
    if (!total || pending.trim()) throw new Error("FFmpeg did not return complete frame fingerprints.");
    return { kept, total };
  }

  /** Choose analysis dimensions preserving aspect ratio as exact multiples of 8 (max 640px longest side). */
  function analysisSize(clip) {
    const srcW = clip.width > 0 ? clip.width : 640;
    const srcH = clip.height > 0 ? clip.height : 360;
    const scale = Math.min(1, 640 / Math.max(srcW, srcH));
    return {
      width: Math.max(16, Math.round((srcW * scale) / 8) * 8),
      height: Math.max(16, Math.round((srcH * scale) / 8) * 8)
    };
  }

  /** Compare two smoothed YUV420p frames using noise-canceling 8x8 signed Luma block shifts, global fade, and 4x4 Chroma shifts. */
  function measureYuvPair(cur, ref, width, height) {
    const yBytes = width * height;
    const cw = width >> 1;
    const ch = height >> 1;
    const bw = width >> 3;
    const bh = height >> 3;
    let maxSigned = 0;
    let maxCombined = 0;
    let activeLo = 0;
    let activeHi = 0;
    let sumSignedAll = 0;
    let sumGlobalSigned = 0;

    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++) {
        let absSum = 0;
        let signedSum = 0;
        const base = by * 8 * width + bx * 8;
        for (let r = 0; r < 8; r++) {
          const idx = base + r * width;
          for (let c = 0; c < 8; c++) {
            const d = cur[idx + c] - ref[idx + c];
            signedSum += d;
            absSum += d < 0 ? -d : d;
          }
        }
        sumGlobalSigned += signedSum;
        const sad = absSum / 64;
        const sgn = (signedSum < 0 ? -signedSum : signedSum) / 64;
        sumSignedAll += sgn;
        const comb = sgn * 0.75 + sad * 0.25;
        if (sgn > maxSigned) maxSigned = sgn;
        if (comb > maxCombined) maxCombined = comb;
        if (sad > 4.0 && sgn > 2.2) activeLo++;
        if (sad > 8.5 && sgn > 5.0) activeHi++;
      }
    }

    let maxChroma = 0;
    const uStart = yBytes;
    const vStart = yBytes + cw * ch;
    for (let by = 0; by + 4 <= ch; by += 4) {
      for (let bx = 0; bx + 4 <= cw; bx += 4) {
        let su = 0;
        let sv = 0;
        const base = by * cw + bx;
        for (let r = 0; r < 4; r++) {
          const row = base + r * cw;
          for (let c = 0; c < 4; c++) {
            su += cur[uStart + row + c] - ref[uStart + row + c];
            sv += cur[vStart + row + c] - ref[vStart + row + c];
          }
        }
        const chDiff = ((su < 0 ? -su : su) + (sv < 0 ? -sv : sv)) / 16;
        if (chDiff > maxChroma) maxChroma = chDiff;
      }
    }

    return {
      maxSigned,
      maxCombined,
      activeLo,
      activeHi,
      frameLumaShift: (sumGlobalSigned < 0 ? -sumGlobalSigned : sumGlobalSigned) / yBytes,
      meanBlockSigned: sumSignedAll / (bw * bh),
      maxChroma
    };
  }

  function sensitivityMultiplier(tolerance) {
    if (tolerance <= 0.5) return 0.72;
    if (tolerance >= 2) return 1.45;
    return 1.15;
  }

  function hasMotion(metrics, estNoise, mult) {
    return (metrics.maxCombined > estNoise * 1.55 * mult &&
            (metrics.activeLo >= 2 || metrics.maxSigned > estNoise * 1.85 * mult)) ||
      (metrics.activeHi >= 1 && metrics.maxSigned > 4.5 * mult) ||
      (metrics.meanBlockSigned > 1.35 * mult && metrics.activeLo >= 10) ||
      (metrics.frameLumaShift > 0.85 * mult) ||
      (metrics.maxChroma > 5.0 * mult);
  }

  /**
   * Adaptive streaming YUV420p duplicate detector:
   * Buffers up to 48 frames once to calibrate the clip's compression noise floor from genuinely quiet
   * transitions, then streams remaining frames in O(1) memory with online quiet-floor refinement.
   */
  async function detect(command, clip, tolerance, progress, runner = defaultRunner, onSeek) {
    if (tolerance === 0) return detectExact(command, clip, progress, runner, onSeek);
    const seek = await resolveSeek(command, clip, runner, onSeek);
    const { width, height } = analysisSize(clip);
    const frameBytes = Math.round(width * height * 1.5);
    const mult = sensitivityMultiplier(tolerance);
    const calLimit = 48;

    let incoming = Buffer.alloc(frameBytes);
    let prev = Buffer.alloc(frameBytes);
    let ref = Buffer.alloc(frameBytes);
    const calFrames = [];
    const calConsec = [];
    const kept = [];
    let estNoise = 1.6;
    let calibrated = false;
    let offset = 0;
    let index = 0;
    let lastReported = -1;

    function flushCalibration() {
      calibrated = true;
      for (let i = 1; i < calFrames.length; i++) {
        calConsec.push(measureYuvPair(calFrames[i], calFrames[i - 1], width, height));
      }
      const quiet = calConsec
        .filter(m => m.meanBlockSigned < 1.15 && m.frameLumaShift < 0.75)
        .map(m => m.maxCombined)
        .sort((a, b) => a - b);
      const p25 = quiet.length ? quiet[Math.floor(quiet.length * 0.25)] : 1.5;
      estNoise = Math.min(3.8, Math.max(1.4, p25 * 1.15));

      kept.push(0);
      let refIdx = 0;
      for (let i = 1; i < calFrames.length; i++) {
        const m = refIdx === i - 1 ? calConsec[i - 1] : measureYuvPair(calFrames[i], calFrames[refIdx], width, height);
        if (hasMotion(m, estNoise, mult)) {
          kept.push(i);
          refIdx = i;
        }
      }
      calFrames[refIdx].copy(ref);
      calFrames[calFrames.length - 1].copy(prev);
      calFrames.length = 0;
      calConsec.length = 0;
    }

    const filter = trimFrames(clip, seek) +
      ",scale=" + width + ":" + height + ":flags=area,gblur=sigma=0.75,format=yuv420p";

    await run(command, inputArgs(clip, seek).concat([
      "-vf", filter, "-c:v", "rawvideo", "-threads", "1", "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:1"
    ]), chunk => {
      let start = 0;
      while (start < chunk.length) {
        const length = Math.min(frameBytes - offset, chunk.length - start);
        chunk.copy(incoming, offset, start, start + length);
        start += length;
        offset += length;
        if (offset !== frameBytes) continue;

        if (!calibrated) {
          calFrames.push(Buffer.from(incoming));
          if (calFrames.length === calLimit) flushCalibration();
        } else {
          const consec = measureYuvPair(incoming, prev, width, height);
          if (consec.meanBlockSigned < 0.85 && consec.frameLumaShift < 0.5 && consec.maxCombined < 3.6) {
            estNoise = Math.min(3.8, Math.max(1.4, estNoise * 0.85 + consec.maxCombined * 1.15 * 0.15));
          }
          const m = measureYuvPair(incoming, ref, width, height);
          if (hasMotion(m, estNoise, mult)) {
            kept.push(index);
            incoming.copy(ref);
          }
          const swap = prev;
          prev = incoming;
          incoming = swap;
        }
        index++;
        offset = 0;
      }
      if (progress && index !== lastReported) {
        lastReported = index;
        progress(index);
      }
    }, null, "FFmpeg", undefined, runner);

    if (!index || offset) throw new Error("FFmpeg did not return a complete video frame.");
    if (!calibrated) flushCalibration();
    return { kept, total: index };
  }

  return {
    detect, installedTools,
    createJob: createRunner,
    signature(file) {
      const stat = fs.statSync(file);
      return stat.size + ":" + stat.mtimeMs;
    },
    cancel(job) {
      if (job && typeof job.cancel === "function") return job.cancel();
      for (const runner of Array.from(runners)) runner.cancel();
    }
  };
}

if (typeof module !== "undefined" && typeof window === "undefined") module.exports = createFrameEngine;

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

  /** Stream decoded rawvideo RGB24 frames of fixed dimensions and invoke onFrame(index, current, previous). */
  async function streamRawFrames(command, clip, seek, width, height, scaleFlags, onFrame, onProgress, runner) {
    const bytes = width * height * 3;
    let current = Buffer.alloc(bytes);
    let previous = Buffer.alloc(bytes);
    let offset = 0;
    let index = 0;
    let lastReported = -1;
    const filter = trimFrames(clip, seek) + ",scale=" + width + ":" + height + ":flags=" + scaleFlags + ",format=rgb24";
    await run(command, inputArgs(clip, seek).concat([
      "-vf", filter, "-c:v", "rawvideo", "-threads", "1", "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:1"
    ]), chunk => {
      let start = 0;
      while (start < chunk.length) {
        const length = Math.min(bytes - offset, chunk.length - start);
        chunk.copy(current, offset, start, start + length);
        start += length;
        offset += length;
        if (offset !== bytes) continue;
        const keepRef = onFrame(index, current, previous);
        if (keepRef) {
          const swap = previous;
          previous = current;
          current = swap;
        }
        index++;
        offset = 0;
      }
      if (onProgress && index !== lastReported) {
        lastReported = index;
        onProgress(index);
      }
    }, null, "FFmpeg", undefined, runner);
    if (!index || offset) throw new Error("FFmpeg did not return a complete video frame.");
    return index;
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

  function hasLocalChange(current, reference, width, height, tolerance) {
    const tile = 8;
    const stride = width * 3;
    const tileBytes = tile * 3;
    const limit = tolerance * tile * tile * 3;
    for (let y = 0; y < height; y += tile) {
      for (let x = 0; x < width; x += tile) {
        let difference = 0;
        const base = y * stride + x * 3;
        for (let row = 0; row < tile; row++) {
          const start = base + row * stride;
          const end = start + tileBytes;
          for (let i = start; i < end; i++) {
            difference += Math.abs(current[i] - reference[i]);
          }
          if (difference > limit) return true;
        }
      }
    }
    return false;
  }

  async function detect(command, clip, tolerance, progress, runner = defaultRunner, onSeek) {
    if (tolerance === 0) return detectExact(command, clip, progress, runner, onSeek);
    const seek = await resolveSeek(command, clip, runner, onSeek);
    const width = 256;
    const height = 144;
    const kept = [];
    const total = await streamRawFrames(command, clip, seek, width, height, "area", (index, current, reference) => {
      if (!index || hasLocalChange(current, reference, width, height, tolerance)) {
        kept.push(index);
        return true;
      }
      return false;
    }, progress, runner);
    return { kept, total };
  }

  function isSceneCut(current, previous, width, height) {
    const pixels = width * height;
    const bytes = pixels * 3;
    const histA = new Uint32Array(64);
    const histB = new Uint32Array(64);
    let sum = 0;
    let changed = 0;
    for (let p = 0; p < bytes; p += 3) {
      const r1 = current[p], g1 = current[p + 1], b1 = current[p + 2];
      const r2 = previous[p], g2 = previous[p + 1], b2 = previous[p + 2];
      const diff = Math.abs(r1 - r2) + Math.abs(g1 - g2) + Math.abs(b1 - b2);
      sum += diff;
      if (diff > 75) changed++;
      histA[((r1 >> 6) << 4) | ((g1 >> 6) << 2) | (b1 >> 6)]++;
      histB[((r2 >> 6) << 4) | ((g2 >> 6) << 2) | (b2 >> 6)]++;
    }
    let histL1 = 0;
    for (let b = 0; b < 64; b++) histL1 += Math.abs(histA[b] - histB[b]);
    const mad = sum / bytes;
    const changedRatio = changed / pixels;
    const histDiff = histL1 / (2 * pixels);
    return (mad >= 62 && changedRatio >= 0.82 && histDiff >= 0.36) ||
      (mad >= 90 && changedRatio >= 0.90);
  }

  async function detectCutsForSplit(command, clip, progress, runner = defaultRunner, onSeek) {
    if (clip.count < 2) return [];
    const seek = await resolveSeek(command, clip, runner, onSeek);
    const width = 128;
    const height = 72;
    const cuts = [];
    await streamRawFrames(command, clip, seek, width, height, "fast_bilinear", (index, current, previous) => {
      if (index > 0 && isSceneCut(current, previous, width, height)) cuts.push(index);
      return true;
    }, progress, runner);
    return cuts;
  }

  return {
    detect, detectCutsForSplit, installedTools,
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

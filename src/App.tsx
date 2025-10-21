import React, { useEffect, useRef, useState } from "react";

// Echo Garden — a webcam‑driven, environment‑responsive prototype for an immersive installation.
// ✳ What it shows
//  - Particles and light trails sprout and swirl toward motion the webcam sees in the room
//  - Palette adapts to the room’s average color/brightness (the environment literally tints the piece)
//  - A soft silhouette glow mirrors the visitor as ambient set‑dressing in projection
//
// ✳ How to use
//  1) Click “Start Camera” and grant permission. Step back ~2–3m so your full upper body fits.
//  2) Wave hands / walk across frame — motion seeds blooms and the field flows toward you.
//  3) Adjust Sensitivity to tune motion detection for your lighting; try Fullscreen for immersion.
//
// No external libs; runs in the browser. Ideal for quick demo on a laptop + projector.

// Utility: clamp number
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

type Particle = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number; // 1..0 fades out
  hue: number; // base hue (in degrees)
};

export default function EchoGardenPrototype() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Offscreen working buffers for frame differencing & downsampling
  const workRef = useRef<HTMLCanvasElement | null>(null);
  const prevRef = useRef<HTMLCanvasElement | null>(null);
  const maskRef = useRef<HTMLCanvasElement | null>(null);

  const rafRef = useRef<number | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [running, setRunning] = useState(false);
  const [sensitivity, setSensitivity] = useState(28); // threshold 0..255
  const [mirror, setMirror] = useState(true);
  const [info, setInfo] = useState("idle");

  const particlesRef = useRef<Particle[]>([]);

  // Start / stop camera
  const startCamera = async () => {
    if (running) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      streamRef.current = stream;
      if (!videoRef.current) return;
      videoRef.current.srcObject = stream;
      await videoRef.current.play();
      setRunning(true);
      setInfo("camera started");
      startLoop();
    } catch (e: any) {
      setInfo("camera error: " + (e?.message || e));
    }
  };

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    setRunning(false);
    setInfo("stopped");
  };

  // Fullscreen toggle
  const goFullscreen = async () => {
    const el = canvasRef.current?.parentElement;
    if (!el) return;
    if (!document.fullscreenElement) {
      await el.requestFullscreen();
    } else {
      await document.exitFullscreen();
    }
  };

  // Core animation loop
  const startLoop = () => {
    const loop = () => {
      step();
      rafRef.current = requestAnimationFrame(loop);
    };
    rafRef.current = requestAnimationFrame(loop);
  };

  // Frame differencing + particle system
  const step = () => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return;

    // Set canvas to video aspect once
    if (canvas.width !== vw || canvas.height !== vh) {
      canvas.width = vw; canvas.height = vh;
      // allocate working buffers
      workRef.current = document.createElement("canvas");
      prevRef.current = document.createElement("canvas");
      maskRef.current = document.createElement("canvas");
      const s = 200; // downsample width for speed
      const scale = s / vw;
      const sw = Math.max(64, Math.floor(vw * scale));
      const sh = Math.max(48, Math.floor(vh * scale));
      [workRef.current, prevRef.current, maskRef.current].forEach((c) => { if (!c) return; c.width = sw; c.height = sh; });
    }

    const work = workRef.current!;
    const prev = prevRef.current!;
    const mask = maskRef.current!;
    const wctx = work.getContext("2d")!;
    const pctx = prev.getContext("2d")!;
    const mctx = mask.getContext("2d")!;

    // Draw current frame downsampled
    wctx.drawImage(video, 0, 0, work.width, work.height);

    const currData = wctx.getImageData(0, 0, work.width, work.height);
    let prevData = pctx.getImageData(0, 0, work.width, work.height);

    const cd = currData.data;
    const pd = prevData.data;

    const maskData = mctx.createImageData(work.width, work.height);
    const md = maskData.data;

    let sumR = 0, sumG = 0, sumB = 0; // avg color
    let diffCount = 0; // motion pixel count
    let cx = 0, cy = 0; // centroid accumulators

    const thresh = sensitivity; // 0..255

    for (let i = 0; i < cd.length; i += 4) {
      const r = cd[i], g = cd[i + 1], b = cd[i + 2];
      const pr = pd[i], pg = pd[i + 1], pb = pd[i + 2];
      const dr = Math.abs(r - pr);
      const dg = Math.abs(g - pg);
      const db = Math.abs(b - pb);
      const d = (dr + dg + db) / 3;

      const idx = i / 4;
      const y = Math.floor(idx / work.width);
      const x = idx - y * work.width;

      sumR += r; sumG += g; sumB += b;

      const on = d > thresh ? 255 : 0;
      md[i] = on; md[i + 1] = on; md[i + 2] = on; md[i + 3] = on ? 200 : 0;
      if (on) { diffCount++; cx += x; cy += y; }

      // copy current -> prev for next frame
      pd[i] = r; pd[i + 1] = g; pd[i + 2] = b; pd[i + 3] = 255;
    }

    // write back prev frame
    pctx.putImageData(prevData, 0, 0);

    // Draw mask for visualization
    mctx.putImageData(maskData, 0, 0);

    const avgR = sumR / (cd.length / 4);
    const avgG = sumG / (cd.length / 4);
    const avgB = sumB / (cd.length / 4);
    const brightness = (avgR + avgG + avgB) / 3 / 255; // 0..1

    // Compute centroid (if any motion)
    let centroid = null as null | { x: number; y: number };
    if (diffCount > 60) { // some motion threshold in downsampled space
      centroid = {
        x: (cx / diffCount) * (canvas.width / work.width),
        y: (cy / diffCount) * (canvas.height / work.height),
      };
    }

    // Prepare display drawing
    // Trail fade instead of full clear for persistence
    ctx.save();
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = `rgba(0, 0, 0, ${mirror ? 0.08 : 0.1})`;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Optional mirrored base video as ghost (very low opacity)
    ctx.globalAlpha = 0.08;
    if (mirror) {
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    if (mirror) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    ctx.globalAlpha = 1;

    // Draw motion glow mask scaled up
    ctx.save();
    if (mirror) { ctx.translate(canvas.width, 0); ctx.scale(-1, 1); }
    ctx.globalAlpha = 0.35;
    ctx.filter = `blur(${clamp(20 * (1 - brightness), 6, 24)}px)`; // darker room => larger glow
    ctx.drawImage(mask, 0, 0, canvas.width, canvas.height);
    ctx.filter = "none";
    ctx.restore();

    // Particle system — palette from avg color, hue from environment
    const avgHue = rgbToH(avgR, avgG, avgB); // 0..360
    // Align interaction with displayed image: if display is mirrored, flip centroid X
    if (mirror && centroid) { centroid.x = canvas.width - centroid.x; }
    spawnParticles(particlesRef.current, centroid, avgHue, canvas.width, canvas.height, diffCount);
    updateAndDrawParticles(ctx, particlesRef.current, centroid, brightness, canvas.width, canvas.height);

    // HUD
    ctx.font = "14px ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto";
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    const hud = `fps ~${estimateFPS()}  |  motion: ${diffCount.toString()}  |  sensitivity: ${thresh}`;
    ctx.fillText(hud, 16, canvas.height - 16);

    ctx.restore();
  };

  // FPS estimator (very rough)
  const fpsTimes = useRef<number[]>([]);
  const estimateFPS = () => {
    const now = performance.now();
    const times = fpsTimes.current;
    times.push(now);
    while (times.length > 0 && times[0] <= now - 1000) times.shift();
    return times.length;
  };

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (streamRef.current) streamRef.current.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return (
    <div className="w-full h-full flex flex-col items-center justify-center gap-3 p-4 bg-black text-white">
      <div className="flex items-center gap-2 flex-wrap">
        <button onClick={startCamera} className="px-4 py-2 rounded-2xl bg-white/10 hover:bg-white/20 transition">Start Camera</button>
        <button onClick={stopCamera} className="px-4 py-2 rounded-2xl bg-white/10 hover:bg-white/20 transition">Stop</button>
        <button onClick={goFullscreen} className="px-4 py-2 rounded-2xl bg-white/10 hover:bg-white/20 transition">Fullscreen</button>
        <label className="px-3 py-2 rounded-2xl bg-white/5 flex items-center gap-2">
          <span>Sensitivity</span>
          <input type="range" min={5} max={60} value={sensitivity} onChange={(e) => setSensitivity(parseInt(e.target.value))} />
        </label>
        <label className="px-3 py-2 rounded-2xl bg-white/5 flex items-center gap-2">
          <input type="checkbox" checked={mirror} onChange={(e) => setMirror(e.target.checked)} /> Mirror
        </label>
        <span className="opacity-70">{info}</span>
      </div>

      <div className="relative w-full max-w-[1200px] aspect-video rounded-3xl overflow-hidden shadow-2xl">
        <canvas ref={canvasRef} className="w-full h-full block" />
        <video ref={videoRef} playsInline muted className="hidden" />
        <div className="absolute left-4 top-4 text-sm opacity-80">
          <p>Move to grow light • Room colors tint the piece • Glow mirrors your silhouette</p>
        </div>
      </div>

      <details className="max-w-3xl w-full opacity-80">
        <summary className="cursor-pointer">What’s happening?</summary>
        <ul className="list-disc pl-5 mt-2 space-y-1 text-sm">
          <li>Downsampled webcam frames are compared to the previous frame (frame differencing) to detect motion.</li>
          <li>A centroid of motion attracts a field of particles; more motion spawns more seeds.</li>
          <li>The average room color sets the palette; ambient brightness modulates blur & trail length.</li>
        </ul>
      </details>
    </div>
  );
}

function spawnParticles(list: Particle[], centroid: {x:number;y:number}|null, hue: number, W: number, H: number, diffCount: number) {
  if (!centroid) return;
  const want = clamp(Math.floor(diffCount / 400), 0, 12); // spawn rate scales with motion
  for (let i = 0; i < want; i++) {
    const angle = Math.random() * Math.PI * 2;
    const speed = 1 + Math.random() * 1.8;
    list.push({
      x: centroid.x + (Math.random() - 0.5) * 80,
      y: centroid.y + (Math.random() - 0.5) * 80,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      life: 1,
      hue: (hue + (Math.random() * 40 - 20) + 360) % 360,
    });
  }
  // keep list bounded
  if (list.length > 2000) list.splice(0, list.length - 2000);
}

function updateAndDrawParticles(ctx: CanvasRenderingContext2D, list: Particle[], centroid: {x:number;y:number}|null, brightness: number, W: number, H: number) {
  const attract = centroid ? 0.015 : 0.0; // attraction strength
  const drag = 0.985; // motion smoothing
  const spread = 0.12 + (1 - brightness) * 0.12; // darker = wider drift

  ctx.save();
  ctx.globalCompositeOperation = "lighter"; // additive glow

  for (let i = list.length - 1; i >= 0; i--) {
    const p = list[i];

    if (centroid) {
      const dx = centroid.x - p.x;
      const dy = centroid.y - p.y;
      p.vx += dx * attract;
      p.vy += dy * attract;
    } else {
      // gentle swirl when no one moves
      p.vx += (Math.random() - 0.5) * 0.05;
      p.vy += (Math.random() - 0.5) * 0.05;
    }

    p.vx = p.vx * drag + (Math.random() - 0.5) * spread;
    p.vy = p.vy * drag + (Math.random() - 0.5) * spread;
    p.x += p.vx;
    p.y += p.vy;

    // bounce edges softly
    if (p.x < 0 || p.x > W) p.vx *= -0.9;
    if (p.y < 0 || p.y > H) p.vy *= -0.9;
    p.x = clamp(p.x, 0, W);
    p.y = clamp(p.y, 0, H);

    // fade — slower in darker rooms for longer trails
    p.life -= 0.008 + brightness * 0.008;
    if (p.life <= 0) { list.splice(i, 1); continue; }

    const radius = 2 + (1 - brightness) * 2.5; // darker room -> larger blooms
    ctx.beginPath();
    const alpha = clamp(p.life * 1.2, 0, 0.9);
    ctx.fillStyle = `hsla(${p.hue}, 85%, ${50 + (1 - brightness) * 20}%, ${alpha})`;
    ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

// Convert RGB to hue (0..360). Lightweight approximation is fine here.
function rgbToH(r: number, g: number, b: number) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0; const d = max - min;
  if (d === 0) h = 0;
  else if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60; if (h < 0) h += 360; return h;
}

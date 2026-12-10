"use client";

import { useEffect, useRef } from "react";
import styles from "./panel-sign-in.module.css";

type Point = readonly [x: number, y: number, spread: number];
type Fold = {
  points: readonly [Point, Point, Point, Point, Point, Point, Point];
  strength: number;
  phase: number;
};

// Two Bézier curves per fold. The third coordinate sets the spread of the strands.
const folds: readonly Fold[] = [
  { points: [[-.16,.56,.04], [.21,1.42,.44], [.30,.63,.34], [.57,.80,.17], [.76,.92,.20], [.96,.65,.23], [1.14,.79,.04]], strength: .50, phase: 2.4 },
  { points: [[-.14,.68,.04], [.19,1.31,.51], [.32,.69,.38], [.55,.52,.19], [.76,.36,.28], [.83,.66,.46], [1.13,-.17,.12]], strength: .97, phase: 0 },
  { points: [[-.12,1.04,.10], [.20,.96,.29], [.36,.52,.19], [.55,.58,.12], [.81,.67,.11], [.90,.08,.29], [1.15,.09,.06]], strength: .74, phase: 1.3 },
  { points: [[-.12,.43,.02], [.12,.47,.15], [.25,.12,.26], [.48,.27,.13], [.66,.42,.15], [.82,.53,.16], [1.12,.04,.03]], strength: .31, phase: 3.8 },
];

const flecks = Array.from({ length: 79 }, (_, index) => ({
  x: (index * .61803398875 + .13) % 1,
  y: (index * .4132335 + .82) % 1,
  radius: .42 + ((index * .38191) % 1) * .76,
  phase: index * 2.399963,
}));

function drawFold(context: CanvasRenderingContext2D, fold: Fold, width: number, height: number, time: number) {
  const { points, strength, phase } = fold;
  const spread = Math.min(height, width * 1.7);
  const swing = Math.sin(time * .25 + phase);
  const travel = Math.cos(time * .15 + phase);
  const strands = width < 600 ? 57 : 92;
  const waves = points.map((_, index) => Math.sin(index * 1.1 + phase + time * .23) * spread);

  for (let line = 0; line < strands; line++) {
    const u = line / (strands - 1);
    const offset = u - .5;
    const glint = Math.exp(-Math.pow((u - .32 - travel * .045) / .078, 2));
    const sheen = Math.exp(-Math.pow((u - .70 + swing * .045) / .16, 2));
    const edge = Math.pow(Math.sin(Math.PI * u), .8);
    const light = (.21 + .57 * glint + .18 * sheen) * edge * strength;
    const gradient = context.createLinearGradient(0, height * .86, width, height * .16);
    gradient.addColorStop(0, `rgba(150,93,46,${light * .46})`);
    gradient.addColorStop(.19, `rgba(240,177,93,${light * .94})`);
    gradient.addColorStop(.43, `rgba(132,82,44,${light * .6})`);
    gradient.addColorStop(.62, `rgba(137,86,47,${light * .56})`);
    gradient.addColorStop(.84, `rgba(252,199,122,${light})`);
    gradient.addColorStop(1, `rgba(191,125,63,${light * .41})`);

    const [start, a, b, middle, c, d, end] = points.map(([x, y, thickness], index) => ({
      x: x * width + offset * spread * thickness * (index >= 4 ? .35 : -.28),
      y: y * height + offset * spread * thickness + waves[index] * (.027 + u * .03),
    }));

    context.strokeStyle = gradient;
    context.lineWidth = line % 13 === 0 ? 1.28 : .84;
    context.beginPath();
    context.moveTo(start.x, start.y);
    context.bezierCurveTo(a.x, a.y, b.x, b.y, middle.x, middle.y);
    context.bezierCurveTo(c.x, c.y, d.x, d.y, end.x, end.y);
    context.stroke();
  }
}

function draw(context: CanvasRenderingContext2D, width: number, height: number, time: number) {
  if (!width || !height) return;
  context.clearRect(0, 0, width, height);
  for (const fold of folds) drawFold(context, fold, width, height, time);

  for (const { x, y, radius, phase } of flecks) {
    const opacity = (.15 + .38 * Math.pow(.5 + Math.sin(time * .52 + phase) * .5, 2))
      * (.35 + Math.abs(x - .5) * 1.3);
    const driftX = Math.sin(time * .19 + phase) * 16;
    const driftY = Math.cos(time * .13 + phase) * 10;
    context.fillStyle = `rgba(244,198,125,${opacity})`;
    context.beginPath();
    context.arc(x * width + driftX, y * height + driftY, radius, 0, Math.PI * 2);
    context.fill();
  }
}

export function GoldBackground() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;

    const target = canvas;
    const paint = context;
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    let width = 0;
    let height = 0;
    let time = 0;
    let frameId = 0;
    let previous: number | undefined;

    function resize() {
      width = target.clientWidth;
      height = target.clientHeight;
      const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
      target.width = Math.round(width * ratio);
      target.height = Math.round(height * ratio);
      paint.setTransform(ratio, 0, 0, ratio, 0, 0);
      draw(paint, width, height, time);
    }

    function frame(timestamp: number) {
      previous ??= timestamp;
      const delta = timestamp - previous;
      if (delta >= 1000 / 45) {
        time += Math.min(delta, 70) / 1000;
        previous = timestamp;
        draw(paint, width, height, time);
      }
      frameId = window.requestAnimationFrame(frame);
    }

    function sync() {
      window.cancelAnimationFrame(frameId);
      previous = undefined;
      if (!preference.matches && !document.hidden) {
        frameId = window.requestAnimationFrame(frame);
      }
    }

    resize();
    sync();
    window.addEventListener("resize", resize, { passive: true });
    document.addEventListener("visibilitychange", sync);
    preference.addEventListener("change", sync);
    return () => {
      window.cancelAnimationFrame(frameId);
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", sync);
      preference.removeEventListener("change", sync);
    };
  }, []);

  return <div className={styles.backdrop} aria-hidden="true"><canvas ref={canvasRef} /></div>;
}

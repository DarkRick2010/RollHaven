// A real CSS 3D cube (six faces, preserve-3d) that is thrown, spins on several axes, falls,
// bounces and stops on the face of the GIVEN result. It never decides the result.
import { useLayoutEffect, useRef } from "preact/hooks";
import { planDie, type FaceName } from "../dice/face3d";
import type { FateDie } from "../dice/fate";

const FACE_TRANSFORM: Record<FaceName, string> = {
  front: "",
  back: "rotateY(180deg)",
  right: "rotateY(90deg)",
  left: "rotateY(-90deg)",
  top: "rotateX(90deg)",
  bottom: "rotateX(-90deg)",
};
const FACE_SYMBOL: Record<FaceName, string> = { front: "+", back: "+", right: "−", left: "−", top: "0", bottom: "0" };
const FACE_CLASS: Record<FaceName, string> = { front: "plus", back: "plus", right: "minus", left: "minus", top: "blank", bottom: "blank" };
const SYMBOL_NAME: Record<FateDie, string> = { 1: "mais", 0: "branco", [-1]: "menos" };

/** Moments of impact as fractions of the duration (first landing + bounces). */
export const IMPACTS = [0.45, 0.7, 0.86, 0.96];

interface Props {
  value: FateDie;
  /** Roll id: drives the deterministic variation, identical on every client. */
  id: string;
  size?: number;
  /** Total animation time in ms. */
  duration: number;
  animate: boolean;
  /** How high above its resting place the die starts (px), for the "above" throw. */
  throwHeight?: number;
  /**
   * "above": falls from above its slot (needs free space above — the panel).
   * "toward": falls toward the table, starting larger and settling with bounces, entirely inside its
   * own slot (the notification popover is sized exactly to the card, with no empty strip above it).
   */
  throw?: "above" | "toward";
  /** The throw starts (animation running). */
  onStart?(): void;
  /** Each time the die hits the table; `last` = final touch before it rests (settle sound). */
  onImpact?(index: number, last: boolean): void;
  onDone?(): void;
}

export function Die3D({ value, id, size = 56, duration, animate, throwHeight, throw: throwMode = "above", onStart, onImpact, onDone }: Props) {
  const pos = useRef<HTMLDivElement>(null);
  const cube = useRef<HTMLDivElement>(null);
  const shadow = useRef<HTMLDivElement>(null);
  const plan = planDie(value, id);
  const endRot = `rotateX(${plan.end.x}deg) rotateY(${plan.end.y}deg) rotateZ(${plan.end.z}deg)`;
  const half = size / 2;

  // Layout effect: starts right after mount. A plain effect waits for a painted frame (or two
  // throttled timers), which a hidden/0×0 notification frame may not get for a while.
  useLayoutEffect(() => {
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const canAnimate = animate && !reduced && typeof pos.current?.animate === "function";
    if (!canAnimate) {
      onDone?.();
      return;
    }
    const h = throwHeight ?? size * 2.6;
    const b = plan.bounces;
    const towardFrames: Keyframe[] = [
      { offset: 0, transform: `translate(${plan.driftX * 0.25}px, -3px)`, scale: "1.5", opacity: 0 },
      { offset: 0.08, opacity: 1 },
      { offset: IMPACTS[0], transform: "translate(0px, 0px)", scale: "1", easing: "cubic-bezier(.5,0,.8,.6)" },
      { offset: 0.58, scale: "1.12", easing: "cubic-bezier(.2,.6,.4,1)" },
      { offset: IMPACTS[1], scale: "1", easing: "cubic-bezier(.5,0,.8,.6)" },
      { offset: 0.78, scale: "1.045" },
      { offset: IMPACTS[2], scale: "1" },
      ...(b > 2 ? [{ offset: 0.91, scale: "1.015" }, { offset: IMPACTS[3], scale: "1" }] : []),
      { offset: 1, transform: "translate(0px, 0px)", scale: "1", opacity: 1 },
    ];
    const aboveFrames: Keyframe[] = [
      { offset: 0, transform: `translate(${plan.driftX + size}px, ${-h}px)`, opacity: 0 },
      { offset: 0.06, opacity: 1 },
      { offset: IMPACTS[0], transform: "translate(0px, 0px)", easing: "cubic-bezier(.2,.6,.4,1)" },
      { offset: 0.58, transform: `translate(${-plan.driftX * 0.2}px, ${-size * 0.45}px)`, easing: "cubic-bezier(.5,0,.8,.6)" },
      { offset: IMPACTS[1], transform: "translate(0px, 0px)", easing: "cubic-bezier(.2,.6,.4,1)" },
      { offset: 0.78, transform: `translate(0px, ${-size * 0.18}px)`, easing: "cubic-bezier(.5,0,.8,.6)" },
      { offset: IMPACTS[2], transform: "translate(0px, 0px)" },
      ...(b > 2 ? [{ offset: 0.91, transform: `translate(0px, ${-size * 0.06}px)` }, { offset: IMPACTS[3], transform: "translate(0px, 0px)" }] : []),
      { offset: 1, transform: "translate(0px, 0px)", opacity: 1 },
    ];
    const spin = cube.current!.animate(
      [{ transform: "rotateX(-25deg) rotateY(35deg) rotateZ(0deg)" }, { transform: endRot }],
      { duration: duration * 0.92, easing: "cubic-bezier(.15,.55,.25,1)", fill: "forwards" },
    );
    const move = pos.current!.animate(throwMode === "toward" ? towardFrames : aboveFrames, { duration, fill: "forwards" });
    const shade = shadow.current?.animate(
      [
        { offset: 0, transform: "scale(0.3)", opacity: 0 },
        { offset: IMPACTS[0], transform: "scale(1)", opacity: 0.55 },
        { offset: 0.58, transform: "scale(0.75)", opacity: 0.35 },
        { offset: IMPACTS[1], transform: "scale(1)", opacity: 0.55 },
        { offset: 1, transform: "scale(1)", opacity: 0.5 },
      ],
      { duration, fill: "forwards" },
    );
    onStart?.();
    const timers = (onImpact ? IMPACTS.slice(0, b + 1) : []).map((f, i) => setTimeout(() => onImpact!(i, i === b), f * duration));
    // `finished` only resolves on a rendered frame (not while the frame/tab is hidden), so a timer
    // with the same duration is a fallback; whichever comes first reveals the result, once.
    // finish() first: if frames never ran, the die would otherwise stay on its first keyframe
    // (opacity 0) — an invisible die next to the revealed result.
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      for (const a of [spin, move, shade]) a?.finish();
      onDone?.();
    };
    move.finished.then(finish, () => {});
    const fallback = setTimeout(finish, duration + 60);
    return () => {
      done = true;
      clearTimeout(fallback);
      timers.forEach(clearTimeout);
      spin.cancel();
      move.cancel();
    };
    // Each roll mounts its own Die3D (keyed by id), so this runs once per roll.
  }, []);

  return (
    <div class="die3d-stage" style={{ width: `${size}px`, height: `${size}px`, "--half": `${half}px` }} role="img" aria-label={`dado ${SYMBOL_NAME[value]}`}>
      <div class="die3d-shadow" ref={shadow} />
      <div class="die3d-pos" ref={pos}>
        <div class="die3d-cube" ref={cube} style={{ transform: endRot }}>
          {(Object.keys(FACE_TRANSFORM) as FaceName[]).map((f) => (
            <div key={f} class={`die3d-face ${FACE_CLASS[f]}`} style={{ transform: `${FACE_TRANSFORM[f]} translateZ(${half}px)` }} aria-hidden="true">
              <span>{FACE_SYMBOL[f]}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

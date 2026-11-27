import { MAX_DELTA_TIME_SEC } from '../../constants.js';
import { startVisibleAnimation } from '../../visibility.js';

/** @internal */
export interface GameLoopCallbacks {
  update: (dt: number) => void;
  render: (ctx: CanvasRenderingContext2D) => void;
  isIdle?: () => boolean;
}

/** @internal */
export interface GameLoop {
  stop: () => void;
  /** Draw the current state now, without advancing it: resizing a canvas
   *  clears it, and the next frame would otherwise paint it blank. */
  redraw: () => void;
  wake: () => void;
}

export function startGameLoop(canvas: HTMLCanvasElement, callbacks: GameLoopCallbacks): GameLoop {
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  const viewport = canvas.parentElement ?? canvas;

  let lastTime: number | undefined;
  let stopped = false;
  let wake = () => {};
  const stopAnimation = startVisibleAnimation(
    (time, resumed) => {
      const dt =
        resumed || lastTime === undefined
          ? 0
          : Math.min((time - lastTime) / 1000, MAX_DELTA_TIME_SEC);
      lastTime = time;
      callbacks.update(dt);
      ctx.imageSmoothingEnabled = false;
      callbacks.render(ctx);
    },
    {
      element: viewport,
      idle: callbacks.isIdle,
      subscribeWake: (notify) => {
        wake = notify;
        return () => {
          wake = () => {};
        };
      },
    },
  );

  return {
    wake: () => wake(),
    stop: () => {
      stopped = true;
      stopAnimation();
    },
    redraw: () => {
      if (stopped || document.hidden || canvas.width === 0 || canvas.height === 0) return;
      const rect = viewport.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      ctx.imageSmoothingEnabled = false;
      callbacks.render(ctx);
    },
  };
}

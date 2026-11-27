import { VISIBLE_MAX_FPS } from './constants.js';

/** Observe both tab visibility and a collapsed host (including sidebar iframes). */
export function observeVisibility(
  change: (visible: boolean) => void,
  element?: Element,
): () => void {
  const target = element ?? document.documentElement;
  let previous: boolean | undefined;
  const check = () => {
    const rect = target.getBoundingClientRect();
    const visible = !document.hidden && rect.width > 0 && rect.height > 0;
    if (visible !== previous) {
      previous = visible;
      change(visible);
    }
  };
  const observer = new ResizeObserver(check);
  observer.observe(target);
  document.addEventListener('visibilitychange', check);
  check();
  return () => {
    observer.disconnect();
    document.removeEventListener('visibilitychange', check);
  };
}

/** No scheduled work while hidden; timeouts avoid even requesting display-rate rAFs. */
export function startVisibleAnimation(
  frame: (time: number, resumed: boolean) => void,
  options: {
    element?: Element;
    idle?: () => boolean;
    fps?: number;
    subscribeWake?: (wake: () => void) => () => void;
  } = {},
): () => void {
  let raf: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let visible = false;
  let resumed = true;
  let activeUntil = 0;
  let lastFrame = -Infinity;
  let waitingIdle = false;
  const cancel = () => {
    if (raf !== undefined) cancelAnimationFrame(raf);
    clearTimeout(timer);
    raf = undefined;
    timer = undefined;
  };
  const tick = (time: number) => {
    raf = undefined;
    if (!visible) return;
    lastFrame = time;
    frame(time, resumed);
    resumed = false;
    if (!visible) return;
    waitingIdle = performance.now() >= activeUntil && !!options.idle?.();
    const period = waitingIdle ? 1000 : 1000 / (options.fps ?? VISIBLE_MAX_FPS);
    timer = setTimeout(
      () => {
        timer = undefined;
        raf = requestAnimationFrame(tick);
      },
      Math.max(0, period - (performance.now() - time)),
    );
  };
  const unobserve = observeVisibility((next) => {
    visible = next;
    cancel();
    if (visible) {
      resumed = true;
      raf = requestAnimationFrame(tick);
    }
  }, options.element);
  const unsubscribeWake = options.subscribeWake?.(() => {
    if (!visible) return;
    activeUntil = performance.now() + 1000;
    if (!waitingIdle) return; // Keep an already active frame's cap.
    waitingIdle = false;
    cancel();
    const delay = 1000 / (options.fps ?? VISIBLE_MAX_FPS) - (performance.now() - lastFrame);
    if (delay <= 0) raf = requestAnimationFrame(tick);
    else
      timer = setTimeout(() => {
        timer = undefined;
        raf = requestAnimationFrame(tick);
      }, delay);
  });
  return () => {
    unsubscribeWake?.();
    visible = false;
    cancel();
    unobserve();
  };
}

/** Poll only while someone can see the panel; refresh immediately on return. */
export function startVisibleInterval(callback: () => void, ms: number): () => void {
  let interval: ReturnType<typeof setInterval> | undefined;
  const unobserve = observeVisibility((visible) => {
    clearInterval(interval);
    interval = undefined;
    if (visible) {
      callback();
      interval = setInterval(callback, ms);
    }
  });
  return () => {
    clearInterval(interval);
    unobserve();
  };
}

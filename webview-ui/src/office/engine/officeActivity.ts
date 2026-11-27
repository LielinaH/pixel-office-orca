import { transport } from '../../transport/index.js';

/** Wake on incoming state and camera input, including imperative pan mutations. */
export function observeOfficeActivity(canvas: HTMLCanvasElement, wake: () => void): () => void {
  const unsubscribe = transport.onMessage(wake);
  const events = [
    'mousemove',
    'mousedown',
    'mouseup',
    'click',
    'wheel',
    'touchstart',
    'touchmove',
    'touchend',
  ];
  for (const event of events) canvas.addEventListener(event, wake, { passive: true });
  return () => {
    unsubscribe();
    for (const event of events) canvas.removeEventListener(event, wake);
  };
}

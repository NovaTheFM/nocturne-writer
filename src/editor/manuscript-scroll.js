export function bindManuscriptWheel(scroll, signal) {
  const window = scroll.ownerDocument.defaultView;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  scroll.classList.add('manuscript-scroll');
  let frame = 0, target = 0, position = 0, written = 0, velocity = 0, previous = 0;
  const interrupt = () => {
    window.cancelAnimationFrame(frame);
    frame = 0;
  };
  const tick = now => {
    frame = 0;
    if (Math.abs(scroll.scrollTop - written) > 1) return;
    const dt = Math.min(40, Math.max(1, now - previous)) / 1000;
    previous = now;
    // A critically damped spring carries velocity through consecutive wheel steps.
    const speed = 30;
    const distance = position - target;
    const acceleration = velocity + speed * distance;
    const decay = Math.exp(-speed * dt);
    position = target + (distance + acceleration * dt) * decay;
    velocity = (velocity - speed * acceleration * dt) * decay;
    if (Math.abs(position - target) < .5 && Math.abs(velocity) < 12) position = target;
    if (Math.abs(position - written) >= .5 || position === target) {
      scroll.scrollTo({ top: position, behavior: 'instant' });
      written = scroll.scrollTop;
    }
    if (position !== target) frame = window.requestAnimationFrame(tick);
  };
  scroll.addEventListener('pointerdown', interrupt, { passive: true, signal });
  scroll.ownerDocument.addEventListener('keydown', interrupt, { capture: true, signal });
  reducedMotion.addEventListener('change', interrupt, { signal });
  signal.addEventListener('abort', () => {
    interrupt();
    scroll.classList.remove('manuscript-scroll');
  }, { once: true });
  scroll.addEventListener('wheel', event => {
    const { deltaMode, deltaY, deltaX, wheelDeltaY } = event;
    if (event.defaultPrevented || !event.cancelable || reducedMotion.matches) return;
    // Leave fine-grained trackpad input and its native momentum on the compositor.
    const detent = deltaMode !== 0 || (Math.abs(deltaY) >= 45 && Number.isInteger(deltaY)
      && (!wheelDeltaY || wheelDeltaY % 120 === 0));
    if (!detent || !deltaY || deltaX || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.buttons) {
      interrupt();
      return;
    }
    for (let element = event.target; element && element !== scroll; element = element.parentElement) {
      if (element.matches?.('select, textarea') || (element.scrollHeight > element.clientHeight
        && /^(auto|scroll)$/.test(getComputedStyle(element).overflowY))) return;
    }
    const top = scroll.scrollTop;
    const unit = deltaMode === 1 ? 20 : deltaMode === 2 ? scroll.clientHeight : 1;
    if (frame && Math.abs(top - written) > 1) interrupt();
    const next = Math.max(0, Math.min(scroll.scrollHeight - scroll.clientHeight, (frame ? target : top) + deltaY * unit));
    if (next === top && !frame) return;
    event.preventDefault();
    target = next;
    if (frame) return;
    position = written = top;
    velocity = 0;
    previous = window.performance.now();
    frame = window.requestAnimationFrame(tick);
  }, { passive: false, signal });
}

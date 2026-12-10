function bindNativeScrollbar(scroll, window, signal) {
  if (!window.CSS.supports('scrollbar-width: thin') || !window.CSS.supports('selector(::-webkit-scrollbar)')) return;
  const desktop = window.matchMedia('(min-width: 901px) and (pointer: fine)');
  let originalWidth = 0;
  const measure = () => {
    if (!desktop.matches) return;
    const nativeWidth = scroll.offsetWidth - scroll.clientWidth;
    const delta = scroll.scrollHeight > scroll.clientHeight ? nativeWidth - originalWidth : 0;
    const value = `${delta}px`;
    if (scroll.style.getPropertyValue('--manuscript-scrollbar-delta') !== value) {
      scroll.style.setProperty('--manuscript-scrollbar-delta', value);
    }
  };
  const update = () => {
    if (desktop.matches) {
      originalWidth = parseFloat(window.getComputedStyle(scroll, '::-webkit-scrollbar').width) || 0;
    }
    scroll.classList.toggle('manuscript-native-scrollbar', desktop.matches);
    measure();
  };
  update();
  const resize = new window.ResizeObserver(measure);
  resize.observe(scroll);
  desktop.addEventListener('change', update, { signal });
  signal.addEventListener('abort', () => {
    resize.disconnect();
    scroll.classList.remove('manuscript-native-scrollbar');
    scroll.style.removeProperty('--manuscript-scrollbar-delta');
  }, { once: true });
}

export function bindManuscriptWheel(scroll, signal) {
  const window = scroll.ownerDocument.defaultView;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  scroll.classList.add('manuscript-scroll');
  bindNativeScrollbar(scroll, window, signal);
  let frame = 0, target = 0, position = 0, written = 0, velocity = 0, previous = 0, limit = 0;
  const scrollPixel = () => 1 / Math.min(1, window.devicePixelRatio || 1);
  const interrupt = () => {
    window.cancelAnimationFrame(frame);
    frame = 0;
  };
  const tick = now => {
    frame = 0;
    if (Math.abs(scroll.scrollTop - written) > scrollPixel()) return;
    const dt = Math.min(40, Math.max(1, now - previous)) / 1000;
    previous = now;
    // A critically damped spring carries velocity through consecutive wheel steps.
    const speed = 30;
    const distance = position - target;
    const acceleration = velocity + speed * distance;
    const decay = Math.exp(-speed * dt);
    position = target + (distance + acceleration * dt) * decay;
    velocity = (velocity - speed * acceleration * dt) * decay;
    const clamped = Math.max(0, Math.min(limit, position));
    if (clamped !== position) {
      position = clamped;
      velocity = 0;
    }
    if (Math.abs(position - target) < .5 && Math.abs(velocity) < 12) position = target;
    if (Math.abs(position - written) >= .5 || position === target) {
      scroll.scrollTo({ top: position, behavior: 'instant' });
      written = position;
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
    if (frame && Math.abs(top - written) > scrollPixel()) interrupt();
    limit = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
    const next = Math.max(0, Math.min(limit, (frame ? target : top) + deltaY * unit));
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

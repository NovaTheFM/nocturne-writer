"use strict";

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const icon = name => `<i class="icon i-${name}" aria-hidden="true"></i>`;
const miniButton = (action, label, name) => `<button type="button" class="button" data-act="${action}">${icon(name)}${label}</button>`;
const toolButton = (action, label, name, attr = "") => `<button type="button" class="canvas-tool" data-act="${action}" aria-label="${label}" title="${label}" ${attr}>${icon(name)}</button>`;
const label = (name = "Ночной архив", symbol = "layer") => `<div class="canvas-label">${icon(symbol)}${name}</div>`;
const heading = (title, symbol = "group") => `<div class="folder-heading">${icon(symbol)}<strong>${title}</strong></div>`;
const card = (title, note, tag = "Запись", symbol = "file", extra = "") => `<div class="canvas-card ${extra}"><span class="card-tag">${icon(symbol)}${tag}</span><strong>${title}</strong>${note ? `<span class="card-note">${note}</span>` : ""}</div>`;
const options = [
  { key: "grid", name: "Точечная сетка", icon: "more", initial: true },
  { key: "align", name: "Выравнивание", icon: "grid", initial: false },
  { key: "magnet", name: "Магнит", icon: "magnet", initial: false },
];

function makeScene(variant, controller) {
  const stage = variant.querySelector(".scene");
  const controls = variant.querySelector(".variant-controls");
  const signal = controller.signal;
  const find = selector => variant.querySelector(selector);
  const on = (element, event, fn) => element.addEventListener(event, fn, { signal });
  const act = (name, handler) => variant.querySelectorAll(`[data-act="${name}"]`).forEach(element => on(element, "click", handler));
  const later = (handler, ms) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      if (!signal.aborted) handler();
    }, ms);
    const cancel = () => clearTimeout(timer);
    signal.addEventListener("abort", cancel, { once: true });
    return () => {
      cancel();
      signal.removeEventListener("abort", cancel);
    };
  };
  return { stage, controls, find, on, act, later, after: variant.classList.contains("after"), signal };
}

function pointerDrag(on, element, start, { ignore = "", threshold = 2 } = {}) {
  let drag;
  on(element, "pointerdown", event => {
    if (drag || !event.isPrimary || event.button !== 0 || (ignore && event.target.closest(ignore))) return;
    const update = start(event);
    if (!update) return;
    if (event.pointerType === "mouse") event.preventDefault();
    element.setPointerCapture(event.pointerId);
    drag = { update, id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
  });
  on(element, "pointermove", event => {
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < threshold) return;
    drag.moved = true;
    drag.update.move(dx, dy, event);
  });
  const finish = event => {
    if (drag?.id !== event.pointerId) return;
    const previous = drag;
    drag = null;
    previous.update.end(event.type !== "pointerup", previous.moved);
  };
  on(element, "pointerup", finish);
  on(element, "pointercancel", finish);
  on(element, "lostpointercapture", finish);
}

function searchDemo({ stage, controls, after, find, on, act, later }) {
  stage.classList.add("search-scene", "dotted");
  stage.innerHTML = `${label()}
    <div class="search-world">
      ${card("Мира Рейн", "Картограф северного залива", "Персонаж", "user")}
      ${card("Старый маяк", "", "Локация", "pin", "search-location")}
      <div class="search-folder">
        ${heading("Дело маяка", "folder")}
        <div class="search-body">
          <div class="search-minis" aria-hidden="true"><span>${icon("file")}</span><span>${icon("pin")}</span><span>${icon("file")}</span></div>
          <div class="search-items" aria-hidden="true">
            <div>Схема причала</div><div>Письмо Миры</div><div>Группа «Улики»</div><div class="result-row" tabindex="-1">След на воде</div><div>Запись дозорного</div><div>Заметки</div>
          </div>
        </div>
      </div>
    </div>
    ${after ? '<div class="search-path" aria-hidden="true">Дело маяка › Улики › След на воде</div>' : ""}
    <span class="search-status" role="status"></span>`;
  controls.innerHTML = miniButton("find", "Найти «След на воде»", "search");
  const world = find(".search-world");
  const items = find(".search-items");
  const path = find(".search-path");
  const status = find(".search-status");
  let tasks = [];
  function cancel() {
    tasks.forEach(stop => stop());
    tasks = [];
  }
  function reset() {
    cancel();
    stage.classList.add("is-resetting");
    stage.classList.remove("is-expanded", "is-scrolled", "is-centered", "has-result", "is-grabbing");
    world.style.transform = "";
    items.setAttribute("aria-hidden", "true");
    if (path) path.setAttribute("aria-hidden", "true");
    status.textContent = "";
    stage.getBoundingClientRect();
    stage.classList.remove("is-resetting");
  }
  function reveal(focus) {
    items.setAttribute("aria-hidden", "false");
    if (path) path.setAttribute("aria-hidden", "false");
    stage.classList.add("has-result");
    status.textContent = "Найдено: След на воде";
    if (focus && document.activeElement === find("[data-act=find]")) find(".result-row").focus({ preventScroll: true });
  }
  function run(focus = false) {
    reset();
    stage.classList.add("is-expanded");
    if (reducedMotion.matches) {
      stage.classList.add("is-scrolled", "is-centered");
      reveal(focus);
    } else if (after) {
      stage.classList.add("is-scrolled", "is-centered");
      tasks.push(later(() => reveal(focus), 410));
    } else {
      tasks.push(later(() => stage.classList.add("is-scrolled"), 315));
      tasks.push(later(() => stage.classList.add("is-centered"), 490));
      tasks.push(later(() => reveal(focus), 845));
    }
  }
  pointerDrag(on, stage, () => {
    const matrix = new DOMMatrixReadOnly(getComputedStyle(world).transform);
    return {
      move(dx, dy) {
        if (!stage.classList.contains("is-grabbing")) {
          cancel();
          stage.classList.add("is-grabbing");
        }
        world.style.transform = `translate(${matrix.m41 + dx}px, ${matrix.m42 + dy}px)`;
      },
      end() { stage.classList.remove("is-grabbing"); },
    };
  });
  act("find", () => run(true));
  return { run, reset };
}

function hierarchyDemo({ stage, controls, after, find, act }) {
  stage.classList.add("dotted");
  stage.innerHTML = `${label()}<div class="hierarchy-layout">
    <div class="group-frame">${heading("Северный залив")}
      ${card("Старый маяк", "Граница между сушей и туманом", "Локация", "pin")}
      <div class="group-frame nested">${heading("Дозорные")}
        ${card("Мира Рейн", "Картограф", "Персонаж", "user")}
      </div>
    </div>
    <div class="folder-frame">
      <button type="button" class="folder-heading" data-act="folder" aria-expanded="false">${icon("folder")}<strong>Дело маяка</strong>${icon("down")}</button>
      <div class="folder-minis" aria-hidden="true"><span>${icon("file")}</span><span>${icon("file")}</span><span>${icon("pin")}</span>${after ? '<small class="folder-minis-count">3 объекта</small>' : ""}</div>
      <div class="folder-content" inert><div>
        ${card("След на воде", "")}
        ${card("Письмо Миры", "")}
        ${card("Причал", "", "Локация", "pin")}
      </div></div>
    </div>
  </div>`;
  controls.innerHTML = miniButton("toggle", "Раскрыть папку", "folder");
  const folder = find(".folder-frame");
  const control = find("[data-act=toggle]");
  function set(open) {
    folder.classList.toggle("is-open", open);
    find(".folder-content").inert = !open;
    find("[data-act=folder]").setAttribute("aria-expanded", String(open));
    control.innerHTML = `${icon("folder")}${open ? "Свернуть папку" : "Раскрыть папку"}`;
  }
  const run = () => set(!folder.classList.contains("is-open"));
  act("folder", run);
  act("toggle", run);
  return { run, reset: () => set(false), state: () => folder.classList.contains("is-open") };
}

function dragDemo({ stage, controls, find, on, act, later, after }) {
  stage.classList.add("dotted");
  stage.innerHTML = `${label()}<div class="drag-layout">
    <div class="drag-source">
      <button type="button" class="canvas-card drag-card" aria-label="След на воде, карточка для переноса"><span class="card-tag">${icon("file")}Запись</span><strong>След на воде</strong><span class="card-note">Улика из журнала дозора</span></button>
      <button type="button" class="size-handle" inert aria-label="Потянуть угол карточки"></button>
      ${after ? '<output class="size-indicator" hidden></output>' : ""}
    </div>
    <div class="folder-frame drop-bin">${heading("Дело маяка", "folder")}
      <div class="drop-slot"></div><div class="drop-line"></div>
      ${card("Схема причала", "", "Запись", "file", "existing-card")}
    </div>
  </div>`;
  controls.innerHTML = miniButton("drag", "Перенести карточку", "move") + miniButton("resize", "Изменить размер", "expand");
  const layout = find(".drag-layout");
  const source = find(".drag-source");
  const moving = find(".drag-card");
  const handle = find(".size-handle");
  const sizeText = find(".size-indicator");
  const folder = find(".drop-bin");
  const slot = find(".drop-slot");
  const existing = find(".existing-card");
  let stopDemo = () => {};
  let selected = false;
  let insertLast = false;
  let width;
  let height;
  function selectedState(value) {
    selected = value;
    moving.classList.toggle("is-selected", value);
    handle.inert = !value;
  }
  function size(nextWidth, nextHeight) {
    const maxWidth = Math.max(100, stage.clientWidth - source.offsetLeft - 18);
    width = Math.round(clamp(nextWidth, 88, maxWidth));
    height = Math.round(clamp(nextHeight, 73, 158));
    moving.style.width = `${width}px`;
    moving.style.height = `${height}px`;
    handle.style.left = `${width - 12}px`;
    handle.style.top = `${height + 1}px`;
    if (sizeText) sizeText.textContent = `${width} × ${height}`;
  }
  function reset() {
    stopDemo();
    layout.classList.remove("is-over", "is-landed");
    setInsertion(false);
    moving.classList.remove("is-dragging");
    moving.style.cssText = "";
    handle.style.cssText = "";
    if (sizeText) sizeText.hidden = true;
    selectedState(false);
  }
  function move(x, y) {
    moving.style.transform = `translate(${x}px, ${y}px)`;
  }
  function setInsertion(last) {
    insertLast = last;
    layout.classList.toggle("insert-last", last);
    const y = last ? existing.offsetTop + existing.offsetHeight + 8 : 45;
    layout.style.setProperty("--insert-y", `${y}px`);
  }
  function land() {
    const box = folder.getBoundingClientRect();
    const start = source.getBoundingClientRect();
    const finalWidth = Math.max(60, slot.offsetWidth);
    moving.style.width = `${finalWidth}px`;
    moving.style.height = "";
    layout.style.setProperty("--drop-shift", `${moving.offsetHeight + 8}px`);
    layout.classList.add("is-landed");
    layout.classList.remove("is-over");
    selectedState(false);
    const top = insertLast ? existing.offsetTop + existing.offsetHeight + 8 : 45;
    move(box.left + slot.offsetLeft - start.left, box.top + top - start.top - 13);
  }
  function run() {
    reset();
    if (reducedMotion.matches) {
      land();
      return;
    }
    const previous = slot.getBoundingClientRect();
    const start = source.getBoundingClientRect();
    stage.getBoundingClientRect();
    move(previous.left - start.left + 4, previous.top - start.top - 17);
    layout.classList.add("is-over");
    stopDemo = later(land, 730);
  }
  function resize() {
    reset();
    selectedState(true);
    size(moving.offsetWidth, moving.offsetHeight);
  }
  pointerDrag(on, moving, event => {
    stopDemo();
    const origin = new DOMMatrixReadOnly(getComputedStyle(moving).transform);
    const wasLanded = layout.classList.contains("is-landed");
    const wasLast = insertLast;
    const previousWidth = moving.offsetWidth;
    const previousHeight = moving.offsetHeight;
    let over = false;
    return {
      move(dx, dy, position) {
        moving.classList.add("is-dragging");
        selectedState(false);
        layout.classList.remove("is-landed");
        move(origin.m41 + dx, origin.m42 + dy);
        const rect = folder.getBoundingClientRect();
        over = position.clientX >= rect.left && position.clientX <= rect.right &&
          position.clientY >= rect.top && position.clientY <= rect.bottom;
        setInsertion(position.clientY >= rect.top + existing.offsetTop + existing.offsetHeight / 2);
        layout.classList.toggle("is-over", over);
      },
      end(cancelled, moved) {
        moving.classList.remove("is-dragging");
        layout.classList.remove("is-over");
        if (wasLanded && (!moved || cancelled)) {
          setInsertion(wasLast);
          land();
        } else if (moved && !cancelled && over) land();
        else if (moved) move(0, 0);
        else if (!cancelled) {
          selectedState(!selected);
          if (selected) size(previousWidth, previousHeight);
        }
      },
    };
  });
  on(moving, "click", event => {
    if (event.detail === 0) run();
  });
  pointerDrag(on, handle, () => {
    const startWidth = width;
    const startHeight = height;
    if (sizeText) sizeText.hidden = false;
    return {
      move(dx, dy) { size(startWidth + dx, startHeight + dy); },
      end(cancelled) {
        if (cancelled) size(startWidth, startHeight);
        if (sizeText) sizeText.hidden = true;
      },
    };
  });
  on(handle, "keydown", event => {
    const keys = { ArrowLeft: [-8, 0], ArrowRight: [8, 0], ArrowUp: [0, -8], ArrowDown: [0, 8] };
    if (!keys[event.key]) return;
    event.preventDefault();
    const [dx, dy] = keys[event.key];
    size(width + dx, height + dy);
  });
  act("drag", run);
  act("resize", resize);
  return { run, reset };
}

function zoomDemo({ stage, controls, after, find, on, signal }) {
  stage.innerHTML = `<div class="zoom-grid zoom-grid-tight"></div><div class="zoom-grid zoom-grid-wide"></div>${label()}
    <div class="zoom-world">
      <div class="group-frame zoom-group">${heading("Северный залив")}
        ${card("Старый маяк", "На краю побережья", "Локация", "pin")}
        ${card("Мира Рейн", "Картограф и дозорная", "Персонаж", "user")}
      </div>
      ${card("След на воде", "Из журнала дозора", "Запись", "file", "zoom-loose")}
      <div class="group-frame zoom-group-right">${heading("Улики", "folder")}${card("Схема причала", "", "Запись")}</div>
    </div>${after ? '<div class="zoom-overview" aria-hidden="true"><span style="--label-x:-68px;--label-y:-103px">Северный залив</span><span style="--label-x:98px;--label-y:32px">Улики</span></div>' : ""}
    <span class="stage-zoom" aria-hidden="true">100%</span>`;
  controls.innerHTML = '<label>Масштаб <input type="range" min="25" max="115" value="100"><output>100%</output></label>';
  const input = find("input");
  const output = find("output");
  const stageZoom = find(".stage-zoom");
  const fine = find(".zoom-grid-tight");
  const coarse = find(".zoom-grid-wide");
  let value = 100;
  let frame = 0;
  const zoomWorld = find(".zoom-world");
  function draw(next) {
    value = next;
    const scale = next / 100;
    const step = 24 * scale;
    zoomWorld.style.setProperty("--zoom", scale);
    if (after) {
      const mix = clamp((.64 - scale) / .22, 0, 1);
      fine.style.backgroundSize = `${step}px ${step}px`;
      fine.style.opacity = String(1 - mix);
      coarse.style.backgroundSize = `${step * 4}px ${step * 4}px`;
      coarse.style.opacity = String(mix);
      zoomWorld.style.setProperty("--detail", clamp((scale - .33) / .33, 0, 1));
      stage.style.setProperty("--overview-labels", clamp((.56 - scale) / .18, 0, 1));
      stage.style.setProperty("--zoom", scale);
    } else {
      const visibleStep = step < 12 ? step * 4 : step;
      fine.style.backgroundSize = `${visibleStep}px ${visibleStep}px`;
    }
    input.value = String(Math.round(next));
    output.value = stageZoom.textContent = `${Math.round(next)}%`;
  }
  function animate(to) {
    cancelAnimationFrame(frame);
    if (reducedMotion.matches || to === value) {
      draw(to);
      return;
    }
    const from = value;
    const start = performance.now();
    function tick(now) {
      const progress = clamp((now - start) / 850, 0, 1);
      const smooth = progress * progress * (3 - 2 * progress);
      draw(from + (to - from) * smooth);
      if (progress < 1) frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
  }
  function reset() {
    cancelAnimationFrame(frame);
    draw(100);
  }
  on(input, "input", () => {
    cancelAnimationFrame(frame);
    draw(Number(input.value));
  });
  signal.addEventListener("abort", () => cancelAnimationFrame(frame), { once: true });
  reset();
  return { run: () => animate(value > 60 ? 32 : 100), reset, state: () => value <= 60, setOverview: overview => animate(overview ? 32 : 100) };
}

function splitDemo({ stage, controls, after, find, on, act }) {
  const toggles = options.map(item => toolButton(item.key, item.name, item.icon, `aria-pressed="${item.initial}"`)).join("");
  const menu = after ? `<div class="canvas-settings" hidden>
    ${options.map(item => `<button type="button" data-act="${item.key}" aria-pressed="${item.initial}">${icon(item.icon)}${item.name}${icon("check")}</button>`).join("")}
  </div>` : "";
  stage.innerHTML = `<div class="split-frame is-narrow">
    <div class="manuscript">Рукопись<div>${icon("book")}Глава 4</div>Маяк<span aria-hidden="true"> · · ·</span></div>
    <div class="split-canvas dotted">${label()}
      ${card("Письмо Миры", "На полях стоит знак маяка.")}
      <div class="split-tools">
        ${after ? toolButton("settings", "Настройки холста", "settings", 'aria-expanded="false"') : toggles}
        <span class="split-divider" aria-hidden="true"></span>
        ${toolButton("minus", "Уменьшить масштаб", "minus")}<output>100%</output>${toolButton("plus", "Увеличить масштаб", "plus")}
        ${toolButton("fit", "Показать всё", "fit")}
      </div>${menu}
    </div>
  </div>`;
  controls.innerHTML = miniButton("width", "Расширить панель", "panes");
  const frame = find(".split-frame");
  const widthButton = find("[data-act=width]");
  const settings = find(".canvas-settings");
  const settingsButton = find("[data-act=settings]");
  const canvas = find(".split-canvas");
  const mainCard = find(".split-canvas > .canvas-card");
  let zoom = 100;
  const setZoom = value => {
    zoom = clamp(value, 45, 150);
    mainCard.style.transform = `scale(${zoom / 100})`;
    find("output").value = `${zoom}%`;
  };
  const setNarrow = narrow => {
    frame.classList.toggle("is-narrow", narrow);
    widthButton.innerHTML = `${icon("panes")}${narrow ? "Расширить панель" : "Сузить панель"}`;
  };
  const setMenu = (open, changeFocus = false) => {
    if (!settings) return;
    settings.hidden = !open;
    settingsButton.setAttribute("aria-expanded", String(open));
    if (changeFocus) (open ? settings.querySelector("button") : settingsButton).focus();
  };
  function setOption(key, active) {
    find(`[data-act="${key}"]`).setAttribute("aria-pressed", String(active));
    if (key === "grid") canvas.classList.toggle("dotted", active);
  }
  for (const { key } of options) {
    act(key, event => setOption(key, event.currentTarget.getAttribute("aria-pressed") !== "true"));
  }
  act("fit", () => setZoom(100));
  act("minus", () => setZoom(zoom - 15));
  act("plus", () => setZoom(zoom + 15));
  act("settings", event => setMenu(settings.hidden, event.detail === 0));
  on(stage, "click", event => {
    if (settings && !settings.hidden && !settings.contains(event.target) && !settingsButton.contains(event.target)) setMenu(false);
  });
  on(stage, "keydown", event => {
    if (event.key === "Escape" && settings && !settings.hidden) setMenu(false, true);
  });
  const run = () => setNarrow(!frame.classList.contains("is-narrow"));
  act("width", run);
  return {
    run,
    state: () => frame.classList.contains("is-narrow"),
    setNarrow,
    reset() {
      setNarrow(true);
      setZoom(100);
      setMenu(false);
      options.forEach(item => setOption(item.key, item.initial));
    },
  };
}

const mapLayout = [
  { name: "Северный залив", x: 45, y: 104, width: 167, height: 142, icon: "group", title: "Старый маяк", note: "Граница с туманом" },
  { name: "Улики", x: 420, y: 262, width: 167, height: 142, icon: "folder", title: "След на воде", note: "Запись из журнала" },
  { name: "Дозорные", x: 798, y: 72, width: 167, height: 142, icon: "group", title: "Мира Рейн", note: "Картограф" },
];
const mapWidth = 1040;
const mapHeight = 460;

function mapDemo({ stage, controls, after, find, on, act, signal }) {
  stage.innerHTML = `<div class="map-viewport dotted" tabindex="0" role="group" aria-label="Холст. Перемещайте указателем или клавишами со стрелками."><div class="map-world">
    ${mapLayout.map(item => `<div class="group-frame map-block" style="left:${item.x}px;top:${item.y}px">${heading(item.name, item.icon)}
      ${card(item.title, item.note)}${card("Заметки", "")}</div>`).join("")}
  </div></div>${label()}
  <div class="map-tools">${toolButton("fit", "Показать всё", "fit")}${after ? toolButton("map", "Мини-карта", "map", 'aria-expanded="false"') : ""}</div>
  ${after ? `<div class="mini-map" hidden><strong>Мини-карта</strong><div class="map-plot">
    ${mapLayout.map((item, index) => `<button type="button" class="map-shape" data-region="${index}" aria-label="Показать группу «${item.name}»" title="${item.name}" style="left:${item.x / mapWidth * 100}%;top:${item.y / mapHeight * 100}%;width:${item.width / mapWidth * 100}%;height:${item.height / mapHeight * 100}%"></button>`).join("")}
    <div class="map-frame" aria-hidden="true"></div>
  </div></div>` : ""}`;
  controls.innerHTML = after ? miniButton("map", "Мини-карта", "map") : miniButton("fit", "Показать всё", "fit");
  const viewport = find(".map-viewport");
  const world = find(".map-world");
  const map = find(".mini-map");
  const plot = find(".map-plot");
  const frame = find(".map-frame");
  const mapButton = find(".map-tools [data-act=map]");
  let camera = { x: 0, y: 0, scale: 1 };
  let frameId = 0;
  function draw(next) {
    camera = next;
    world.style.transform = `translate(${next.x}px, ${next.y}px) scale(${next.scale})`;
    if (frame) {
      Object.assign(frame.style, {
        left: `${-next.x / next.scale / mapWidth * 100}%`,
        top: `${-next.y / next.scale / mapHeight * 100}%`,
        width: `${stage.clientWidth / next.scale / mapWidth * 100}%`,
        height: `${stage.clientHeight / next.scale / mapHeight * 100}%`,
      });
    }
  }
  function go(next, animate = true) {
    cancelAnimationFrame(frameId);
    if (!animate || reducedMotion.matches) {
      draw(next);
      return;
    }
    const previous = camera;
    const start = performance.now();
    function tick(now) {
      const fraction = 1 - (1 - clamp((now - start) / 440, 0, 1)) ** 3;
      draw({
        x: previous.x + (next.x - previous.x) * fraction,
        y: previous.y + (next.y - previous.y) * fraction,
        scale: previous.scale + (next.scale - previous.scale) * fraction,
      });
      if (fraction < 1) frameId = requestAnimationFrame(tick);
    }
    frameId = requestAnimationFrame(tick);
  }
  function jump(x, y) {
    const totalX = Math.max(0, mapWidth - stage.clientWidth);
    const totalY = Math.max(0, mapHeight - stage.clientHeight);
    go({ x: -clamp(x - stage.clientWidth / 2, 0, totalX), y: -clamp(y - stage.clientHeight / 2, 0, totalY), scale: 1 });
  }
  function fit() {
    const scale = Math.min((stage.clientWidth - 24) / mapWidth, (stage.clientHeight - 55) / mapHeight, 1);
    go({ x: (stage.clientWidth - mapWidth * scale) / 2, y: (stage.clientHeight - mapHeight * scale) / 2, scale });
  }
  function toggle(open) {
    if (!map) return;
    map.hidden = !open;
    mapButton.setAttribute("aria-expanded", String(open));
    find(".variant-controls [data-act=map]").setAttribute("aria-expanded", String(open));
  }
  const run = after ? () => toggle(map.hidden) : fit;
  act("fit", fit);
  act("map", run);
  if (plot) {
    on(plot, "click", event => {
      const region = event.target.closest("[data-region]");
      if (region) {
        const item = mapLayout[Number(region.dataset.region)];
        jump(item.x + item.width / 2, item.y + item.height / 2);
        return;
      }
      const rect = plot.getBoundingClientRect();
      jump((event.clientX - rect.left) / rect.width * mapWidth, (event.clientY - rect.top) / rect.height * mapHeight);
    });
    on(stage, "keydown", event => {
      if (event.key === "Escape" && !map.hidden) {
        toggle(false);
        mapButton.focus();
      }
    });
  }
  pointerDrag(on, viewport, () => {
    cancelAnimationFrame(frameId);
    const origin = camera;
    return {
      move(dx, dy) { draw({ x: origin.x + dx, y: origin.y + dy, scale: origin.scale }); },
      end(cancelled) { if (cancelled) draw(origin); },
    };
  });
  on(viewport, "keydown", event => {
    const keys = { ArrowLeft: [65, 0], ArrowRight: [-65, 0], ArrowUp: [0, 65], ArrowDown: [0, -65] };
    if (!keys[event.key]) return;
    event.preventDefault();
    const [dx, dy] = keys[event.key];
    go({ ...camera, x: camera.x + dx, y: camera.y + dy });
  });
  const observer = new ResizeObserver(() => draw(camera));
  observer.observe(stage);
  signal.addEventListener("abort", () => {
    observer.disconnect();
    cancelAnimationFrame(frameId);
  }, { once: true });
  function reset() {
    go({ x: 0, y: 0, scale: 1 }, false);
    toggle(false);
  }
  reset();
  return { run, reset };
}

function transitionDemo({ stage, controls, after, find, on, act, signal, changed }) {
  const thumb = extra => `<span class="board-thumb dotted ${extra}" aria-hidden="true">
    <span class="thumb-item-1"></span><span class="thumb-item-2"></span><span class="thumb-item-3"></span></span>`;
  stage.innerHTML = `<div class="library">
    <h4>База знаний</h4><h5>Рабочие области</h5>
    <div class="library-cards">
      <button class="library-card" data-act="open" type="button">${thumb("")}<strong>Ночной архив</strong></button>
      <div class="library-card">${thumb("second")}<strong>Черновики</strong></div>
    </div>
  </div><div class="live-board dotted" hidden inert>
    <button type="button" class="canvas-label" data-act="close" aria-label="Закрыть рабочую область">${icon("back")}Ночной архив</button>
    <div class="live-content">
      ${card("Старый маяк", "Линия берега", "Локация", "pin")}
      <div class="group-frame board-group">${heading("Дозорные")}${card("Мира Рейн", "", "Персонаж", "user")}</div>
      ${card("След на воде", "", "Запись")}
    </div>
    <span class="motion-toolbar" aria-hidden="true">100%</span>
  </div>`;
  controls.innerHTML = miniButton("toggle", "Открыть область", "window");
  const library = find(".library");
  const openButton = find("[data-act=open]");
  const thumbElement = find(".board-thumb");
  const surface = find(".live-board");
  const closeButton = find("[data-act=close]");
  const content = find(".live-content");
  const toolbar = find(".motion-toolbar");
  const toggle = find("[data-act=toggle]");
  const animations = new Set();
  const full = { transform: "none", opacity: 1, borderRadius: "0px" };
  let open = false;
  let revision = 0;
  function animate(element, frames, options) {
    const animation = element.animate(frames, options);
    animations.add(animation);
    animation.finished.catch(() => {}).finally(() => {
      if (options.fill !== "forwards") animations.delete(animation);
    });
    return animation;
  }
  function stop() {
    for (const animation of animations) animation.cancel();
    animations.clear();
  }
  function settled(focus) {
    surface.hidden = !open;
    library.inert = open;
    surface.inert = !open;
    if (focus) (open ? closeButton : openButton).focus({ preventScroll: true });
  }
  function set(next, focus = false, immediate = false) {
    if (open === next && !immediate) return;
    const previous = getComputedStyle(surface);
    const shown = !surface.hidden;
    const from = shown ? { transform: previous.transform, opacity: previous.opacity, borderRadius: previous.borderRadius } : null;
    const contentOpacity = getComputedStyle(content).opacity;
    const chromeOpacity = getComputedStyle(closeButton).opacity;
    const phase = ++revision;
    stop();
    open = next;
    toggle.innerHTML = `${icon("window")}${open ? "Закрыть область" : "Открыть область"}`;
    changed();
    if (immediate || reducedMotion.matches) {
      settled(focus);
      return;
    }
    const preview = thumbElement.getBoundingClientRect();
    const bounds = stage.getBoundingClientRect();
    const sx = preview.width / stage.clientWidth;
    const sy = preview.height / stage.clientHeight;
    const thumbFrame = {
      transform: `translate(${preview.left - bounds.left}px, ${preview.top - bounds.top - stage.clientTop}px) scale(${sx}, ${sy})`,
      opacity: 1,
      borderRadius: `${7 / sx}px / ${7 / sy}px`,
    };
    surface.hidden = false;
    surface.inert = false;
    library.inert = open;
    if (focus) (open ? closeButton : openButton).focus({ preventScroll: true });
    const duration = after ? 445 : open ? 285 : 360;
    let motion;
    if (after) {
      motion = animate(surface, [from || thumbFrame, open ? full : thumbFrame], { duration, easing: "cubic-bezier(.2,.76,.24,1)" });
      for (const chrome of [closeButton, toolbar]) {
        const startingOpacity = shown ? Number(chromeOpacity) : 0;
        const frames = open
          ? [{ opacity: startingOpacity }, { opacity: Math.max(startingOpacity, .15), offset: .28 }, { opacity: 1 }]
          : [{ opacity: startingOpacity }, { opacity: 0, offset: .35 }, { opacity: 0 }];
        animate(chrome, frames, { duration });
      }
    } else if (open) {
      if (from?.transform && from.transform !== "none") {
        motion = animate(surface, [from, full], { duration, easing: "ease-out" });
      } else {
        motion = animate(content, [{ opacity: shown ? contentOpacity : .18 }, { opacity: 1 }], { duration, easing: "ease-out" });
      }
    } else {
      motion = animate(surface, [
        { ...(from || full), easing: "cubic-bezier(.2,.76,.24,1)" },
        { ...thumbFrame, offset: .82 },
        { ...thumbFrame, opacity: 0 },
      ], { duration });
      for (const chrome of [closeButton, toolbar]) animate(chrome, [{ opacity: 1 }, { opacity: 0 }], { duration: 105, fill: "forwards" });
    }
    motion.finished.then(() => {
      if (revision === phase) {
        settled(focus && (stage.contains(document.activeElement) || document.activeElement === document.body));
        stop();
      }
    }, () => {});
  }
  act("open", () => set(true, true));
  act("close", () => set(false, true));
  act("toggle", () => set(!open));
  on(stage, "keydown", event => {
    if (event.key === "Escape" && open) set(false, true);
  });
  signal.addEventListener("abort", stop, { once: true });
  return { run: () => set(!open), set, reset: () => set(false, false, true), state: () => open };
}

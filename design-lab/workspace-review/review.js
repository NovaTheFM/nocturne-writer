"use strict";

const icon = name => `<i class="icon i-${name}" aria-hidden="true"></i>`;
const scenarios = [
  {
    id: "search",
    icon: "search",
    name: "Переход к результату",
    title: "Переход к результату поиска",
    description: "Найдите «След на воде» в закрытой папке. Сравните момент раскрытия папки, прокрутки и движения камеры.",
    before: "Папка раскрывается, происходит прокрутка, затем камера доводит до результата.",
    after: "Камера и папка движутся вместе. Рамка и путь помогают быстро найти нужную запись.",
    action: "Найти в обеих версиях",
  },
  {
    id: "hierarchy",
    icon: "layer",
    name: "Вложенность",
    title: "Папки, группы и карточки",
    description: "Посмотрите на группу «Дозорные» внутри залива и раскройте папку «Дело маяка».",
    before: "Карточки и контейнеры используют почти одинаковый фон. В закрытой папке видны миниатюры.",
    after: "Фон и заголовки показывают уровни вложенности. Счётчик рядом с миниатюрами показывает размер папки.",
    action: "Раскрыть или свернуть обе папки",
  },
  {
    id: "drag",
    icon: "move",
    name: "Перенос и размер",
    title: "Перенос и изменение размера",
    description: "Перетащите «Главу 4» в папку на настоящем холсте. Чтобы проверить ручки, сначала выделите карточку, затем потяните за угол.",
    before: "Цель переноса показана слабым контуром. Зона изменения размера обнаруживается по курсору.",
    after: "Линия показывает место вставки, заголовок выделяет папку, а ручка показывает, за что тянуть.",
    action: "Перенести в обеих версиях",
  },
  {
    id: "zoom",
    icon: "expand",
    name: "Обзорный масштаб",
    title: "Обзорный масштаб",
    description: "Уменьшите масштаб общей кнопкой, колёсиком мыши или кнопками холста. Сравните сетку и подписи около 50%.",
    before: "Карточки уменьшаются целиком. Шаг точек меняется при пересечении порога.",
    after: "Второстепенные подписи затухают, названия групп читаются дольше, слои сетки сменяются плавно.",
    action: "Сменить масштаб в обеих версиях",
  },
  {
    id: "split",
    icon: "panes",
    name: "Узкая панель",
    title: "Управление в узкой панели",
    description: "Сравните кнопки в узкой панели и откройте «Настройки холста» справа от рукописи в варианте «Стало».",
    before: "Сетка, привязки и масштаб стоят в одном ряду. В узкой панели кнопки сжимаются.",
    after: "Масштаб и «Показать всё» остаются на виду. Сетка, выравнивание и магнит собраны в одном меню.",
    action: "Изменить ширину обеих панелей",
  },
  {
    id: "minimap",
    icon: "map",
    name: "Мини-карта",
    title: "Мини-карта большого холста",
    description: "Слева воспользуйтесь общим видом. Справа откройте мини-карту, выберите группу и перетащите холст, чтобы увидеть движение рамки.",
    before: "«Показать всё» уменьшает весь холст до размеров окна.",
    after: "Мини-карта показывает группы и границы кадра. Нажатие переносит камеру к выбранному месту.",
    action: "Показать обзор в обеих версиях",
  },
  {
    id: "transition",
    icon: "window",
    name: "Открытие и закрытие",
    title: "Открытие и закрытие области",
    description: "Откройте «Ночной архив», затем вернитесь кнопкой в левом углу. Можно запустить тот же переход на двух холстах сразу.",
    before: "При открытии холст появляется с затуханием. При закрытии он уменьшается до миниатюры.",
    after: "Холст разворачивается из миниатюры и возвращается в неё. Панель управления появляется по мере раскрытия.",
    action: "Открыть или закрыть обе области",
  },
];

const nodes = Object.fromEntries(
  ["theme", "scenario-list", "scenario-title", "scenario-description", "run-both", "select-both", "reset", "comparison", "progress", "copy", "copy-status", "connection"]
    .map(id => [id, document.getElementById(id)]),
);
const voteKey = "nocturne-workspace-review:votes";
const themeKey = "nocturne-workspace-review:theme";
const voteLabels = { keep: "Оставить", skip: "Пропустить" };
let current;
let controller;
let previews = [];
let origins;
const viewport = { width: 1180, height: 780 };
const votes = {};
try {
  const saved = JSON.parse(localStorage.getItem(voteKey) || "{}");
  for (const { id } of scenarios) {
    if (saved && Object.hasOwn(voteLabels, saved[id])) votes[id] = saved[id];
  }
} catch {}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const light = theme === "light";
  nodes.theme.setAttribute("aria-label", light ? "Включить тёмную тему" : "Включить светлую тему");
  nodes.theme.innerHTML = icon(light ? "moon" : "sun");
  try { localStorage.setItem(themeKey, theme); } catch {}
  send("review-theme", { theme: light ? "paper" : "dark" });
  for (const preview of previews) preview.link.href = previewUrl(preview.kind, true);
}
let theme;
try { theme = localStorage.getItem(themeKey); } catch {}
setTheme(theme === "light" ? "light" : "dark");
nodes.theme.addEventListener("click", () => setTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light"));

nodes["scenario-list"].innerHTML = scenarios.map((scenario, index) =>
  `<a class="scenario-link" href="#${scenario.id}" data-scenario="${scenario.id}" aria-label="${index + 1}. ${scenario.name}">${icon(scenario.icon)}<span>${scenario.name}</span><i class="icon selection-mark" aria-hidden="true"></i></a>`,
).join("");

function updateVotes() {
  const count = Object.keys(votes).length;
  nodes.progress.textContent = `${count} / ${scenarios.length} оценено`;
  nodes.copy.disabled = !count;
  for (const link of nodes["scenario-list"].querySelectorAll("a")) {
    const vote = votes[link.dataset.scenario];
    link.dataset.vote = vote || "";
    link.querySelector(".selection-mark").className = `icon selection-mark${vote ? (vote === "keep" ? " i-check" : " i-x") : ""}`;
  }
  for (const vote of document.querySelectorAll(".vote")) vote.setAttribute("aria-pressed", String(votes[current.id] === vote.dataset.vote));
}

function setControls() {
  const ready = previews.length === 2 && previews.every(preview => preview.ready);
  nodes["run-both"].disabled = !ready;
  nodes["select-both"].disabled = !ready;
  nodes["select-both"].hidden = current.id !== "drag";
}

function send(type, extra = {}) {
  for (const preview of previews) {
    if (preview.ready) preview.frame.contentWindow.postMessage({ type, ...extra }, origins[preview.kind]);
  }
}

function previewUrl(kind, standalone = false) {
  const url = new URL(origins[kind]);
  url.searchParams.set("edition", kind);
  url.searchParams.set("scene", current.id);
  url.searchParams.set("theme", document.documentElement.dataset.theme === "light" ? "paper" : "dark");
  url.searchParams.set("review", location.origin);
  if (standalone) url.searchParams.set("standalone", "1");
  return url.href;
}

function render(id, focus = false, reset = false) {
  const next = scenarios.find(item => item.id === id) || scenarios[0];
  if (current === next && !reset) return;
  controller?.abort();
  controller = new AbortController();
  current = next;
  previews = [];
  nodes["scenario-title"].textContent = current.title;
  nodes["scenario-description"].textContent = current.description;
  nodes["run-both"].querySelector("span").textContent = current.action;
  nodes.connection.hidden = !!origins;
  const variants = [
    { kind: "before", name: "Было", description: current.before },
    { kind: "after", name: "Стало", description: current.after },
  ];
  nodes.comparison.innerHTML = origins ? variants.map(({ kind, name, description }) => `
    <article class="variant ${kind}" aria-labelledby="variant-${kind}">
      <div class="variant-top"><h3 class="variant-head" id="variant-${kind}">${name}</h3>
        <a class="full-preview" target="_blank" rel="noopener" href="${previewUrl(kind, true)}">${icon("expand")} В полный размер</a></div>
      <div class="app-preview" data-preview="${kind}">
        <div class="preview-wait" role="status">Загружается Nocturne Writer…</div>
        <iframe title="${name} — Nocturne Writer" src="${previewUrl(kind)}" allow="fullscreen"></iframe>
      </div>
      <p class="variant-caption">${description}</p>
    </article>`).join("") : "";
  const observer = new ResizeObserver(entries => {
    for (const { target, contentRect } of entries) {
      target.style.setProperty("--preview-scale", contentRect.width / viewport.width);
    }
  });
  for (const stage of nodes.comparison.querySelectorAll(".app-preview")) {
    const frame = stage.querySelector("iframe");
    frame.width = viewport.width;
    frame.height = viewport.height;
    previews.push({ kind: stage.dataset.preview, stage, frame, link: stage.parentElement.querySelector(".full-preview"), ready: false });
    observer.observe(stage);
  }
  controller.signal.addEventListener("abort", () => observer.disconnect(), { once: true });
  for (const link of nodes["scenario-list"].querySelectorAll("a")) {
    if (link.dataset.scenario === current.id) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  setControls();
  updateVotes();
  if (focus) nodes["scenario-title"].focus({ preventScroll: true });
}

nodes["scenario-list"].addEventListener("click", event => {
  const link = event.target.closest("[data-scenario]");
  if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const id = link.dataset.scenario;
  if (id !== current.id) {
    history.pushState(null, "", `#${id}`);
    render(id, true);
  }
});
window.addEventListener("hashchange", () => render(location.hash.slice(1)));

nodes["run-both"].addEventListener("click", () => send("review-run"));
nodes["select-both"].addEventListener("click", () => send("review-select"));
nodes.reset.addEventListener("click", () => render(current.id, false, true));
addEventListener("message", event => {
  const preview = previews.find(item => item.frame.contentWindow === event.source && origins[item.kind] === event.origin);
  if (!preview) return;
  if (event.data?.type === "review-ready") {
    preview.ready = true;
    preview.stage.dataset.ready = "";
    preview.frame.contentWindow.postMessage({ type: "review-theme", theme: document.documentElement.dataset.theme === "light" ? "paper" : "dark" }, origins[preview.kind]);
    setControls();
  }
  if (event.data?.type === "review-error") {
    preview.stage.querySelector(".preview-wait").textContent = event.data.message;
  }
});

document.querySelectorAll(".vote").forEach(button => {
  button.addEventListener("click", () => {
    const vote = button.dataset.vote;
    if (votes[current.id] === vote) delete votes[current.id];
    else votes[current.id] = vote;
    try { localStorage.setItem(voteKey, JSON.stringify(votes)); } catch {}
    nodes["copy-status"].textContent = "";
    updateVotes();
  });
});
nodes.copy.addEventListener("click", async () => {
  const choices = scenarios.map((item, index) => `${index + 1}. ${item.title} — ${voteLabels[votes[item.id]] || "Без решения"}`).join("\n");
  try {
    await navigator.clipboard.writeText(choices);
    nodes["copy-status"].textContent = "Решения скопированы";
  } catch {
    const dialog = document.createElement("dialog");
    dialog.className = "copy-dialog";
    dialog.setAttribute("aria-labelledby", "copy-title");
    dialog.innerHTML = '<form method="dialog"><h2 id="copy-title">Решения по улучшениям</h2><textarea rows="8" readonly aria-label="Решения для копирования"></textarea><button type="submit" class="button">Готово</button></form>';
    const field = dialog.querySelector("textarea");
    field.value = choices;
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
    field.select();
  }
});

async function boot() {
  try {
    const response = await fetch("/__review/origins.json");
    if (!response.ok) throw new Error("Локальный сервер не запущен.");
    origins = await response.json();
  } catch {
    const link = document.createElement("a");
    link.href = "http://127.0.0.1:5187/";
    link.textContent = "Открыть локальный стенд";
    nodes.connection.append(link);
  }
  render(location.hash.slice(1));
}

void boot();

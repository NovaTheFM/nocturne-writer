"use strict";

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
    build: searchDemo,
  },
  {
    id: "hierarchy",
    icon: "layer",
    name: "Вложенность",
    title: "Папки, группы и карточки",
    description: "Посмотрите на группу «Дозорные» внутри залива и раскройте папку «Дело маяка».",
    before: "Карточки и контейнеры используют почти одинаковый фон. В закрытой папке видны миниатюры.",
    after: "Фон и заголовки показывают уровни вложенности. Счётчик рядом с миниатюрами показывает размер папки.",
    action: demo => demo.every(view => view.state()) ? "Свернуть обе папки" : "Раскрыть обе папки",
    both: demo => {
      const open = !demo.every(view => view.state());
      demo.filter(view => view.state() !== open).forEach(view => view.run());
    },
    build: hierarchyDemo,
  },
  {
    id: "drag",
    icon: "move",
    name: "Перенос и размер",
    title: "Перенос и изменение размера",
    description: "Перетащите «След на воде» в папку. Чтобы изменить размер, выберите карточку и потяните за нижний правый угол.",
    before: "Цель переноса показана слабым контуром. Зона изменения размера обнаруживается по курсору.",
    after: "Линия показывает место вставки, заголовок выделяет папку, а ручка показывает, за что тянуть.",
    action: "Перенести в обеих версиях",
    build: dragDemo,
  },
  {
    id: "zoom",
    icon: "expand",
    name: "Обзорный масштаб",
    title: "Обзорный масштаб",
    description: "Уменьшите масштаб или двигайте ползунки вручную. Обратите внимание на сетку и подписи карточек около 50%.",
    before: "Карточки уменьшаются целиком. Шаг точек меняется при пересечении порога.",
    after: "Второстепенные подписи затухают, названия групп читаются дольше, слои сетки сменяются плавно.",
    action: "Сменить масштаб в обеих версиях",
    both: demo => {
      const overview = !demo.every(view => view.state());
      demo.forEach(view => view.setOverview(overview));
    },
    build: zoomDemo,
  },
  {
    id: "split",
    icon: "panes",
    name: "Узкая панель",
    title: "Управление в узкой панели",
    description: "Сравните кнопки в узкой панели и откройте «Настройки холста» справа от рукописи в варианте «Стало».",
    before: "Сетка, привязки и масштаб стоят в одном ряду. В узкой панели кнопки сжимаются.",
    after: "Масштаб и «Показать всё» остаются на виду. Сетка, выравнивание и магнит собраны в одном меню.",
    action: demo => demo.every(view => !view.state()) ? "Сузить обе панели" : "Изменить ширину обеих панелей",
    both: demo => {
      const narrow = demo.every(view => !view.state());
      demo.forEach(view => view.setNarrow(narrow));
    },
    build: splitDemo,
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
    build: mapDemo,
  },
  {
    id: "transition",
    icon: "window",
    name: "Открытие и закрытие",
    title: "Открытие и закрытие области",
    description: "Откройте «Ночной архив», затем вернитесь в Базу знаний. Повторное нажатие общей кнопки разворачивает переход на ходу.",
    before: "При открытии холст появляется с затуханием. При закрытии он уменьшается до миниатюры.",
    after: "Холст разворачивается из миниатюры и возвращается в неё. Панель управления появляется по мере раскрытия.",
    action: demo => demo.every(view => view.state()) ? "Закрыть обе области" : "Открыть обе области",
    both: demo => {
      const open = !demo.every(view => view.state());
      demo.forEach(view => view.set(open));
    },
    build: transitionDemo,
  },
];

const nodes = Object.fromEntries(
  ["theme", "scenario-list", "scenario-title", "scenario-description", "run-both", "reset", "comparison", "progress", "copy", "copy-status"]
    .map(id => [id, document.getElementById(id)]),
);
const voteKey = "nocturne-workspace-review:votes";
const themeKey = "nocturne-workspace-review:theme";
const voteLabels = { keep: "Оставить", skip: "Пропустить" };
let current;
let controller;
let demos = [];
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

function updateAction() {
  if (demos.length !== 2) return;
  const value = typeof current.action === "function" ? current.action(demos) : current.action;
  nodes["run-both"].querySelector("span").textContent = value;
}

function render(id, focus = false) {
  const next = scenarios.find(item => item.id === id) || scenarios[0];
  if (current === next) return;
  controller?.abort();
  controller = new AbortController();
  current = next;
  demos = [];
  nodes["scenario-title"].textContent = current.title;
  nodes["scenario-description"].textContent = current.description;
  const variants = [
    { kind: "before", name: "Было", description: current.before },
    { kind: "after", name: "Стало", description: current.after },
  ];
  nodes.comparison.innerHTML = variants.map(({ kind, name, description }) => `
    <article class="variant ${kind}" aria-labelledby="variant-${kind}">
      <h3 class="variant-head" id="variant-${kind}">${name}</h3>
      <div class="scene"></div>
      <p class="variant-caption">${description}</p>
      <div class="variant-controls"></div>
    </article>`).join("");
  for (const variant of nodes.comparison.children) demos.push(current.build({ ...makeScene(variant, controller), changed: updateAction }));
  for (const link of nodes["scenario-list"].querySelectorAll("a")) {
    if (link.dataset.scenario === current.id) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  nodes.comparison.addEventListener("click", updateAction, { signal: controller.signal });
  updateAction();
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

nodes["run-both"].addEventListener("click", () => {
  if (current.both) current.both(demos);
  else demos.forEach(demo => demo.run());
  updateAction();
});
nodes.reset.addEventListener("click", () => {
  demos.forEach(demo => demo.reset());
  updateAction();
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

render(location.hash.slice(1));

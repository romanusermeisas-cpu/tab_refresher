/**
 * @fileoverview Service Worker / Event Page расширения Tab Refresher (Manifest V3).
 *
 * Кросс-браузерный код, работающий на всех популярных браузерах:
 *   — Chrome / Chromium 116+    (background.service_worker)
 *   — Microsoft Edge 116+        (background.service_worker)
 *   — Opera 102+                 (background.service_worker)
 *   — Brave / Vivaldi / Yandex   (background.service_worker)
 *   — Firefox 115+               (background.scripts — event page)
 *
 * Минимум разрешений (v1.2.0):
 *   — contextMenus  (без предупреждения)
 *   — storage       (без предупреждения)
 *   — scripting     (без предупреждения)
 *   — activeTab     (без предупреждения — доступ к вкладке выдаётся только
 *                    в момент пользовательского жеста: клик по пункту ПКМ-меню)
 *
 * При установке расширение НЕ показывает «Read and change all your data
 * on all websites» и вообще не просит никаких разрешений.
 *
 * Отвечает за:
 *  — создание контекстного меню (ПКМ → «Обновлять страницу каждые …»);
 *  — сохранение интервалов обновления для каждой вкладки в sessionStore;
 *  — инъекцию content.js через chrome.scripting.executeScript
 *    (при клике по меню и при перезагрузке вкладки через tabs.onUpdated);
 *  — управление badge-индикатором на иконке расширения;
 *  — синхронизацию checked-состояния radio-пунктов меню с активной вкладкой;
 *  — обмен сообщениями с content-скриптом (content.js).
 *
 * Архитектурные решения:
 *  1. Все слушатели зарегистрированы на верхнем уровне модуля — обязательное
 *     требование MV3 (как для SW в Chromium, так и для event-page в Firefox).
 *  2. Состояние хранится в sessionStore (in-memory, быстрее .local,
 *     автоматическая очистка при перезапуске браузера). Fallback — storage.local.
 *  3. Таймер обновления живёт в content-скрипте (setTimeout), а не в фоновой
 *     среде, поскольку chrome.alarms имеет минимум 30 с, а SW/event-page
 *     завершаются через ~30 с простоя.
 *  4. Пункты меню имеют type: "radio" — браузер отображает выбранный пункт
 *     маркером (точкой/галочкой). Состояние меню глобальное, поэтому
 *     синхронизируется при переключении вкладок (chrome.tabs.onActivated).
 *  5. Content.js НЕ объявлен в content_scripts манифеста — инжектируется
 *     программно через chrome.scripting.executeScript. Это позволяет обойтись
 *     без host_permissions "<all_urls>" (требует согласия «на всех сайтах»).
 *     activeTab даёт временный доступ только к той вкладке, где пользователь
 *     сам активировал расширение (ПКМ-клик по нашему пункту меню).
 *  6. После reload content.js пропадает (он не зарегистрирован статически).
 *     Поэтому слушатель tabs.onUpdated(status:"complete") повторно инжектирует
 *     его в те вкладки, для которых сохранён активный интервал.
 *     activeTab-грант сохраняется при same-origin reload, так что инъекция
 *     проходит без дополнительного подтверждения пользователем.
 *  7. Используется только chrome.* API (в Firefox это алиас на browser.*).
 *
 * @version 1.2.0
 * @license MIT
 */

"use strict";

/* ═══════════════════════════════════════════════════════════
 *  Кросс-браузерный shim для storage.session
 * ═══════════════════════════════════════════════════════════ */

/**
 * Хранилище сессии. Доступно в Chromium 102+ и Firefox 115+.
 * Fallback на storage.local для устаревших сред.
 */
const sessionStore = chrome.storage.session || chrome.storage.local;

/* ═══════════════════════════════════════════════════════════
 *  Константы
 * ═══════════════════════════════════════════════════════════ */

/** @const {string} Идентификатор родительского пункта контекстного меню. */
const MENU_PARENT_ID = "tr_parent";

/** @const {string} Цвет badge-фона при активном обновлении (Material Blue 600). */
const BADGE_COLOR_ACTIVE = "#1E88E5";

/** @const {string} Цвет badge-фона при отключённом обновлении (серый). */
const BADGE_COLOR_INACTIVE = "#757575";

/** @const {string} Имя файла content-скрипта для программной инъекции. */
const CONTENT_SCRIPT_FILE = "content.js";

/**
 * Пункты контекстного меню.
 *
 * Все пункты — type: "radio", то есть Chrome автоматически показывает
 * маркер (точку) на выбранном пункте и снимает маркеры с остальных.
 *
 * @const {Array<{id: string, title: string, interval: ?number}>}
 *   — interval > 0   → фиксированный интервал (секунды);
 *   — interval = 0    → отключить автообновление;
 *   — interval = null → запросить у пользователя через prompt().
 */
const MENU_ITEMS = [
  { id: "tr_3",      title: "3 сек.",              interval: 3    },
  { id: "tr_5",      title: "5 сек.",              interval: 5    },
  { id: "tr_10",     title: "10 сек.",             interval: 10   },
  { id: "tr_15",     title: "15 сек.",             interval: 15   },
  { id: "tr_custom", title: "Задать своё время…",  interval: null },
  { id: "tr_off",    title: "Откл.",               interval: 0    },
];

/** @const {Set<number>} Множество фиксированных интервалов для определения «custom». */
const PRESET_INTERVALS = new Set([3, 5, 10, 15]);

/* ═══════════════════════════════════════════════════════════
 *  Вспомогательные функции
 * ═══════════════════════════════════════════════════════════ */

/**
 * Формирует ключ хранилища для указанной вкладки.
 *
 * @param {number} tabId — идентификатор вкладки Chrome.
 * @returns {string} Ключ вида "tab_<tabId>".
 */
function storageKey(tabId) {
  return `tab_${tabId}`;
}

/**
 * Форматирует интервал в человекочитаемую строку для badge.
 *
 * @param {number} seconds — интервал обновления в секундах.
 * @returns {string} Краткая метка ("5с", "2м", "1ч" и т.д.) или "" если ≤ 0.
 */
function formatBadge(seconds) {
  if (!seconds || seconds <= 0) return "";
  if (seconds < 60) return `${seconds}с`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}м`;
  return `${Math.round(seconds / 3600)}ч`;
}

/**
 * Возвращает актуальный заголовок для пункта «Задать своё время…».
 * Если установлен нестандартный интервал — добавляет его значение в заголовок.
 *
 * @param {number} seconds — текущий интервал вкладки.
 * @returns {string}
 */
function customTitle(seconds) {
  const isCustom = seconds > 0 && !PRESET_INTERVALS.has(seconds);
  return isCustom
    ? `Задать своё время… (${formatBadge(seconds)})`
    : "Задать своё время…";
}

/**
 * Обновляет badge (текст и фон) на иконке расширения для конкретной вкладки.
 *
 * @param {number} tabId   — идентификатор вкладки.
 * @param {number} seconds — интервал (0 = снять badge).
 * @returns {Promise<void>}
 */
async function updateBadge(tabId, seconds) {
  const text = formatBadge(seconds);
  const color = text ? BADGE_COLOR_ACTIVE : BADGE_COLOR_INACTIVE;
  try {
    await Promise.all([
      chrome.action.setBadgeText({ text, tabId }),
      chrome.action.setBadgeBackgroundColor({ color, tabId }),
    ]);
  } catch {
    /* Вкладка уже закрыта — игнорируем. */
  }
}

/**
 * Программно инжектирует content.js в указанную вкладку.
 *
 * Требует, чтобы у расширения уже был activeTab-грант на эту вкладку
 * (получен при клике пользователя по нашему пункту ПКМ-меню). На привилегированных
 * страницах (chrome://, about:, PDF-viewer, Web Store и т.п.) инъекция невозможна —
 * возвращает false, ошибка поглощается.
 *
 * injectImmediately: true приближает семантику к run_at: document_start
 * (скрипт выполняется как можно раньше относительно момента инъекции).
 *
 * @param {number} tabId — идентификатор вкладки.
 * @returns {Promise<boolean>} true — инъекция прошла успешно; false — нет прав или привилегированная страница.
 */
async function injectContentScript(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: false },
      files: [CONTENT_SCRIPT_FILE],
      injectImmediately: true,
    });
    return true;
  } catch {
    /* Нет activeTab-гранта (user ушёл на другой origin) или привилегированная страница. */
    return false;
  }
}

/**
 * Безопасно отправляет сообщение content-скрипту вкладки.
 * Если скрипт ещё не инициализирован — молча завершается.
 *
 * @param {number} tabId    — идентификатор вкладки.
 * @param {number} interval — новый интервал обновления (0 = отключить).
 * @returns {Promise<void>}
 */
async function notifyContentScript(tabId, interval) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: "tr_set", interval });
  } catch {
    /* Content-скрипт не загружен (chrome://, edge://, ещё не инжектирован и т.п.). */
  }
}

/**
 * Запрашивает у пользователя произвольный интервал через window.prompt(),
 * инжектируемый в целевую страницу через chrome.scripting.executeScript.
 *
 * @param {number} tabId — вкладка, в которую инжектируется prompt.
 * @returns {Promise<?number>} Интервал в секундах или null (отмена / ошибка).
 */
async function askCustomInterval(tabId) {
  try {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const raw = window.prompt("Введите интервал обновления в секундах:", "30");
        if (raw === null) return null;
        const parsed = Number(raw.replace(",", "."));
        return Number.isFinite(parsed) && parsed >= 1
          ? Math.round(parsed)
          : null;
      },
    });
    return frame?.result ?? null;
  } catch {
    return null; // Инъекция невозможна (chrome://, PDF-viewer, Web Store и пр.)
  }
}

/**
 * Синхронизирует checked-состояние пунктов меню с текущим интервалом.
 *
 * @param {number} seconds — интервал обновления активной вкладки.
 * @returns {Promise<void>}
 */
async function syncMenuState(seconds) {
  const isCustom = seconds > 0 && !PRESET_INTERVALS.has(seconds);
  const updates = [
    chrome.contextMenus.update("tr_3",     { checked: seconds === 3  }),
    chrome.contextMenus.update("tr_5",     { checked: seconds === 5  }),
    chrome.contextMenus.update("tr_10",    { checked: seconds === 10 }),
    chrome.contextMenus.update("tr_15",    { checked: seconds === 15 }),
    chrome.contextMenus.update("tr_off",   { checked: seconds === 0  }),
    chrome.contextMenus.update("tr_custom", {
      checked: isCustom,
      title:   customTitle(seconds),
    }),
  ];
  try {
    await Promise.all(updates);
  } catch {
    /* Меню ещё не создано / SW только проснулся — невелика беда. */
  }
}

/**
 * Читает сохранённый интервал вкладки из хранилища.
 *
 * @param {number} tabId — идентификатор вкладки.
 * @returns {Promise<number>} Интервал в секундах (0, если не задан).
 */
async function getTabInterval(tabId) {
  const key = storageKey(tabId);
  const data = await sessionStore.get(key);
  return data[key] || 0;
}

/* ═══════════════════════════════════════════════════════════
 *  Создание контекстного меню
 * ═══════════════════════════════════════════════════════════ */

/**
 * (Пере)создаёт дерево контекстного меню.
 * Вызывается при установке/обновлении расширения и при старте браузера.
 */
function buildContextMenu() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id:       MENU_PARENT_ID,
      title:    "Обновлять страницу каждые",
      contexts: ["page"],
    });

    for (const item of MENU_ITEMS) {
      chrome.contextMenus.create({
        id:       item.id,
        parentId: MENU_PARENT_ID,
        title:    item.title,
        type:     "radio",
        checked:  item.id === "tr_off",
        contexts: ["page"],
      });
    }
  });
}

/*
 * Регистрация слушателей — СТРОГО на верхнем уровне (требование MV3).
 */
chrome.runtime.onInstalled.addListener(buildContextMenu);
chrome.runtime.onStartup.addListener(buildContextMenu);

/* ═══════════════════════════════════════════════════════════
 *  Обработка кликов по меню
 * ═══════════════════════════════════════════════════════════ */

/**
 * Обработчик клика по любому пункту подменю Tab Refresher.
 * ПКМ-клик по пункту ЭТОГО расширения автоматически выдаёт activeTab на tab.id.
 *
 * @param {chrome.contextMenus.OnClickData} info — данные о клике.
 * @param {chrome.tabs.Tab}                 tab  — вкладка, на которой вызвано меню.
 */
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab?.id) return;

  const item = MENU_ITEMS.find((x) => x.id === info.menuItemId);
  if (!item) return;

  /* Определяем целевой интервал. */
  let seconds = item.interval;

  if (seconds === null) {
    /* «Задать своё время…» — запрашиваем значение. */
    seconds = await askCustomInterval(tab.id);
    if (seconds === null) {
      /* Пользователь отменил — восстанавливаем предыдущее состояние меню. */
      const previous = await getTabInterval(tab.id);
      await syncMenuState(previous);
      return;
    }
  }

  /* Сохраняем / удаляем настройку вкладки. */
  const key = storageKey(tab.id);
  if (seconds === 0) {
    await sessionStore.remove(key);
  } else {
    await sessionStore.set({ [key]: seconds });
    /* Инжектируем content.js только при активации автообновления.
       Для «Откл.» инъекция не нужна — если скрипт уже запущен,
       он получит tr_set(interval=0) через notifyContentScript и остановится. */
    await injectContentScript(tab.id);
  }

  /* Обновляем UI и оповещаем content-скрипт. */
  await Promise.all([
    syncMenuState(seconds),
    updateBadge(tab.id, seconds),
    notifyContentScript(tab.id, seconds),
  ]);
});

/* ═══════════════════════════════════════════════════════════
 *  Повторная инъекция content.js после reload / навигации
 * ═══════════════════════════════════════════════════════════ */

/**
 * После перезагрузки страницы content.js перестаёт существовать (он не
 * зарегистрирован статически в content_scripts). Этот слушатель повторно
 * инжектирует его в те вкладки, для которых сохранён активный интервал.
 *
 * Работает благодаря тому, что activeTab-грант сохраняется при same-origin
 * reload. Если пользователь перешёл на другой origin, инъекция упадёт (silently),
 * и цикл автообновления естественным образом прекратится.
 *
 * Чтобы минимизировать накладные расходы, запускается только при
 * status === "complete" и только если для вкладки есть стор-запись.
 *
 * @param {number} tabId
 * @param {chrome.tabs.TabChangeInfo} changeInfo
 */
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (changeInfo.status !== "complete") return;
  const interval = await getTabInterval(tabId);
  if (interval <= 0) return;

  const injected = await injectContentScript(tabId);
  if (!injected) {
    /* activeTab потерян (новый origin) или привилегированная страница — чистим состояние. */
    await sessionStore.remove(storageKey(tabId));
    await updateBadge(tabId, 0);
  }
});

/* ═══════════════════════════════════════════════════════════
 *  Синхронизация меню при переключении вкладок
 * ═══════════════════════════════════════════════════════════ */

/**
 * При активации вкладки обновляет радио-маркеры меню.
 * Состояние контекстного меню в Chrome — глобальное, а не per-tab.
 *
 * @param {{tabId: number, windowId: number}} activeInfo
 */
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  const interval = await getTabInterval(tabId);
  await syncMenuState(interval);
});

/* ═══════════════════════════════════════════════════════════
 *  Обмен сообщениями с content-скриптом
 * ═══════════════════════════════════════════════════════════ */

/**
 * Отвечает на запрос "tr_get" от content-скрипта.
 * Content-скрипт шлёт этот запрос при каждой (ре)инициализации,
 * чтобы узнать, нужно ли планировать следующий reload.
 *
 * Попутно восстанавливает badge для вкладки (после reload per-tab badge
 * сбрасывается Chrome, поэтому возвращаем его из storage).
 */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== "tr_get" || sender.tab?.id == null) return false;

  const tabId = sender.tab.id;
  const key = storageKey(tabId);
  sessionStore.get(key).then((data) => {
    const interval = data[key] || 0;
    sendResponse({ interval });
    updateBadge(tabId, interval);
  });

  return true; // Указывает Chrome держать канал открытым для асинхронного ответа.
});

/* ═══════════════════════════════════════════════════════════
 *  Очистка при закрытии вкладки
 * ═══════════════════════════════════════════════════════════ */

/**
 * Удаляет данные вкладки из хранилища при её закрытии.
 *
 * @param {number} tabId — закрытая вкладка.
 */
chrome.tabs.onRemoved.addListener((tabId) => {
  sessionStore.remove(storageKey(tabId));
});

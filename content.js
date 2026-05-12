/**
 * @fileoverview Content-скрипт расширения Tab Refresher.
 *
 * Запускается в каждой вкладке при загрузке страницы (run_at: document_start).
 * Обеспечивает автоматическое обновление по таймеру.
 *
 * Принцип работы:
 *  1. При старте запрашивает у service worker сохранённый интервал для этой вкладки.
 *  2. Если интервал задан — планирует ОДИН setTimeout(location.reload, N * 1000).
 *  3. После reload скрипт инициализируется заново и цикл повторяется.
 *  4. При переключении вкладки (Page Visibility API) таймер ПРИОСТАНАВЛИВАЕТСЯ
 *     и возобновляется с оставшимся временем — не тратим ресурсы на скрытые вкладки,
 *     при этом не обнуляем обратный отсчёт.
 *
 * Обёрнут в IIFE, чтобы не загрязнять глобальную область страницы.
 *
 * @version 1.0.0
 * @license MIT
 */

"use strict";

(() => {
  /* ═══════════════════════════════════════════════════════════
   *  Состояние таймера
   * ═══════════════════════════════════════════════════════════ */

  /** @type {?number} Идентификатор активного setTimeout. */
  let timerId = null;

  /** @type {number} Текущий интервал обновления (секунды). 0 = отключено. */
  let currentInterval = 0;

  /** @type {number} Время (ms, performance.now) когда таймер был запущен. */
  let timerStartedAt = 0;

  /** @type {number} Остаток (ms) до reload при паузе на hidden-вкладке. */
  let remainingMs = 0;

  /* ═══════════════════════════════════════════════════════════
   *  Управление таймером
   * ═══════════════════════════════════════════════════════════ */

  /**
   * Запускает (или перезапускает) таймер обновления страницы.
   *
   * @param {number} delayMs — задержка до reload в миллисекундах.
   */
  function startTimer(delayMs) {
    stopTimer();
    if (delayMs <= 0) return;
    timerStartedAt = performance.now();
    remainingMs = delayMs;
    timerId = setTimeout(() => location.reload(), delayMs);
  }

  /**
   * Останавливает текущий таймер, если он активен.
   */
  function stopTimer() {
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
  }

  /**
   * Устанавливает новый интервал обновления.
   * Если interval ≤ 0 — таймер останавливается.
   * Если страница скрыта — интервал запоминается, таймер запустится при возврате.
   *
   * @param {number} seconds — интервал обновления в секундах.
   */
  function applyInterval(seconds) {
    const s = Number(seconds);
    currentInterval = Number.isFinite(s) && s > 0 ? s : 0;

    if (currentInterval <= 0) {
      stopTimer();
      remainingMs = 0;
      return;
    }

    remainingMs = currentInterval * 1000;

    /* Запускаем таймер только если вкладка видима. */
    if (document.visibilityState === "visible") {
      startTimer(remainingMs);
    }
  }

  /* ═══════════════════════════════════════════════════════════
   *  Обработка видимости вкладки (Page Visibility API)
   * ═══════════════════════════════════════════════════════════ */

  /**
   * Приостанавливает таймер при скрытии вкладки и возобновляет при возврате.
   * Это экономит CPU/сеть и предотвращает неожиданный reload фоновой вкладки.
   */
  function onVisibilityChange() {
    if (currentInterval <= 0) return;

    if (document.visibilityState === "hidden") {
      /* Вкладка скрыта — вычисляем остаток и останавливаем таймер. */
      if (timerId !== null) {
        const elapsed = performance.now() - timerStartedAt;
        remainingMs = Math.max(remainingMs - elapsed, 0);
        stopTimer();
      }
    } else {
      /* Вкладка снова видима — возобновляем с оставшимся временем. */
      startTimer(remainingMs > 0 ? remainingMs : currentInterval * 1000);
    }
  }

  document.addEventListener("visibilitychange", onVisibilityChange);

  /* ═══════════════════════════════════════════════════════════
   *  Инициализация: запрос сохранённого интервала у SW
   * ═══════════════════════════════════════════════════════════ */

  try {
    chrome.runtime.sendMessage({ type: "tr_get" }, (response) => {
      if (chrome.runtime.lastError) return; // SW не доступен — штатная ситуация
      if (response?.interval) applyInterval(response.interval);
    });
  } catch {
    /* Extension context invalidated (расширение обновлено/удалено) — бездействуем. */
  }

  /* ═══════════════════════════════════════════════════════════
   *  Приём команд из service worker (ПКМ → меню)
   * ═══════════════════════════════════════════════════════════ */

  /**
   * Обрабатывает сообщение "tr_set" от background.js.
   * Приходит сразу после выбора пункта в контекстном меню,
   * без необходимости перезагрузки страницы.
   *
   * @param {{type: string, interval: number}} msg — сообщение от SW.
   */
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "tr_set") {
      applyInterval(msg.interval);
    }
  });

  /* ═══════════════════════════════════════════════════════════
   *  Очистка при уничтожении страницы
   * ═══════════════════════════════════════════════════════════ */

  /**
   * Освобождает ресурсы при навигации / закрытии вкладки.
   * Событие pagehide надёжнее beforeunload (работает с bfcache).
   */
  window.addEventListener(
    "pagehide",
    () => {
      stopTimer();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    },
    { once: true },
  );
})();

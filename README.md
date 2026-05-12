# Tab Refresher

Кросс-браузерное расширение для автоматического обновления вкладки через заданный интервал времени. Manifest V3, zero-dependency runtime.

## Поддерживаемые браузеры

| Браузер | Минимальная версия | Манифест | Фон. среда |
|---|---|---|---|
| **Google Chrome** | 116+ | `manifest.json` | Service Worker |
| **Chromium** | 116+ | `manifest.json` | Service Worker |
| **Microsoft Edge** | 116+ | `manifest.json` | Service Worker |
| **Opera** | 102+ | `manifest.json` | Service Worker |
| **Brave** | 1.57+ | `manifest.json` | Service Worker |
| **Yandex Browser** | 23.7+ | `manifest.json` | Service Worker |
| **Vivaldi** | 6.2+ | `manifest.json` | Service Worker |
| **Mozilla Firefox** | 115+ | `manifest.firefox.json` | Event Page |

## Возможности

- **Контекстное меню (ПКМ)** → «Обновлять страницу каждые» → 3 / 5 / 10 / 15 сек., своё время, откл.
- **Радио-маркеры**: выбранный пункт отмечается точкой (●) или галочкой в зависимости от браузера.
- **Badge** на иконке расширения показывает активный интервал («5с», «1м», «2ч»).
- **Per-tab**: интервал независимый для каждой вкладки.
- **Page Visibility API**: таймер приостанавливается на скрытых вкладках, возобновляется при возврате с учётом остатка.
- **Автоочистка**: данные вкладки удаляются при закрытии вкладки / перезапуске браузера.
- **Fallback storage**: автоматически использует `storage.local`, если `storage.session` недоступен.
- **0 предупреждений при установке**: расширение не просит никаких разрешений (ни «на всех сайтах», ни «истории просмотров»). Доступ к вкладке выдаётся лишь временно — в момент клика пользователя по пункту нашего ПКМ-меню (`activeTab`).

## Сборка

```bash
npm install              # установка dev-зависимостей
npm run build            # создаёт dist/ (Chromium) и dist-firefox/ (Firefox)
npm run build:chromium   # только dist/
npm run build:firefox    # только dist-firefox/
```

После сборки структура:

```
dist/                ← для Chrome, Chromium, Edge, Opera, Brave, Yandex, Vivaldi
├── manifest.json
├── background.js
├── content.js
└── icons/

dist-firefox/        ← для Mozilla Firefox
├── manifest.json    (создан из manifest.firefox.json)
├── background.js
├── content.js
└── icons/
```

## Установка в каждый браузер

### Chrome / Chromium

1. `chrome://extensions/`
2. Включите **«Режим разработчика»** (справа вверху).
3. **«Загрузить распакованное»** → выберите папку `dist/`.

### Microsoft Edge

1. `edge://extensions/`
2. Включите **«Режим разработчика»**.
3. **«Загрузить распакованное»** → папка `dist/`.

### Opera

1. `opera://extensions/`
2. Включите **«Developer mode»**.
3. **«Load unpacked»** → папка `dist/`.

### Brave

1. `brave://extensions/`
2. Включите **«Developer mode»**.
3. **«Load unpacked»** → папка `dist/`.

### Yandex Browser

1. `browser://tune/`  или  `browser://extensions/`
2. Включите **«Режим разработчика»**.
3. **«Загрузить распакованное расширение»** → папка `dist/`.

### Vivaldi

1. `vivaldi://extensions/`
2. Включите **«Developer mode»**.
3. **«Load unpacked»** → папка `dist/`.

### Mozilla Firefox

> В Firefox распакованное расширение загружается как **временное** (сбрасывается при перезапуске).
> Для постоянной установки потребуется подпись через `about:addons` или [AMO](https://addons.mozilla.org/).

1. `about:debugging#/runtime/this-firefox`
2. **«Load Temporary Add-on…»**
3. Выберите файл `dist-firefox/manifest.json`.

Для постоянной установки:
```bash
cd dist-firefox
zip -r ../tab_refresher-firefox.zip .
# Подписать через AMO → drag&drop полученный .xpi в about:addons
```

## Использование (общее для всех браузеров)

1. Правый клик на любой странице → **«Обновлять страницу каждые»**.
2. Выберите интервал:
   - **3 сек.**, **5 сек.**, **10 сек.**, **15 сек.** — фиксированные;
   - **Задать своё время…** — введите значение в диалоге;
   - **Откл.** — остановить обновление.
3. Активный пункт помечается маркером, на иконке расширения появляется badge с интервалом.

## Архитектура

```
┌─────────────────┐   ПКМ   ┌──────────────────┐
│  Context Menu   │◀────────│     Браузер       │
└────────┬────────┘         └──────────────────┘
         │ onClicked (→ activeTab grant)
         ▼
┌──────────────────────────────────────────────┐
│  Service Worker (Chromium) / Event Page (FF) │
│  ──────────────────────────────────────      │
│  • chrome.storage.session  ← per-tab state   │
│  • chrome.action.setBadgeText  (badge)       │
│  • chrome.contextMenus.update  (radio sync)   │
│  • chrome.tabs.onActivated → syncMenuState    │
│  • chrome.tabs.onUpdated → re-inject content  │
│  • chrome.scripting.executeScript (inject)    │
└─────────┬──────────────────────┬─────────────┘
          │ tr_set               │ tr_get (ответ)
          │ + executeScript      │
          ▼                      ▲
┌──────────────────────────────────────────────┐
│  Content Script (content.js)                 │
│  ──────────────────────────                  │
│  • setTimeout(location.reload, N*1000)       │
│  • visibilitychange → pause / resume          │
│  • pagehide → cleanup                         │
└──────────────────────────────────────────────┘
```

### Почему разные манифесты для Firefox и Chromium?

Firefox в MV3 использует **event pages** (`background.scripts`), а Chromium — **service workers** (`background.service_worker`). Эти поля взаимоисключающие: Chromium отклоняет манифест с `scripts` в MV3, Firefox до версии 121 отклонял `service_worker`. Два манифеста с общим кодом — самое чистое решение.

### Почему setTimeout в content-скрипте, а не chrome.alarms?

| Подход | Проблема |
|---|---|
| `chrome.alarms` | минимум **30 секунд** в MV3 → не годится для 5–15 с |
| `setInterval` в SW/EventPage | завершается через **~30 секунд простоя** → таймер теряется |
| **`setTimeout` в content-скрипте** | таймер живёт со страницей, GC автоматом |

После `location.reload()` content-скрипт нужно инжектировать заново (он не объявлен в `content_scripts` манифеста). Этим занимается слушатель `chrome.tabs.onUpdated` в фоновой среде: для каждой вкладки с сохранённым интервалом, как только её статус становится `"complete"`, SW вызывает `chrome.scripting.executeScript({files: ["content.js"]})`. `activeTab`-грант, полученный при первом клике по пункту меню, сохраняется при same-origin reload, поэтому инъекция проходит без повторного подтверждения от пользователя. Цикл самоподдерживающийся.

### Почему ноль предупреждений при установке?

Расширение сознательно обходится без «шумных» разрешений:

| Разрешение | Статус | Что показал бы браузер |
|---|---|---|
| `contextMenus` | ✅ используется | ничего (silent) |
| `storage` | ✅ используется | ничего (silent) |
| `scripting` | ✅ используется | ничего (silent) |
| `activeTab` | ✅ используется | ничего (temporary access) |
| `host_permissions: <all_urls>` | ❌ НЕ используется | «Read and change all your data on all websites» |
| `tabs` | ❌ НЕ используется | «Read your browsing history» |
| `content_scripts` | ❌ НЕ используется | «Read and change all your data on all websites» |

Компромисс: расширение работает только на тех вкладках, где пользователь сам активировал его через ПКМ-меню. Для этой задачи (вручную включить автообновление на конкретной странице) — идеально.

## Разработка

```bash
npm install              # установка dev-зависимостей
npm run check            # lint + validate + unit tests (быстро)
npm run test:unit        # юнит-тесты (node --test)
npm run test:e2e         # полный E2E в реальном Chrome через puppeteer-core
npm run build            # собрать обе версии
```

### Структура проекта

```
tab_refresher/
├── manifest.json              # Chromium MV3
├── manifest.firefox.json      # Firefox MV3
├── background.js              # Общий кросс-браузерный код
├── content.js                 # Общий кросс-браузерный код
├── icons/                     # 16/48/128 PNG
├── dist/                      # Сборка для Chromium (создаётся)
├── dist-firefox/              # Сборка для Firefox (создаётся)
├── tests/
│   ├── validate-manifest.js   # Валидация обоих манифестов
│   ├── background.test.js     # Юнит-тесты background + fallback storage
│   ├── content.test.js        # Юнит-тесты content.js
│   ├── e2e.test.js            # E2E в реальном Chrome (puppeteer-core)
│   └── build.js               # Кросс-браузерный build-скрипт
├── eslint.config.mjs          # ESLint 9 flat config
├── package.json
├── README.md
├── LICENSE
└── .gitignore
```

## Покрытие тестами

| Слой | Инструмент | Тестов |
|---|---|---|
| JSON schema (оба манифеста) | `validate-manifest.js` | 60+ |
| `background.js` (fallback storage, onUpdated re-inject) | `node:test` + VM-моки | 36 |
| `content.js` (вкл. Page Visibility) | `node:test` + VM-моки | 13 |
| **Сквозной E2E** | `puppeteer-core` + Chrome for Testing | 7 |

## Права (одинаковы для всех браузеров)

Минимальный набор — **0 предупреждений** при установке.

| Permission | Причина | User-visible warning |
|---|---|---|
| `contextMenus` | Создание ПКМ-меню | нет |
| `storage` | `chrome.storage.session` / `.local` для per-tab интервалов | нет |
| `scripting` | Инъекция `content.js` + prompt через `executeScript` | нет |
| `activeTab` | Временный доступ к вкладке на момент пользовательского жеста | нет |

**Не запрашивается** ни `host_permissions: <all_urls>`, ни `tabs`, ни `content_scripts` — именно эти три источника генерируют предупреждения «на всех сайтах» / «истории просмотров».

## Лицензия

MIT

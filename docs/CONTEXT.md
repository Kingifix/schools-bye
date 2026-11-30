# schools.bye — подробный контекст

Неофициальный Android-клиент дневника schools.by. Tauri 2: Rust-бэкенд ходит на сайт/API, фронт — один TS-файл без фреймворка. Только Android (aarch64); десктоп не собирается (нет windres).

## Карта файлов
| файл | что внутри |
| --- | --- |
| `src-tauri/src/lib.rs` | все `#[tauri::command]`, HTTP, сессия. Секции `// --- NAME ---`: STATE, REST API, AUTH, SCHEDULE, LESSON DETAILS, NEW MARKS, FILE DOWNLOAD, SELF-UPDATE, FINAL, ENTRY POINT (регистрация команд в `generate_handler!`) |
| `src-tauri/src/parse.rs` | синхронный HTML-парсинг (scraper) страниц schools.by → serde-структуры (`Week`, `Quarter`, `OfficialMarks`, `NewMark`…) |
| `src/main.ts` | весь UI. Секции `// ---------- name ----------`: types, helpers (`$`, `store`=localStorage, `escapeHtml`, `linkify`, `toast`, `handleError`), schedule, lesson details, new marks, bottom sheet (`openSheet`/`closeSheet`), final, goal, self-update, auth |
| `src/styles.css` | токены цветов в `:root` (темы переопределяют их инлайном, см. `docs/THEMES.md`), `--header-h`… |
| `index.html` | статичный каркас (хедер, `#update-banner`, `#schedule`, модалка логина) |
| `src-tauri/gen/android/app/src/main/java/com/koder/schoolsbye/FileViewerPlugin.kt` | Kotlin-плагин: `open` (chooser), `share` (долгое нажатие на файл), `install` (APK-установщик с проверкой подписи). Вызывается из Rust через `run_mobile_plugin` |
| `.github/workflows/release.yml` | CI-релиз |
| `.github/scripts/report.py` | блок «Проверка» в релизе: SHA-256, трекеры (εxodus), VirusTotal |

## Ключевые механизмы
- **HTTP-клиент** в `AppState.client` с `redirect: none` — редиректы обходим вручную (циклы с `LOCATION`). Ошибки сети → префикс `NETWORK`, истёкшая сессия → `SESSION_EXPIRED`; фронт разбирает в `handleError`.
- **Две авторизации**: cookie сайта (`Session.cookie`, `pupil_id`, `domain`) + токен `api.schools.by` (HMAC в `api_digest`, как у офиц. приложения). Токена может не быть (`NO_API_TOKEN`) — фронт деградирует.
- **Кэш на фронте**: `store` (localStorage), `weekCache`; `logout` делает `store.clear()`.
- **Самообновление**: `check_update` берёт `releases/latest` с GitHub, ищет `.apk` и его `digest` (sha256; без него обновление не предлагается). `install_update` качает только с github.com/*.githubusercontent.com, сверяет SHA-256, затем Kotlin `install` сверяет packageName и сертификат подписи (ошибки → `UPDATE_VERIFY`). Фронт: проверка при старте и при возврате в приложение (не чаще раза в 30 мин), результат кэшируется в `update-info`; заметки релиза рендерит мини-Markdown `markdown()`.

## Фичи 0.6
- **Темы**: `THEMES`-блок в `main.ts` (встроенные + свои в `localStorage: themes/theme`), `applyTheme` ставит CSS-переменные на `:root`. Формат JSON — `docs/THEMES.md`.
- **Расписание**: время урока приходит из REST (`time_start/time_end`, `lesson_times` в `parse.rs` ищет поля generic'ом — формат API не подтверждён); автопрокрутка `alignSchedule` живёт, пока пользователь не коснулся экрана (`autoPending`), пересчитывается после загрузки деталей.
- **Итоги**: `current.subjects` содержит все предметы с уроками (даже без отметок); порядок отметок — по неделям (сортировка в `crawl_quarter`). Свои отметки (`manual-marks`, `✎`), скрытые предметы (`hidden-subjects`), нужное число отметок `NEED_QUARTER/NEED_HALF`.
- **Хронология**: `chrono*` в `main.ts`, бесконечный скролл через IntersectionObserver, данные недель — `getWeekData`/`loadQuarterWeeks` (кеш `weekCache`/`quarterWeeks`).
- **Уведомления/вибрация/статус-бар**: Kotlin-мост `AndroidNative` в `MainActivity.kt` (`setLightBars`, `tick/thud`, `schedule` → AlarmManager → `NotifyReceiver`). Сводку собирает фронт (`buildNotifications`) из уже известных недель и отдаёт на 8 дней вперёд; в фоне сеть не ходит.
- Системный скроллбар WebView выключен в `MainActivity.kt`, рисуется только свой `#scroll-thumb`.

## Релиз
1. Поднять версию в `package.json` **и** `src-tauri/Cargo.toml` (tauri.conf.json читает package.json).
2. Push в `main` → Actions соберёт подписанный APK, создаст `vX.Y.Z`.
3. Заметки релиза: если есть `.github/notes/vX.Y.Z.md` — «Что нового» берётся из него (коротким списком, без пафоса; писать до пуша). Иначе автоматически: «Что нового» = сабжекты коммитов с прошлого тега (`ci:`/`chore:`/`deps:`/`build:`/`docs:` скрыты, префикс `feat:`/`fix:` срезается) → ссылка на diff → блок проверок. **Сабжекты пользовательских коммитов — по-русски, понятно школьнику; подробности в теле.**
4. Кэши CI: rust-cache, gradle (setup-java), bun, NDK.
5. Версии: новые функции → minor (0.6.0), исправления → patch (0.6.1). Только X.Y.Z.
6. Секреты Actions: `ANDROID_KEYSTORE_BASE64` (`base64 -w0 my-release-key.jks`), `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`, `VT_API_KEY`.
7. Локально: `bun install && bun tauri android build --apk --target aarch64` → `src-tauri/gen/android/app/build/outputs/apk/universal/release/`. Подпись: `src-tauri/gen/android/keystore.properties` (не в git). Иконка: `bun tauri icon src-tauri/icon-src/icon.svg`.

## Ловушки
- Ключ подписи (`*.jks`, `keystore.properties`) не в git; смена ключа ломает самообновление.
- `src-tauri/gen/android` в git — правки Kotlin коммитить.
- Python-генерация TS через heredoc съедает `\n`/`\r` — проверяй tsc.
- `cargo check` на хосте падает (windres / нет clang для ring) — проверяй через android build.

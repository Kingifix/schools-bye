# AGENTS.md — schools.bye

Fast, deterministic execution guide. Read this before touching the project.

## Working directory
`C:/Users/Adminius/.t3/projects/schools-by-app` (a junction to `D:\Projects\projects\schools-by-app`).

## Build (exact command)
```bash
source /d/dev-tools/tauri-env.sh && bun tauri android build --apk --target aarch64
```
- `source /d/dev-tools/tauri-env.sh` puts bun/cargo/JDK/NDK on PATH and sets `TAURI_APP_PATH` / `TAURI_FRONTEND_PATH` to the canonical `D:\Projects\projects\schools-by-app` paths.
- `.apk` output: `D:\Projects\projects\schools-by-app\src-tauri\gen\android\app\build\outputs\apk\universal\release\app-universal-release.apk`
- Type check: `bun x tsc --noEmit -p .`

### AssetDirOutsideOfAppRoot (root cause + fix)
`.t3/projects/schools-by-app` is a junction to `D:\Projects\projects\schools-by-app`. tauri-cli canonicalizes `asset_dir` but not `root_dir`, so `assets` resolves outside `src-tauri` and panics. Fix (already in `/d/dev-tools/tauri-env.sh`): export `TAURI_APP_PATH="D:/Projects/projects/schools-by-app/src-tauri"` and `TAURI_FRONTEND_PATH="D:/Projects/projects/schools-by-app"`. Do not remove the junction; do not re-add `assets` config.

## Execution rules
- Read target files directly (`read`) instead of repeating `grep`/`cat`.
- Never retry a failed build more than once without diagnosing the error first.
- Keep edits minimal and atomic; one file per change.
- Version bumps: `package.json` + `src-tauri/Cargo.toml`; push to `main` = release.
- Commit subjects in Russian, understandable to a schoolkid.
- Signing key not in git; `src-tauri/gen/android` is committed.

## Key files / selectors
- `index.html` — shell: `#app-header`, `#title-btn`, `#view-label`, `#progress-bar`, `#update-banner`, `#view-menu`, `#schedule-view`/`#schedule`, `#chrono-view`/`#chrono-list`, `#final-view`/`#final-table-wrap`, `#login-modal`/`#login-form`, `#sheet` (popup), `#sheet-backdrop`, `#toast`, `#week-nav`, `#settings-btn`, `#logout-btn`, `#chrono-btn`.
- `src/styles.css` — theme variables (`--background`, `--accent`, `--card-2`, `--border`, `--muted-foreground`, `--green-fg`, `--danger`), `.legend-chip` (line ~559) and `.legend-chip.own` (line ~986), `.sheet`/`.sheet-item` (~571/~594), lesson-details popup `.det-*` (~373), settings `.set-group`/`.set-btn` (~845), themes `.theme-row`/`.theme-editor` (~877).
- `src/main.ts` — single UI file. Themes: `interface Theme` (~275), `BUILTIN_THEMES` (~300), `customThemes`/`themeId` (~320), `applyTheme` (~344), `selectTheme` (~355), settings (~2003), theme editor (~2259). Data fetching via `invoke`: `fetch_quarters` (~448), `fetch_schedule` (~497), `fetch_lesson_details` (~540), `fetch_new_marks` (~732), `fetch_attachments` (~1194), `fetch_final` (~1841), `check_update` (~1926), `app_version` (~1989), `debug_api` (~2243), `restore_session` (~2624). Popup/settings containers: `#sheet`, `#settings-btn` → `showSettings()`.
- `src-tauri/src/lib.rs` — Rust commands/HTTP; `src-tauri/src/parse.rs` — HTML parsing.
- `src-tauri/gen/android/.../FileViewerPlugin.kt` — Kotlin plugin.
- `docs/CONTEXT.md` — architecture/release details (update on architecture/CI change).
- `.github/workflows/release.yml` — CI.

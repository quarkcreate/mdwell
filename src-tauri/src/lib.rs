mod commands;
mod error;
mod services;

use commands::files;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{Emitter, Manager};

/// 冷启动待打开文件队列。
/// macOS 上 Finder 双击启动时 RunEvent::Opened 可能早于前端注册 open-file 监听，
/// 此时先暂存，前端就绪后调用 take_pending_files 取走；热启动直接 emit，不重复打开。
#[derive(Default)]
struct PendingOpen {
    inner: Mutex<PendingOpenInner>,
}

#[derive(Default)]
struct PendingOpenInner {
    paths: Vec<String>,
    frontend_ready: bool,
}

impl PendingOpen {
    /// 前端未就绪则入队；就绪则直接发事件。
    fn push_or_emit(&self, app: &tauri::AppHandle, path: String) {
        let emit_now = {
            let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if inner.frontend_ready {
                true
            } else {
                inner.paths.push(path.clone());
                false
            }
        };
        if emit_now {
            let _ = app.emit("open-file", path);
        }
    }

    /// 前端是否已完成启动（注册监听并取走冷启动队列）。
    fn frontend_ready(&self) -> bool {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .frontend_ready
    }
}

/// 前端注册好 open-file 监听后调用：置就绪并把暂存文件一次性取走。
#[tauri::command]
fn take_pending_files(queue: tauri::State<'_, PendingOpen>) -> Vec<String> {
    let mut inner = queue.inner.lock().unwrap_or_else(|e| e.into_inner());
    inner.frontend_ready = true;
    std::mem::take(&mut inner.paths)
}

/// macOS 原生菜单「关闭标签」的菜单项 id。
#[cfg(target_os = "macos")]
const CLOSE_TAB_MENU_ID: &str = "close-tab";
/// macOS 原生菜单「退出」的菜单项 id（自定义，避免预置 quit 的 terminate: 杀进程）。
#[cfg(target_os = "macos")]
const QUIT_MENU_ID: &str = "quit-app";
/// Edit 菜单的撤销/重做改为自定义项：预定义项走 responder chain，
/// 对 CodeMirror（尤其表格 widget 内）历史无效，需由前端显式执行。
#[cfg(target_os = "macos")]
const UNDO_MENU_ID: &str = "undo-app";
#[cfg(target_os = "macos")]
const REDO_MENU_ID: &str = "redo-app";
/// 全选也改为自定义项：预定义 select_all 会抢走表格单元格内的 ⌘A
#[cfg(target_os = "macos")]
const SELECT_ALL_MENU_ID: &str = "select-all-app";

/// 把主窗口从隐藏/最小化状态唤到前台，保证前端保存确认弹窗可见。
#[cfg(target_os = "macos")]
fn focus_main_window(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

/// 原生菜单文案（仅菜单这一层；其余界面文案由前端 i18n 提供）。
#[cfg(target_os = "macos")]
struct MenuLabels {
    file: &'static str,
    edit: &'static str,
    window: &'static str,
    close_tab: &'static str,
    undo: &'static str,
    redo: &'static str,
    cut: &'static str,
    copy: &'static str,
    paste: &'static str,
    select_all: &'static str,
    quit: &'static str,
}

#[cfg(target_os = "macos")]
fn menu_labels(lang: &str) -> MenuLabels {
    match lang {
        "zh-CN" | "zh-Hans" => MenuLabels {
            file: "文件",
            edit: "编辑",
            window: "窗口",
            close_tab: "关闭标签",
            undo: "撤销",
            redo: "重做",
            cut: "剪切",
            copy: "复制",
            paste: "粘贴",
            select_all: "全选",
            quit: "退出 mdwell",
        },
        "zh-TW" | "zh-Hant" | "zh-HK" | "zh-MO" => MenuLabels {
            file: "檔案",
            edit: "編輯",
            window: "視窗",
            close_tab: "關閉分頁",
            undo: "復原",
            redo: "重做",
            cut: "剪下",
            copy: "複製",
            paste: "貼上",
            select_all: "全選",
            quit: "結束 mdwell",
        },
        "ja" => MenuLabels {
            file: "ファイル",
            edit: "編集",
            window: "ウインドウ",
            close_tab: "タブを閉じる",
            undo: "取り消す",
            redo: "やり直す",
            cut: "カット",
            copy: "コピー",
            paste: "ペースト",
            select_all: "すべてを選択",
            quit: "mdwell を終了",
        },
        "ko" => MenuLabels {
            file: "파일",
            edit: "편집",
            window: "윈도우",
            close_tab: "탭 닫기",
            undo: "실행 취소",
            redo: "다시 실행",
            cut: "오려두기",
            copy: "복사하기",
            paste: "붙여넣기",
            select_all: "전체 선택",
            quit: "mdwell 종료",
        },
        "es" => MenuLabels {
            file: "Archivo",
            edit: "Edición",
            window: "Ventana",
            close_tab: "Cerrar pestaña",
            undo: "Deshacer",
            redo: "Rehacer",
            cut: "Cortar",
            copy: "Copiar",
            paste: "Pegar",
            select_all: "Seleccionar todo",
            quit: "Salir de mdwell",
        },
        "fr" => MenuLabels {
            file: "Fichier",
            edit: "Édition",
            window: "Fenêtre",
            close_tab: "Fermer l’onglet",
            undo: "Annuler",
            redo: "Rétablir",
            cut: "Couper",
            copy: "Copier",
            paste: "Coller",
            select_all: "Tout sélectionner",
            quit: "Quitter mdwell",
        },
        "de" => MenuLabels {
            file: "Ablage",
            edit: "Bearbeiten",
            window: "Fenster",
            close_tab: "Tab schließen",
            undo: "Widerrufen",
            redo: "Wiederholen",
            cut: "Ausschneiden",
            copy: "Kopieren",
            paste: "Einsetzen",
            select_all: "Alles auswählen",
            quit: "mdwell beenden",
        },
        "pt-BR" | "pt" => MenuLabels {
            file: "Arquivo",
            edit: "Editar",
            window: "Janela",
            close_tab: "Fechar Aba",
            undo: "Desfazer",
            redo: "Refazer",
            cut: "Recortar",
            copy: "Copiar",
            paste: "Colar",
            select_all: "Selecionar Tudo",
            quit: "Sair do mdwell",
        },
        "ru" => MenuLabels {
            file: "Файл",
            edit: "Правка",
            window: "Окно",
            close_tab: "Закрыть вкладку",
            undo: "Отменить",
            redo: "Повторить",
            cut: "Вырезать",
            copy: "Скопировать",
            paste: "Вставить",
            select_all: "Выбрать все",
            quit: "Завершить mdwell",
        },
        _ => MenuLabels {
            file: "File",
            edit: "Edit",
            window: "Window",
            close_tab: "Close Tab",
            undo: "Undo",
            redo: "Redo",
            cut: "Cut",
            copy: "Copy",
            paste: "Paste",
            select_all: "Select All",
            quit: "Quit mdwell",
        },
    }
}

/// 构建 macOS 原生菜单：不使用 Tauri 默认菜单（默认的 close_window 会占用 ⌘W
/// 并触发关窗/退出），改为把 ⌘W 绑定到自定义「关闭标签」菜单项，由前端处理。
#[cfg(target_os = "macos")]
fn build_macos_menu(
    app: &tauri::AppHandle,
    lang: &str,
) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};
    let labels = menu_labels(lang);

    let pkg = app.package_info();
    let about = AboutMetadata {
        name: Some(pkg.name.clone()),
        version: Some(pkg.version.to_string()),
        ..Default::default()
    };
    let app_menu = Submenu::with_items(
        app,
        pkg.name.clone(),
        true,
        &[
            &PredefinedMenuItem::about(app, None, Some(about))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            // 不能使用 PredefinedMenuItem::quit：muda 的 quit 走 terminate:，会直接杀进程，
            // 绕过前端保存确认。改为自定义菜单项，由 on_menu_event 通知前端。
            &MenuItem::with_id(
                app,
                QUIT_MENU_ID,
                labels.quit,
                true,
                Some("CmdOrCtrl+Q"),
            )?,
        ],
    )?;
    let file_menu = Submenu::with_items(
        app,
        labels.file,
        true,
        &[&MenuItem::with_id(
            app,
            CLOSE_TAB_MENU_ID,
            labels.close_tab,
            true,
            Some("CmdOrCtrl+W"),
        )?],
    )?;
    let edit_menu = Submenu::with_items(
        app,
        labels.edit,
        true,
        &[
            &MenuItem::with_id(app, UNDO_MENU_ID, labels.undo, true, Some("CmdOrCtrl+Z"))?,
            &MenuItem::with_id(
                app,
                REDO_MENU_ID,
                labels.redo,
                true,
                Some("CmdOrCtrl+Shift+Z"),
            )?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some(labels.cut))?,
            &PredefinedMenuItem::copy(app, Some(labels.copy))?,
            &PredefinedMenuItem::paste(app, Some(labels.paste))?,
            &MenuItem::with_id(
                app,
                SELECT_ALL_MENU_ID,
                labels.select_all,
                true,
                Some("CmdOrCtrl+A"),
            )?,
        ],
    )?;
    let window_menu = Submenu::with_items(
        app,
        labels.window,
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&app_menu, &file_menu, &edit_menu, &window_menu])
}

/// macOS 上 Cmd+Q / 系统退出会走 ExitRequested；确认保存完成后置位放行。
static ALLOW_EXIT: AtomicBool = AtomicBool::new(false);

/// 前端确认退出后调用：放行真正退出（macOS 需要绕过 ExitRequested 拦截）。
#[tauri::command]
fn exit_app(app: tauri::AppHandle) {
    ALLOW_EXIT.store(true, Ordering::SeqCst);
    app.exit(0);
}

fn startup_file_from_args() -> Option<String> {
    std::env::args_os()
        .skip(1)
        .map(|a| a.to_string_lossy().to_string())
        .find(|a| {
            let lower = a.to_lowercase();
            lower.ends_with(".md") || lower.ends_with(".markdown") || lower.ends_with(".txt")
        })
}

/// 首次启动参数中的待打开文件（文件关联/命令行打开）。
#[tauri::command]
fn startup_file() -> Option<String> {
    startup_file_from_args()
}

/// 打印当前页面：macOS 走 WKWebView 原生打印（window.print 在 WKWebView 里不可靠）。
#[tauri::command]
fn print_page(app: tauri::AppHandle) -> Result<(), crate::error::AppError> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| crate::error::AppError::Other("noMainWindow".into()))?;
    win.print()
        .map_err(|e| crate::error::AppError::OtherDetail("printFailed".into(), e.to_string()))
}

/// 切换界面语言：前端调用后重建 macOS 原生菜单（系统菜单项随语言变化）。
#[tauri::command]
fn set_language(app: tauri::AppHandle, lang: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let menu = build_macos_menu(&app, &lang).map_err(|e| e.to_string())?;
        app.set_menu(menu).map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (&app, &lang);
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .manage(PendingOpen::default())
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(path) = argv.iter().skip(1).find(|a| {
                let lower = a.to_lowercase();
                lower.ends_with(".md") || lower.ends_with(".markdown") || lower.ends_with(".txt")
            }) {
                app.state::<PendingOpen>().push_or_emit(app, path.clone());
            }
        }))
        .plugin(
            tauri_plugin_log::Builder::new()
                // 调试版保留 Trace；发布版只留 Info，避免 tao 的 TRACE 刷屏
                .level(if cfg!(debug_assertions) {
                    tauri_plugin_log::log::LevelFilter::Trace
                } else {
                    tauri_plugin_log::log::LevelFilter::Info
                })
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .on_window_event(|window, event| {
            // 原生关闭（标题栏 X / Alt+F4）一律先拦截，交由前端统一走保存确认；
            // 确认后前端调用 destroy() 直接销毁窗口，不再触发本分支。
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.emit("app-close-requested", ());
            }
        })
        .invoke_handler(tauri::generate_handler![
            files::read_text_file,
            files::write_text_file,
            files::file_metadata,
            files::path_exists,
            files::allow_asset_path,
            files::list_directory,
            files::save_image_bytes,
            files::copy_image_to_assets,
            files::write_export_file,
            exit_app,
            startup_file,
            take_pending_files,
            print_page,
            set_language
        ]);

    // macOS：用自定义原生菜单替换默认菜单，避免 ⌘W 被 AppKit 的 close_window 抢走
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(|app| build_macos_menu(app, "en"))
        .on_menu_event(|app, event| match event.id().0.as_str() {
            CLOSE_TAB_MENU_ID => {
                let _ = app.emit("close-tab", ());
            }
            UNDO_MENU_ID => {
                let _ = app.emit("app-undo", ());
            }
            REDO_MENU_ID => {
                let _ = app.emit("app-redo", ());
            }
            SELECT_ALL_MENU_ID => {
                let _ = app.emit("app-select-all", ());
            }
            QUIT_MENU_ID => {
                // 前端没就绪时没人消费保存确认事件：直接退出，避免卡死
                if app.state::<PendingOpen>().frontend_ready() {
                    focus_main_window(app);
                    let _ = app.emit("app-close-requested", ());
                } else {
                    ALLOW_EXIT.store(true, Ordering::SeqCst);
                    app.exit(0);
                }
            }
            _ => {}
        });

    builder
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // macOS：Cmd+Q / 系统退出统一走保存确认；Finder 打开文件走 Opened
            #[cfg(target_os = "macos")]
            {
                match event {
                    tauri::RunEvent::ExitRequested { api, .. } => {
                        if !ALLOW_EXIT.load(Ordering::SeqCst) {
                            api.prevent_exit();
                            let _ = app.emit("app-close-requested", ());
                        }
                    }
                    tauri::RunEvent::Opened { urls } => {
                        // Finder 热启动时把隐藏/最小化的窗口唤起，避免文件在后台静默打开
                        focus_main_window(app);
                        let queue = app.state::<PendingOpen>();
                        for url in urls {
                            if let Ok(p) = url.to_file_path() {
                                queue.push_or_emit(app, p.to_string_lossy().to_string());
                            }
                        }
                    }
                    _ => {}
                }
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = (app, event);
            }
        });
}

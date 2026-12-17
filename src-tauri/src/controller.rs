use crate::model::{ClassroomCourse, Config, CourseInfo, Progress, Subject, Upload, VersionInfo};
use crate::utils::{
    classroom_paths, course_folder_name, export_todo_to_destination, images_to_pdf,
    normalize_llm_api_url, sanitize_file_name, save_subtitle, summarize_subtitle,
    todos_by_deadline, validate_todo_export,
};
use crate::zju_assist::ZjuAssist;

use chrono::{Local, NaiveDate};
use dashmap::DashMap;
use futures::{stream, StreamExt, TryStreamExt};
use keyring::Entry;
use log::{debug, info};
use percent_encoding::percent_decode_str;
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use std::{collections::HashSet, fs, path::Path, process::Command, sync::Arc};
#[cfg(desktop)]
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, State, Window};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_notification::NotificationExt;
#[cfg(target_os = "windows")]
use tauri_plugin_opener::OpenerExt;
#[cfg(not(desktop))]
use tauri_plugin_shell::ShellExt;
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

#[tauri::command]
pub async fn login(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
    username: String,
    password: String,
) -> Result<(), String> {
    info!("login");
    let mut zju_assist = state.lock().await;
    zju_assist
        .login(&username, &password)
        .await
        .map_err(|err| err.to_string())?;

    let background = zju_assist.clone();
    drop(zju_assist);
    tauri::async_runtime::spawn(async move {
        background.connect_services().await;
    });
    Ok(())
}

// Called after the UI has entered Home. These failures must not undo authentication.
#[tauri::command]
pub async fn complete_login_setup(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
    handle: AppHandle,
    username: String,
    auto_login: bool,
) -> Result<(), String> {
    let current_session = state.lock().await;
    let zju_assist = current_session.clone();
    if !zju_assist.is_login() || zju_assist.get_username() != username {
        return Ok(());
    }
    #[cfg(desktop)]
    if let Err(error) = handle
        .state::<MenuItem<tauri::Wry>>()
        .set_text(format!("已登录：{}", username))
    {
        log::warn!("Update login tray failed: {}", error);
    }

    drop(current_session);
    let storage_session = zju_assist.clone();
    let result = tokio::task::spawn_blocking(move || storage_session.save_auto_login(auto_login))
        .await
        .map_err(|error| error.to_string())
        .and_then(|result| result);
    if !zju_assist.is_login() {
        return Ok(());
    }
    result
}

#[tauri::command]
pub async fn get_current_username(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
) -> Result<String, String> {
    let zju_assist = state.lock().await;
    if !zju_assist.is_login() {
        return Err("尚未登录".to_string());
    }
    Ok(zju_assist.get_username())
}

#[tauri::command]
pub async fn get_auto_login_status(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
) -> Result<bool, String> {
    let zju_assist = state.lock().await.clone();
    if !zju_assist.is_login() {
        return Err("尚未登录".to_string());
    }
    tokio::task::spawn_blocking(move || zju_assist.has_saved_auto_login())
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn set_auto_login(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
    enabled: bool,
) -> Result<bool, String> {
    let zju_assist = state.lock().await.clone();
    if !zju_assist.is_login() {
        return Err("尚未登录".to_string());
    }
    tokio::task::spawn_blocking(move || zju_assist.save_auto_login(enabled))
        .await
        .map_err(|error| error.to_string())??;
    Ok(enabled)
}

#[tauri::command]
pub fn get_auto_login_info() -> Result<Option<(String, String)>, String> {
    info!("get_auto_login_info");
    let entry = Entry::new("zju-assist", "auto-login").map_err(|err| err.to_string())?;
    let content = match entry.get_password() {
        Ok(content) => content,
        Err(keyring::Error::NoEntry) => return Ok(None),
        Err(error) => return Err(error.to_string()),
    };
    let mut content = content.split('\n');
    let username = content.next().unwrap_or("").to_string();
    let password = content.next().unwrap_or("").to_string();
    Ok(Some((username, password)))
}

#[tauri::command]
pub async fn check_login(state: State<'_, Arc<Mutex<ZjuAssist>>>) -> Result<bool, String> {
    info!("check_login");
    let zju_assist = state.lock().await;
    match zju_assist.is_login() {
        true => Ok(true),
        false => Err("Not login".to_string()),
    }
}

#[tauri::command]
pub async fn logout(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
    handle: AppHandle,
) -> Result<(), String> {
    info!("logout");
    let mut zju_assist = state.lock().await;
    zju_assist.set_route_override(false);
    zju_assist.logout();

    #[cfg(desktop)]
    let login_status = handle.state::<MenuItem<tauri::Wry>>();
    #[cfg(desktop)]
    login_status
        .set_text("未登录")
        .map_err(|err| err.to_string())?;
    #[cfg(desktop)]
    let res = handle.tray_by_id("main").unwrap().set_menu(Some(
        Menu::with_items(
            &handle,
            &[
                login_status.inner(),
                &PredefinedMenuItem::separator(&handle).map_err(|err| err.to_string())?,
                &MenuItem::with_id(
                    &handle,
                    "open",
                    "打开 ZJU Learning Assistant",
                    true,
                    None::<&str>,
                )
                .map_err(|err| err.to_string())?,
                &MenuItem::with_id(
                    &handle,
                    "quit",
                    "退出 ZJU Learning Assistant",
                    true,
                    None::<&str>,
                )
                .map_err(|err| err.to_string())?,
            ],
        )
        .map_err(|err| err.to_string())?,
    ));
    #[cfg(desktop)]
    if let Err(e) = res {
        return Err(e.to_string());
    }

    Ok(())
}

#[tauri::command]
pub async fn sync_todo_once(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
    handle: AppHandle,
) -> Result<Vec<Value>, String> {
    info!("sync_todo_once");
    let zju_assist = state.lock().await.clone();
    let todo_list = zju_assist
        .get_todo_list()
        .await
        .map_err(|err| err.to_string())?;
    let (dated, undated) = todos_by_deadline(&todo_list);
    #[cfg(desktop)]
    let menu = Menu::new(&handle).unwrap();
    #[cfg(desktop)]
    menu.append_items(&[
        handle.state::<MenuItem<tauri::Wry>>().inner(),
        &PredefinedMenuItem::separator(&handle).map_err(|err| err.to_string())?,
    ])
    .unwrap();
    if todo_list.len() > 0 {
        for (end_time, todo) in dated {
            let end_time = end_time.with_timezone(&Local);
            let course_id = todo["course_id"].as_i64().unwrap();
            let id = todo["id"].as_i64().unwrap();
            let course_name = todo["course_name"].as_str().unwrap();
            let title = todo["title"].as_str().unwrap();

            let tray_title = format!(
                "{}  {}-{}",
                end_time.format("%Y-%m-%d %H:%M:%S"),
                title,
                course_name
            );
            let tray_id = format!("todo-{}-{}", course_id, id);
            #[cfg(desktop)]
            menu.append(
                &MenuItem::with_id(&handle, &tray_id, tray_title, true, None::<&str>)
                    .map_err(|err| err.to_string())?,
            )
            .unwrap();
        }
        for todo in undated {
            let course_id = todo["course_id"].as_i64().unwrap();
            let id = todo["id"].as_i64().unwrap();
            let course_name = todo["course_name"].as_str().unwrap();
            let title = todo["title"].as_str().unwrap();

            let tray_title = format!("No Deadline  {}-{}", title, course_name);
            let tray_id = format!("todo-{}-{}", course_id, id);
            #[cfg(desktop)]
            menu.append(
                &MenuItem::with_id(&handle, &tray_id, tray_title, true, None::<&str>)
                    .map_err(|err| err.to_string())?,
            )
            .unwrap();
        }
    } else {
        #[cfg(desktop)]
        menu.append(
            &MenuItem::with_id(&handle, "todo", "暂无待办事项", true, None::<&str>)
                .map_err(|err| err.to_string())?,
        )
        .unwrap();
    }

    #[cfg(desktop)]
    {
        let export_menu =
            Submenu::new(&handle, "导出待办事项", true).map_err(|err| err.to_string())?;
        let destinations = [
            ("ics", "导出为 iCalendar 文件"),
            ("caldav_calendar", "导出到 CalDAV 日历"),
            ("caldav_tasks", "导出到 CalDAV 待办事项"),
            #[cfg(target_os = "macos")]
            ("calendar", "添加至日历 App"),
            #[cfg(target_os = "macos")]
            ("reminder", "添加至提醒事项 App"),
        ];
        for (location, label) in destinations {
            export_menu
                .append(
                    &MenuItem::with_id(
                        &handle,
                        format!("export-todo-{}", location),
                        label,
                        validate_todo_export(location, &todo_list).is_ok(),
                        None::<&str>,
                    )
                    .map_err(|err| err.to_string())?,
                )
                .map_err(|err| err.to_string())?;
        }
        export_menu
            .append_items(&[
                &PredefinedMenuItem::separator(&handle).map_err(|err| err.to_string())?,
                &MenuItem::with_id(&handle, "export-todo-help", "查看帮助", true, None::<&str>)
                    .map_err(|err| err.to_string())?,
            ])
            .map_err(|err| err.to_string())?;
        menu.append_items(&[
            &PredefinedMenuItem::separator(&handle).map_err(|err| err.to_string())?,
            &export_menu,
        ])
        .map_err(|err| err.to_string())?;
    }

    #[cfg(desktop)]
    menu.append_items(&[
        &PredefinedMenuItem::separator(&handle).map_err(|err| err.to_string())?,
        &MenuItem::with_id(
            &handle,
            "open",
            "打开 ZJU Learning Assistant",
            true,
            None::<&str>,
        )
        .map_err(|err| err.to_string())?,
        &MenuItem::with_id(
            &handle,
            "quit",
            "退出 ZJU Learning Assistant",
            true,
            None::<&str>,
        )
        .map_err(|err| err.to_string())?,
    ])
    .unwrap();

    // Keep logout/account changes from interleaving with the final tray update.
    let _current_session = state.lock().await;
    if !zju_assist.is_login() {
        return Err("Not login".to_string());
    }

    #[cfg(desktop)]
    handle
        .tray_by_id("main")
        .unwrap()
        .set_menu(Some(menu))
        .unwrap();

    Ok(todo_list)
}

#[tauri::command]
pub async fn export_todo(
    handle: AppHandle,
    window: Window,
    todo_list: Vec<Value>,
    location: String,
) -> Result<Option<String>, String> {
    export_todo_to_destination(handle, window, todo_list, location).await
}

#[tauri::command]
pub async fn export_todo_from_tray(
    handle: AppHandle,
    window: Window,
    todo_list: Vec<Value>,
    location: String,
) {
    let result = if location.starts_with("caldav_") {
        export_caldav(
            handle.clone(),
            handle.state(),
            handle.state(),
            todo_list,
            location,
        )
        .await
        .map(Some)
    } else {
        export_todo_to_destination(handle.clone(), window, todo_list, location).await
    };
    let (title, description) = match result {
        Ok(Some(description)) => ("导出待办成功", description),
        Ok(None) => return,
        Err(error) => ("导出待办失败", error),
    };
    if let Err(error) = handle
        .notification()
        .builder()
        .title(title)
        .body(description)
        .show()
    {
        log::warn!("Show export notification failed: {}", error);
    }
}

#[tauri::command]
pub async fn get_courses(state: State<'_, Arc<Mutex<ZjuAssist>>>) -> Result<Vec<Value>, String> {
    info!("get_courses");
    let zju_assist = state.lock().await.clone();
    zju_assist
        .get_courses()
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn get_academic_year_list(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
) -> Result<Vec<Value>, String> {
    info!("get_academic_year_list");
    let zju_assist = state.lock().await.clone();
    zju_assist
        .get_academic_year_list()
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn get_semester_list(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
) -> Result<Vec<Value>, String> {
    info!("get_semester_list");
    let zju_assist = state.lock().await.clone();
    zju_assist
        .get_semester_list()
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn get_activities_uploads(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
    course_id: i64,
) -> Result<Vec<Value>, String> {
    info!("get_activities_uploads: {}", course_id);
    let zju_assist = state.lock().await.clone();
    zju_assist
        .get_activities_uploads(course_id)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn get_homework_uploads(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
    course_id: i64,
) -> Result<Vec<Value>, String> {
    info!("get_homework_uploads: {}", course_id);
    let zju_assist = state.lock().await.clone();
    zju_assist
        .get_homework_uploads(course_id)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn download_file(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
    id: i64,
    reference_id: i64,
    file_name: String,
    path: String,
) -> Result<(), String> {
    info!("download_file: {} {}", id, reference_id);
    let zju_assist = state.lock().await.clone();
    zju_assist
        .download_file(id, reference_id, &file_name, &path)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn resolve_course_folders(
    config: State<'_, Arc<Mutex<Config>>>,
    courses: Vec<CourseInfo>,
) -> Result<Vec<String>, String> {
    let config = config.lock().await;
    Ok(courses
        .iter()
        .map(|course| {
            Path::new(&config.save_path)
                .join(course_folder_name(
                    &config.course_folder_format,
                    &course.course_name,
                    &course.teacher_name,
                    &course.term_name,
                ))
                .to_string_lossy()
                .into_owned()
        })
        .collect())
}

#[tauri::command]
pub async fn get_uploads_list(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
    config: State<'_, Arc<Mutex<Config>>>,
    courses: Value,
    sync_upload: bool,
) -> Result<Vec<Upload>, String> {
    info!("get_uploads_list: {}", sync_upload);
    let zju_assist = state.lock().await.clone();
    let mut all_uploads = Vec::new();
    let mut tasks: Vec<JoinHandle<Result<Vec<Upload>, String>>> = Vec::new();
    for course in courses.as_array().unwrap() {
        let course_id = course["id"].as_i64().unwrap();
        let course_name = course["name"]
            .as_str()
            .unwrap_or_default()
            .trim()
            .to_owned();
        let mut seen = HashSet::new();
        let teachers: Vec<_> = course["instructors"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|teacher| teacher["name"].as_str().map(str::trim))
            .filter(|name| !name.is_empty() && seen.insert(*name))
            .take(3)
            .collect();
        let teacher_name = if teachers.len() > 2 {
            format!("{}等", teachers[..2].join("、"))
        } else {
            teachers.join("、")
        };
        let semester_id = course["semester_id"].as_i64();
        let academic_year_id = course["academic_year_id"].as_i64();
        debug!("get_uploads_list: course - {} {}", course_id, course_name);
        let zju_assist = zju_assist.clone();
        tasks.push(tokio::task::spawn(async move {
            let term_name = zju_assist
                .course_term_name(semester_id, academic_year_id)
                .await;
            let mut uploads = Vec::new();
            let activities_uploads = zju_assist
                .get_activities_uploads(course_id)
                .await
                .map_err(|err| err.to_string())?;
            for upload in activities_uploads {
                let id = upload["id"].as_i64().unwrap();
                let reference_id = upload["reference_id"].as_i64().unwrap();
                let file_name = upload["name"].as_str().unwrap().to_string();
                let size = upload["size"].as_u64().unwrap_or(1000);
                debug!(
                    "get_uploads_list: uploads - {} {} {} {}",
                    id, reference_id, file_name, size
                );
                uploads.push(Upload {
                    course_id,
                    id,
                    reference_id,
                    file_name,
                    course_name: course_name.clone(),
                    teacher_name: teacher_name.clone(),
                    term_name: term_name.clone(),
                    size,
                    activity_id: upload["activity_id"].as_i64(),
                    allow_private_wps_office_view: upload["allow_private_wps_office_view"]
                        .as_bool()
                        .unwrap_or(false),
                });
            }
            Ok(uploads)
        }));
    }

    for task in tasks {
        let uploads = task.await.map_err(|err| err.to_string())??;
        all_uploads.extend(uploads);
    }

    if sync_upload {
        let config = config.lock().await.clone();
        all_uploads.retain(|upload| {
            let filepath = Path::new(&config.save_path)
                .join(course_folder_name(
                    &config.course_folder_format,
                    &upload.course_name,
                    &upload.teacher_name,
                    &upload.term_name,
                ))
                .join(sanitize_file_name(&upload.file_name));
            !filepath
                .metadata()
                .is_ok_and(|metadata| metadata.is_file() && metadata.len() == upload.size)
        });
    }

    Ok(all_uploads)
}

#[tauri::command]
pub async fn start_download_upload(
    zju_assist: State<'_, Arc<Mutex<ZjuAssist>>>,
    state: State<'_, DashMap<String, CancellationToken>>,
    window: Window,
    id: String,
    upload: Upload,
    path: String,
    sync_upload: bool,
) -> Result<(), String> {
    info!("download_upload: {} {}", id, upload.file_name);

    let download_state = CancellationToken::new();
    state.insert(id.clone(), download_state.clone());
    let emit =
        |status: &str, file_name: &str, downloaded_size, total_size, msg: &str, saved_path| {
            let _ = window.emit(
                "download-progress",
                Progress {
                    id: id.clone(),
                    status: status.to_owned(),
                    file_name: file_name.to_owned(),
                    downloaded_size,
                    total_size,
                    msg: msg.to_owned(),
                    saved_path,
                },
            );
        };
    let mut file_name = sanitize_file_name(&upload.file_name);
    let mut current_size = 0;
    let mut total_size = 0;
    let result = async {
        let (response, is_preview) = tokio::select! {
            biased;
            _ = download_state.cancelled() => return Ok(None),
            result = async {
                let client = zju_assist.lock().await.clone();
                match client.get_uploads_response(upload.id, upload.reference_id).await {
                    Ok(response) => Ok((response, false)),
                    Err(_) if upload.allow_private_wps_office_view => {
                        use crate::utils::wps::{download, DownloadMode};

                        let activity_id = upload.activity_id
                            .ok_or("缺少课件所属活动，请刷新课件列表后重试")?;
                        match download(&client, upload.id, activity_id, DownloadMode::Original).await {
                            Ok(response) => Ok((response, false)),
                            Err(_) => {
                                let preview_name = sanitize_file_name(&format!("{}.preview.pdf", upload.file_name));
                                emit("downloading", &preview_name, 0, 0, "正在导出预览版 PDF", None);
                                let response = download(&client, upload.id, activity_id, DownloadMode::PreviewPdf)
                                    .await
                                    .map_err(|error| error.to_string())?;
                                Ok((response, true))
                            }
                        }
                    }
                    Err(error) => Err(error.to_string()),
                }
            } => result?,
        };

        if !response.status().is_success() {
            return Err(format!("下载失败（HTTP {}）", response.status().as_u16()));
        }
        let (name, completion_message) = if is_preview {
            (
                format!("{}.preview.pdf", upload.file_name),
                "预览版 PDF（非原文件）",
            )
        } else {
            let name = response
                .url()
                .query()
                .and_then(|query| query.split('&').find_map(|pair| pair.strip_prefix("name=")))
                .map(|name| percent_decode_str(name).decode_utf8_lossy().into_owned())
                .filter(|name| !name.trim().is_empty())
                .unwrap_or_else(|| upload.file_name.clone());
            (name, "下载完成")
        };
        file_name = sanitize_file_name(&name);
        let response_length = response.content_length();
        total_size = response_length.unwrap_or(if is_preview { 0 } else { upload.size });
        let dir = Path::new(&path);
        let filepath = dir.join(&file_name);

        if download_state.is_cancelled() {
            return Ok(None);
        }
        if sync_upload
            && (!is_preview || total_size > 0)
            && filepath.metadata().is_ok_and(|metadata| metadata.is_file() && metadata.len() == total_size)
        {
            current_size = total_size;
            return Ok(Some((filepath, completion_message)));
        }

        fs::create_dir_all(dir).map_err(|error| error.to_string())?;
        let mut file = tokio::fs::File::create(&filepath)
            .await
            .map_err(|error| error.to_string())?;
        let streamed: Result<bool, String> = async {
            let mut stream = response.bytes_stream();
            let mut signature = Vec::new();
            let mut last_emit: Option<Instant> = None;
            loop {
                let chunk = tokio::select! {
                    biased;
                    _ = download_state.cancelled() => return Ok(false),
                    result = stream.try_next() => result.map_err(|error| error.to_string())?,
                };
                let Some(chunk) = chunk else { break };
                if is_preview && signature.len() < 5 {
                    signature.extend(chunk.iter().take(5 - signature.len()).copied());
                    if !b"%PDF-".starts_with(&signature) {
                        return Err("下载文件无效或不完整".to_owned());
                    }
                }

                file.write_all(&chunk).await.map_err(|error| format!("写入文件失败：{error}"))?;
                current_size += chunk.len() as u64;
                if last_emit.is_none_or(|last| last.elapsed() >= Duration::from_millis(100)) {
                    emit("downloading", &file_name, current_size, total_size, "", None);
                    last_emit = Some(Instant::now());
                }
            }
            if (is_preview && signature != b"%PDF-")
                || response_length.is_some_and(|size| size != current_size)
            {
                return Err("下载文件无效或不完整".to_owned());
            }
            file.flush().await.map_err(|error| error.to_string())?;
            Ok(true)
        }
        .await;
        drop(file.into_std().await);
        if download_state.is_cancelled() {
            let _ = tokio::fs::remove_file(&filepath).await;
            return Ok(None);
        }
        match streamed {
            Ok(true) => Ok(Some((filepath, completion_message))),
            Ok(false) => {
                let _ = tokio::fs::remove_file(&filepath).await;
                Ok(None)
            }
            Err(error) => {
                let _ = tokio::fs::remove_file(&filepath).await;
                Err(error)
            }
        }
    }
    .await;

    state.remove(&id);
    match result {
        Ok(Some((path, message))) => {
            emit(
                "done",
                &file_name,
                current_size,
                current_size,
                message,
                Some(path.to_string_lossy().into_owned()),
            );
            Ok(())
        }
        Ok(None) => {
            emit(
                "canceled",
                &file_name,
                current_size,
                total_size,
                "已取消",
                None,
            );
            Ok(())
        }
        Err(error) => {
            emit("failed", &file_name, current_size, total_size, &error, None);
            Err(error)
        }
    }
}

#[tauri::command]
pub fn cancel_download(
    state: State<'_, DashMap<String, CancellationToken>>,
    id: String,
) -> Result<(), String> {
    info!("cancel_download: {}", id);
    if let Some(download_state) = state.get(&id) {
        download_state.cancel();
    }
    Ok(())
}

#[tauri::command]
pub fn open_file(handle: AppHandle, path: String, folder: bool) -> Result<(), String> {
    #[cfg(all(desktop, not(target_os = "windows")))]
    let _ = &handle;

    info!("open_file: {} {}", path, folder);
    if Path::new(&path).exists() {
        if folder {
            // open folder
            #[cfg(target_os = "windows")]
            Command::new("explorer.exe")
                .arg("/select,")
                .arg(path)
                .spawn()
                .map_err(|err| err.to_string())?; // explorer.exe /select,"path"

            #[cfg(target_os = "macos")]
            Command::new("open")
                .arg("-R")
                .arg(path)
                .spawn()
                .map_err(|err| err.to_string())?;

            #[cfg(target_os = "linux")]
            Command::new("xdg-open")
                .arg(Path::new(&path).parent().unwrap())
                .spawn()
                .map_err(|err| err.to_string())?;

            // return Err("Open folder is not implemented on mobile".to_string());
            #[cfg(not(desktop))]
            handle
                .shell()
                .open(
                    format!(
                        "file://{}",
                        Path::new(&path).parent().unwrap().to_str().unwrap()
                    ),
                    None,
                )
                .map_err(|err| err.to_string())?;
        } else {
            // open file
            #[cfg(target_os = "windows")]
            handle
                .opener()
                .open_path(path, None::<&str>)
                .map_err(|err| err.to_string())?;

            #[cfg(target_os = "macos")]
            Command::new("open")
                .arg(path)
                .spawn()
                .map_err(|err| err.to_string())?;

            #[cfg(target_os = "linux")]
            Command::new("xdg-open")
                .arg(path)
                .spawn()
                .map_err(|err| err.to_string())?;

            #[cfg(not(desktop))]
            handle
                .shell()
                .open(format!("content://{}", path), None)
                .map_err(|err| err.to_string())?;
        }

        Ok(())
    } else {
        Err("下载已删除或未下载".to_string())
    }
}

#[tauri::command]
pub fn open_file_upload(
    handle: AppHandle,
    upload: Upload,
    path: String,
    folder: bool,
) -> Result<(), String> {
    info!("open_file_upload: {} {}", upload.file_name, folder);
    let path = Path::new(&path).join(sanitize_file_name(&upload.file_name));
    open_file(handle, path.to_string_lossy().into_owned(), folder)
}

#[tauri::command]
pub fn open_file_ppts(
    handle: AppHandle,
    subject: Subject,
    path: String,
    folder: bool,
) -> Result<(), String> {
    let (sub_dir, _, pdf_path) = classroom_paths(&path, &subject.course_name, &subject.sub_name);
    let images_dir = sub_dir.join("ppt_images");
    let path = if pdf_path.is_file() {
        pdf_path
    } else if images_dir.is_dir() {
        images_dir
    } else {
        sub_dir
    };
    open_file(handle, path.to_string_lossy().into_owned(), folder)
}

#[tauri::command]
pub async fn get_latest_version_info(
    handle: AppHandle,
    state: State<'_, crate::utils::app_update::AppUpdateState>,
) -> Result<Option<VersionInfo>, String> {
    crate::utils::app_update::check(&handle, &state)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn download_app_update(
    window: Window,
    state: State<'_, crate::utils::app_update::AppUpdateState>,
) -> Result<bool, String> {
    crate::utils::app_update::download(&window, &state)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn cancel_app_update_download(
    state: State<'_, crate::utils::app_update::AppUpdateState>,
) -> Result<(), String> {
    crate::utils::app_update::cancel_download(&state).map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn install_app_update(
    handle: AppHandle,
    state: State<'_, crate::utils::app_update::AppUpdateState>,
) -> Result<(), String> {
    crate::utils::app_update::install(&handle, &state)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
#[expect(
    clippy::too_many_arguments,
    reason = "Tauri injects the four state and window arguments"
)]
pub async fn start_download_ppts(
    zju_assist: State<'_, Arc<Mutex<ZjuAssist>>>,
    config_state: State<'_, Arc<Mutex<Config>>>,
    state: State<'_, DashMap<String, CancellationToken>>,
    window: Window,
    id: String,
    subject: Subject,
    path: String,
    to_pdf: bool,
) -> Result<(), String> {
    info!(
        "start_download_ppts: {} {} {}",
        id, subject.course_name, subject.sub_name
    );
    let download_state = CancellationToken::new();
    state.insert(id.clone(), download_state.clone());
    let (sub_dir, file_stem, pdf_path) =
        classroom_paths(&path, &subject.course_name, &subject.sub_name);
    let file_name = format!("{}-{}", subject.course_name, subject.sub_name);
    let total_size = subject.ppt_image_urls.len() as u64;
    let mut count = 0;

    let emit = |status: &str, downloaded_size, msg: &str, saved_path| {
        let _ = window.emit(
            "download-progress",
            Progress {
                id: id.clone(),
                status: status.to_owned(),
                file_name: file_name.clone(),
                downloaded_size,
                total_size,
                msg: msg.to_owned(),
                saved_path,
            },
        );
    };
    let result: Result<Option<String>, String> = async {
        let (client, config) = tokio::select! {
            biased;
            _ = download_state.cancelled() => return Ok(None),
            result = async {
                let mut client = zju_assist.lock().await.clone();
                client.keep_classroom_alive().await.map_err(|error| error.to_string())?;
                Ok::<_, String>((client, config_state.lock().await.clone()))
            } => result?,
        };

        let sub_dir_existed = sub_dir.exists();
        fs::create_dir_all(&sub_dir).map_err(|error| error.to_string())?;
        let images_dir = sub_dir.join("ppt_images");
        let image_paths: Vec<_> = subject
            .ppt_image_urls
            .iter()
            .enumerate()
            .map(|(index, url)| {
                let extension = reqwest::Url::parse(url)
                    .ok()
                    .and_then(|url| {
                        Path::new(url.path())
                            .extension()?
                            .to_str()
                            .map(str::to_owned)
                    })
                    .filter(|ext| {
                        ext.len() <= 8 && ext.bytes().all(|byte| byte.is_ascii_alphanumeric())
                    })
                    .unwrap_or_else(|| "img".to_owned());
                images_dir
                    .join(format!("{}.{extension}", index + 1))
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();

        let subtitle_task = if config.download_subtitle || config.llm_enabled {
            let client = client.clone();
            let config = config.clone();
            let sub_dir = sub_dir.clone();
            let window = window.clone();
            let sub_id = subject.sub_id;
            let summary_id = format!("{id}-bg");
            Some(tokio::spawn(async move {
                let contents = client
                    .get_subtitle(sub_id)
                    .await
                    .map_err(|error| format!("获取字幕失败：{error}"))?;
                if !contents.is_empty() {
                    if config.download_subtitle {
                        save_subtitle(&contents, &sub_dir, &file_stem, &config)?;
                    }
                    if config.llm_enabled {
                        summarize_subtitle(
                            &contents,
                            &sub_dir,
                            &file_stem,
                            &config,
                            &window,
                            &summary_id,
                        )
                        .await
                        .map_err(|error| format!("AI 总结失败：{error}"))?;
                    }
                }
                Ok::<_, String>(())
            }))
        } else {
            None
        };
        let cleanup = async |subtitle_task: Option<JoinHandle<Result<(), String>>>| {
            if let Some(handle) = subtitle_task {
                handle.abort();
                let _ = handle.await;
            }
            if !sub_dir_existed {
                let _ = fs::remove_dir_all(&sub_dir);
            }
        };

        let download_images = async {
            let downloads = stream::iter(0..image_paths.len())
                .then(|index| async move {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                    index
                })
                .map(|index| {
                    let url = &subject.ppt_image_urls[index];
                    let path = &image_paths[index];
                    let client = &client;
                    async move {
                        if client.download_ppt_image(url, path).await.is_err() {
                            tokio::time::sleep(Duration::from_secs(1)).await;
                            client
                                .download_ppt_image(url, path)
                                .await
                                .map_err(|error| error.to_string())?;
                        }
                        Ok::<_, String>(())
                    }
                })
                .buffer_unordered(16);
            futures::pin_mut!(downloads);
            while downloads.try_next().await?.is_some() {
                count += 1;
                emit("downloading", count, "", None);
            }
            Ok::<_, String>(())
        };

        let downloaded: Result<bool, String> = tokio::select! {
            biased;
            _ = download_state.cancelled() => Ok(false),
            result = download_images => result.map(|_| true),
        };
        match downloaded {
            Ok(true) => {}
            Ok(false) => {
                cleanup(subtitle_task).await;
                return Ok(None);
            }
            Err(error) => {
                cleanup(subtitle_task).await;
                return Err(error);
            }
        }

        if to_pdf && !image_paths.is_empty() {
            emit("writing", count, "正在写入 PDF 文件", None);
            let pdf_target = pdf_path.to_string_lossy().into_owned();
            // Let the blocking writer finish before cancellation can remove its output directory.
            let converted = tokio::task::spawn_blocking(move || {
                images_to_pdf(image_paths, &pdf_target).map_err(|error| error.to_string())
            })
            .await
            .map_err(|error| error.to_string())
            .and_then(|result| result);
            if download_state.is_cancelled() {
                cleanup(subtitle_task).await;
                return Ok(None);
            }
            if let Err(error) = converted {
                cleanup(subtitle_task).await;
                return Err(error);
            }
        }

        if let Some(mut handle) = subtitle_task {
            if !handle.is_finished() {
                let message = if config.llm_enabled {
                    "正在进行 AI 总结"
                } else {
                    "正在保存字幕"
                };
                emit("writing", count, message, None);
            }
            tokio::select! {
                biased;
                _ = download_state.cancelled() => {
                    cleanup(Some(handle)).await;
                    return Ok(None);
                }
                result = &mut handle => result.map_err(|error| error.to_string())??,
            }
        }

        let saved_path = if pdf_path.is_file() {
            &pdf_path
        } else if images_dir.is_dir() {
            &images_dir
        } else {
            &sub_dir
        };
        Ok(Some(saved_path.to_string_lossy().into_owned()))
    }
    .await;

    state.remove(&id);
    match result {
        Ok(Some(path)) => {
            emit("done", count, "", Some(path));
            Ok(())
        }
        Ok(None) => {
            emit("canceled", count, "已取消", None);
            Ok(())
        }
        Err(error) => {
            emit("failed", count, &error, None);
            Err(error)
        }
    }
}

#[tauri::command]
pub async fn start_download_playback(
    zju_assist: State<'_, Arc<Mutex<ZjuAssist>>>,
    state: State<'_, DashMap<String, CancellationToken>>,
    window: Window,
    id: String,
    subject: Subject,
    path: String,
    sync_upload: bool,
) -> Result<(), String> {
    info!(
        "start_download_playback: {} {} {}",
        id, subject.course_name, subject.sub_name
    );

    let mut zju_assist = zju_assist.lock().await.clone();
    zju_assist
        .keep_classroom_alive()
        .await
        .map_err(|err| err.to_string())?;

    // Register before waiting for authentication or network responses.
    let download_state = CancellationToken::new();
    state.insert(id.clone(), download_state.clone());

    let res = zju_assist
        .get_playback_response(subject.course_id, subject.sub_id)
        .await
        .map_err(|err| err.to_string())?;

    if !res.status().is_success() {
        debug!(
            "start_download_playback: fail {} {} {}",
            subject.course_name, subject.sub_name, path
        );
        state.remove(&id);
        return Err("下载失败".to_string());
    }

    // create father dir if not exists
    std::fs::create_dir_all(Path::new(&path)).map_err(|e| e.to_string())?;

    let content_length = res.content_length().unwrap_or(0);
    let file_name = format!("{}-{}.mp4", subject.course_name, subject.sub_name);
    let filepath = Path::new(&path).join(&file_name);

    info!("download_playback - filepath: {:?}", filepath);

    // if path exists, and size match, then skip
    if sync_upload && filepath.exists() && filepath.metadata().unwrap().len() == content_length {
        debug!(
            "download_playback: skip {} {} {}",
            subject.course_name, subject.sub_name, path
        );
        window
            .emit(
                "download-progress",
                Progress {
                    id: id.clone(),
                    status: "done".to_string(),
                    file_name: file_name.clone(),
                    downloaded_size: content_length,
                    total_size: content_length,
                    msg: "下载完成".to_string(),
                    saved_path: None,
                },
            )
            .unwrap();
        info!(
            "download_playback: done {} {} {}",
            subject.course_name, subject.sub_name, path
        );
        return Ok(());
    }
    debug!(
        "download_playback: stream {} {} {:?}",
        subject.course_name, subject.sub_name, filepath
    );
    let mut file = tokio::fs::File::create(filepath.clone())
        .await
        .map_err(|e| e.to_string())?;

    tokio::task::spawn(async move {
        let mut current_size: u64 = 0;
        let mut last_emit: Option<Instant> = None;
        let mut stream = res.bytes_stream();
        loop {
            let res = tokio::select! {
                biased;
                _ = download_state.cancelled() => Ok(None),
                result = stream.try_next() => result.map_err(|e| e.to_string()),
            };
            if let Err(err) = res {
                window
                    .emit(
                        "download-progress",
                        Progress {
                            id: id.clone(),
                            status: "failed".to_string(),
                            file_name: file_name.clone(),
                            downloaded_size: current_size,
                            total_size: content_length,
                            msg: "".to_string(),
                            saved_path: None,
                        },
                    )
                    .unwrap();
                info!(
                    "download_playback: fail {} {} {} {}",
                    subject.course_name, subject.sub_name, path, err
                );
                // clean up
                let res = tokio::fs::remove_file(&filepath.clone())
                    .await
                    .map_err(|e| e.to_string());
                if let Err(err) = res {
                    debug!("download_playback: clean up fail: {}", err);
                }
                break;
            }

            if download_state.is_cancelled() {
                window
                    .emit(
                        "download-progress",
                        Progress {
                            id: id.clone(),
                            status: "canceled".to_string(),
                            file_name: file_name.clone(),
                            downloaded_size: current_size,
                            total_size: content_length,
                            msg: "".to_string(),
                            saved_path: None,
                        },
                    )
                    .unwrap();
                // clean up
                let res = tokio::fs::remove_file(&filepath.clone())
                    .await
                    .map_err(|e| e.to_string());
                if let Err(err) = res {
                    debug!("download_playback: clean up fail: {}", err);
                }
                return;
            }
            let item = res.unwrap();
            if item.is_none() {
                break;
            }
            let chunk = item.unwrap();
            current_size += chunk.len() as u64;
            let res = file.write_all(&chunk).await.map_err(|e| e.to_string());
            if let Err(err) = res {
                window
                    .emit(
                        "download-progress",
                        Progress {
                            id: id.clone(),
                            status: "failed".to_string(),
                            file_name: file_name.clone(),
                            downloaded_size: current_size,
                            total_size: content_length,
                            msg: "".to_string(),
                            saved_path: None,
                        },
                    )
                    .unwrap();
                info!(
                    "download_playback: fail {} {} {} {}",
                    subject.course_name, subject.sub_name, path, err
                );
                // clean up
                let res = tokio::fs::remove_file(&filepath.clone())
                    .await
                    .map_err(|e| e.to_string());
                if let Err(err) = res {
                    debug!("download_playback: clean up fail: {}", err);
                }
                break;
            }

            let should_emit = match last_emit {
                None => true,
                Some(last) => last.elapsed() >= Duration::from_millis(100),
            };
            if should_emit {
                window
                    .emit(
                        "download-progress",
                        Progress {
                            id: id.clone(),
                            status: "downloading".to_string(),
                            file_name: file_name.clone(),
                            downloaded_size: current_size,
                            total_size: content_length,
                            msg: "".to_string(),
                            saved_path: None,
                        },
                    )
                    .unwrap();
                last_emit = Some(Instant::now());
            }
        }
        window
            .emit(
                "download-progress",
                Progress {
                    id: id.clone(),
                    status: "done".to_string(),
                    file_name: file_name.clone(),
                    downloaded_size: content_length,
                    total_size: content_length,
                    msg: "".to_string(),
                    saved_path: None,
                },
            )
            .unwrap();
        info!(
            "download_playback: done {} {} {}",
            subject.course_name, subject.sub_name, path
        );
    });

    Ok(())
}

#[tauri::command]
pub async fn get_sub_ppt_urls(
    zju_assist: State<'_, Arc<Mutex<ZjuAssist>>>,
    subs: Vec<Subject>,
) -> Result<Vec<Subject>, String> {
    info!("get_sub_ppt_urls");
    let mut zju_assist = zju_assist.lock().await.clone();
    zju_assist
        .keep_classroom_alive()
        .await
        .map_err(|err| err.to_string())?;
    zju_assist
        .fetch_sub_ppt_urls(subs)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn get_range_subs(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
    start_at: String, // format: 2021-05-01
    end_at: String,
) -> Result<Vec<Subject>, String> {
    info!("get_range_subs: {} {}", start_at, end_at);
    let mut zju_assist = state.lock().await.clone();
    zju_assist
        .keep_classroom_alive()
        .await
        .map_err(|err| err.to_string())?;
    let mut subs = Vec::new();
    let mut tasks: Vec<JoinHandle<Result<Vec<Subject>, String>>> = Vec::new();
    let start = NaiveDate::parse_from_str(&start_at, "%Y-%m-%d").unwrap();
    let end = NaiveDate::parse_from_str(&end_at, "%Y-%m-%d").unwrap();
    let mut date = start;
    while date <= end {
        let date_str = date.format("%Y-%m-%d").to_string();
        let zju_assist = zju_assist.clone();
        tasks.push(tokio::task::spawn(async move {
            let sub = zju_assist
                .get_range_subs(&date_str, &date_str)
                .await
                .map_err(|err| err.to_string())?;
            Ok(sub)
        }));
        date += chrono::Duration::try_days(1).unwrap();
    }

    for task in tasks {
        let sub = task.await.map_err(|err| err.to_string())??;
        subs.extend(sub);
    }

    zju_assist
        .fetch_sub_ppt_urls(subs)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn get_month_subs(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
    month: String,
) -> Result<Vec<Subject>, String> {
    info!("get_month_subs: {}", month);
    let mut zju_assist = state.lock().await.clone();
    zju_assist
        .keep_classroom_alive()
        .await
        .map_err(|err| err.to_string())?;
    let subs = zju_assist
        .get_month_subs(&month)
        .await
        .map_err(|err| err.to_string())?;
    zju_assist
        .fetch_sub_ppt_urls(subs)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn search_courses(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
    course_name: String,
    teacher_name: String,
) -> Result<Vec<ClassroomCourse>, String> {
    info!("search_courses: {} {}", course_name, teacher_name);
    let mut zju_assist = state.lock().await.clone();
    zju_assist
        .keep_classroom_alive()
        .await
        .map_err(|error| error.to_string())?;
    zju_assist
        .search_courses(&course_name, &teacher_name)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn get_course_all_sub_ppts(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
    courses: Vec<ClassroomCourse>,
) -> Result<Vec<Subject>, String> {
    info!("get_course_all_sub_ppts");
    let mut zju_assist = state.lock().await.clone();
    zju_assist
        .keep_classroom_alive()
        .await
        .map_err(|error| error.to_string())?;
    let mut subs = Vec::new();
    for course in courses {
        let lessons = zju_assist
            .get_course_subs(course.course_id)
            .await
            .map_err(|error| error.to_string())?;
        subs.extend(lessons.into_iter().map(|mut lesson| {
            if !course.course_name.trim().is_empty() {
                lesson.course_name.clone_from(&course.course_name);
            }
            if !course.lecturer_name.trim().is_empty() {
                lesson.lecturer_name.clone_from(&course.lecturer_name);
            }
            if !course.term_name.trim().is_empty() {
                lesson.term_name.clone_from(&course.term_name);
            }
            lesson
        }));
    }
    zju_assist
        .fetch_sub_ppt_urls(subs)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn check_zdbk_evaluation_done(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
    handle: AppHandle,
    window: Window,
) -> Result<bool, String> {
    info!("check_zdbk_evaluation_done");
    let mut zju_assist = state.lock().await.clone();
    let res = zju_assist
        .check_zdbk_evaluation_done()
        .await
        .map_err(|err| err.to_string())?;

    drop(zju_assist);

    // if need evaluation, and the window is hide, send notification
    if !res && !window.is_visible().unwrap_or(false) {
        if let Err(error) = handle
            .notification()
            .builder()
            .title("教学评价未完成")
            .body("本学期尚未完成评价，无法查询最新成绩！")
            .show()
        {
            log::warn!("Failed to send evaluation notification: {}", error);
        }
    }

    Ok(res)
}

#[tauri::command]
pub async fn check_yjsy_evaluation_done(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
    handle: AppHandle,
    window: Window,
) -> Result<bool, String> {
    info!("check_yjsy_evaluation_done");
    let mut zju_assist = state.lock().await.clone();
    let res = zju_assist
        .check_yjsy_evaluation_done()
        .await
        .map_err(|err| err.to_string())?;
    drop(zju_assist);

    if !res && !window.is_visible().unwrap_or(false) {
        if let Err(error) = handle
            .notification()
            .builder()
            .title("研究生教学评价未完成")
            .body("部分课程需完成评价后才能查看成绩，请完成后重新刷新。")
            .show()
        {
            log::warn!("Failed to send evaluation notification: {}", error);
        }
    }
    Ok(res)
}

#[tauri::command]
pub async fn get_zdbk_score(state: State<'_, Arc<Mutex<ZjuAssist>>>) -> Result<Vec<Value>, String> {
    info!("get_zdbk_score");
    let mut zju_assist = state.lock().await.clone();
    let started = std::time::Instant::now();
    let result = zju_assist.get_zdbk_score().await;
    info!(
        "get_zdbk_score: success={}, elapsed={}ms",
        result.is_ok(),
        started.elapsed().as_millis()
    );
    result.map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn get_yjsy_score(state: State<'_, Arc<Mutex<ZjuAssist>>>) -> Result<Vec<Value>, String> {
    info!("get_yjsy_score");
    let mut zju_assist = state.lock().await.clone();
    let started = std::time::Instant::now();
    let result = zju_assist.get_yjsy_score().await;
    info!(
        "get_yjsy_score: success={}, elapsed={}ms",
        result.is_ok(),
        started.elapsed().as_millis()
    );
    result.map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn notify_score(
    handle: AppHandle,
    score: Value,
    old_total_gp: f64,
    old_total_credit: f64,
    total_gp: f64,
    total_credit: f64,
    ding_url: String,
    ding_secret: Option<String>,
    system_enabled: Option<bool>,
) -> Result<(), String> {
    info!("notify_score");

    // TODO: Add makeup_grade support

    let course_id = score["course_id"].as_str().unwrap();
    let course_name = score["course_name"].as_str().unwrap();
    let grade = score["grade"].as_str().unwrap();
    let credits = score["credits"].as_str().unwrap();
    let grade_point = score["grade_point"].as_str().unwrap();

    let old_gpa = if old_total_credit == 0.0 {
        0.0
    } else {
        old_total_gp / old_total_credit
    };
    let new_gpa = if total_credit == 0.0 {
        0.0
    } else {
        total_gp / total_credit
    };

    let mut errors = Vec::new();
    if !ding_url.trim().is_empty() {
        let text = if grade_point.trim().is_empty() {
            format!("### 考试成绩通知\n - **选课课号** {}\n - **课程名称** {}\n - **成绩** {}\n - **学分** {}", course_id, course_name, grade, credits)
        } else {
            format!(
            "### 考试成绩通知\n - **选课课号** {}\n - **课程名称** {}\n - **成绩** {}\n - **学分** {}\n - **绩点** {}\n - **成绩变化** {:.2}({:+.2}) / {:.1}({:+.1})",
            course_id, course_name, grade, credits, grade_point, new_gpa, new_gpa - old_gpa, total_credit, total_credit - old_total_credit
        )
        };
        if let Err(error) = crate::utils::dingtalk::send(
            &ding_url,
            ding_secret.as_deref().unwrap_or(""),
            "考试成绩通知",
            &text,
        )
        .await
        {
            errors.push(error);
        }
    }

    if system_enabled.unwrap_or(true) {
        if let Err(error) = handle
            .notification()
            .builder()
            .title(&format!("考试成绩通知 - {}", course_name))
            .body(&if grade_point.trim().is_empty() {
                format!("成绩: {}\n学分: {}", grade, credits)
            } else {
                format!(
                    "成绩: {}\n学分: {}\n绩点: {}\n成绩变化: {:.2}({:+.2}) / {:.1}({:+.1})",
                    grade,
                    credits,
                    grade_point,
                    new_gpa,
                    new_gpa - old_gpa,
                    total_credit,
                    total_credit - old_total_credit
                )
            })
            .show()
        {
            errors.push(error.to_string());
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("\n"))
    }
}

#[tauri::command]
pub async fn send_ding_notification(
    ding_url: String,
    ding_secret: String,
    title: String,
    text: String,
) -> Result<(), String> {
    crate::utils::dingtalk::send(&ding_url, &ding_secret, &title, &text).await
}

#[tauri::command]
pub async fn get_notification_scope(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
) -> Result<String, String> {
    Ok(state.lock().await.get_username().to_string())
}

#[tauri::command]
pub async fn get_config(
    config: State<'_, Arc<Mutex<Config>>>,
    store: State<'_, crate::utils::config_store::ConfigStore>,
) -> Result<Config, String> {
    let mut current = config.lock().await;
    let loaded = store.load()?;
    *current = loaded.clone();
    Ok(loaded)
}

// Startup initializes this snapshot with complete platform defaults and replaces
// it only after a successful load/save. Reading it never touches the config file.
#[tauri::command]
pub async fn get_runtime_config(config: State<'_, Arc<Mutex<Config>>>) -> Result<Config, String> {
    Ok(config.lock().await.clone())
}

#[tauri::command]
pub async fn set_config(
    handle: AppHandle,
    config_state: State<'_, Arc<Mutex<Config>>>,
    store: State<'_, crate::utils::config_store::ConfigStore>,
    patch: serde_json::Map<String, Value>,
) -> Result<Config, String> {
    let updated = {
        let mut current = config_state.lock().await;
        store.update(&mut current, patch, |enabled| {
            let manager = handle.autolaunch();
            if enabled {
                manager.enable()
            } else {
                manager.disable()
            }
            .map_err(|e| e.to_string())
        })?
    };
    if let Some(assist) = handle.try_state::<Arc<Mutex<ZjuAssist>>>() {
        let assist = assist.inner().clone();
        let assist = assist.lock().await.clone();
        assist.apply_network_config(
            &updated.network_mode,
            updated.webvpn_auto_connect,
            updated.webvpn_auto_reconnect,
        );
    }
    Ok(updated)
}

#[tauri::command]
pub async fn detect_network(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
) -> Result<crate::zju_assist::NetworkStatus, String> {
    let assist = state.lock().await.clone();
    Ok(assist.detect_network().await)
}

#[tauri::command]
pub async fn get_network_status(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
) -> Result<crate::zju_assist::NetworkStatus, String> {
    let assist = state.lock().await.clone();
    Ok(assist.network_status().await)
}

#[tauri::command]
pub async fn connect_webvpn(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
    username: String,
    password: String,
    remember: bool,
) -> Result<crate::zju_assist::WebVpnLoginOutcome, String> {
    info!("connect_webvpn: remember={}", remember);
    let assist = state.lock().await.clone();
    assist.webvpn_login(&username, &password, remember).await
}

#[tauri::command]
pub async fn connect_webvpn_saved(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
) -> Result<crate::zju_assist::WebVpnLoginOutcome, String> {
    info!("connect_webvpn_saved");
    let assist = state.lock().await.clone();
    assist.webvpn_login_saved().await
}

#[tauri::command]
pub async fn submit_webvpn_second_step(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
    code: String,
    remember: bool,
) -> Result<crate::zju_assist::WebVpnLoginOutcome, String> {
    info!("submit_webvpn_second_step");
    let assist = state.lock().await.clone();
    assist.webvpn_submit_second_step(&code, remember).await
}

#[tauri::command]
pub async fn cancel_webvpn_second_step(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
) -> Result<(), String> {
    let assist = state.lock().await.clone();
    assist.webvpn_cancel_second_step().await;
    Ok(())
}

#[tauri::command]
pub async fn set_network_route_override(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
    direct: bool,
) -> Result<(), String> {
    state.lock().await.set_route_override(direct);
    Ok(())
}

#[tauri::command]
pub async fn disconnect_webvpn(
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
    forget_credentials: bool,
) -> Result<(), String> {
    info!(
        "disconnect_webvpn: forget_credentials={}",
        forget_credentials
    );
    let assist = state.lock().await.clone();
    assist.webvpn_disconnect(forget_credentials).await
}

#[tauri::command]
pub async fn test_llm_connection(
    api_base: String,
    api_key: String,
    model: String,
) -> Result<(), String> {
    info!("test_llm_connection: base={} model={}", api_base, model);

    let client = reqwest::Client::new();

    // 保持与 summarize_subtitle 一致的 URL 处理逻辑
    let api_url = normalize_llm_api_url(&api_base);

    // 发送一个极简请求
    let payload = json!({
        "model": model,
        "messages": [
            { "role": "user", "content": "Hi" }
        ],
        "max_tokens": 1 // 节省 token
    });

    let res = client
        .post(&api_url)
        .header("Authorization", format!("Bearer {}", api_key))
        .header("Content-Type", "application/json")
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("网络请求失败: {}", e))?;

    if !res.status().is_success() {
        let status = res.status();
        let text = res.text().await.unwrap_or_default();
        return Err(format!("API 报错 ({}): {}", status, text));
    }

    Ok(())
}

#[tauri::command]
pub async fn connect_caldav(
    server: String,
    username: String,
    password: String,
) -> Result<Vec<crate::utils::caldav::Calendar>, String> {
    let config = Config {
        caldav_server: server,
        caldav_username: username,
        caldav_password: password,
        ..Config::default()
    };
    crate::utils::caldav::connect(&config)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn export_caldav(
    handle: AppHandle,
    config: State<'_, Arc<Mutex<Config>>>,
    state: State<'_, Arc<Mutex<ZjuAssist>>>,
    todo_list: Vec<Value>,
    location: String,
) -> Result<String, String> {
    let component = match location.as_str() {
        "caldav_calendar" => "VEVENT",
        "caldav_tasks" => "VTODO",
        _ => return Err("不支持的 CalDAV 导出类型".into()),
    };
    let _guard = crate::utils::caldav::EXPORT_LOCK
        .try_lock()
        .map_err(|_| "正在导出到 CalDAV，请稍候再试")?;
    let config = config.lock().await.clone();
    let scope = state.lock().await.get_username();
    if scope.is_empty() {
        return Err("请先登录后再导出待办".into());
    }
    let path = handle
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("caldav_exports.json");
    crate::utils::caldav::export(&config, &scope, todo_list, component, &path)
        .await
        .map_err(|e| e.to_string())
}

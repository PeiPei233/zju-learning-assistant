use crate::model::{Config, Progress};
use crate::zju_assist::SubtitleContent;
use chrono::{DateTime, Utc};
use image::{ColorType, GenericImageView, ImageFormat};
use log::info;
use miniz_oxide::deflate::{compress_to_vec_zlib, CompressionLevel};
use num::BigUint;
use pdf_writer::{Content, Filter, Finish, Name, Pdf, Rect, Ref};
use regex::Regex;
use serde_json::{json, Value};
use std::{
    io::Write,
    path::{Path, PathBuf},
};

use tauri::{AppHandle, Emitter, Window};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
#[cfg(target_os = "macos")]
use {
    super::macos::add_event,
    chrono::Local,
    std::process::Command,
    tauri::{path::BaseDirectory, Manager},
};

const MAX_COMPONENT_BYTES: usize = 240;

fn trim_component(value: &str) -> &str {
    value
        .trim_start()
        .trim_end_matches(|c: char| c.is_whitespace() || c == '.')
}

fn clean_component(value: &str) -> String {
    let cleaned: String = value
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    trim_component(&cleaned).to_owned()
}

fn shorten_component(value: &str, mut max_bytes: usize) -> &str {
    max_bytes = max_bytes.min(value.len());
    while !value.is_char_boundary(max_bytes) {
        max_bytes -= 1;
    }
    trim_component(&value[..max_bytes])
}

fn neutralize_device_name(mut value: String) -> String {
    let stem = value.split('.').next().unwrap_or_default();
    let upper = stem.trim_end().to_ascii_uppercase();
    if matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || matches!(
            upper
                .strip_prefix("COM")
                .or_else(|| upper.strip_prefix("LPT")),
            Some("1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³")
        )
    {
        value.insert(stem.len(), '_');
    }
    value
}

pub(crate) fn sanitize_path_component(value: &str) -> String {
    let cleaned = clean_component(value);
    neutralize_device_name(shorten_component(&cleaned, MAX_COMPONENT_BYTES - 1).to_owned())
}

pub(crate) fn classroom_paths(
    course_dir: &str,
    course_name: &str,
    sub_name: &str,
) -> (PathBuf, String, PathBuf) {
    let sub_name = sanitize_path_component(sub_name);
    let sub_name = if sub_name.is_empty() {
        "未命名课堂"
    } else {
        &sub_name
    };
    let sub_dir = Path::new(course_dir).join(sub_name);
    // The component cap leaves room for all PDF, subtitle, and AI summary suffixes.
    let course_name = sanitize_path_component(course_name);
    let file_stem = if course_name.is_empty() {
        sub_name.to_owned()
    } else {
        sanitize_path_component(&format!("{course_name}-{sub_name}"))
    };
    let pdf_path = sub_dir.join(format!("{file_stem}.pdf"));
    (sub_dir, file_stem, pdf_path)
}

pub(crate) fn sanitize_file_name(file_name: &str) -> String {
    let cleaned = neutralize_device_name(clean_component(file_name));
    if cleaned.is_empty() {
        return "未命名课件".to_owned();
    }
    if cleaned
        .strip_suffix(".preview.pdf")
        .is_some_and(|stem| trim_component(stem).is_empty())
    {
        return "未命名课件.preview.pdf".to_owned();
    }
    if cleaned.len() <= MAX_COMPONENT_BYTES {
        return cleaned;
    }

    let extension_start = cleaned
        .strip_suffix(".preview.pdf")
        .map(str::len)
        .or_else(|| cleaned.rfind('.'))
        .filter(|&index| index > 0 && cleaned.len() - index < MAX_COMPONENT_BYTES - 1);
    if let Some(index) = extension_start {
        let (stem, extension) = cleaned.split_at(index);
        let budget = MAX_COMPONENT_BYTES - extension.len() - 1;
        let stem = shorten_component(stem, budget);
        let stem = if stem.is_empty() {
            let fallback = shorten_component("未命名课件", budget);
            if fallback.is_empty() {
                "_"
            } else {
                fallback
            }
        } else {
            stem
        };
        return neutralize_device_name(format!("{stem}{extension}"));
    }
    let shortened = sanitize_path_component(&cleaned);
    if shortened.is_empty() {
        "未命名课件".to_owned()
    } else {
        shortened
    }
}

pub(crate) fn course_folder_name(
    format: &str,
    course_name: &str,
    teacher_name: &str,
    term_name: &str,
) -> String {
    let course = sanitize_path_component(course_name);
    let course = if course.is_empty() {
        "未命名课程"
    } else {
        &course
    };
    let teacher = sanitize_path_component(teacher_name);
    let term = sanitize_path_component(&term_name.replace(['—', '–'], "-"));
    let (term, teacher) = match format {
        "course_teacher" => ("", teacher.as_str()),
        "term_course" => (term.as_str(), ""),
        "term_course_teacher" => (term.as_str(), teacher.as_str()),
        _ => ("", ""),
    };
    let segments = [term, course, teacher];
    let present: Vec<_> = segments.into_iter().filter(|s| !s.is_empty()).collect();
    let joined = present.join("-");
    if joined.len() <= MAX_COMPONENT_BYTES {
        return joined;
    }
    // Share the available space across long segments while preserving shorter segments.
    let separators = present.len() - 1;
    let mut budget = (MAX_COMPONENT_BYTES - separators) / present.len();
    let spare: usize = present.iter().map(|s| budget.saturating_sub(s.len())).sum();
    let long_count = present.iter().filter(|s| s.len() > budget).count();
    budget += spare / long_count;
    let [term, course, teacher] = segments.map(|segment| shorten_component(segment, budget));
    let course = if course.is_empty() {
        "未命名课程"
    } else {
        course
    };
    [term, course, teacher]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-")
}

// reference:
// https://github.com/typst/pdf-writer/blob/main/examples/image.rs
pub fn images_to_pdf(
    image_paths: Vec<String>,
    pdf_path: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut pdf = Pdf::new();

    let mut page_ids = Vec::new();
    let mut image_ids = Vec::new();
    let mut s_mask_ids = Vec::new();
    let mut content_ids = Vec::new();

    let catalog_id = Ref::new(1);
    let page_tree_id = Ref::new(2);

    for (index, path) in image_paths.iter().enumerate() {
        page_ids.push(Ref::new((index + 1) as i32 * 4 + 1));
        image_ids.push(Ref::new((index + 1) as i32 * 4 + 2));
        s_mask_ids.push(Ref::new((index + 1) as i32 * 4 + 3));
        content_ids.push(Ref::new((index + 1) as i32 * 4 + 4));

        let image_path = Path::new(path);
        let data = std::fs::read(image_path)?;
        let format = image::guess_format(&data).map_err(|e| e.to_string())?;
        let dynamic = image::load_from_memory(&data).map_err(|e| e.to_string())?;

        let (filter, encoded, mask) = match format {
            ImageFormat::Jpeg if dynamic.color() == ColorType::Rgb8 => {
                (Filter::DctDecode, data, None)
            }
            ImageFormat::Png | ImageFormat::Jpeg => {
                let level = CompressionLevel::DefaultLevel as u8;
                let encoded = compress_to_vec_zlib(dynamic.to_rgb8().as_raw(), level);
                let mask = dynamic.color().has_alpha().then(|| {
                    let alphas: Vec<_> = dynamic.pixels().map(|p| (p.2).0[3]).collect();
                    compress_to_vec_zlib(&alphas, level)
                });
                (Filter::FlateDecode, encoded, mask)
            }
            _ => Err("unsupported image format")?,
        };

        let width = dynamic.width() as f32;
        let height = dynamic.height() as f32;
        let rect = Rect::new(0.0, 0.0, width, height);

        let mut page = pdf.page(page_ids[index]);
        page.media_box(rect);
        page.parent(page_tree_id);
        page.contents(content_ids[index]);
        let image_name = Name(image_path.file_stem().unwrap().to_str().unwrap().as_bytes());
        page.resources()
            .x_objects()
            .pair(image_name, image_ids[index]);
        page.finish();

        let mut image = pdf.image_xobject(image_ids[index], &encoded);
        image.filter(filter);
        image.width(dynamic.width() as i32);
        image.height(dynamic.height() as i32);
        image.color_space().device_rgb();
        image.bits_per_component(8);
        if mask.is_some() {
            image.s_mask(s_mask_ids[index]);
        }
        image.finish();

        if let Some(encoded) = &mask {
            let mut s_mask = pdf.image_xobject(s_mask_ids[index], encoded);
            s_mask.filter(filter);
            s_mask.width(dynamic.width() as i32);
            s_mask.height(dynamic.height() as i32);
            s_mask.color_space().device_gray();
            s_mask.bits_per_component(8);
            s_mask.finish();
        }

        let w = dynamic.width() as f32;
        let h = dynamic.height() as f32;

        let mut content = Content::new();
        content.save_state();
        content.transform([w, 0.0, 0.0, h, 0.0, 0.0]);
        content.x_object(image_name);
        content.restore_state();
        pdf.stream(content_ids[index], &content.finish());
    }

    pdf.catalog(catalog_id).pages(page_tree_id);
    let page_num = page_ids.len() as i32;
    pdf.pages(page_tree_id).kids(page_ids).count(page_num);

    std::fs::write(pdf_path, pdf.finish())?;

    Ok(())
}

pub fn rsa_no_padding(src: &str, modulus: &str, exponent: &str) -> String {
    let m = BigUint::parse_bytes(modulus.as_bytes(), 16).unwrap();
    let e = BigUint::parse_bytes(exponent.as_bytes(), 16).unwrap();

    let input_nr = BigUint::from_bytes_be(src.as_bytes());

    let crypt_nr = input_nr.modpow(&e, &m);

    crypt_nr
        .to_bytes_be()
        .iter()
        .map(|byte| format!("{:02x}", byte))
        .collect()
}

pub(crate) fn validate_todo_export(location: &str, todos: &[Value]) -> Result<(), &'static str> {
    match location {
        "ics" | "calendar" | "caldav_calendar"
            if !todos.iter().any(|todo| {
                todo["end_time"]
                    .as_str()
                    .and_then(|s| s.parse::<DateTime<Utc>>().ok())
                    .is_some()
            }) =>
        {
            Err("暂无带截止时间的待办可导出")
        }
        "reminder" | "caldav_tasks" if todos.is_empty() => Err("暂无待办事项可导出"),
        _ => Ok(()),
    }
}

pub(crate) fn todo_url(todo: &Value) -> Option<String> {
    if let Some(url) = todo["url"].as_str().map(str::trim).filter(|url| !url.is_empty()) {
        return Some(url.to_string());
    }
    if todo["source"].as_str() == Some("manual") {
        return None;
    }
    let course_id = todo["course_id"].as_i64()?;
    let id = todo["id"].as_i64()?;
    Some(format!(
        "https://courses.zju.edu.cn/course/{course_id}/learning-activity#/{id}?view=scores"
    ))
}

fn ics_escape(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('\r', "")
        .replace('\n', "\\n")
        .replace(';', "\\;")
        .replace(',', "\\,")
}

pub(crate) fn todos_by_deadline(todos: &[Value]) -> (Vec<(DateTime<Utc>, &Value)>, Vec<&Value>) {
    let mut dated = Vec::new();
    let mut undated = Vec::new();
    for todo in todos {
        match todo["end_time"]
            .as_str()
            .and_then(|s| s.parse::<DateTime<Utc>>().ok())
        {
            Some(deadline) => dated.push((deadline, todo)),
            None => undated.push(todo),
        }
    }
    dated.sort_by_key(|(deadline, _)| *deadline);
    (dated, undated)
}

pub fn export_todo_ics(
    todo_list: Vec<Value>,
    ics_path: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    validate_todo_export("ics", &todo_list)?;
    let mut ics_file = std::fs::File::create(ics_path)?;

    // write ics head
    writeln!(ics_file, "BEGIN:VCALENDAR")?;
    writeln!(ics_file, "VERSION:2.0")?;
    writeln!(ics_file, "PRODID:-//Learning in ZJU//EN")?;

    for todo in &todo_list {
        let Some(deadline) = todo["end_time"]
            .as_str()
            .and_then(|s| s.parse::<DateTime<Utc>>().ok())
        else {
            continue;
        };
        let end_time = deadline.format("%Y%m%dT%H%M%SZ");
        let course_name = todo["course_name"].as_str().unwrap_or("");
        let title = todo["title"].as_str().unwrap_or("未命名待办");
        let description = match todo["note"].as_str().map(str::trim).filter(|note| !note.is_empty()) {
            Some(note) if course_name.is_empty() => note.to_string(),
            Some(note) => format!("{course_name}\n\n{note}"),
            None => course_name.to_string(),
        };

        writeln!(ics_file, "BEGIN:VEVENT")?;
        writeln!(ics_file, "DTSTART:{}", end_time)?;
        writeln!(ics_file, "DTEND:{}", end_time)?;
        writeln!(ics_file, "SUMMARY:{}", ics_escape(title))?;
        writeln!(ics_file, "DESCRIPTION:{}", ics_escape(&description))?;
        if let Some(url) = todo_url(todo) {
            writeln!(ics_file, "URL:{}", ics_escape(&url))?;
        }

        // add alarm 1 hour before the event
        writeln!(ics_file, "BEGIN:VALARM")?;
        writeln!(ics_file, "TRIGGER:-PT1H")?;
        writeln!(ics_file, "ACTION:DISPLAY")?;
        writeln!(
            ics_file,
            "DESCRIPTION:距离 {} 的 {} 截止仅剩 1 小时",
            ics_escape(course_name),
            ics_escape(title)
        )?;
        writeln!(ics_file, "END:VALARM")?;

        writeln!(ics_file, "END:VEVENT")?;
    }

    // write ics tail
    writeln!(ics_file, "END:VCALENDAR")?;

    Ok(())
}

pub fn format_srt_timestamp(seconds: u64) -> String {
    let hours = seconds / 3600;
    let minutes = (seconds % 3600) / 60;
    let secs = seconds % 60;
    format!("{:02}:{:02}:{:02},000", hours, minutes, secs)
}

pub fn save_subtitle(
    contents: &Vec<SubtitleContent>,
    base_path: &Path,
    file_stem: &str,
    config: &Config,
) -> Result<(), String> {
    info!(
        "save_subtitle: 开始保存字幕, 语言配置: {:?}",
        config.subtitle_language
    );

    for lang in &config.subtitle_language {
        // 根据选项确定文件后缀和是否为双语模式
        let (suffix, is_mixed, is_en) = match lang.as_str() {
            "zh" => ("zh", false, false),
            "en" => ("en", false, true),
            "mixed" => ("zh-en", true, false), // 中英穿插
            _ => continue,                     // 未知选项跳过
        };

        let ext = match config.subtitle_format.as_str() {
            "srt" => "srt",
            "md" => "md",
            "txt" => "txt",
            _ => "srt",
        };

        // 文件名类似：课程名-子课程名.zh-en.srt
        let file_name = format!("{}.{}.{}", file_stem, suffix, ext);
        let file_path = base_path.join(&file_name);

        info!(
            "save_subtitle: 正在处理语言 {}, 目标路径: {:?}",
            lang, file_path
        );

        let mut file_content = String::new();

        for (index, content) in contents.iter().enumerate() {
            // 获取文本内容
            let text_content = if is_mixed {
                // 双语穿插：中文在上，英文在下（如果都有的话）
                let zh = &content.text;
                let en = &content.trans_text;
                if en.trim().is_empty() {
                    zh.clone()
                } else if zh.trim().is_empty() {
                    en.clone()
                } else {
                    format!("{}\n{}", zh, en)
                }
            } else if is_en {
                content.trans_text.clone()
            } else {
                content.text.clone()
            };

            if text_content.trim().is_empty() {
                continue;
            }

            match config.subtitle_format.as_str() {
                "srt" => {
                    file_content.push_str(&format!("{}\n", index + 1));
                    file_content.push_str(&format!(
                        "{} --> {}\n",
                        format_srt_timestamp(content.begin_sec),
                        format_srt_timestamp(content.end_sec)
                    ));
                    file_content.push_str(&text_content);
                    file_content.push_str("\n\n");
                }
                "md" => {
                    if config.subtitle_with_timestamps {
                        file_content.push_str(&format!(
                            "**[{}]**\n{}\n\n",
                            format_srt_timestamp(content.begin_sec),
                            text_content
                        ));
                    } else {
                        file_content.push_str(&text_content);
                        file_content.push_str("\n\n");
                    }
                }
                "txt" => {
                    if config.subtitle_with_timestamps {
                        file_content.push_str(&format!(
                            "[{}]\n{}\n\n",
                            format_srt_timestamp(content.begin_sec),
                            text_content
                        ));
                    } else {
                        file_content.push_str(&text_content);
                        file_content.push_str("\n");
                    }
                }
                _ => {}
            }
        }

        std::fs::write(&file_path, file_content).map_err(|e| format!("保存字幕失败: {}", e))?;
        info!("Saved subtitle success: {:?}", file_path);
    }
    Ok(())
}

// Return a completion message, cancellation, or an error; callers choose how to notify.
pub async fn export_todo_to_destination(
    handle: AppHandle,
    window: Window,
    todo_list: Vec<Value>,
    location: String,
) -> Result<Option<String>, String> {
    if location == "help" {
        handle.opener().open_url(
            "https://github.com/PeiPei233/zju-learning-assistant?tab=readme-ov-file#todo-export",
            None::<&str>,
        ).map_err(|error| error.to_string())?;
        return Ok(None);
    }
    if location.starts_with("ics") {
        validate_todo_export("ics", &todo_list)?;
        #[cfg(desktop)]
        window.set_focus().map_err(|error| error.to_string())?;
        let (sender, receiver) = tokio::sync::oneshot::channel();
        let dialog = handle
            .dialog()
            .file()
            .add_filter("iCalendar", &["ics"])
            .set_file_name("Todo");
        #[cfg(desktop)]
        let dialog = dialog.set_parent(&window);
        dialog.save_file(move |path| {
            let _ = sender.send(path);
        });
        let Some(path) = receiver.await.map_err(|error| error.to_string())? else {
            return Ok(None);
        };
        return tokio::task::spawn_blocking(move || {
            export_todo_ics(todo_list, &path.to_string()).map_err(|error| error.to_string())?;
            Ok(Some(format!("文件已保存至：{}", path)))
        })
        .await
        .map_err(|error| error.to_string())?;
    }
    #[cfg(target_os = "macos")]
    return tokio::task::spawn_blocking(move || {
        validate_todo_export(&location, &todo_list)?;
        let (dated, undated) = todos_by_deadline(&todo_list);
        let app_name = match location.as_str() {
            "calendar" => "日历 App ",
            "reminder" => "提醒事项 App ",
            _ => return Err("Invalid location".to_string()),
        };
        let script_path = match location.as_str() {
            "calendar" => "scripts/export_todo_calendar.applescript",
            "reminder" => "scripts/export_todo_reminder.applescript",
            _ => return Err("Invalid location".to_string()),
        };
        let script_path = handle
            .path()
            .resolve(script_path, BaseDirectory::Resource)
            .map_err(|error| error.to_string())?;

        for (end_time, todo) in dated {
            let course_name = todo["course_name"].as_str().unwrap_or("");
            let title = todo["title"].as_str().unwrap_or("未命名待办");
            let url = todo_url(todo).unwrap_or_default();

            let mut use_apple_script = true;
            if location == "calendar" {
                let res = add_event(title, course_name, &url, end_time, end_time)
                    .map_err(|err| err.to_string());
                if let Err(err) = res {
                    println!("export_todo: add_event failed {}", err);
                } else {
                    use_apple_script = false; // skip apple script if add_event success
                }
            }
            if use_apple_script {
                let end_time = end_time
                    .with_timezone(&Local)
                    .format("%Y-%m-%d %H:%M:%S")
                    .to_string();
                let res = Command::new("osascript")
                    .arg(&script_path)
                    .arg(&title)
                    .arg(&end_time)
                    .arg(&course_name)
                    .arg(&url)
                    .output()
                    .map_err(|err| err.to_string());
                let output = res?;
                if !output.status.success() {
                    return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
                }
            }
        }

        if location == "reminder" {
            // add those with no end time to reminder
            for todo in undated {
                let course_name = todo["course_name"].as_str().unwrap_or("");
                let title = todo["title"].as_str().unwrap_or("未命名待办");
                let url = todo_url(todo).unwrap_or_default();

                let res = Command::new("osascript")
                    .arg(&script_path)
                    .arg(&title)
                    .arg("None")
                    .arg(&course_name)
                    .arg(&url)
                    .output()
                    .map_err(|err| err.to_string());
                let output = res?;
                if !output.status.success() {
                    return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
                }
            }
        }

        Ok(Some(format!("已添加到{}", app_name.trim())))
    })
    .await
    .map_err(|error| error.to_string())?;
    #[cfg(not(target_os = "macos"))]
    Err("当前系统不支持此导出方式".to_string())
}

pub async fn summarize_subtitle(
    contents: &Vec<SubtitleContent>,
    base_path: &Path,
    file_stem: &str,
    config: &Config,
    window: &Window,
    id: &str,
) -> Result<(), String> {
    // 1. 检查开关和 API Key
    if !config.llm_enabled {
        return Ok(());
    }
    if config.llm_api_key.is_empty() {
        info!("LLM enabled but no API Key provided, skipping summary.");
        // 可以选择在这里给前端发个提示，或者静默跳过
        return Ok(());
    }

    info!("summarize_subtitle: 开始 AI 总结 - {}", file_stem);

    // 发送进度提示：正在总结
    let _ = window.emit(
        "download-progress",
        Progress {
            id: id.to_string(),
            status: "downloading".to_string(),
            file_name: format!("{}-AI总结", file_stem),
            downloaded_size: 60,
            total_size: 100,
            msg: "正在进行 AI 总结...".to_string(),
            saved_path: None,
        },
    );

    // 2. 准备 Prompt 和 上下文
    let system_prompt = if config.llm_prompt.trim().is_empty() {
        "你是一个专业的课程助教。请根据提供的课程字幕内容，总结课程的核心知识点、重点和难点。输出格式要求清晰、结构化，使用 Markdown 格式。"
    } else {
        &config.llm_prompt
    };

    // 拼接所有字幕文本（使用原文字幕 text，通常比 trans_text 更准确）
    // 如果需要更精细的控制（比如只总结英文），可以根据 subtitle_language 判断
    let full_text = contents
        .iter()
        .map(|c| c.text.clone())
        .collect::<Vec<String>>()
        .join("\n");

    // 3. 构建请求
    let client = reqwest::Client::new();

    let api_url = normalize_llm_api_url(&config.llm_api_base);

    let payload = json!({
        "model": config.llm_model,
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": full_text }
        ],
        "temperature": config.llm_temperature,
        "stream": false
    });

    // 4. 调用 API
    let res = client
        .post(&api_url)
        .header("Authorization", format!("Bearer {}", config.llm_api_key))
        .header("Content-Type", "application/json")
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("LLM 请求失败: {}", e))?;

    if !res.status().is_success() {
        let status = res.status();
        let text = res.text().await.unwrap_or_default();
        return Err(format!("LLM API 返回错误 {}: {}", status, text));
    }

    let json: Value = res
        .json()
        .await
        .map_err(|e| format!("解析响应失败: {}", e))?;

    // 提取内容
    let content = json["choices"][0]["message"]["content"]
        .as_str()
        .ok_or("响应中未找到 content 字段")?;

    let mut summary_text = content.to_string();

    // 5. 过滤 <think> 标签 (针对 DeepSeek R1 等推理模型)
    if config.llm_hide_think_tag {
        // 使用 (?s) 开启 dot matches newline 模式
        if let Ok(re) = Regex::new(r"(?s)<think>.*?</think>") {
            summary_text = re.replace_all(&summary_text, "").to_string();
            summary_text = summary_text.trim().to_string();
        }
    }

    // 6. 保存为 Markdown 文件
    let file_name = format!("{}-AI总结.md", file_stem);
    let file_path = base_path.join(&file_name);

    std::fs::write(&file_path, summary_text).map_err(|e| format!("写入总结文件失败: {}", e))?;
    info!("AI 总结已保存: {:?}", file_path);

    // 发送进度提示：完成
    let _ = window.emit(
        "download-progress",
        Progress {
            id: id.to_string(),
            status: "downloading".to_string(), // 保持 downloading，直到整个任务结束
            file_name: file_name,
            downloaded_size: 100,
            total_size: 100,
            msg: "AI 总结完成".to_string(),
            saved_path: None,
        },
    );

    Ok(())
}

// Helper: 规范化 LLM API URL，确保以 /chat/completions 结尾
pub fn normalize_llm_api_url(base: &str) -> String {
    let base_trimmed = base.trim_end_matches('/');
    if base_trimmed.ends_with("/v1") {
        format!("{}/chat/completions", base_trimmed)
    } else if base_trimmed.contains("chat/completions") {
        base_trimmed.to_string()
    } else {
        format!("{}/chat/completions", base_trimmed)
    }
}

use super::config_store::write_atomically;
use chrono::DateTime;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

const MAX_TITLE_CHARS: usize = 200;
const MAX_COURSE_CHARS: usize = 100;
const MAX_NOTE_CHARS: usize = 2000;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ManualTodo {
    pub id: String,
    pub title: String,
    pub course_name: String,
    pub end_time: Option<String>,
    pub note: String,
    pub completed: bool,
}

impl ManualTodo {
    pub fn to_value(&self) -> Value {
        json!({
            "id": self.id,
            "course_id": format!("manual:{}", self.course_name),
            "title": self.title,
            "course_name": self.course_name,
            "end_time": self.end_time,
            "note": self.note,
            "completed": self.completed,
            "source": "manual",
            "url": Value::Null,
        })
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManualTodoInput {
    pub title: String,
    pub course_name: String,
    pub end_time: Option<String>,
    pub note: String,
}

impl ManualTodoInput {
    fn normalize(mut self) -> Result<Self, String> {
        self.title = self.title.trim().to_string();
        self.course_name = self.course_name.trim().to_string();
        self.note = self.note.trim().to_string();
        self.end_time = self
            .end_time
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());

        if self.title.is_empty() {
            return Err("请输入待办标题".to_string());
        }
        if self.title.chars().count() > MAX_TITLE_CHARS {
            return Err(format!("待办标题不能超过 {MAX_TITLE_CHARS} 个字符"));
        }
        if self.course_name.chars().count() > MAX_COURSE_CHARS {
            return Err(format!("课程名称不能超过 {MAX_COURSE_CHARS} 个字符"));
        }
        if self.note.chars().count() > MAX_NOTE_CHARS {
            return Err(format!("备注不能超过 {MAX_NOTE_CHARS} 个字符"));
        }
        if let Some(end_time) = &self.end_time {
            DateTime::parse_from_rfc3339(end_time).map_err(|_| "截止时间格式不正确".to_string())?;
        }
        Ok(self)
    }
}

pub struct ManualTodoStore {
    path: Result<PathBuf, String>,
    items: Mutex<Result<Vec<ManualTodo>, String>>,
}

impl ManualTodoStore {
    pub fn new(path: Result<PathBuf, String>) -> Self {
        let items = path
            .as_ref()
            .map_err(Clone::clone)
            .and_then(|path| read(path));
        Self {
            path,
            items: Mutex::new(items),
        }
    }

    pub fn list_values(&self) -> Result<Vec<Value>, String> {
        Ok(self
            .current()?
            .iter()
            .map(ManualTodo::to_value)
            .collect())
    }

    pub fn create(&self, input: ManualTodoInput) -> Result<Vec<Value>, String> {
        let input = input.normalize()?;
        let items = self.mutate(|items| {
            items.push(ManualTodo {
                id: new_id(items),
                title: input.title,
                course_name: input.course_name,
                end_time: input.end_time,
                note: input.note,
                completed: false,
            });
            Ok(())
        })?;
        Ok(items.iter().map(ManualTodo::to_value).collect())
    }

    pub fn update(&self, id: &str, input: ManualTodoInput) -> Result<Vec<Value>, String> {
        let input = input.normalize()?;
        let items = self.mutate(|items| {
            let todo = items
                .iter_mut()
                .find(|todo| todo.id == id)
                .ok_or_else(|| "未找到该手动待办".to_string())?;
            todo.title = input.title;
            todo.course_name = input.course_name;
            todo.end_time = input.end_time;
            todo.note = input.note;
            Ok(())
        })?;
        Ok(items.iter().map(ManualTodo::to_value).collect())
    }

    pub fn set_completed(&self, id: &str, completed: bool) -> Result<Vec<Value>, String> {
        let items = self.mutate(|items| {
            let todo = items
                .iter_mut()
                .find(|todo| todo.id == id)
                .ok_or_else(|| "未找到该手动待办".to_string())?;
            todo.completed = completed;
            Ok(())
        })?;
        Ok(items.iter().map(ManualTodo::to_value).collect())
    }

    pub fn delete(&self, id: &str) -> Result<Vec<Value>, String> {
        let items = self.mutate(|items| {
            let index = items
                .iter()
                .position(|todo| todo.id == id)
                .ok_or_else(|| "未找到该手动待办".to_string())?;
            items.remove(index);
            Ok(())
        })?;
        Ok(items.iter().map(ManualTodo::to_value).collect())
    }

    fn current(&self) -> Result<Vec<ManualTodo>, String> {
        self.items
            .lock()
            .map_err(|_| "手动待办存储锁已损坏".to_string())?
            .clone()
    }

    fn mutate(
        &self,
        update: impl FnOnce(&mut Vec<ManualTodo>) -> Result<(), String>,
    ) -> Result<Vec<ManualTodo>, String> {
        let mut guard = self
            .items
            .lock()
            .map_err(|_| "手动待办存储锁已损坏".to_string())?;
        let current = guard.as_mut().map_err(|error| error.clone())?;
        let mut next = current.clone();
        update(&mut next)?;
        let contents = serde_json::to_vec_pretty(&next).map_err(|error| error.to_string())?;
        write_atomically(self.path.as_ref().map_err(Clone::clone)?, &contents)?;
        *current = next.clone();
        Ok(next)
    }
}

fn read(path: &Path) -> Result<Vec<ManualTodo>, String> {
    match fs::read_to_string(path) {
        Ok(contents) => serde_json::from_str(&contents).map_err(|error| {
            format!("读取手动待办失败：{}（文件：{}）", error, path.display())
        }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(error.to_string()),
    }
}

fn new_id(items: &[ManualTodo]) -> String {
    loop {
        let id = format!(
            "manual-{:x}-{:016x}",
            chrono::Utc::now().timestamp_millis(),
            rand::random::<u64>()
        );
        if !items.iter().any(|todo| todo.id == id) {
            return id;
        }
    }
}

export interface LearningCourse {
  id: number;
  name: string;
  semester_id: number;
  academic_year_id: number;
  instructors?: { name?: string | null }[] | null;
}

export interface Upload {
  course_id: number
  id: number
  reference_id: number
  file_name: string
  course_name: string
  teacher_name: string
  term_name: string
  size: number
  activity_id: number | null
  allow_private_wps_office_view: boolean
}

export interface Progress {
  id: string
  status: string
  file_name: string
  downloaded_size: number
  total_size: number
  msg: string
  saved_path: string | null
}

export interface ClassroomCourse {
  course_id: number
  course_name: string
  lecturer_name: string
  term_name: string
}

export interface Subject {
  course_id: number
  sub_id: number
  course_name: string
  sub_name: string
  lecturer_name: string
  term_name: string
  ppt_image_urls: string[]
}

export interface CalDavCalendar {
  url: string; name: string; components: string[];
}

export type CourseFolderFormat = 'course' | 'course_teacher' | 'term_course' | 'term_course_teacher';

export type NetworkMode = 'auto' | 'direct' | 'webvpn';

export interface WebVpnStatus {
  connected: boolean;
  username: string | null;
  saved_username: string | null;
  pending_second_step: boolean;
  phone: string | null;
  totp: boolean;
  last_error: string | null;
}

export interface NetworkStatus {
  in_campus: boolean | null;
  error: string | null;
  mode: NetworkMode;
  auto_connect: boolean;
  auto_reconnect: boolean;
  manual_disconnect: boolean;
  webvpn: WebVpnStatus;
}

export type WebVpnLoginOutcome =
  | { status: 'connected' }
  | { status: 'need_phone_code'; phone: string }
  | { status: 'need_totp' };

export class Config {
  save_path!: string
  course_folder_format!: CourseFolderFormat;
  to_pdf!: boolean
  auto_download!: boolean
  excluded_upload_extensions!: string[]
  ding_url!: string
  ding_secret!: string
  score_auto_sync!: boolean
  todo_auto_sync!: boolean
  score_system_notification!: boolean
  score_ding_notification!: boolean
  todo_system_notification!: boolean
  todo_ding_notification!: boolean
  todo_reminder_minutes!: number[]
  auto_open_download_list!: boolean
  auto_select_all_courseware!: boolean
  theme!: 'system' | 'light' | 'dark'
  tray!: boolean
  max_concurrent_tasks!: number
  auto_start!: boolean
  network_mode!: NetworkMode
  webvpn_auto_connect!: boolean
  webvpn_auto_reconnect!: boolean
  download_subtitle!: boolean
  subtitle_language!: string[]
  subtitle_format!: string
  subtitle_with_timestamps!: boolean

  caldav_server!: string;
  caldav_username!: string;
  caldav_password!: string;
  caldav_calendar!: string;
  caldav_task_list!: string;

  llm_enabled!: boolean
  llm_api_base!: string
  llm_api_key!: string
  llm_model!: string
  llm_temperature!: number
  llm_prompt!: string
  llm_hide_think_tag!: boolean

  constructor(config?: Partial<Config>) {
    Object.assign(this, { theme: 'system', course_folder_format: 'course', ding_secret: '', score_auto_sync: true, todo_auto_sync: true, score_system_notification: true, score_ding_notification: false, todo_system_notification: true, todo_ding_notification: false, todo_reminder_minutes: [60], excluded_upload_extensions: [], auto_open_download_list: false, auto_select_all_courseware: true, caldav_server: '', caldav_username: '', caldav_password: '', caldav_calendar: '', caldav_task_list: '', network_mode: 'auto', webvpn_auto_connect: true, webvpn_auto_reconnect: true }, config);
  }

  clone(): Config {
    return new Config({ ...this });
  }
}

export interface VersionInfo {
  update_available: boolean;
  can_install?: boolean;
  prepare_error?: string | null;
  version: string;
  notes: string;
  notes_error?: string | null;
  url: string;
}

export interface ScoreItem {
  course_id: string;
  course_name: string;
  grade: string;
  credits: string;
  grade_point: string;
  makeup_grade: string;
}

export interface TodoItem {
  id: number | string;
  course_id: number | string;
  title: string;
  course_name: string;
  end_time: string | null;
}

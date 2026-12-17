import { setPreviewBackend } from '../bridge';
import type { ClassroomCourse, LearningCourse } from '../model';
import { academicYears, semesters, learningCourseMetadata, courses, uploads, subjects, classroomCourses, classroomSubjects, scores, makePreviewScores, makePreviewTodos, defaultConfig } from './fixtures';

const previewPathComponent = (name: string) => name.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').trimStart().replace(/[\s.]+$/u, '');

/** Only installed by the dev-only bootstrap. Never falls through to the real backend. */
export function installPreview() {
  const failed = new Set<string>();
  const failedCommands = new Set<string>();
  let updateDownloadCancelled = false;
  let config = structuredClone(defaultConfig);
  const coursePath = (course: string, teacher: string, term = '') => {
    const format = config.course_folder_format;
    const segments = [
      format.startsWith('term_') ? previewPathComponent(term.replace(/[—–]/g, '-')) : '',
      previewPathComponent(course) || '未命名课程',
      format.endsWith('_teacher') ? previewPathComponent(teacher) : '',
    ];
    return `${config.save_path.replace(/\/$/, '')}/${segments.filter(Boolean).join('-')}`;
  };
  const uploadsForCourses = (selectedCourses: LearningCourse[]) => {
    const metadata = new Map(selectedCourses.map(course => [course.id, learningCourseMetadata(course)]));
    return uploads.flatMap(item => {
      const course = metadata.get(item.course_id);
      return course ? [{ ...item, ...course }] : [];
    });
  };
  const theme = new URLSearchParams(window.location.search).get('theme');
  if (theme === 'light' || theme === 'dark') config.theme = theme;
  let loggedIn = new URLSearchParams(window.location.search).get('page') !== 'login';
  let previewUsername = '3210000000';
  let previewAutoLogin = true;
  let previewWebVpnUsername: string | null = null;
  let previewWebVpnSaved: string | null = new URLSearchParams(window.location.search).get('network') === 'offcampus' && new URLSearchParams(window.location.search).get('webvpn') === 'saved' ? '3220100000' : null;
  let previewWebVpnError: string | null = null;
  let previewWebVpnPending: string | null = null;
  let previewWebVpnPhone: string | null = null;
  let previewWebVpnManualDisconnect = false;
  const previewTodos = makePreviewTodos();
  const nearDeadline = new Date(Date.now() + 10 * 60000).toISOString();
  const downloads = new Map<string, () => void>();
  const listeners = new Map<string, Set<(event: any) => void>>();
  const emit = async (event: string, payload: unknown) => { listeners.get(event)?.forEach(handler => handler({ event, payload, id: 0 })); };
  const invoke = async (command: string, args: any = {}): Promise<any> => {
    // Every mock request has latency; ?delay=0 is useful for automated tests.
    const requestedDelay = new URLSearchParams(window.location.search).get('delay');
    const parsedDelay = requestedDelay === null ? 1000 : Number(requestedDelay);
    const delay = Number.isFinite(parsedDelay) ? Math.min(10000, Math.max(0, parsedDelay)) : 1000;
    if (delay) {
      await new Promise(resolve => setTimeout(resolve, delay));
    }
    const scenario = new URLSearchParams(window.location.search).get('failure');
    // Fail once per command, including plugin calls, before any mock side effects.
    // The set survives navigation/login and resets when the preview reloads.
    if (scenario === 'all' && !failedCommands.has(command)) {
      failedCommands.add(command);
      throw new Error(`预览：${command} 首次调用失败，请重试。`);
    }
    const matches = scenario === 'courses' ? command === 'get_courses'
      : scenario === 'years' ? command === 'get_academic_year_list'
        : scenario === 'semesters' ? command === 'get_semester_list'
          : scenario === 'save' ? command === 'set_config'
            : scenario === 'ding' ? (command === 'send_ding_notification' || command === 'notify_score')
              : scenario === 'ai' ? command === 'test_llm_connection'
                : scenario === 'download' ? command.startsWith('start_download_')
                  : scenario === 'timeout' ? ['sync_todo_once', 'get_courses', 'get_zdbk_score', 'get_yjsy_score', 'search_courses', 'get_range_subs', 'get_uploads_list', 'get_course_all_sub_ppts'].includes(command)
                    : false;
    if (matches && !failed.has(scenario!)) {
      failed.add(scenario!);
      if (scenario === 'timeout') await new Promise(resolve => setTimeout(resolve, 5000));
      throw new Error(scenario === 'courses' ? '学在浙大返回内容异常（HTTP 200），请稍后重试。' : scenario === 'timeout' ? '预览：请求超时，请重试。' : `预览：${({ years: '学年列表获取', semesters: '学期列表获取', save: '配置保存', ding: '钉钉通知（模拟签名或机器人校验错误）', ai: 'AI 连接', download: '下载' } as Record<string, string>)[scenario!]}失败，请重试。`);
    }
    switch (command) {
      case 'plugin:app|version': return '0.3.15';
      case 'get_latest_version_info':
        if (new URLSearchParams(window.location.search).get('update') === 'check-error') throw new Error('预览：检查更新失败');
        return ['none', 'notes-error', 'notes-empty'].includes(new URLSearchParams(window.location.search).get('update') ?? '')
          ? { update_available: false, can_install: false, version: 'v0.3.15', notes_error: new URLSearchParams(window.location.search).get('update') === 'notes-error' ? '版本说明获取失败，请重新检查更新。' : null, notes: new URLSearchParams(window.location.search).get('update') !== 'none' ? '' : '这是当前版本的模拟更新日志。\n\n- 优化课件列表与筛选体验\n- 支持切换深色、浅色及跟随系统外观', url: new URLSearchParams(window.location.search).get('update') === 'none' ? 'https://example.invalid/releases/tag/v0.3.15' : '' }
          : { update_available: true, can_install: !['prepare-error', 'manual-only'].includes(new URLSearchParams(window.location.search).get('update') ?? ''), prepare_error: new URLSearchParams(window.location.search).get('update') === 'prepare-error' ? '暂时无法获取更新包，请稍后重试。' : null, version: 'v0.3.16-preview', notes: '这是用于检查更新提示样式的模拟版本，并非真实发布。\n\n- 优化侧栏状态标记\n- 改进加载与刷新体验', url: 'https://example.invalid' };
      case 'cancel_app_update_download': updateDownloadCancelled = true; return null;
      case 'download_app_update': {
        updateDownloadCancelled = false;
        for (let step = 0; step <= 100; step++) {
          if (step > 0) await new Promise(resolve => setTimeout(resolve, 100));
          if (updateDownloadCancelled) return false;
          await emit('app-update-progress', { downloaded: step * 1024 * 1024, total: 100 * 1024 * 1024 });
        }
        if (new URLSearchParams(window.location.search).get('update') === 'download-error') throw new Error('预览：更新下载失败，请重试。');
        return true;
      }
      case 'install_app_update':
        if (new URLSearchParams(window.location.search).get('update') === 'install-error') throw new Error('预览：安装失败，请重试。');
        return null;
      case 'get_auto_login_info': return new URLSearchParams(window.location.search).has('autoLogin') ? ['3210000000', 'preview-password'] : null;
      case 'detect_network':
      case 'get_network_status': {
        const network = new URLSearchParams(window.location.search).get('network') ?? 'campus';
        return {
          in_campus: network === 'campus' ? true : network === 'offcampus' ? false : null,
          error: network === 'unknown' ? '网络环境检测返回了无法识别的结果' : null,
          mode: config.network_mode ?? 'auto',
          auto_connect: config.webvpn_auto_connect ?? true,
          auto_reconnect: config.webvpn_auto_reconnect ?? true,
          manual_disconnect: previewWebVpnManualDisconnect,
          webvpn: { connected: previewWebVpnUsername !== null, username: previewWebVpnUsername, saved_username: previewWebVpnSaved, pending_second_step: previewWebVpnPending !== null, phone: previewWebVpnPhone, totp: previewWebVpnPending === 'totp', last_error: previewWebVpnError },
        };
      }
      case 'connect_webvpn': {
        previewWebVpnPending = null;
        previewWebVpnPhone = null;
        previewWebVpnError = null;
        if (new URLSearchParams(window.location.search).get('webvpn') === 'error') throw new Error('WebVPN 账号或密码错误。请确认填写的是上网账号（VPN 账号）及其密码，而非统一身份认证密码。');
        if (args.username === 'phone') { previewWebVpnPending = 'phone'; previewWebVpnPhone = '138****5678'; return { status: 'need_phone_code', phone: '138****5678' }; }
        if (args.username === 'totp') { previewWebVpnPending = 'totp'; return { status: 'need_totp' }; }
        previewWebVpnUsername = String(args.username || '');
        previewWebVpnSaved = args.remember ? previewWebVpnUsername : null;
        previewWebVpnManualDisconnect = false;
        return { status: 'connected' };
      }
      case 'connect_webvpn_saved': {
        previewWebVpnPending = null;
        previewWebVpnPhone = null;
        previewWebVpnError = null;
        if (new URLSearchParams(window.location.search).get('webvpn') === 'autosaved-error') throw new Error('WebVPN 自动连接失败：账号或密码错误');
        previewWebVpnUsername = previewWebVpnSaved ?? '3220100000';
        previewWebVpnManualDisconnect = false;
        return { status: 'connected' };
      }
      case 'submit_webvpn_second_step': {
        previewWebVpnUsername = '3220100000';
        previewWebVpnPending = null;
        previewWebVpnPhone = null;
        previewWebVpnError = null;
        previewWebVpnManualDisconnect = false;
        if (args.remember) previewWebVpnSaved = previewWebVpnUsername;
        return { status: 'connected' };
      }
      case 'cancel_webvpn_second_step': {
        previewWebVpnPending = null;
        previewWebVpnPhone = null;
        previewWebVpnError = null;
        return null;
      }
      case 'disconnect_webvpn': {
        previewWebVpnUsername = null;
        previewWebVpnPending = null;
        previewWebVpnPhone = null;
        previewWebVpnError = null;
        previewWebVpnManualDisconnect = true;
        if (args.forgetCredentials) previewWebVpnSaved = null;
        return null;
      }
      case 'set_network_route_override': return null;
      case 'check_login': return loggedIn;
      case 'login':
        if (new URLSearchParams(window.location.search).has('autoLogin') && !failed.has('autoLogin')) {
          failed.add('autoLogin');
          await new Promise(resolve => setTimeout(resolve, 4000));
          if (new URLSearchParams(window.location.search).get('autoLogin') === 'error') throw new Error('预览：自动登录失败，请重新登录。');
        }
        if (args.username === 'error') throw new Error('示例：账号或密码不正确，请重新输入。');
        previewUsername = String(args.username || '3210000000').trim() || '3210000000';
        loggedIn = true; return null;
      case 'complete_login_setup':
        previewAutoLogin = Boolean(args.autoLogin);
        return null;
      case 'get_current_username':
        return previewUsername;
      case 'get_auto_login_status':
        if (new URLSearchParams(window.location.search).get('account') === 'keyring-error') {
          throw new Error('预览：无法访问系统钥匙串，请检查权限后重试。');
        }
        return previewAutoLogin;
      case 'set_auto_login':
        if (new URLSearchParams(window.location.search).get('account') === 'save-error') throw new Error('预览：保存自动登录凭据失败，请重试。');
        previewAutoLogin = Boolean(args.enabled);
        return previewAutoLogin;
      case 'logout': loggedIn = false; return null;
      case 'check_yjsy_evaluation_done': return new URLSearchParams(window.location.search).get('graduateEvaluation') !== 'pending';
      case 'check_zdbk_evaluation_done': return new URLSearchParams(window.location.search).get('evaluation') !== 'pending';
      case 'get_notification_scope': return 'preview';
      case 'send_ding_notification': return null;
      case 'get_runtime_config':
      case 'get_config': return structuredClone(config);
      case 'set_config': {
        const next = { ...config, ...structuredClone(args.patch) };
        if (!['system', 'light', 'dark'].includes(next.theme)) throw new Error('无效的外观模式');
        if (!['course', 'course_teacher', 'term_course', 'term_course_teacher'].includes(next.course_folder_format)) throw new Error('无效的课程文件夹命名方式');
        if (!next.ding_url.trim()) { next.score_ding_notification = false; next.todo_ding_notification = false; }
        if (![next.llm_api_base, next.llm_api_key, next.llm_model].every(value => value?.trim())) next.llm_enabled = false;
        if (next.todo_reminder_minutes.some((value: number) => ![15, 30, 60, 120, 1440].includes(value))) throw new Error('无效的待办提前提醒时间');
        next.todo_reminder_minutes = [...new Set<number>(next.todo_reminder_minutes)].sort((a, b) => a - b);
        if (!Number.isFinite(next.llm_temperature) || next.llm_temperature < 0 || next.llm_temperature > 2) throw new Error('LLM 温度值必须在 0.0 到 2.0 之间');
        config = next;
        return structuredClone(config);
      }
      case 'get_courses': return structuredClone(courses);
      case 'get_academic_year_list': return structuredClone(academicYears);
      case 'get_semester_list': return structuredClone(semesters);
      case 'resolve_course_folders': return (args.courses as { course_name: string; teacher_name: string; term_name: string }[])
        .map(course => coursePath(course.course_name, course.teacher_name, course.term_name));
      case 'get_uploads_list': return uploadsForCourses(args.courses ?? []);
      case 'get_zdbk_score': {
        const count = Number(new URLSearchParams(window.location.search).get('scoreCount') ?? scores.length);
        return makePreviewScores(Number.isFinite(count) ? Math.max(0, Math.min(500, Math.floor(count))) : scores.length);
      }
      case 'get_yjsy_score': return [];
      case 'sync_todo_once': {
        const scenario = new URLSearchParams(window.location.search).get('todos');
        return scenario === 'empty' ? [] : structuredClone(scenario === 'due' ? [{ ...previewTodos[0], end_time: nearDeadline }] : previewTodos);
      }
      case 'get_range_subs': return structuredClone(subjects
        .filter(item => item.sub_name.slice(0, 10) >= args.startAt && item.sub_name.slice(0, 10) <= args.endAt));
      case 'search_courses': return structuredClone(classroomCourses.filter(item => item.course_name.includes((args.courseName || '').trim()) && item.lecturer_name.includes((args.teacherName || '').trim())));
      case 'get_course_all_sub_ppts': {
        const selectedCourses = new Map((args.courses as ClassroomCourse[]).map(course => [course.course_id, course]));
        return structuredClone(classroomSubjects.flatMap(item => {
          const course = selectedCourses.get(item.course_id);
          if (!course) return [];
          return [{ ...item, course_name: course.course_name.trim() || item.course_name,
            lecturer_name: course.lecturer_name.trim() || item.lecturer_name, term_name: course.term_name.trim() || item.term_name }];
        }));
      }
      case 'start_download_upload': case 'start_download_ppts': {
        downloads.get(args.id)?.();
        return new Promise<void>(resolve => {
          let step = 0;
          const size = args.upload?.size || args.subject?.ppt_image_urls.length || 1;
          const subject = args.subject;
          const lessonName = subject && (previewPathComponent(subject.sub_name) || '未命名课堂');
          const name = args.upload
            ? previewPathComponent(args.upload.file_name) || '未命名课件'
            : `${subject.course_name}-${subject.sub_name}`;
          const savedPath = args.upload
            ? `${args.path}/${name}`
            : `${args.path}/${lessonName}/${args.toPdf ? `${previewPathComponent(`${subject.course_name}-${lessonName}`)}.pdf` : 'ppt_images'}`;
          const timer = setInterval(async () => {
            step++;
            await emit('download-progress', { id: args.id, status: step >= 6 ? 'done' : 'downloading', file_name: name, downloaded_size: Math.round(size * step / 6), total_size: size, msg: '', saved_path: step >= 6 ? savedPath : null });
            if (step >= 6) { clearInterval(timer); downloads.delete(args.id); resolve(); }
          }, 600);
          downloads.set(args.id, () => { clearInterval(timer); downloads.delete(args.id); resolve(); });
        });
      }
      case 'cancel_download': downloads.get(args.id)?.(); return null;
      case 'plugin:dialog|open': return '/preview/Downloads/新目录';
      case 'plugin:notification|is_permission_granted': return true;
      case 'plugin:notification|request_permission': return 'granted';
      case 'test_llm_connection': return '预览模式：连接测试成功（未调用模型）';
      case 'connect_caldav': return [{ url: 'https://calendar.example.invalid/events/', name: '我的日历', components: ['VEVENT'] }, { url: 'https://calendar.example.invalid/tasks/', name: '我的待办', components: ['VTODO'] }];
      case 'export_caldav': return `已导出 ${args.todoList.length} 项待办，重复条目不会再次创建。`;
      case 'export_todo': return '示例待办已导出';
      case 'export_todo_from_tray': return null;
      case 'notify_score': case 'open_file': case 'open_file_upload': case 'open_file_ppts': return null;
      default:
        if (command.startsWith('plugin:')) return null;
        throw new Error(`预览模式尚未实现接口：${command}`);
    }
  };
  setPreviewBackend({
    invoke, listen: async (event, handler) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(handler);
      return () => { listeners.get(event)?.delete(handler); };
    }
  });
  const seedCourses = ['courses', 'all'].includes(new URLSearchParams(window.location.search).get('failure') ?? '') ? [] : courses;
  const seedUploads = uploadsForCourses(seedCourses);
  window.__ZJU_PREVIEW_DATA__ = {
    courses: seedCourses, uploads: seedUploads,
    downloadTasks: seedUploads.map(upload => ({ upload, path: coursePath(upload.course_name, upload.teacher_name, upload.term_name) })),
  };
  return () => { downloads.forEach(cancel => cancel()); downloads.clear(); listeners.clear(); setPreviewBackend(); };
}

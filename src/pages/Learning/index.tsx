import PanelHeading from '../../components/PanelHeading';
import EmptyState from '../../components/EmptyState';
import PlatformIcon from '../../components/PlatformIcon';
import ConfigReadState from '../../components/ConfigReadState';
import { useDesktopApp } from '../../context/NotificationContext';
import FileTypeIcon from '../../components/FileTypeIcon';
import ActionButton from '../../components/ActionButton';
import OverflowText from '../../components/OverflowText';
import Workspace from '../../components/Workspace';
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Select, Switch } from 'antd';
import ActionTooltip from '../../components/ActionTooltip';
import { DownloadOutlined, ExclamationCircleOutlined, LoadingOutlined, ReloadOutlined } from '@ant-design/icons';
import { invoke } from '../../bridge'
import ResourceList from '../../components/ResourceList'
import { LearningCourse, Upload } from '../../model';
import { bytesToSize } from '../../utils';
import { useConfig } from '../../context/ConfigContext';
import { LearningTask, resolveCourseFolders } from '../../downloadManager';
import { useAddDownloadTasks } from '../../hooks/useAddDownloadTasks';


type CourseInfo = 'courses' | 'years' | 'semesters';

const compareText = (a: string, b: string) => a.localeCompare(b, 'zh-CN', { numeric: true });

interface Semester {
  id: number;
  name: string;
  sort: number;
  academic_year_id: number;
}

interface AcademicYear {
  id: number;
  name: string;
  sort: number;
}


interface LearningProps {
  syncing: boolean;
  lastSync: string | null;
  loadingUploadList: boolean;
  uploadError?: string | null;
  uploadsEmpty?: boolean;
  uploadsFromAutoDownload?: boolean;
  uploadList: Upload[];
  setUploadList: React.Dispatch<React.SetStateAction<Upload[]>>;
  handleSwitchSync: (checked: boolean) => void;
  updateUploadList: () => void;
  selectedUploadKeys: React.Key[];
  setSelectedUploadKeys: React.Dispatch<React.SetStateAction<React.Key[]>>;
  selectedCourseKeys: React.Key[];
  setSelectedCourseKeys: (keys: React.Key[]) => void;
  courseList: LearningCourse[];
  setCourseList: (courses: LearningCourse[]) => void;
}

export default function Learning({
  syncing,
  lastSync,
  loadingUploadList,
  uploadError = null,
  uploadsEmpty = false,
  uploadsFromAutoDownload = false,
  uploadList,
  setUploadList,
  handleSwitchSync,
  updateUploadList,
  selectedUploadKeys,
  setSelectedUploadKeys,
  selectedCourseKeys,
  setSelectedCourseKeys: onCourseSelectionChange,
  courseList,
  setCourseList
}: LearningProps) {
  const { notification } = useDesktopApp()
  const { savedConfig: config, ready } = useConfig();
  const addDownloadTasks = useAddDownloadTasks();
  const autoDownload = config.auto_download;

  const [semesterList, setSemesterList] = useState<Semester[]>([])
  const [academicYearList, setAcademicYearList] = useState<AcademicYear[]>([])
  const [selectedAcademicYear, setSelectedAcademicYear] = useState<number | null>(null)
  const [selectedSemester, setSelectedSemester] = useState<number | null>(null)


  const [loading, setLoading] = useState({ courses: false, years: false, semesters: false });
  const [loadErrors, setLoadErrors] = useState({ courses: '', years: '', semesters: '' });
  const requests = useRef<Partial<Record<CourseInfo, symbol>>>({});
  const mounted = useRef(false);
  const loadCourses = useCallback(async (kind: CourseInfo = 'courses') => {
    if (!mounted.current || requests.current[kind]) return;
    const request = Symbol();
    requests.current[kind] = request;
    const isCurrent = () => mounted.current && requests.current[kind] === request;
    setLoading(current => ({ ...current, [kind]: true }));
    try {
      if (kind === 'courses') {
        const courses = await invoke<LearningCourse[]>('get_courses');
        if (isCurrent()) setCourseList(courses);
      } else if (kind === 'years') {
        const years = await invoke<AcademicYear[]>('get_academic_year_list');
        if (isCurrent()) setAcademicYearList(years.sort((a, b) => b.sort - a.sort));
      } else {
        const semesters = await invoke<Semester[]>('get_semester_list');
        if (isCurrent()) setSemesterList(semesters.sort((a, b) => b.sort - a.sort));
      }
      if (isCurrent()) {
        setLoadErrors(current => ({ ...current, [kind]: '' }));
        notification.destroy(`learning-${kind}-error`);
      }
    } catch (error) {
      if (!isCurrent()) return;
      setLoadErrors(current => ({ ...current, [kind]: String(error) }));
      const label = { courses: '课程', years: '学年', semesters: '学期' }[kind];
      notification.error({ key: `learning-${kind}-error`, title: `获取${label}列表失败`, description: String(error) });
    } finally {
      if (isCurrent()) {
        delete requests.current[kind];
        setLoading(current => ({ ...current, [kind]: false }));
      }
    }
  }, [notification, setCourseList]);

  const loadCourseInfo = useCallback(() => {
    void loadCourses('semesters');
    void loadCourses('years');
    void loadCourses();
  }, [loadCourses]);

  useEffect(() => {
    mounted.current = true;
    loadCourseInfo();
    return () => { mounted.current = false; requests.current = {}; };
  }, [loadCourseInfo]);

  const downloadUploads = async () => {
    const uploads = uploadList.filter((item) => selectedUploadKeys.includes(item.reference_id))
    if (uploads.length === 0) {
      notification.error({ title: '请选择课件' })
      return
    }
    let paths: string[]
    try {
      paths = await resolveCourseFolders(uploads)
    } catch (error) {
      if (!mounted.current) return
      notification.error({ title: '解析下载目录失败', description: String(error) })
      return
    }
    if (!mounted.current) return
    const tasks = uploads.map((item, index) => new LearningTask(item, paths[index]))
    const added = await addDownloadTasks(tasks)
    if (!added.length) return
    const addedKeys = new Set(added.map(task => task.upload.reference_id))
    setUploadList(current => current.filter(item => !addedKeys.has(item.reference_id)))
    setSelectedUploadKeys(current => current.filter(key => !addedKeys.has(key as number)))
  }

  const courseDetails = new Map(courseList.map(item => [item.id, {
    teachers: [...new Set((item.instructors ?? []).map(teacher => teacher.name?.trim()).filter(Boolean))].join('、'),
    term: semesterList.find(semester => semester.id === item.semester_id)?.name
      || academicYearList.find(year => year.id === item.academic_year_id)?.name || '',
  }]));
  const hasSelectedCourses = courseList.some(item => selectedCourseKeys.includes(item.id));
  const needsCourseSelection = ready && !loadingUploadList && !hasSelectedCourses;
  const needsSyncSelection = !syncing && needsCourseSelection;
  const syncPaused = syncing && !hasSelectedCourses;
  const semester = semesterList.find(item => item.id === selectedSemester);
  const selectedCourses = courseList.filter(item => (
    (selectedSemester && semester && (item.semester_id === semester.id || (item.semester_id === 0 && item.academic_year_id === semester.academic_year_id))) ||
    (!selectedSemester && selectedAcademicYear && item.academic_year_id === selectedAcademicYear) ||
    (!selectedSemester && !selectedAcademicYear)
  )).map(item => ({ key: item.id, name: item.name, ...courseDetails.get(item.id)! }));
  const uploadsWithDetails = uploadList.map(item => ({
    ...item,
    teachers: courseDetails.get(item.course_id)?.teachers || '',
    term: courseDetails.get(item.course_id)?.term || '',
  }));

  const onAcademicYearChange = (value: number | null) => {
    setSelectedAcademicYear(value)
    setSelectedSemester(null)
    onCourseSelectionChange([])
  };

  const onSemesterChange = (value: number | null) => {
    setSelectedSemester(value)
    onCourseSelectionChange([])
  };

  const retryControl = (kind: 'years' | 'semesters', selectedName?: string) => <ActionTooltip
    title={loading[kind] ? null : '重新获取课程、学年和学期'}>
    <Button className="course-filter-retry" disabled={loading[kind]} aria-busy={loading[kind]}
      aria-label="重新获取课程、学年和学期" onClick={loadCourseInfo}>
      <span className="course-filter-status">{selectedName || (loading[kind] ? '正在获取…' : '重试')}</span>
      {loading[kind] ? <LoadingOutlined spin aria-hidden="true" /> : <ReloadOutlined aria-hidden="true" />}
    </Button>
  </ActionTooltip>;

  return <Workspace headerless title="学在浙大" panel={<>
    <PanelHeading><h2>学在浙大</h2></PanelHeading>
    <div className="panel-controls course-filters">
      <label>学年{loadErrors.years ? retryControl('years', academicYearList.find(item => item.id === selectedAcademicYear)?.name) : <Select popupMatchSelectWidth={false} aria-label="学年" placeholder={loading.years ? '正在获取…' : '全部学年'} allowClear showSearch optionFilterProp="label" value={selectedAcademicYear} onChange={onAcademicYearChange}
        options={academicYearList.map(item => ({ label: item.name, value: item.id }))} loading={loading.years} disabled={loading.years}
      />}</label>
      <label>学期{loadErrors.semesters ? retryControl('semesters', semesterList.find(item => item.id === selectedSemester)?.name) : <Select popupMatchSelectWidth={false} aria-label="学期" placeholder={loading.semesters ? '正在获取…' : '全部学期'} allowClear showSearch optionFilterProp="label" value={selectedSemester} onChange={onSemesterChange}
        options={semesterList.filter(item => !selectedAcademicYear || selectedAcademicYear === item.academic_year_id).map(item => ({ label: item.name, value: item.id }))} loading={loading.semesters} disabled={loading.semesters}
      />}</label>
    </div>
    <div className="panel-list"><ResourceList compact title="课程" items={selectedCourses} itemKey={course => course.key}
      selectedKeys={selectedCourseKeys} onSelectionChange={onCourseSelectionChange} loading={loading.courses}
      status={loadErrors.courses && selectedCourses.length > 0 ? <div className="inline-status-group">
        <span className="inline-status-warning" role="status"><ExclamationCircleOutlined aria-hidden="true" /><OverflowText text="刷新失败，显示上次结果" /></span>
        <button type="button" className="text-button" disabled={loading.courses} onClick={loadCourseInfo}>重试</button>
      </div> : undefined}
      emptyContent={loadErrors.courses && !selectedCourses.length ? <EmptyState variant="error" detail={loadErrors.courses} action={<button type="button" className="text-button" onClick={loadCourseInfo}>重试</button>}>获取课程失败</EmptyState> : undefined}
      fields={[{ label: '课程', value: course => course.name }, { label: '教师', value: course => course.teachers }, { label: '学期', value: course => course.term }]}
      renderItem={course => ({ title: course.name, titleField: '课程', subtitle: [{ text: course.teachers, field: '教师' }, { text: course.term, field: '学期' }] })} emptyIcon={<PlatformIcon platform="learning" />} emptyText="暂无课程" /></div>
    <div className="panel-bottom"><div className="setting-line"><span>自动同步</span>
      <ActionTooltip title={needsSyncSelection ? '请先在左侧选择课程' : null}>
        <span tabIndex={needsSyncSelection ? 0 : undefined} className="disabled-action-host">
          <Switch aria-label="自动同步课件" disabled={!ready || (loadingUploadList && !syncPaused) || needsSyncSelection}
            style={{ pointerEvents: needsSyncSelection ? 'none' : undefined }} checked={syncing} onChange={handleSwitchSync} />
        </span>
      </ActionTooltip>
    </div>
      <p>{syncPaused ? '已暂停同步，请先在左侧选择课程。' : autoDownload ? '新课件将自动下载，遵循文件排除设置。' : '新课件将添加到待下载列表。'}</p>
      <p>最后同步 · {lastSync || '未同步'}</p></div>
  </>}
    footer={<><span>已选 {selectedUploadKeys.length} 个文件 <span className="muted">· {bytesToSize(uploadList.filter(item => selectedUploadKeys.includes(item.reference_id)).reduce((sum, item) => sum + item.size, 0))}</span></span>
      <ActionButton variant="primary" onClick={downloadUploads} disabled={!ready || loadingUploadList || !selectedUploadKeys.length}><DownloadOutlined />下载所选课件</ActionButton></>}>
    {!ready ? <ConfigReadState icon={<PlatformIcon platform="learning" />} /> : <ResourceList actions={
      <ActionTooltip title={needsCourseSelection ? '请先在左侧选择课程' : null}>
        <span tabIndex={needsCourseSelection ? 0 : undefined} className="disabled-action-host">
          <ActionButton variant="secondary" onClick={updateUploadList} disabled={!ready || loadingUploadList || !hasSelectedCourses} aria-busy={loadingUploadList}
            style={{ pointerEvents: needsCourseSelection ? 'none' : undefined }}>
            <ReloadOutlined spin={loadingUploadList} />
            {loadingUploadList ? (syncing ? '正在同步' : '正在获取') : (syncing ? '立即同步' : '获取课件')}
          </ActionButton>
        </span>
      </ActionTooltip>
    } title="文件列表" items={uploadsWithDetails} itemKey={item => item.reference_id}
      status={uploadError && uploadList.length > 0
        ? <span className="inline-status-warning" role="status"><ExclamationCircleOutlined aria-hidden="true" /><OverflowText text={syncing ? '同步失败，显示上次结果' : '刷新失败，显示上次结果'} /></span>
        : !loadingUploadList && uploadsFromAutoDownload && uploadList.length > 0
          ? <OverflowText text={`自动下载已跳过 ${uploadList.length} 个文件，可手动勾选`} />
          : undefined}
      selectedKeys={selectedUploadKeys} onSelectionChange={setSelectedUploadKeys} loading={loadingUploadList}
      fields={[{ label: '文件名', value: item => item.file_name }, { label: '课程', value: item => item.course_name }, { label: '教师', value: item => item.teachers }, { label: '学期', value: item => item.term }]}
      sorts={[
        { label: '名称升序', compare: (a, b) => compareText(a.file_name, b.file_name) || compareText(a.course_name, b.course_name) },
        { label: '名称降序', compare: (a, b) => compareText(b.file_name, a.file_name) || compareText(a.course_name, b.course_name) },
        { label: '课程升序', compare: (a, b) => compareText(a.course_name, b.course_name) || compareText(a.file_name, b.file_name) },
        { label: '课程降序', compare: (a, b) => compareText(b.course_name, a.course_name) || compareText(a.file_name, b.file_name) },
        { label: '大小升序', compare: (a, b) => (a.size - b.size) || compareText(a.file_name, b.file_name) },
        { label: '大小降序', compare: (a, b) => (b.size - a.size) || compareText(a.file_name, b.file_name) },
      ]}
      renderItem={item => ({ title: item.file_name, titleField: '文件名', subtitle: [{ text: item.course_name, field: '课程' }, { text: item.teachers, field: '教师' }, { text: item.term, field: '学期' }], icon: <FileTypeIcon name={item.file_name} />, meta: bytesToSize(item.size) })}
      emptyContent={uploadError && !uploadList.length ? <EmptyState variant="error" detail={uploadError} action={<button type="button" className="text-button" onClick={updateUploadList}>重试</button>}>获取课件失败</EmptyState> : undefined}
      emptyIcon={<PlatformIcon platform="learning" />} emptyText={syncing ? '暂无新的课件' : uploadsEmpty ? '所选课程暂无课件，可调整课程后重新获取' : '选择课程后，点击“获取课件”'} />}
  </Workspace>
}

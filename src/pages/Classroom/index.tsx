import PanelHeading from '../../components/PanelHeading';
import OverflowText from '../../components/OverflowText';
import { refreshedSelection, sameSelection } from '../../utils';
import EmptyState from '../../components/EmptyState';
import SelectionCheck from '../../components/SelectionCheck';
import PlatformIcon from '../../components/PlatformIcon';
import ConfigReadState from '../../components/ConfigReadState';
import { useDesktopApp } from '../../context/NotificationContext';
import FileTypeIcon from '../../components/FileTypeIcon';
import ActionButton from '../../components/ActionButton';
import Workspace from '../../components/Workspace';
import React, { useState, useRef, useEffect } from 'react'
import { Input, Segmented, DatePicker, Dropdown } from 'antd';
import ActionTooltip from '../../components/ActionTooltip';
import { invoke } from '../../bridge'
import { ReloadOutlined, DownloadOutlined, SearchOutlined, DownOutlined, LeftOutlined, RightOutlined, CloseOutlined, ExclamationCircleOutlined } from '@ant-design/icons';
import ResourceList from '../../components/ResourceList'
import dayjs, { Dayjs } from 'dayjs';
import 'dayjs/locale/zh-cn';
import { ClassroomTask, resolveCourseFolders } from '../../downloadManager';
import { useConfig } from '../../context/ConfigContext';
import { useAddDownloadTasks } from '../../hooks/useAddDownloadTasks';
import { ClassroomCourse, Subject } from '../../model';

dayjs.locale('zh-cn')

const { RangePicker } = DatePicker;
const compareText = (a: string, b: string) => a.localeCompare(b, 'zh-CN', { numeric: true });

export default function Classroom({ refreshRequest = 0 }: { refreshRequest?: number }) {
  const lastRefreshRequest = useRef(refreshRequest);

  const { notification } = useDesktopApp()
  const { savedConfig: config, ready } = useConfig();
  const addDownloadTasks = useAddDownloadTasks();
  const toPdf = config.to_pdf;
  const configRef = useRef(config);
  const courseRangeRef = useRef<HTMLButtonElement>(null);
  configRef.current = config;

  const [selectedDateMethod, setSelectedDateMethod] = useState<'day' | 'week' | 'month'>('week')
  const [selectedCourseRange, setSelectedCourseRange] = useState<'my' | 'all'>('my')
  const [leftSubList, setLeftSubList] = useState<ClassroomCourse[]>([])
  const [rightSubList, setRightSubList] = useState<Subject[]>([])
  const [selectedLeftKeys, setSelectedLeftKeys] = useState<React.Key[]>([])
  const [selectedRightKeys, setSelectedRightKeys] = useState<React.Key[]>([])
  const [loadingLeftSubList, setLoadingLeftSubList] = useState(false)
  const [loadingRightSubList, setLoadingRightSubList] = useState(false)
  const [courseError, setCourseError] = useState<string | null>(null);
  const [coursewareError, setCoursewareError] = useState<string | null>(null);
  const [allCoursewareResultEmpty, setAllCoursewareResultEmpty] = useState(false);
  const requestInFlight = useRef(false);
  const requestGeneration = useRef(0);
  const stepTimer = useRef<ReturnType<typeof setTimeout>>();
  const clearStepTimer = () => {
    clearTimeout(stepTimer.current);
    stepTimer.current = undefined;
  };
  useEffect(() => () => {
    clearStepTimer();
    requestGeneration.current += 1;
    requestInFlight.current = false;
  }, []);
  const loadingConditions = !ready || loadingLeftSubList || loadingRightSubList;
  const hasSelectedCourses = leftSubList.some(item => selectedLeftKeys.includes(item.course_id));
  const missingCourseSelection = selectedCourseRange === 'all' && !hasSelectedCourses;
  const needsCourseSelection = !loadingConditions && missingCourseSelection;
  const coursewareEmptyText = selectedCourseRange === 'my'
    ? '当前范围内暂无课件，可调整范围后重新获取'
    : allCoursewareResultEmpty
      ? '所选课程暂无课件，可调整课程后重新获取'
      : '在左侧搜索并选择课程后，点击“获取课件”';
  const [hasSearchedCourses, setHasSearchedCourses] = useState(false)
  const requestedRange = useRef('');
  const [searchCourseName, setSearchCourseName] = useState('')
  const [searchTeacherName, setSearchTeacherName] = useState('')
  const hasSearchKeyword = Boolean(searchCourseName.trim() || searchTeacherName.trim());
  const needsSearchKeyword = !loadingConditions && !hasSearchKeyword;
  const startAt = useRef(dayjs().startOf('week').format('YYYY-MM-DD'))
  const endAt = useRef(dayjs().endOf('week').format('YYYY-MM-DD'))
  const [dayRange, setDayRange] = useState<[Dayjs, Dayjs]>([dayjs(), dayjs()])
  const [weekValue, setWeekValue] = useState<Dayjs>(dayjs())
  const [monthValue, setMonthValue] = useState<Dayjs>(dayjs())
  const prevLabel = selectedDateMethod === 'week' ? '上周' : '上个月';
  const nextLabel = selectedDateMethod === 'week' ? '下周' : '下个月';

  const selectDateMethodOptions = [
    { label: '日', value: 'day' },
    { label: '周', value: 'week' },
    { label: '月', value: 'month' },
  ]

  const selectCourseRangeOptions = [
    { label: '我的课程', value: 'my', description: '按日期查看自己的课堂' },
    { label: '全部课程', value: 'all', description: '按课程名称或教师搜索' }
  ]

  const changeDateMethod = (value: 'day' | 'week' | 'month') => {
    if (!ready) return;
    clearStepTimer();
    setSelectedDateMethod(value)
    setDayRange([dayjs(), dayjs()]); setWeekValue(dayjs()); setMonthValue(dayjs());
    if (value === 'day') {
      startAt.current = dayjs().format('YYYY-MM-DD')
      endAt.current = dayjs().format('YYYY-MM-DD')
    } else if (value === 'week') {
      startAt.current = dayjs().startOf('week').format('YYYY-MM-DD')
      endAt.current = dayjs().endOf('week').format('YYYY-MM-DD')
    } else {
      startAt.current = dayjs().startOf('month').format('YYYY-MM-DD')
      endAt.current = dayjs().endOf('month').format('YYYY-MM-DD')
    }
    updateMySubList(true)
  }

  const changeDateRange = (value: any, debounce = false) => {
    if (!ready) return;
    if (!value || (Array.isArray(value) && (!value[0] || !value[1]))) return;
    clearStepTimer();
    if (selectedDateMethod === 'day') {
      setDayRange(value)
      startAt.current = value[0].format('YYYY-MM-DD')
      endAt.current = value[1].format('YYYY-MM-DD')
    } else if (selectedDateMethod === 'week') {
      setWeekValue(value)
      startAt.current = value.startOf('week').format('YYYY-MM-DD')
      endAt.current = value.endOf('week').format('YYYY-MM-DD')
    } else {
      setMonthValue(value)
      startAt.current = value.startOf('month').format('YYYY-MM-DD')
      endAt.current = value.endOf('month').format('YYYY-MM-DD')
    }
    if (debounce) {
      requestGeneration.current += 1;
      requestInFlight.current = false;
      const range = JSON.stringify([startAt.current, endAt.current]);
      if (requestedRange.current !== range) {
        setRightSubList([]);
        setSelectedRightKeys([]);
        requestedRange.current = range;
      }
      setCoursewareError(null);
      setAllCoursewareResultEmpty(false);
      setLoadingRightSubList(true);
      stepTimer.current = setTimeout(() => {
        stepTimer.current = undefined;
        updateMySubList(true);
      }, 300);
      return;
    }
    updateMySubList(true)
  }

  const stepDateRange = (delta: -1 | 1) => {
    if (!ready || selectedDateMethod === 'day') return;
    const value = selectedDateMethod === 'week' ? weekValue : monthValue;
    changeDateRange(value.add(delta, selectedDateMethod), true);
  }

  const updateMySubList = (supersede = false) => {
    if (!ready || (!supersede && requestInFlight.current)) return;
    clearStepTimer();
    if (supersede) requestGeneration.current += 1;
    requestInFlight.current = true;
    const run = requestGeneration.current;
    const range = JSON.stringify([startAt.current, endAt.current]);
    if (requestedRange.current !== range) {
      setRightSubList([]);
      setSelectedRightKeys([]);
      requestedRange.current = range;
    }
    setAllCoursewareResultEmpty(false);
    setLoadingRightSubList(true)
    invoke<Subject[]>('get_range_subs', { startAt: startAt.current, endAt: endAt.current }).then((res) => {
      if (run !== requestGeneration.current) return;
      setCoursewareError(null);
      notification.destroy('classroom-range-error')
      setRightSubList(res)
      setSelectedRightKeys(previous => refreshedSelection(previous, res.map(item => item.sub_id), configRef.current.auto_select_all_courseware))
    }).catch((err) => {
      if (run !== requestGeneration.current) return;
      setCoursewareError(String(err));
      notification.error({
        key: 'classroom-range-error', title: '获取课程列表失败',
        description: String(err)
      })
    }).finally(() => {
      if (run !== requestGeneration.current) return;
      requestInFlight.current = false;
      setLoadingRightSubList(false)
    })
  }

  const updateAllSubList = () => {
    if (!ready || requestInFlight.current) return;
    const selectedCourses = leftSubList.filter((item) => selectedLeftKeys.includes(item.course_id))
    if (selectedCourses.length === 0) {
      notification.error({
        title: '请选择课程',
      })
      return
    }
    requestInFlight.current = true;
    const run = requestGeneration.current;
    setAllCoursewareResultEmpty(false);
    setLoadingRightSubList(true)
    invoke<Subject[]>('get_course_all_sub_ppts', { courses: selectedCourses }).then((res) => {
      if (run !== requestGeneration.current) return;
      setCoursewareError(null);
      notification.destroy('classroom-course-error')
      const subs = res.filter((item) => item.ppt_image_urls.length !== 0)
      setAllCoursewareResultEmpty(subs.length === 0);
      setRightSubList(subs)
      setSelectedRightKeys(previous => refreshedSelection(previous, subs.map(item => item.sub_id), configRef.current.auto_select_all_courseware))
    }).catch((err) => {
      if (run !== requestGeneration.current) return;
      setCoursewareError(String(err));
      notification.error({
        key: 'classroom-course-error', title: '获取课件列表失败',
        description: String(err)
      })
    }).finally(() => {
      if (run !== requestGeneration.current) return;
      requestInFlight.current = false;
      setLoadingRightSubList(false)
    })
  }

  useEffect(() => {
    if (lastRefreshRequest.current === refreshRequest) return;
    lastRefreshRequest.current = refreshRequest;
    if (selectedCourseRange === 'my') updateMySubList();
    else if (hasSelectedCourses) updateAllSubList();
  });

  useEffect(() => {
    if (ready && selectedCourseRange === 'my') updateMySubList()
    // Load when configuration becomes available; changing the search fields must not trigger a request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready])

  const downloadSubsPPT = async () => {
    const subs = rightSubList.filter((item) => selectedRightKeys.includes(item.sub_id))
    if (subs.length === 0) {
      notification.error({
        title: '请选择课件',
      })
      return
    }
    const run = requestGeneration.current
    let paths: string[]
    try {
      paths = await resolveCourseFolders(subs)
    } catch (error) {
      if (run !== requestGeneration.current) return
      notification.error({ title: '解析下载目录失败', description: String(error) })
      return
    }
    if (run !== requestGeneration.current) return
    const tasks = subs.map((item, index) => new ClassroomTask(item, paths[index], toPdf))
    const added = await addDownloadTasks(tasks)
    if (!added.length) return
    const addedKeys = new Set(added.map(task => task.subject.sub_id))
    setRightSubList(current => current.filter(item => !addedKeys.has(item.sub_id)))
    setSelectedRightKeys(current => current.filter(key => !addedKeys.has(key as number)))
  }

  const searchCourse = () => {
    if (!ready || requestInFlight.current) return;
    if (!hasSearchKeyword) return;
    requestInFlight.current = true;
    const run = requestGeneration.current;
    setLoadingLeftSubList(true)
    invoke<ClassroomCourse[]>('search_courses', { courseName: searchCourseName, teacherName: searchTeacherName }).then((res) => {
      if (run !== requestGeneration.current) return;
      setCourseError(null);
      notification.destroy('classroom-search-error')
      setHasSearchedCourses(true)
      setAllCoursewareResultEmpty(false)
      setLeftSubList(res)
      setSelectedLeftKeys([])
    }).catch((err) => {
      if (run !== requestGeneration.current) return;
      const message = String(err);
      setCourseError(message);
      notification.error({
        key: 'classroom-search-error', title: '搜索课程失败',
        description: message
      })
    }).finally(() => {
      if (run !== requestGeneration.current) return;
      requestInFlight.current = false;
      setLoadingLeftSubList(false)
    })
  }

  return <Workspace headerless title="智云课堂" panel={<>
    <PanelHeading className="course-range-heading">
      <Dropdown disabled={!ready || loadingLeftSubList} trigger={['click']} placement="bottomLeft" classNames={{ root: 'course-range-menu' }} menu={{
        selectable: true, selectedKeys: [selectedCourseRange],
        items: selectCourseRangeOptions.map(option => ({
          key: option.value, label: <div className="course-range-option">
            <span><span className="course-range-name">{option.label}</span><span className="course-range-description">{option.description}</span></span>
            <SelectionCheck selected={selectedCourseRange === option.value} />
          </div>
        })),
        onClick: ({ key }) => {
          courseRangeRef.current?.focus();
          if (loadingLeftSubList || key === selectedCourseRange) return;
          clearStepTimer();
          requestGeneration.current += 1;
          requestInFlight.current = false;
          setLoadingRightSubList(false);
          setHasSearchedCourses(false);
          setCourseError(null);
          setCoursewareError(null);
          setAllCoursewareResultEmpty(false);
          setLeftSubList([]); setSelectedLeftKeys([]); setRightSubList([]); setSelectedRightKeys([]);
          setSelectedCourseRange(key as 'my' | 'all'); if (key === 'my') updateMySubList(true);
        },
      }}>
        <ActionButton ref={courseRangeRef} disabled={!ready || loadingLeftSubList} className="course-range-trigger" aria-label={`智云课堂 · ${selectedCourseRange === 'my' ? '我的课程' : '全部课程'}，切换课程范围`}>
          <span className="course-range-label"><span className="course-range-title">智云课堂</span><span className="course-range-divider" aria-hidden="true">·</span><OverflowText className="course-range-current" text={selectedCourseRange === 'my' ? '我的课程' : '全部课程'} /></span><DownOutlined />
        </ActionButton>
      </Dropdown>
    </PanelHeading>
    <div className="panel-controls">
      {selectedCourseRange === 'my' ? <>
        <label>日期范围<Segmented disabled={!ready} block options={selectDateMethodOptions} value={selectedDateMethod} onChange={v => changeDateMethod(v as 'day' | 'week' | 'month')} /></label>
        {selectedDateMethod === 'day' ? <RangePicker allowClear={false} value={dayRange} onChange={value => changeDateRange(value)} disabled={!ready} /> :
          <div className="date-stepper">
            <ActionTooltip title={prevLabel}>
              <ActionButton variant="secondary" iconOnly disabled={!ready} aria-label={prevLabel} onClick={() => stepDateRange(-1)}><LeftOutlined aria-hidden="true" /></ActionButton>
            </ActionTooltip>
            <DatePicker allowClear={false} value={selectedDateMethod === 'week' ? weekValue : monthValue} picker={selectedDateMethod} onChange={value => changeDateRange(value)} disabled={!ready} />
            <ActionTooltip title={nextLabel}>
              <ActionButton variant="secondary" iconOnly disabled={!ready} aria-label={nextLabel} onClick={() => stepDateRange(1)}><RightOutlined aria-hidden="true" /></ActionButton>
            </ActionTooltip>
          </div>}
      </> : <>
        <Input disabled={loadingConditions} aria-label="课程名称" placeholder="课程名称" value={searchCourseName} onChange={e => setSearchCourseName(e.target.value)} onPressEnter={searchCourse}
          onKeyDown={event => { if (event.key === 'Escape' && searchCourseName) { event.preventDefault(); event.stopPropagation(); setSearchCourseName(''); } }}
          suffix={searchCourseName ? <ActionTooltip title="清除"><button type="button" disabled={loadingConditions} className="icon-button" aria-label="清除课程名称" onClick={() => setSearchCourseName('')}><CloseOutlined /></button></ActionTooltip> : <span className="input-clear-empty" aria-hidden="true" />} />
        <Input disabled={loadingConditions} aria-label="教师名称" placeholder="教师名称" value={searchTeacherName} onChange={e => setSearchTeacherName(e.target.value)} onPressEnter={searchCourse}
          onKeyDown={event => { if (event.key === 'Escape' && searchTeacherName) { event.preventDefault(); event.stopPropagation(); setSearchTeacherName(''); } }}
          suffix={searchTeacherName ? <ActionTooltip title="清除"><button type="button" disabled={loadingConditions} className="icon-button" aria-label="清除教师名称" onClick={() => setSearchTeacherName('')}><CloseOutlined /></button></ActionTooltip> : <span className="input-clear-empty" aria-hidden="true" />} />
        <ActionTooltip title={needsSearchKeyword ? '请先输入课程名称或教师名称' : null}>
          <span tabIndex={needsSearchKeyword ? 0 : undefined} className="disabled-action-host disabled-action-host-block">
            <ActionButton variant="secondary" onClick={searchCourse} disabled={loadingConditions || !hasSearchKeyword} aria-busy={loadingLeftSubList}
              style={{ width: '100%', pointerEvents: needsSearchKeyword ? 'none' : undefined }}>
              {loadingLeftSubList ? <ReloadOutlined spin /> : <SearchOutlined />}
              {loadingLeftSubList ? '正在搜索' : '搜索课程'}
            </ActionButton>
          </span>
        </ActionTooltip>
      </>}
    </div>
    {selectedCourseRange === 'all' && <div className="panel-list"><ResourceList<ClassroomCourse> compact fieldFilters emptyIcon={<PlatformIcon platform="classroom" />} emptyText={hasSearchedCourses ? '未找到课程，请调整课程名称或教师后重试' : '输入课程名称或教师，搜索全部课程'} searchPlaceholder="筛选搜索结果…" title="课程" items={leftSubList} itemKey={item => item.course_id}
      status={courseError !== null && leftSubList.length > 0 ? <span className="inline-status-warning" role="status"><ExclamationCircleOutlined aria-hidden="true" /><OverflowText text="搜索失败，显示上次结果" /></span> : undefined}
      emptyContent={courseError !== null && !leftSubList.length ? <EmptyState variant="error" detail={courseError} action={<button type="button" className="text-button" onClick={searchCourse}>重试</button>}>搜索课程失败</EmptyState> : undefined}
      selectedKeys={selectedLeftKeys} onSelectionChange={keys => {
        if (loadingRightSubList && !sameSelection(selectedLeftKeys, keys)) {
          requestGeneration.current += 1;
          requestInFlight.current = false;
          setLoadingRightSubList(false);
        }
        setSelectedLeftKeys(keys);
        setAllCoursewareResultEmpty(false);
      }} loading={loadingLeftSubList}
      fields={[{ label: '课程', value: item => item.course_name }, { label: '教师', value: item => item.lecturer_name }, { label: '时间', value: item => item.term_name }]}
      renderItem={item => ({ title: item.course_name, titleField: '课程', subtitle: [{ text: item.lecturer_name, field: '教师' }, { text: item.term_name, field: '时间' }] })} /></div>}
    <div className="panel-bottom"><p>下载格式 · {toPdf ? 'PDF' : '图片'}</p><p>字幕与 AI 处理选项可在设置中调整。</p></div>
  </>}
    footer={<><span>已选 {selectedRightKeys.length} 个课件 <span className="muted">· {rightSubList.filter(item => selectedRightKeys.includes(item.sub_id)).reduce((sum, item) => sum + item.ppt_image_urls.length, 0)} 页</span></span>
      <ActionButton variant="primary" onClick={downloadSubsPPT} disabled={!ready || loadingRightSubList || !selectedRightKeys.length}><DownloadOutlined />下载所选课件</ActionButton></>}>
    {!ready ? <ConfigReadState icon={<PlatformIcon platform="classroom" />} /> : <ResourceList<Subject> actions={
      <ActionTooltip title={needsCourseSelection ? '请先在左侧选择课程' : null}>
        <span tabIndex={needsCourseSelection ? 0 : undefined} className="disabled-action-host">
          <ActionButton variant="secondary" onClick={selectedCourseRange === 'my' ? () => updateMySubList() : updateAllSubList}
            disabled={loadingConditions || missingCourseSelection} aria-busy={loadingRightSubList}
            style={{ pointerEvents: needsCourseSelection ? 'none' : undefined }}>
            <ReloadOutlined spin={loadingRightSubList} />
            {loadingRightSubList ? '正在获取' : '获取课件'}
          </ActionButton>
        </span>
      </ActionTooltip>
    } title="课堂课件" items={rightSubList} itemKey={item => item.sub_id} selectedKeys={selectedRightKeys} onSelectionChange={setSelectedRightKeys}
      status={coursewareError && rightSubList.length > 0 ? <span className="inline-status-warning" role="status"><ExclamationCircleOutlined aria-hidden="true" /><OverflowText text="刷新失败，显示上次结果" /></span> : undefined}
      emptyContent={coursewareError && !rightSubList.length ? <EmptyState variant="error" detail={coursewareError} action={<button type="button" className="text-button" onClick={selectedCourseRange === 'my' ? () => updateMySubList() : updateAllSubList}>重试</button>}>获取课件失败</EmptyState> : undefined}
      loading={loadingRightSubList} fields={[{ label: '课程', value: item => item.course_name }, { label: '时间', value: item => item.sub_name }, { label: '教师', value: item => item.lecturer_name }]}
      sorts={[
        { label: '课程升序', compare: (a, b) => compareText(a.course_name, b.course_name) || compareText(a.sub_name, b.sub_name) },
        { label: '课程降序', compare: (a, b) => compareText(b.course_name, a.course_name) || compareText(a.sub_name, b.sub_name) },
        { label: '时间升序', compare: (a, b) => compareText(a.sub_name, b.sub_name) || compareText(a.course_name, b.course_name) },
        { label: '时间降序', compare: (a, b) => compareText(b.sub_name, a.sub_name) || compareText(a.course_name, b.course_name) },
        { label: '页数升序', compare: (a, b) => (a.ppt_image_urls.length - b.ppt_image_urls.length) || compareText(a.course_name, b.course_name) || compareText(a.sub_name, b.sub_name) },
        { label: '页数降序', compare: (a, b) => (b.ppt_image_urls.length - a.ppt_image_urls.length) || compareText(a.course_name, b.course_name) || compareText(a.sub_name, b.sub_name) },
      ]}
      renderItem={item => ({ title: item.course_name, titleField: '课程', subtitle: [{ text: item.sub_name, field: '时间' }, { text: item.lecturer_name, field: '教师' }], icon: <FileTypeIcon name={item.course_name} extension={toPdf ? 'pdf' : 'png'} />, meta: `${item.ppt_image_urls.length} 页` })}
      emptyIcon={<PlatformIcon platform="classroom" />} emptyText={coursewareEmptyText} />}
  </Workspace>
}

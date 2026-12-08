import PanelHeading from '../../components/PanelHeading';
import { useConfig } from '../../context/ConfigContext';
import type { ScoreItem } from '../../model';
import { calculateAverageGradeOrNull, calculateScoreTotals, scoreDisplayCredits } from '../../utils';
import EmptyState from '../../components/EmptyState';
import FetchState from '../../components/FetchState';
import ActionButton from '../../components/ActionButton';
import OverflowText from '../../components/OverflowText';
import Workspace from '../../components/Workspace';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { BarChartOutlined, CloseOutlined, ExclamationCircleOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import { Input } from 'antd';
import ActionTooltip from '../../components/ActionTooltip';
import type { InputRef } from 'antd';
import SearchTable from '../../components/SearchTable'
import dayjs from 'dayjs';
import 'dayjs/locale/zh-cn';
import type { ColumnType } from 'antd/es/table';

dayjs.locale('zh-cn')

function renderScoreValue(value?: string | null) {
  return value?.trim() ? value : <span className="score-empty-cell" aria-label="无">—</span>;
}

function compareScoreValues(a: string, b: string) {
  const left = Number.parseFloat(a);
  const right = Number.parseFloat(b);
  return Number.isNaN(left) || Number.isNaN(right) ? (a ?? '').localeCompare(b ?? '') : left - right;
}

const columns: (ColumnType<ScoreItem> & { searchable?: boolean })[] = [
  {
    title: '选课课号',
    dataIndex: 'course_id',
    className: 'score-numeric',
    width: '28%',
    searchable: true,
    sorter: (a, b) => a.course_id.localeCompare(b.course_id),
  },
  {
    title: '课程名称',
    dataIndex: 'course_name',
    searchable: true,
    sorter: (a, b) => a.course_name.localeCompare(b.course_name),
  },
  {
    title: '成绩',
    dataIndex: 'grade',
    className: 'score-numeric',
    align: 'right',
    width: 70,
    render: renderScoreValue,
    sorter: (a, b) => compareScoreValues(a.grade, b.grade),
  },
  {
    title: '学分',
    dataIndex: 'credits',
    className: 'score-numeric',
    align: 'right',
    width: 70,
    render: renderScoreValue,
    sorter: (a, b) => compareScoreValues(a.credits, b.credits),
  },
  {
    title: '绩点',
    dataIndex: 'grade_point',
    className: 'score-numeric',
    align: 'right',
    width: 70,
    render: renderScoreValue,
    sorter: (a, b) => compareScoreValues(a.grade_point, b.grade_point),
  },
  {
    title: '补考成绩',
    dataIndex: 'makeup_grade',
    className: 'score-numeric',
    align: 'right',
    width: 80,
    render: renderScoreValue,
  },
];

interface ScoreProps {
  configError?: string | null;
  error?: string | null;
  staleHint?: string | null;
  lastSync: string | null;
  totalGp: number;
  totalCredit: number;
  loading: boolean;
  score: ScoreItem[];
  handleSync: () => void;
}

export default function Score({
  configError,
  error,
  staleHint,
  lastSync,
  totalGp,
  totalCredit,
  loading,
  score,
  handleSync
}: ScoreProps) {
  const { savedConfig: config } = useConfig();
  const searchInput = useRef<InputRef>(null);
  const [query, setQuery] = useState('');
  const searching = Boolean(query.trim());
  const [resultCount, setResultCount] = useState(score.length);
  const clearSearch = () => {
    setQuery('');
    searchInput.current?.focus();
  };
  const [selectedCourseIds, setSelectedCourseIds] = useState<React.Key[]>([]);
  const selectedRows = useMemo(() => score.filter(row => selectedCourseIds.includes(row.course_id)), [score, selectedCourseIds]);
  const selectedKeys = selectedRows.map(row => row.course_id);
  const selectedCount = selectedKeys.length;
  const { gp: selectedTotalGp, credit: selectedTotalCredit } = useMemo(() => calculateScoreTotals(selectedRows), [selectedRows]);

  const averageGrade = useMemo(() => calculateAverageGradeOrNull(score), [score]);
  const selectedAverageGrade = useMemo(() => calculateAverageGradeOrNull(selectedRows), [selectedRows]);
  const metrics = [
    { label: '平均绩点', overall: totalCredit > 0 ? totalGp / totalCredit : null, selected: selectedTotalCredit > 0 ? selectedTotalGp / selectedTotalCredit : null },
    { label: '平均成绩', overall: averageGrade, selected: selectedAverageGrade },
    { label: '总学分', overall: scoreDisplayCredits(score), selected: scoreDisplayCredits(selectedRows) },
  ];

  useEffect(() => {
    const currentKeys = new Set(score.map(row => row.course_id));
    setSelectedCourseIds(previous => {
      const retained = previous.filter(key => currentKeys.has(String(key)));
      return retained.length === previous.length ? previous : retained;
    });
  }, [score]);

  const emptyContent = loading
    ? <FetchState label="正在获取成绩…" />
    : configError
      ? <EmptyState variant="error" detail={configError} action={<button type="button" className="text-button" onClick={handleSync}>重试读取设置</button>}>读取设置失败</EmptyState>
      : !score.length && error
        ? <EmptyState variant="error" detail={error} action={<button type="button" className="text-button" onClick={handleSync}>重试</button>}>获取成绩失败</EmptyState>
        : <EmptyState
          icon={score.length ? <SearchOutlined aria-hidden="true" /> : <BarChartOutlined aria-hidden="true" />}
          action={searching && <button type="button" className="text-button" onClick={clearSearch}>清除筛选</button>}>
          {score.length ? '没有匹配的结果' : '暂无成绩，可点击“立即刷新”重新获取'}
        </EmptyState>;

  return <Workspace headerless title="成绩" panel={<>
    <PanelHeading><h2>成绩查询</h2></PanelHeading>
    <div className="panel-controls score-panel-controls">
      <div className="score-summary">
        <div className={`score-summary-scope${selectedCount > 0 ? ' is-active' : ''}`}>
          {selectedCount > 0 ? `已选 ${selectedCount} 门` : '全部课程'}
        </div>
        <dl className="score-metrics">
          {metrics.map(({ label, overall, selected }) => <div className="score-metric" key={label}>
            <dt>
              <span>{label}</span>
              <span className={`score-metric-comparison${selectedCount > 0 ? ' is-visible' : ''}`} aria-hidden={selectedCount === 0}>全部 {overall?.toFixed(2) ?? '—'}</span>
            </dt>
            <dd><strong>{(selectedCount ? selected : overall)?.toFixed(2) ?? '—'}</strong></dd>
          </div>)}
        </dl>
      </div>
    </div>
    <div className="panel-bottom">
      <p>{config.score_auto_sync ? '成绩自动更新，同步与通知可在设置中调整。' : '自动同步已关闭，可点击立即刷新更新成绩。'}</p>
      <p>最后更新 · {lastSync || '尚未更新'}</p>
    </div>
  </>}
    footer={<span>{selectedCount ? `已选 ${selectedCount} / ${score.length} 门课程` : `共 ${score.length} 门课程 · 选择课程可计算加权绩点和成绩`}</span>}>
    <div className="score-content">
      <div className="resource-toolbar">
        <div className="resource-heading"><h2>成绩列表</h2><span>{searching ? `${resultCount} / ${score.length}` : score.length}</span></div>
        <Input ref={searchInput} className="resource-search" aria-label="搜索课程或课号" placeholder="搜索课程或课号…"
          prefix={<SearchOutlined aria-hidden="true" />} value={query} onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key !== 'Escape' || !query) return;
            event.preventDefault();
            event.stopPropagation();
            setQuery('');
          }}
          suffix={query ? <ActionTooltip title="清除搜索">
            <button type="button" className="icon-button" aria-label="清除搜索" onClick={clearSearch}><CloseOutlined aria-hidden="true" /></button>
          </ActionTooltip> : null} />
        <div className="resource-toolbar-actions"><ActionButton variant="secondary" aria-busy={loading} disabled={loading} onClick={handleSync}><ReloadOutlined spin={loading} />{loading ? '正在刷新' : '立即刷新'}</ActionButton></div>
      </div>
      <div className="score-table-region" aria-busy={loading}>
        <SearchTable<ScoreItem> searchQuery={query} onResultsChange={setResultCount} fixedBody interactionDisabled={loading}
          rowSelection={{ selectedRowKeys: selectedKeys, onChange: keys => setSelectedCourseIds(keys) }} columns={columns} dataSource={score} rowKey="course_id"
          selectionStatus={staleHint && score.length > 0
            ? <span className="inline-status-warning" role="status"><ExclamationCircleOutlined aria-hidden="true" /><OverflowText text={staleHint} /></span>
            : loading && score.length ? <FetchState inline label="正在更新…" /> : undefined}
          pagination={false} tableLayout="fixed" size="middle" locale={{ emptyText: null }} emptyContent={emptyContent} />
      </div>
    </div>
  </Workspace>
}

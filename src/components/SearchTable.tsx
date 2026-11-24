import SelectionActions from './SelectionActions';
import { toggleSelection } from '../utils';
import SelectionCheck from './SelectionCheck';
import OverflowText from './OverflowText';
import React, { useState, useRef, useLayoutEffect } from 'react';
import { Table } from 'antd';
import type { ColumnType, TableProps } from 'antd/es/table';
import Highlighter from 'react-highlight-words';

interface SearchTableProps<T> extends TableProps<T> {
  searchQuery: string;
  interactionDisabled?: boolean;
  selectionStatus?: React.ReactNode;
  emptyContent?: React.ReactNode;
  fixedBody?: boolean;
  onResultsChange?: (count: number) => void;
  columns: (ColumnType<T> & { searchable?: boolean })[];
}

const SearchTable = <T extends object>({
  columns,
  searchQuery,
  interactionDisabled = false,
  selectionStatus,
  emptyContent,
  fixedBody = false,
  onResultsChange,
  dataSource,
  scroll,
  rowSelection,
  rowKey,
  onChange,
  ...rest
}: SearchTableProps<T>) => {
  const host = useRef<HTMLDivElement | null>(null);
  const [bodyHeight, setBodyHeight] = useState(240);
  const viewSort = useRef<Parameters<NonNullable<TableProps<T>['onChange']>>[2]>([]);
  const anchor = useRef<React.Key | null>(null);
  const query = searchQuery.trim();
  const normalized = query.toLowerCase();
  const rows = dataSource ?? [];
  const searchColumns = columns.filter(column => column.searchable);
  const visibleRows = normalized ? rows.filter(row => searchColumns.some(column =>
    String(row[column.dataIndex as keyof T] ?? '').toLowerCase().includes(normalized)
  )) : rows;

  useLayoutEffect(() => { onResultsChange?.(visibleRows.length); }, [visibleRows.length, onResultsChange]);

  const getKey = (record: T): React.Key => typeof rowKey === 'function' ? rowKey(record) : (record as any)[rowKey || 'key'];
  const selected = rowSelection?.selectedRowKeys || [];
  const changeSelection = (keys: React.Key[]) => rowSelection?.onChange?.(keys, rows.filter(row => keys.includes(getKey(row))), { type: 'multiple' });
  const getVisibleKeys = () => {
    // Match Ant Table's sort order using the current filtered data.
    const sorts = [viewSort.current].flat();
    return [...visibleRows].sort((a, b) => {
      for (const { column, order } of sorts) {
        const sorter = column?.sorter;
        const comparator = typeof sorter === 'object' ? sorter.compare : sorter;
        if (!order || typeof comparator !== 'function') continue;
        const result = comparator(a, b, order);
        if (result) return order === 'descend' ? -result : result;
      }
      return 0;
    }).map(getKey);
  };
  const toggleRow = (record: T, shift: boolean) => {
    const key = getKey(record);
    changeSelection(toggleSelection(selected, shift ? getVisibleKeys() : [], key, anchor.current, shift));
    anchor.current = key;
  };

  const tableColumns: ColumnType<T>[] = columns.map(column => {
    if (!column.searchable || column.render) return column;

    return {
      ...column,
      render: value => {
        const text = String(value ?? '');
        return <OverflowText text={text}>
          {query ? <Highlighter highlightClassName="search-match" searchWords={[query]} autoEscape textToHighlight={text} /> : text}
        </OverflowText>;
      },
    };
  });
  if (rowSelection) tableColumns.push({ key: 'selection-indicator', width: 36, render: (_, record) => <SelectionCheck selected={selected.includes(getKey(record))} /> });

  useLayoutEffect(() => {
    if (!fixedBody || !host.current) return;
    const element = host.current;
    const toolbar = element.querySelector<HTMLElement>('.selection-toolbar');
    const header = element.querySelector<HTMLElement>('.ant-table-header');
    const measure = () => {
      const rect = element.getBoundingClientRect();
      const bodyTop = header
        ? header.getBoundingClientRect().bottom
        : toolbar
          ? toolbar.getBoundingClientRect().bottom + parseFloat(getComputedStyle(toolbar).marginBottom || '0')
          : rect.top;
      setBodyHeight(Math.max(0, rect.bottom - bodyTop));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (toolbar) observer.observe(toolbar);
    if (header) observer.observe(header);
    measure();
    return () => observer.disconnect();
  }, [fixedBody]);

  return <div className="selection-table" ref={element => { host.current = element; if (element) element.inert = interactionDisabled; }}>
    {rowSelection && <div className="selection-toolbar"><div className="selection-status">{selectionStatus ?? <span>点击勾选 · Shift 连选</span>}</div>
      <SelectionActions className="selection-actions" selectedKeys={selected} visibleKeys={visibleRows.map(getKey)} onChange={changeSelection} disabled={interactionDisabled} />
    </div>}
    <Table<T>
      {...rest}
      onChange={(pagination, filters, sorter, extra) => { viewSort.current = sorter; onChange?.(pagination, filters, sorter, extra); }}
      rowClassName={record => rowSelection && selected.includes(getKey(record)) ? 'selected-row' : ''}
      onRow={record => rowSelection ? {
        tabIndex: 0, 'aria-selected': selected.includes(getKey(record)),
        onMouseDown: event => { if (event.shiftKey) event.preventDefault(); },
        onClick: event => {
          if ((event.target as HTMLElement).closest('button,a,input')) return;
          const selection = window.getSelection();
          if (!event.shiftKey && selection?.toString()) return;
          if (event.shiftKey) selection?.removeAllRanges();
          toggleRow(record, event.shiftKey);
        },
        onKeyDown: event => { if (event.target === event.currentTarget && (event.key === ' ' || event.key === 'Enter')) { event.preventDefault(); toggleRow(record, event.shiftKey); } },
      } : {}}
      rowKey={rowKey}
      columns={tableColumns}
      dataSource={visibleRows}
      scroll={fixedBody ? { x: 640, y: bodyHeight } : scroll}
    />
    {!visibleRows.length && emptyContent && <div className="table-empty-region">{emptyContent}</div>}
  </div>
}

export default SearchTable

import { AutoComplete, DatePicker, Form, Input, Modal } from 'antd';
import { DeleteOutlined, LoadingOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import { useEffect, useState } from 'react';
import ActionButton from '../../components/ActionButton';
import type { ManualTodoInput, TodoItem } from '../../model';

interface ManualTodoForm {
  title: string;
  courseName: string;
  endTime: Dayjs | null;
  note?: string;
}

interface Props {
  open: boolean;
  item: TodoItem | null;
  courses: string[];
  saving: boolean;
  onCancel: () => void;
  onDelete?: () => void;
  onSubmit: (input: ManualTodoInput) => void;
}

export default function ManualTodoModal({ open, item, courses, saving, onCancel, onDelete, onSubmit }: Props) {
  const [form] = Form.useForm<ManualTodoForm>();
  const [courseOpen, setCourseOpen] = useState(false);

  useEffect(() => {
    if (!open) {
      setCourseOpen(false);
      return;
    }
    form.setFieldsValue({
      title: item?.title ?? '',
      courseName: item?.course_name ?? '',
      endTime: item?.end_time && dayjs(item.end_time).isValid() ? dayjs(item.end_time) : null,
      note: item?.note ?? '',
    });
  }, [form, item, open]);

  return <Modal
    open={open}
    title={item ? '编辑手动待办' : '添加手动待办'}
    width={520}
    className="desktop-modal manual-todo-modal"
    closable={!saving}
    keyboard={!saving}
    maskClosable={!saving}
    onCancel={onCancel}
    footer={<div className="modal-actions manual-todo-actions">
      {item?.source === 'manual' && onDelete && <button type="button" className="text-button manual-todo-delete" disabled={saving} onClick={onDelete}><DeleteOutlined />删除</button>}
      <ActionButton variant="secondary" disabled={saving} onClick={onCancel}>取消</ActionButton>
      <ActionButton variant="primary" disabled={saving} aria-busy={saving} onClick={() => form.submit()}>
        {saving && <LoadingOutlined spin />}保存
      </ActionButton>
    </div>}
  >
    <Form<ManualTodoForm> form={form} layout="vertical" requiredMark={false} disabled={saving}
      onFinish={values => onSubmit({
        title: values.title.trim(),
        courseName: (values.courseName ?? '').trim(),
        endTime: values.endTime ? values.endTime.toISOString() : null,
        note: (values.note ?? '').trim(),
      })}>
      <Form.Item name="title" label="标题" rules={[{ required: true, whitespace: true, message: '请输入待办标题' }]}>
        <Input autoFocus maxLength={200} placeholder="例如：完成课程论文初稿" />
      </Form.Item>
      <Form.Item name="courseName" label="课程（选填）">
        <AutoComplete open={courseOpen} onOpenChange={setCourseOpen} options={courses.map(course => ({ value: course }))} placeholder="输入或选择课程，也可以不填写" />
      </Form.Item>
      <Form.Item name="endTime" label="截止时间">
        <DatePicker showTime={{ format: 'HH:mm' }} format="YYYY-MM-DD HH:mm" allowClear placeholder="可不设置" />
      </Form.Item>
      <Form.Item name="note" label="备注">
        <Input.TextArea rows={3} maxLength={2000} showCount placeholder="补充说明、提交要求或相关链接" />
      </Form.Item>
    </Form>
  </Modal>;
}

import { invoke } from "./bridge"
import { bytesToSize, formatTime } from "./utils"
import { Progress, Subject, Upload } from "./model"

export function resolveCourseFolders(items: (Upload | Subject)[]): Promise<string[]> {
  const courses = items.map(item => ({
    course_name: item.course_name,
    teacher_name: 'lecturer_name' in item ? item.lecturer_name : item.teacher_name,
    term_name: item.term_name,
  }))
  return invoke<string[]>('resolve_course_folders', { courses })
}

export class Task {
  id: string
  runId: string
  name: string
  path: string
  savedPath: string | null = null
  totalSize: number
  downloadedSize: number
  status: string
  progress: number
  speed: number
  startTime: number
  lastUpdateTime: number
  remainingTime: number
  errorMessage: string
  msg: string

  constructor() {
    this.id = ''
    this.runId = ''
    this.name = ''
    this.path = ''
    this.totalSize = 0
    this.downloadedSize = 0
    this.status = 'pending'
    this.progress = 0
    this.speed = 0
    this.startTime = 0
    this.lastUpdateTime = 0
    this.remainingTime = 0
    this.errorMessage = ''
    this.msg = ''
  }

  public async start(): Promise<any> {
    this.runId = crypto.randomUUID()
    this.savedPath = null
    this.startTime = Date.now()
    this.lastUpdateTime = this.startTime
    this.downloadedSize = 0
    this.progress = 0
    this.speed = 0
    this.remainingTime = 0
    this.status = 'downloading'
    this.errorMessage = ''
    this.msg = ''
  }

  public updateProgress(progress: Progress): void {
    if (progress.saved_path !== null) this.savedPath = progress.saved_path
    if (this.status !== 'canceling' || ['done', 'failed', 'canceled'].includes(progress.status)) this.status = progress.status
    this.totalSize = progress.downloaded_size > progress.total_size ? 0 : progress.total_size
    this.name = progress.file_name
    this.msg = this.status === 'canceling' ? '' : progress.msg || ''
    const currentTime = Date.now()
    if (this.status === 'done') {
      this.progress = 1
      this.speed = 0
      this.remainingTime = 0
      return
    }
    // Always refresh quantities, including transitions to an unknown total.
    // Throttle speed estimation only, never the visible percentage.
    this.progress = this.totalSize > 0 ? Math.min(1, Math.max(0, progress.downloaded_size / this.totalSize)) : 0
    if (this.totalSize <= 0) {
      this.remainingTime = 0
    }
    if (currentTime - this.lastUpdateTime < 1000) {
      return
    }
    this.speed = Math.max(0, (progress.downloaded_size - this.downloadedSize) / (currentTime - this.lastUpdateTime) * 1000)
    this.lastUpdateTime = currentTime
    this.downloadedSize = progress.downloaded_size
    const elapsed = currentTime - this.startTime
    const avgSpeed = elapsed > 0 ? this.downloadedSize / elapsed : 0
    this.remainingTime = avgSpeed > 0 ? Math.max(0, this.totalSize - this.downloadedSize) / avgSpeed / 1000 : 0
  }

  public async cancel(): Promise<any> {
    this.status = 'canceling'
    this.msg = ''
  }

  public getDescription(): string {
    if (this.msg) {
      return this.msg
    }
    if (this.status === 'pending') {
      return '等待中'
    } else if (this.status === 'downloading') {
      return bytesToSize(this.downloadedSize) + '/' + (this.totalSize > 0 ? bytesToSize(this.totalSize) : '-') + ' | ' + bytesToSize(this.speed) + '/s' +
        (this.remainingTime && !isNaN(this.remainingTime) && isFinite(this.remainingTime) ? ' 剩余 ' + formatTime(this.remainingTime) : '')
    } else if (this.status === 'writing') {
      return '正在写入…'
    } else if (this.status === 'done') {
      return '下载完成'
    } else if (this.status === 'failed') {
      return this.errorMessage || '下载失败'
    } else if (this.status === 'canceling') {
      return '正在取消…'
    } else if (this.status === 'canceled') {
      return '已取消'
    } else {
      return '未知状态'
    }
  }

  public async openFile(folder: boolean): Promise<string> {
    return invoke('open_file', { path: this.path, folder })
  }

  public equals(task: Task): boolean {
    return this.id === task.id && this.name === task.name && this.path === task.path
  }

}

export class LearningTask extends Task {
  upload: Upload
  syncUpload: boolean

  constructor(upload: Upload, path: string, syncUpload: boolean = false) {
    super()
    this.id = `${upload.reference_id}-${path}`
    this.name = upload.file_name
    this.path = path
    this.upload = upload
    this.syncUpload = syncUpload
    this.totalSize = upload.size
  }

  async start(): Promise<any> {
    super.start()
    // start uploading
    return invoke('start_download_upload', { id: this.runId, upload: this.upload, path: this.path, syncUpload: this.syncUpload })
  }

  async cancel(): Promise<any> {
    super.cancel()
    // cancel uploading
    return invoke('cancel_download', { id: this.runId })
  }

  async openFile(folder: boolean): Promise<string> {
    if (this.savedPath !== null) return invoke('open_file', { path: this.savedPath, folder })
    // Keep the original file name for retries.
    return invoke('open_file_upload', { upload: { ...this.upload, file_name: this.name }, path: this.path, folder })
  }

  public equals(task: Task): boolean {
    if (task instanceof LearningTask) {
      return this.id === task.id && this.upload.file_name === task.upload.file_name && this.path === task.path &&
        this.upload.size === task.upload.size
    } else {
      return false
    }
  }
}

export class ClassroomTask extends Task {
  subject: Subject
  toPdf: boolean

  constructor(subject: Subject, path: string, toPdf: boolean = true) {
    super()
    this.id = `${subject.course_id}-${subject.sub_id}-${path}`
    this.name = `${subject.course_name}-${subject.sub_name}`
    this.path = path
    this.subject = subject
    this.toPdf = toPdf
    this.totalSize = subject.ppt_image_urls.length
  }

  async start(): Promise<any> {
    super.start()
    // start downloading
    return invoke('start_download_ppts', { id: this.runId, subject: this.subject, path: this.path, toPdf: this.toPdf })
  }

  async cancel(): Promise<any> {
    super.cancel()
    // cancel downloading
    return invoke('cancel_download', { id: this.runId })
  }


  public getDescription(): string {
    if (this.msg) {
      return this.msg
    }
    if (this.status === 'downloading') {
      return 'PPTs: ' + this.downloadedSize + '/' + this.totalSize +
        (this.remainingTime && !isNaN(this.remainingTime) && isFinite(this.remainingTime) ? ' | 预计剩余 ' + formatTime(this.remainingTime) : '')
    } else if (this.status === 'writing') {
      return '正在写入 PDF 文件'
    } else {
      return super.getDescription()
    }
  }

  async openFile(folder: boolean): Promise<string> {
    if (this.savedPath !== null) return invoke('open_file', { path: this.savedPath, folder })
    return invoke('open_file_ppts', { subject: this.subject, path: this.path, folder })
  }

  public equals(task: Task): boolean {
    if (task instanceof ClassroomTask) {
      return this.id === task.id && this.name === task.name && this.path === task.path &&
        this.subject.ppt_image_urls.length === task.subject.ppt_image_urls.length && this.toPdf === task.toPdf
    } else {
      return false
    }
  }
}

export class DownloadManager {
  _maxConcurrentTasks: number
  queue: Task[]
  downloading: Task[]
  tasks: Task[]
  private readonly runs = new WeakMap<Task, object>()
  private readonly terminalProgress = new WeakMap<Task, Progress>()
  private readonly completions = new WeakMap<Task, Promise<void>>()
  private readonly cancellations = new WeakMap<Task, { run: object | undefined; promise: Promise<boolean> }>()
  private readonly listeners = new Set<() => void>()
  private readonly pendingProgress = new Set<Task>()
  private progressTimer: ReturnType<typeof setTimeout> | undefined
  private snapshot: { tasks: Task[]; count: number } | undefined

  // React reads detached task snapshots; live progress cannot leak through other renders.
  private createSnapshot() {
    const previous = new Map(this.snapshot?.tasks.map(task => [task.id, task]))
    const tasks = [...this.tasks].reverse().map(task => {
      const old = previous.get(task.id)
      if (old && this.pendingProgress.has(task) && old.status === task.status) return old
      if (old && Object.getPrototypeOf(old) === Object.getPrototypeOf(task) &&
        Object.keys(task).every(key => Object.is(Reflect.get(task, key), Reflect.get(old, key)))) return old
      return Object.freeze(Object.assign(Object.create(Object.getPrototypeOf(task)), task)) as Task
    })
    const count = this.getDownloadingCount()
    if (this.snapshot && count === this.snapshot.count && tasks.length === this.snapshot.tasks.length &&
      tasks.every((task, index) => task === this.snapshot!.tasks[index])) return this.snapshot
    return { tasks, count }
  }

  getSnapshot = () => {
    if (!this.snapshot) this.snapshot = this.createSnapshot()
    return this.snapshot
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
      if (!this.listeners.size && this.progressTimer !== undefined) {
        clearTimeout(this.progressTimer)
        this.progressTimer = undefined
        this.pendingProgress.clear()
        this.publish()
      }
    }
  }

  private publish = () => {
    if (!this.pendingProgress.size && this.progressTimer !== undefined) {
      clearTimeout(this.progressTimer)
      this.progressTimer = undefined
    }
    const next = this.createSnapshot()
    if (next === this.snapshot) return
    this.snapshot = next
    this.listeners.forEach(listener => listener())
  }

  private publishProgress(task: Task) {
    if (!this.listeners.size) { this.publish(); return }
    this.pendingProgress.add(task)
    if (this.progressTimer === undefined) this.progressTimer = setTimeout(() => {
      this.progressTimer = undefined
      this.pendingProgress.clear()
      this.publish()
    }, 1000)
  }

  constructor() {
    this._maxConcurrentTasks = 3
    this.queue = []
    this.downloading = []
    this.tasks = []
  }

  get maxConcurrentTasks(): number {
    return this._maxConcurrentTasks
  }

  set maxConcurrentTasks(value: number) {
    if (!Number.isInteger(value) || value <= 0) {
      throw new Error('maxConcurrentTasks must be a positive integer')
    }
    this._maxConcurrentTasks = value
    this._adjustQueue()
  }

  _adjustQueue(): void {
    let started = false
    while (this.downloading.length < this._maxConcurrentTasks) {
      const next = this.queue.shift()
      if (!next) {
        break
      }
      const task = next
      this.downloading.push(task)
      started = true
      const run = {}
      this.runs.set(task, run)
      this.terminalProgress.delete(task)
      this.pendingProgress.delete(task)
      const completion = task.start().then(() => {
        if (this.runs.get(task) !== run) return
        const terminal = this.terminalProgress.get(task)
        if (terminal) task.updateProgress(terminal)
        else if (task.status === 'canceling') task.status = 'canceled'
        else if (['downloading', 'writing'].includes(task.status)) { task.status = 'done'; task.progress = 1 }
      }).catch(err => {
        if (this.runs.get(task) !== run) return
        task.status = 'failed'
        task.msg = ''
        task.errorMessage = String(err)
      }).finally(() => {
        if (this.runs.get(task) !== run) return
        this.pendingProgress.delete(task)
        this.terminalProgress.delete(task)
        const index = this.downloading.indexOf(task)
        if (index !== -1) this.downloading.splice(index, 1)
        this._adjustQueue()
        this.publish()
      })
      this.completions.set(task, completion)
    }
    if (started) this.publish()
  }

  addTask(task: Task, reDownload: boolean = false): boolean {
    if (this.downloading.some(item => item.id === task.id) || this.queue.some(item => item.id === task.id)) return false
    const index = this.tasks.findIndex(item => item.id === task.id)
    if (index === -1) {
      this.tasks.push(task)
    } else {
      if (this.tasks[index].status !== 'canceled' && !reDownload) return false
      this.tasks[index] = task
    }
    this.queue.push(task)
    this._adjustQueue()
    this.publish()
    return true
  }

  cancelTask(id: string): Promise<boolean> {
    const task = this.tasks.find(item => item.id === id)
    if (!task) return Promise.resolve(false)
    if (this.downloading.includes(task)) {
      const run = this.runs.get(task)
      const pending = this.cancellations.get(task)
      if (pending && pending.run === run) return pending.promise
      this.pendingProgress.delete(task)
      const previousStatus = task.status
      const completion = this.completions.get(task)
      const promise = task.cancel().then(async () => {
        // Cancel acknowledges the request; the download command includes cleanup.
        await completion
        if (this.runs.get(task) !== run) return false
        const currentIndex = this.downloading.indexOf(task)
        if (currentIndex !== -1) this.downloading.splice(currentIndex, 1)
        this._adjustQueue()
        this.publish()
        return true
      }).catch(error => {
        // A rejected cancel must not free a slot still occupied by the backend.
        if (this.runs.get(task) === run && this.downloading.includes(task)) {
          if (task.status === 'canceling') task.status = previousStatus
          task.msg = String(error)
          this.publish()
        }
        return false
      }).finally(() => {
        if (this.cancellations.get(task)?.promise === promise) this.cancellations.delete(task)
      })
      this.cancellations.set(task, { run, promise })
      this.publish()
      return promise
    }
    const index = this.queue.indexOf(task)
    if (index !== -1) {
      task.status = 'canceled'
      this.queue.splice(index, 1)
    }
    this.publish()
    return Promise.resolve(true)
  }

  updateProgress(progress: Progress): void {
    const task = this.tasks.find(item => item.runId === progress.id)
    if (!task) return
    // Terminal events arrive before backend cleanup; expose actions only once it finishes.
    if (this.downloading.includes(task) && ['done', 'failed', 'canceled'].includes(progress.status)) {
      this.terminalProgress.set(task, progress)
      return
    }
    const previousStatus = task.status
    task.updateProgress(progress)
    // A terminal event can precede file cleanup. Only command completion frees the slot.
    if (previousStatus !== task.status || ['done', 'failed', 'canceled'].includes(progress.status)) {
      this.pendingProgress.delete(task)
      this.publish()
    } else this.publishProgress(task)
  }

  removeTask(id: string): void {
    const task = this.tasks.find(item => item.id === id)
    if (!task || !['done', 'failed', 'canceled'].includes(task.status) || this.downloading.includes(task) || this.queue.includes(task)) return
    this.runs.delete(task)
    this.pendingProgress.delete(task)
    this.tasks = this.tasks.filter(item => item !== task)
    this.publish()
  }

  async clearTasks(match: (task: Task) => boolean): Promise<boolean> {
    const targets = this.tasks.filter(match)
    const active = targets.filter(task => this.downloading.includes(task))
    const removable = new Set(targets.filter(task => !this.downloading.includes(task)))

    // Remove queued targets before releasing any active download slots.
    for (const task of this.queue) {
      if (removable.has(task)) task.status = 'canceled'
    }
    this.queue = this.queue.filter(task => !removable.has(task))
    this.tasks = this.tasks.filter(task => !removable.has(task))
    for (const task of removable) {
      this.runs.delete(task)
      this.pendingProgress.delete(task)
    }
    this.publish()

    const results = await Promise.all(active.map(async task => {
      const run = this.runs.get(task)
      if (!await this.cancelTask(task.id)) return false
      if (this.tasks.includes(task) && this.runs.get(task) === run) this.removeTask(task.id)
      return true
    }))
    return results.every(Boolean)
  }

  async cleanUp(): Promise<boolean> {
    const cleared = await this.clearTasks(() => true)
    return cleared && this.getDownloadingCount() === 0
  }

  getTasks(): Task[] {
    return this.tasks
  }

  getDownloadingCount(): number {
    return this.downloading.length + this.queue.length
  }

  checkTaskExists(task: Task): boolean {
    const index = this.tasks.findIndex(item => item.id === task.id)
    if (index === -1) {
      return false
    }
    return this.tasks[index].status !== 'canceled' && this.tasks[index].equals(task)
  }

  reDownloadTask(id: string): void {
    let index = this.downloading.findIndex(item => item.id === id)
    if (index !== -1) {
      return
    }
    index = this.queue.findIndex(item => item.id === id)
    if (index !== -1) {
      return
    }
    index = this.tasks.findIndex(item => item.id === id)
    if (index !== -1) {
      this.tasks[index].status = 'pending'
      this.queue.push(this.tasks[index])
    }
    this._adjustQueue()
    this.publish()
  }

  async cancelAllTasks(): Promise<boolean> {
    // Drain queued work first so cancellation acknowledgments cannot start it.
    const active = [...this.downloading]
    for (const task of this.queue) task.status = 'canceled'
    this.queue = []
    this.publish()
    const results = await Promise.all(active.map(task => this.cancelTask(task.id)))
    return results.every(Boolean)
  }

  reDownloadAllTasks(): void {
    this.tasks.forEach(item => {
      if (item.status === 'failed' &&
        !this.downloading.includes(item) && !this.queue.includes(item)) {
        item.status = 'pending'
        this.queue.push(item)
      }
    })
    this._adjustQueue()
    this.publish()
  }

  async openTask(id: string, folder: boolean): Promise<string> {
    const index = this.tasks.findIndex(item => item.id === id)
    if (index !== -1) {
      return this.tasks[index].openFile(folder)
    }
    return '下载任务不存在'
  }
}

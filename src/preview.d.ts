import type { LearningCourse, Upload } from './model';
declare global {
  interface Window {
    __ZJU_PREVIEW_DATA__?: {
      courses: LearningCourse[];
      uploads: Upload[];
      downloadTasks: { upload: Upload; path: string }[];
    };
  }
}

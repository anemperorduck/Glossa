import type { IpcApi } from '../shared/ipc';

declare global {
  interface Window {
    glossa: IpcApi;
  }
}

export {};

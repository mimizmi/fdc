/// <reference types="vite/client" />
import type { FdcWindowApi } from '../preload/index';

declare global {
  interface Window {
    fdc: FdcWindowApi;
  }
}

export {};

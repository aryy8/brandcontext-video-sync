export {};
declare global {
  interface Window {
    __displayEngine: { simulateStall(ms: number): void };
  }
}
declare global {
  interface Window {
    __syncConnection: { simulateDrop(): void };
  }
}
declare global {
  interface Window {
    __connLog: string[];
  }
}

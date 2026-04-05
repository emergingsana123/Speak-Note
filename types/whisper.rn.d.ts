declare module 'whisper.rn' {
  export interface WhisperRealtimeEvent {
    isCapturing?: boolean;
    data?: {
      result?: string;
      language?: string;
      segments?: Array<{t0: number; t1: number; text: string}>;
    };
  }

  export interface WhisperRealtimeSession {
    stop: () => Promise<void>;
    subscribe: (listener: (event: WhisperRealtimeEvent) => void) => void;
  }

  export interface WhisperContext {
    transcribeRealtime: (options: {
      language: string;
      maxThreads?: number;
      realtimeAudioSec?: number;
      realtimeAudioSliceSec?: number;
      realtimeAudioMinSec?: number;
    }) => Promise<WhisperRealtimeSession>;
    release: () => void;
  }

  export function initWhisper(options: {filePath: number | string}): Promise<WhisperContext>;
}

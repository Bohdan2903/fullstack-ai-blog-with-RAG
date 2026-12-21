import { useCallback, useEffect, useRef, useState } from 'react';

// Records a voice message for the chat with MediaRecorder. The recording is sent as a data URL file
// part (API_CONTRACT 2.2); the server checks the format and size again (src/modules/ai/voice.ts),
// so the limits here only save the user a refused upload.
//
// A low bitrate keeps a minute of speech near 240 KB: the model downsamples audio to 16 kbit/s
// anyway, and every byte is sent as base64 in the chat request.

export interface RecordedVoice {
  url: string;
  mediaType: string;
  seconds: number;
}

export const MAX_VOICE_SECONDS = 60;
const MAX_VOICE_BYTES = 600_000;
const BITRATE = 32_000;
const MIN_SECONDS = 0.6;

// Formats the model reads, in the order to try: Chrome, Edge and Firefox record WebM or Ogg with
// Opus, Safari records MP4.
const RECORDING_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];

const supportedType = (): string | undefined =>
  typeof MediaRecorder === 'undefined' ? undefined : RECORDING_TYPES.find((t) => MediaRecorder.isTypeSupported(t));

// False in a browser without MediaRecorder or a usable format; the microphone button is hidden then.
export const canRecordVoice = (): boolean => Boolean(navigator.mediaDevices?.getUserMedia) && Boolean(supportedType());

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('The recording could not be read'));
    reader.readAsDataURL(blob);
  });
}

function microphoneError(err: unknown): Error {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return new Error('Microphone access is blocked. Allow it in the browser’s site settings and try again.');
  }
  if (name === 'NotFoundError') return new Error('No microphone was found.');
  return new Error('The microphone could not be started.');
}

interface Recording {
  recorder: MediaRecorder;
  stream: MediaStream;
  startedAt: number;
  // Set by cancel(): the recorder still fires "stop", and the recording is thrown away there.
  cancelled: boolean;
}

// state "recording" shows the timer; finish() stops and hands the recording to onRecorded,
// cancel() throws it away. Unmounting (a chat switch, a route change) cancels a recording.
export function useVoiceRecorder({
  onRecorded,
  onError,
}: {
  onRecorded: (voice: RecordedVoice) => void;
  onError: (error: Error) => void;
}) {
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const current = useRef<Recording | null>(null);
  // The latest callbacks, so the recorder's "stop" handler never calls a stale one.
  const callbacks = useRef({ onRecorded, onError });
  useEffect(() => {
    callbacks.current = { onRecorded, onError };
  });

  const stop = useCallback((cancelled: boolean) => {
    const active = current.current;
    if (!active) return;
    active.cancelled = cancelled;
    if (active.recorder.state !== 'inactive') active.recorder.stop();
  }, []);

  const start = useCallback(async () => {
    if (current.current) return;
    const mimeType = supportedType();
    if (!mimeType) return;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      callbacks.current.onError(microphoneError(err));
      return;
    }
    // A second click while the permission prompt was open: keep the first recording, and release
    // this stream, or the browser would show the microphone as in use until the tab closes.
    if (current.current) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: BITRATE });
    const chunks: Blob[] = [];
    const active: Recording = { recorder, stream, startedAt: performance.now(), cancelled: false };
    current.current = active;
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    recorder.onstop = () => {
      stream.getTracks().forEach((track) => track.stop());
      current.current = null;
      setRecording(false);
      setElapsed(0);
      const seconds = (performance.now() - active.startedAt) / 1000;
      if (active.cancelled || seconds < MIN_SECONDS) return;
      const blob = new Blob(chunks, { type: recorder.mimeType || mimeType });
      if (blob.size > MAX_VOICE_BYTES) {
        callbacks.current.onError(new Error('The voice message is too large. Record a shorter one.'));
        return;
      }
      readAsDataUrl(blob).then(
        (url) => callbacks.current.onRecorded({ url, mediaType: blob.type.split(';')[0] ?? blob.type, seconds }),
        (err: unknown) => callbacks.current.onError(err instanceof Error ? err : new Error(String(err))),
      );
    };
    recorder.start();
    setElapsed(0);
    setRecording(true);
  }, []);

  // The timer, and the stop at the length limit: the recording is sent as it is then.
  useEffect(() => {
    if (!recording) return undefined;
    const timer = window.setInterval(() => {
      const active = current.current;
      if (!active) return;
      const seconds = (performance.now() - active.startedAt) / 1000;
      setElapsed(seconds);
      if (seconds >= MAX_VOICE_SECONDS) stop(false);
    }, 250);
    return () => window.clearInterval(timer);
  }, [recording, stop]);

  useEffect(() => () => stop(true), [stop]);

  return {
    recording,
    elapsed,
    start: () => void start(),
    finish: () => stop(false),
    cancel: () => stop(true),
  };
}

// 7.4 -> "0:07"
export function formatSeconds(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

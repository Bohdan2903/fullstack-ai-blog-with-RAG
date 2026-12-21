import HttpError from '../../shared/http/HttpError.ts';

// Voice messages in the chat: the browser records the question (MediaRecorder) and sends it as a
// data URL file part of the last user message. The audio goes to the model once, to transcribe it
// (agent/actions.ts, transcribeVoice); it is never stored, not in the transcript and not in the
// agent's memory. Only the duration is kept, to show the turn as a voice message.
//
// The checks here bound what one request can cost: the byte cap at 32 kbit/s (the client's bitrate)
// is about 150 seconds, and Gemini counts 32 tokens per second of audio, so a forged recording of
// the longest allowed size still costs a few thousand input tokens at most.

export const MAX_VOICE_SECONDS = 60;
export const MAX_VOICE_BYTES = 600_000;

export interface VoiceInput {
  // The MIME type sent to the model; one Gemini lists for audio input.
  mediaType: string;
  data: Uint8Array;
  // As measured by the browser, clamped to 1..MAX_VOICE_SECONDS. Shown in the chat, never billed.
  seconds: number;
}

// What MediaRecorder produces in each browser, with the bytes every such file starts with. Safari
// records MP4 (AAC); Gemini takes that container as audio/m4a, and lists no audio/mp4.
const FORMATS: { recorded: string; model: string; matches: (bytes: Uint8Array) => boolean }[] = [
  { recorded: 'audio/webm', model: 'audio/webm', matches: (b) => startsWith(b, [0x1a, 0x45, 0xdf, 0xa3]) },
  { recorded: 'audio/ogg', model: 'audio/ogg', matches: (b) => startsWith(b, [0x4f, 0x67, 0x67, 0x53]) },
  { recorded: 'audio/mp4', model: 'audio/m4a', matches: (b) => startsWith(b.subarray(4), [0x66, 0x74, 0x79, 0x70]) },
];

const startsWith = (bytes: Uint8Array, prefix: number[]) => prefix.every((value, i) => bytes[i] === value);

const DATA_URL = /^data:([\w/+.-]+)(?:;[\w=.-]+)*;base64,([A-Za-z0-9+/]+={0,2})$/;

// The voice file of a chat message: a base64 data URL plus the recording's duration in seconds.
// Answers 400 for anything else, so the model only ever receives audio in a format it reads.
export function parseVoice(url: unknown, seconds: unknown): VoiceInput {
  const match = typeof url === 'string' ? DATA_URL.exec(url) : null;
  if (!match) throw new HttpError(400, 'The voice message must be a base64 data URL');
  const recorded = (match[1] ?? '').toLowerCase();
  const format = FORMATS.find((f) => f.recorded === recorded);
  if (!format) throw new HttpError(400, 'Voice messages must be WebM, Ogg or MP4 audio');
  const encoded = match[2] ?? '';
  // Checked before decoding, so an oversized body is refused without allocating it again.
  if (Math.floor((encoded.length * 3) / 4) > MAX_VOICE_BYTES) {
    throw new HttpError(413, `A voice message can be up to ${MAX_VOICE_SECONDS} seconds long`);
  }
  const data = new Uint8Array(Buffer.from(encoded, 'base64'));
  if (data.length < 16 || !format.matches(data)) throw new HttpError(400, 'The voice message is not a valid audio file');
  const measured = typeof seconds === 'number' && Number.isFinite(seconds) ? Math.round(seconds) : 1;
  return { mediaType: format.model, data, seconds: Math.min(Math.max(measured, 1), MAX_VOICE_SECONDS) };
}

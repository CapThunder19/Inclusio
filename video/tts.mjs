// Text-to-speech for the video voice-over via Gemini TTS (free tier works).
//   import { speak } from "./tts.mjs"; await speak("Hello", "out/line.wav")
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const envFile = path.join(here, "..", ".env");
const KEY = process.env.GEMINI_API_KEY ?? (existsSync(envFile) ? readFileSync(envFile, "utf8").match(/^GEMINI_API_KEY=(.*)$/m)?.[1]?.trim() : undefined);
const API = "https://generativelanguage.googleapis.com/v1beta";
const MODELS = (process.env.TTS_MODELS ?? "gemini-2.5-flash-preview-tts,gemini-3.1-flash-tts-preview,gemini-3.8-flash-tts").split(",");
const VOICE = process.env.TTS_VOICE ?? "Charon";
const STYLE = process.env.TTS_STYLE ?? "Narrate like a confident, upbeat tech product demo. Clear, energetic, natural pace:";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 16-bit mono PCM -> WAV file. */
function wav(pcm, rate) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVE", 8);
  h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

export async function speak(text, file) {
  if (!KEY) throw new Error("GEMINI_API_KEY is not set");
  let last = "";
  for (const model of MODELS) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await fetch(`${API}/models/${model}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": KEY },
        body: JSON.stringify({
          contents: [{ parts: [{ text: `${STYLE} ${text}` }] }],
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: VOICE } } },
          },
        }),
      }).catch((e) => ({ ok: false, status: 0, text: async () => String(e) }));
      if (res.ok) {
        const j = await res.json();
        const part = j.candidates?.[0]?.content?.parts?.find((p) => p.inlineData);
        if (part) {
          const rate = Number(/rate=(\d+)/.exec(part.inlineData.mimeType ?? "")?.[1] ?? 24000);
          writeFileSync(file, wav(Buffer.from(part.inlineData.data, "base64"), rate));
          return { model, file };
        }
        last = `${model}: no audio in response`;
      } else {
        last = `${model}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`;
        if (res.status === 404 || res.status === 400) break;
      }
      await sleep(3000 * (attempt + 1));
    }
  }
  throw new Error(`TTS failed: ${last}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = await speak(process.argv[2] ?? "Inclusio. A blockspace market for AI agents on Bitcoin.", path.join(here, "out", "tts-test.wav"));
  console.log(r);
}

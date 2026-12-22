// The in-browser model engine. @mlc-ai/web-llm is loaded only from a click, only in a browser,
// and never during server rendering. Weights are fetched by the library from its model host into
// this browser's cache; the cases never leave the tab.
import { DECISION_SCHEMA } from '../engine/replay.js'

/** Small prebuilt models from the library's own list. f16 variants need the shader-f16 WebGPU feature. */
export const WEBLLM_MODELS = [
  { id: 'SmolLM2-360M-Instruct-q4f16_1-MLC', name: 'SmolLM2 360M', f16: true },
  { id: 'SmolLM2-360M-Instruct-q4f32_1-MLC', name: 'SmolLM2 360M (no f16 needed)', f16: false },
  { id: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC', name: 'Qwen2.5 0.5B', f16: true },
  { id: 'Llama-3.2-1B-Instruct-q4f16_1-MLC', name: 'Llama 3.2 1B', f16: true },
  { id: 'Llama-3.2-1B-Instruct-q4f32_1-MLC', name: 'Llama 3.2 1B (no f16 needed)', f16: false },
] as const

export interface WebGpuSupport {
  ok: boolean
  f16: boolean
}
export interface WebLlmSession {
  /** One answer as text for one pair of messages. */
  ask(messages: { role: 'system' | 'user'; content: string }[]): Promise<string>
  /** Stop the answer being generated, if any. */
  stop(): void
  /** Free the model from GPU memory. */
  release(): Promise<void>
}
export interface WebLlmLib {
  /** GPU memory the library lists for a model, in MB, or null when it lists none. */
  vramMb(modelId: string): number | null
  cached(modelId: string): Promise<boolean>
  forget(modelId: string): Promise<void>
  /** Starts loading. cancel() aborts the download; ready then rejects. */
  load(
    modelId: string,
    onProgress: (fraction: number) => void
  ): { ready: Promise<WebLlmSession>; cancel(): void }
}

export async function detectWebGpu(): Promise<WebGpuSupport> {
  try {
    const gpu = (
      navigator as Navigator & {
        gpu?: { requestAdapter(): Promise<{ features: { has(name: string): boolean } } | null> }
      }
    ).gpu
    if (!gpu) return { ok: false, f16: false }
    const adapter = await gpu.requestAdapter()
    if (!adapter) return { ok: false, f16: false }
    return { ok: true, f16: adapter.features.has('shader-f16') }
  } catch {
    return { ok: false, f16: false }
  }
}

export async function loadWebLlm(): Promise<WebLlmLib> {
  if (import.meta.env.SSR) throw new Error('The in-browser model runs only in a browser.')
  const lib = await import('@mlc-ai/web-llm')
  return {
    vramMb: (modelId) =>
      lib.prebuiltAppConfig.model_list.find((m) => m.model_id === modelId)?.vram_required_MB ?? null,
    cached: (modelId) => lib.hasModelInCache(modelId),
    forget: (modelId) => lib.deleteModelAllInfoInCache(modelId),
    load: (modelId, onProgress) => {
      const engine = new lib.MLCEngine({
        logLevel: 'SILENT',
        initProgressCallback: (report) => onProgress(report.progress),
      })
      const session: WebLlmSession = {
        ask: async (messages) => {
          await engine.resetChat()
          const answer = await engine.chat.completions.create({
            messages,
            temperature: 0,
            seed: 0,
            max_tokens: 24,
            stream: false,
            response_format: { type: 'json_object', schema: JSON.stringify(DECISION_SCHEMA) },
          })
          return answer.choices[0]?.message.content ?? ''
        },
        stop: () => void engine.interruptGenerate().catch(() => {}),
        release: () => engine.unload(),
      }
      return {
        ready: engine.reload(modelId).then(
          () => session,
          async (error: unknown) => {
            await engine.unload().catch(() => {})
            throw error
          }
        ),
        // unload aborts a reload in progress, which stops the weight download
        cancel: () => void engine.unload().catch(() => {}),
      }
    },
  }
}

import { PLEASE_SAMPLING } from '../engine/stability.js'
// The in-browser model engine. @mlc-ai/web-llm is loaded only from a click, only in a browser,
// and never during server rendering. Weights are fetched by the library from its model host into
// this browser's cache; the cases never leave the tab.
import { DECISION_SCHEMA } from '../engine/replay.js'

/** Small prebuilt models from the library's own list. f16 variants need the shader-f16 WebGPU feature. */
export const WEBLLM_MODELS = [
  {
    id: 'SmolLM2-360M-Instruct-q4f16_1-MLC',
    revision: '3a622fd89e0216e8bb10c410c007c786baa8a033',
    name: 'SmolLM2 360M',
    f16: true,
  },
  {
    id: 'SmolLM2-360M-Instruct-q4f32_1-MLC',
    revision: '1e6b2ca3684e2bc8a6d39eb36e8d6cd51eb12bda',
    name: 'SmolLM2 360M (no f16 needed)',
    f16: false,
  },
  {
    id: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
    revision: '32ff081fe7e4dfe4ffb167b94c66fdf11e02b8ad',
    name: 'Qwen2.5 0.5B',
    f16: true,
  },
  {
    id: 'Llama-3.2-1B-Instruct-q4f16_1-MLC',
    revision: '2a37b0a5ecb622d51ddc2fac74de0b95872affd7',
    name: 'Llama 3.2 1B',
    f16: true,
  },
  {
    id: 'Llama-3.2-1B-Instruct-q4f32_1-MLC',
    revision: 'a949835e0f9a65335bd834db02a44cf8fae34020',
    name: 'Llama 3.2 1B (no f16 needed)',
    f16: false,
  },
] as const

export const WEBLLM_KERNELS = 'b8abdcc3cf23f1ad9ad72c865377d246961ffdc4'
export function modelRevision(id: string) {
  const model = WEBLLM_MODELS.find((m) => m.id === id)
  if (!model) throw new Error('Unknown model revision')
  return model.revision + '/web-llm@0.2.89/' + WEBLLM_KERNELS
}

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
  // Pin both the weights and WebGPU program. Cache probes and deletion must use the same URLs.
  const appConfig = {
    ...lib.prebuiltAppConfig,
    model_list: WEBLLM_MODELS.map(({ id, revision }) => {
      const row = lib.prebuiltAppConfig.model_list.find((m) => m.model_id === id)
      if (!row?.model_lib) throw new Error('Missing WebLLM model configuration')
      return {
        ...row,
        model: row.model.replace(/\/$/, '') + '/resolve/' + revision + '/',
        model_lib: row.model_lib.replace('/main/', '/' + WEBLLM_KERNELS + '/'),
      }
    }),
  }
  return {
    vramMb: (modelId) =>
      lib.prebuiltAppConfig.model_list.find((m) => m.model_id === modelId)?.vram_required_MB ?? null,
    cached: (modelId) => lib.hasModelInCache(modelId, appConfig),
    forget: (modelId) => lib.deleteModelAllInfoInCache(modelId, appConfig),
    load: (modelId, onProgress) => {
      const engine = new lib.MLCEngine({
        appConfig,
        logLevel: 'SILENT',
        initProgressCallback: (report) => onProgress(report.progress),
      })
      const session: WebLlmSession = {
        ask: async (messages) => {
          await engine.resetChat()
          const answer = await engine.chat.completions.create({
            messages,
            ...PLEASE_SAMPLING,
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

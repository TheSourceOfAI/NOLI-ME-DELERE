import { useEffect, useRef, useState } from 'react'

type RunnerProps = {
  request: unknown
  /** Reuse the file upload validator. Receipts stay on the local machine. */
  onResult: (result: unknown) => void | Promise<void>
}

async function requestDigest(json: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(json))
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function RunnerLink({ request, onResult }: RunnerProps) {
  const [origin, setOrigin] = useState('')
  const [code, setCode] = useState('')
  const [digest, setDigest] = useState('')
  const [status, setStatus] = useState('')
  const [waiting, setWaiting] = useState(false)
  const active = useRef<AbortController | null>(null)
  const body = request ? JSON.stringify(request) : ''

  useEffect(() => {
    setOrigin(window.location.origin)
    let current = true
    setDigest('')
    setStatus('')
    if (body)
      requestDigest(body)
        .then((v) => {
          if (current) setDigest(v)
        })
        .catch(() => {
          if (current) setStatus('Use HTTPS or localhost to check this request.')
        })
    return () => {
      current = false
      active.current?.abort()
    }
  }, [body])

  async function send() {
    if (active.current || !digest || !body) return
    const match = /^([1-9]\d{3,4}):([a-f0-9]{48})$/.exec(code.trim())
    if (!match || Number(match[1]) > 65535 || Number(match[1]) < 1024) {
      setStatus('Paste the five-minute code from the runner. Never paste an API key.')
      setCode('')
      return
    }
    setCode('')
    const controller = new AbortController()
    active.current = controller
    setWaiting(true)
    setStatus('Check the request hash and estimate in your terminal. Type RUN there to approve.')
    try {
      const response = await fetch('http://127.0.0.1:' + match[1] + '/run', {
        method: 'POST',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        headers: { Authorization: 'Bearer ' + match[2], 'Content-Type': 'application/json' },
        body,
        signal: controller.signal,
      })
      if (!response.ok) throw new Error('Refused')
      const result: unknown = await response.json()
      controller.signal.throwIfAborted()
      await onResult(result)
      setStatus('Runner returned. Review the imported decisions and local receipts.')
    } catch {
      setStatus(
        controller.signal.aborted
          ? 'Stopped. A call in progress may still be billed.'
          : 'Could not complete this link. Check terminal output and charges before trying again. You can also use files.'
      )
    } finally {
      setWaiting(false)
      active.current = null
    }
  }

  return (
    <details className="runner-link">
      <summary>Connect a local runner</summary>
      <p>
        <a href="/SOURCE-Runner.zip" download>
          Download runner ↓
        </a>{' '}
        · Node 24. Unzip, then run these commands from the parent of the runner folder. Set
        ORBIO_API_KEY only in that terminal.
      </p>
      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {'npm ci --prefix runner\nnode runner/source.mjs link ' + origin}
      </pre>
      <p style={{ overflowWrap: 'anywhere' }}>Request SHA-256 · {digest || 'Choose a request'}</p>
      <p>
        Review the approved fields first. The terminal will ask for confirmation before using your Orbio
        balance.
      </p>
      <label>
        One-job code
        <input
          type="password"
          autoComplete="off"
          inputMode="text"
          placeholder="Port and code, never your API key"
          disabled={waiting}
          maxLength={64}
          value={code}
          onChange={(event) => setCode(event.target.value)}
        />
      </label>
      {waiting ? (
        <button type="button" onClick={() => active.current?.abort()}>
          Cancel
        </button>
      ) : (
        <button type="button" disabled={!code || !digest} onClick={send}>
          Send to local runner
        </button>
      )}
      <p role="status">{status}</p>
    </details>
  )
}

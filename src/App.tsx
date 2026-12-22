import { useEffect, useState, useRef, Suspense, lazy } from 'react'
import { db } from './lib/cloud'
import { fresh, message, Workspace, type Desk } from './models'
import { Home } from './ui/Home'
import { Sprite, Modal, InlineError } from './ui/parts'
const Playground = lazy(() => import('./ui/Playground').then((m) => ({ default: m.Playground })))
import { VaultPage, useVault } from './ui/Vault'
const Challenges = lazy(() => import('./ui/Exchange').then((m) => ({ default: m.Challenges })))
const Observatory = lazy(() => import('./ui/Exchange').then((m) => ({ default: m.Observatory })))
const GITHUB_URL = 'https://github.com/TheSourceOfAI/NOLI-ME-DELERE'
const GITHUB_LABEL = 'NOLI ME DELERE on GitHub'
const X_URL = 'https://x.com/UseSourceIntel'
const X_LABEL = 'NOLI ME DELERE on X'

/** GitHub Primer Octicons, mark-github-24. */
function GitHubMark() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M10.226 17.284c-2.965-.36-5.054-2.493-5.054-5.256 0-1.123.404-2.336 1.078-3.144-.292-.741-.247-2.314.09-2.965.898-.112 2.111.36 2.83 1.01.853-.269 1.752-.404 2.853-.404 1.1 0 1.999.135 2.807.382.696-.629 1.932-1.1 2.83-.988.315.606.36 2.179.067 2.942.72.854 1.101 2 1.101 3.167 0 2.763-2.089 4.852-5.098 5.234.763.494 1.28 1.572 1.28 2.807v2.336c0 .674.561 1.056 1.235.786 4.066-1.55 7.255-5.615 7.255-10.646C23.5 6.188 18.334 1 11.978 1 5.62 1 .5 6.188.5 12.545c0 4.986 3.167 9.12 7.435 10.669.606.225 1.19-.18 1.19-.786V20.63a2.9 2.9 0 0 1-1.078.224c-1.483 0-2.359-.808-2.987-2.313-.247-.607-.517-.966-1.034-1.033-.27-.023-.359-.135-.359-.27 0-.27.45-.471.898-.471.652 0 1.213.404 1.797 1.235.45.651.921.943 1.483.943.561 0 .92-.202 1.437-.719.382-.381.674-.718.944-.943" />
    </svg>
  )
}

/** X brand mark. */
function XMark() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  )
}

const nav = ['Markets', 'Playground', 'Challenges', 'Vault', 'Observatory']
const current = () => location.hash.slice(1).split('/')[0] || 'markets'
function Auth({ close, account }: { close: () => void; account: string | null }) {
  const [register, setRegister] = useState(false),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState(''),
    [sent, setSent] = useState(false)
  return (
    <Modal title={account ? 'Account' : register ? 'Create account' : 'Sign in'} close={close}>
      {account ? (
        <div className="stack">
          <p>
            Signed in for this session. Signing out also locks your vault and clears the current
            workspace.
          </p>
          <button
            className="btn btn-ink"
            onClick={async () => {
              await db!.auth.signOut({ scope: 'local' })
              close()
            }}
          >
            Sign out
          </button>
        </div>
      ) : !db ? (
        <p>
          Set the public database URL and publishable key to connect your exchange. You can still run
          local challenges and encrypt records.
        </p>
      ) : sent ? (
        <p>Check your inbox to confirm your account, then sign in here.</p>
      ) : (
        <form
          className="stack"
          onSubmit={async (e) => {
            e.preventDefault()
            const fd = new FormData(e.currentTarget)
            const email = String(fd.get('email')).trim(),
              password = String(fd.get('password'))
            setBusy(true)
            setErr('')
            try {
              const { data, error } = register
                ? await db!.auth.signUp({
                    email,
                    password,
                    options: { data: { handle: fd.get('handle') }, emailRedirectTo: location.origin },
                  })
                : await db!.auth.signInWithPassword({ email, password })
              if (error) throw error
              if (!data.session) setSent(true)
              else close()
            } catch (error) {
              setErr(message(error))
            } finally {
              setBusy(false)
            }
          }}
        >
          <p>
            Use the exchange to post a challenge or submit a specialist. Your cases stay on this device.
          </p>
          {register && (
            <label className="field">
              Public handle
              <input
                className="input"
                name="handle"
                pattern="[a-z0-9_]{3,16}"
                placeholder="3–16 lowercase letters, numbers or _"
                required
              />
            </label>
          )}
          <label className="field">
            Email
            <input className="input" name="email" type="email" autoComplete="email" required />
          </label>
          <label className="field">
            Password
            <input
              className="input"
              required
              name="password"
              type="password"
              minLength={register ? 10 : 1}
              autoComplete={register ? 'new-password' : 'current-password'}
            />
          </label>
          <InlineError text={err} />
          <div className="row">
            <button className="btn btn-ink" disabled={busy}>
              {busy ? 'Working…' : register ? 'Create account' : 'Sign in'}
            </button>
            <button
              className="textbtn"
              type="button"
              onClick={() => {
                setRegister(!register)
                setErr('')
              }}
            >
              {register ? 'Use existing account' : 'Create account'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  )
}

export function App() {
  const [page, setPage] = useState(current),
    [desk, setDesk] = useState<Desk>(() => fresh()),
    [menu, setMenu] = useState(false),
    [auth, setAuth] = useState(false)
  const [account, setAccount] = useState<string | null>(null),
    [sound, setSound] = useState(false),
    [toast, setToast] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const notify = (s: string) => {
    setToast(s)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setToast(''), 6000)
  }
  const go = (p: string) => {
    location.hash = p
    setMenu(false)
    scrollTo(0, 0)
  }
  const vault = useVault(notify)
  const lock = useRef(vault.lock)
  lock.current = vault.lock
  useEffect(() => {
    const move = () => {
      setPage(current())
      setMenu(false)
      scrollTo(0, 0)
    }
    addEventListener('hashchange', move)
    const watch = db?.auth.onAuthStateChange((event, session) => {
      setAccount(session?.user.id ?? null)
      if (event === 'SIGNED_OUT') {
        lock.current()
        setDesk(fresh())
        go('markets')
      }
    })
    return () => {
      removeEventListener('hashchange', move)
      watch?.data.subscription.unsubscribe()
    }
  }, [])
  useEffect(() => {
    document.title = 'NOLI · ' + (nav.find((v) => v.toLowerCase() === page) ?? 'Markets')
  }, [page])
  const audio = useRef<AudioContext | null>(null)
  function beep() {
    const context = (audio.current ??= new AudioContext())
    if (context.state === 'suspended') void context.resume()
    const osc = context.createOscillator(),
      gain = context.createGain(),
      now = context.currentTime
    osc.type = 'square'
    osc.frequency.value = 622
    osc.frequency.setValueAtTime(930, now + 0.042)
    gain.gain.setValueAtTime(0.035, now)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.09)
    osc.connect(gain)
    gain.connect(context.destination)
    osc.start()
    osc.stop(now + 0.1)
  }
  const links = nav.map((n) => (
    <a
      key={n}
      href={'#' + n.toLowerCase()}
      data-status={page === n.toLowerCase() ? 'active' : ''}
      aria-current={page === n.toLowerCase() ? 'page' : undefined}
      onClick={() => {
        setMenu(false)
        scrollTo(0, 0)
      }}
    >
      {n}
    </a>
  ))
  return (
    <Workspace.Provider
      value={{ desk, setDesk, go, account, notify, signIn: () => setAuth(true), save: vault.save }}
    >
      <div
        onClick={(e) => {
          if (sound && (e.target as HTMLElement).closest('a,button')) beep()
        }}
      >
        <a
          className="skip"
          href="#content"
          onClick={(e) => {
            e.preventDefault()
            document.getElementById('content')?.focus()
          }}
        >
          Skip to content
        </a>
        <header className="mast">
          <div className="page mast-in">
            <a className="brand" aria-label="NOLI home" href="#markets" onClick={() => scrollTo(0, 0)}>
              <span className="pine-mark">
                <Sprite name="tape" size={36} />
              </span>
              <span className="brand-word">
                NOLI<span className="long-name"> ME DELERE</span>
              </span>
            </a>
            <nav className="nav" aria-label="Main">
              {links}
            </nav>
            <div className="mast-tools">
              <a
                className="bare social"
                href={GITHUB_URL}
                aria-label={GITHUB_LABEL}
                target="_blank"
                rel="noopener noreferrer"
              >
                <GitHubMark />
              </a>
              <a
                className="bare social"
                href={X_URL}
                aria-label={X_LABEL}
                target="_blank"
                rel="noopener noreferrer"
              >
                <XMark />
              </a>
              <button
                className="bare"
                aria-label={sound ? 'Mute sound' : 'Enable sound'}
                aria-pressed={sound}
                onClick={() => {
                  if (!sound) beep()
                  setSound(!sound)
                }}
              >
                <Sprite name={sound ? 'sound' : 'mute'} size={19} />
              </button>
              <button className="btn btn-flat sign" onClick={() => setAuth(true)}>
                {account ? 'Account' : 'Sign in'}
                <span>↗</span>
              </button>
              <button
                aria-label="Menu"
                className="bare mast-menu"
                aria-expanded={menu}
                onClick={() => setMenu(!menu)}
              >
                <Sprite name={menu ? 'cross' : 'menu'} />
              </button>
            </div>
          </div>
          {menu && <nav className="drawer">{links}</nav>}
        </header>
        <main className="page" id="content" tabIndex={-1}>
          <Suspense fallback={<p role="status">Opening…</p>}>
            {page === 'playground' ? (
              <Playground />
            ) : page === 'challenges' ? (
              <Challenges />
            ) : page === 'vault' ? (
              <VaultPage store={vault} />
            ) : page === 'observatory' ? (
              <Observatory />
            ) : (
              <Home />
            )}
          </Suspense>
        </main>
        <footer className="page">
          <div className="end">
            <span>
              <Sprite name="tape" size={22} /> NOLI / 01
            </span>
            <a href="#vault">ML-KEM-768 vault</a>
            <a href="#observatory">Market activity ↗</a>
          </div>
        </footer>
        {toast && (
          <button role="status" className="notice" onClick={() => setToast('')}>
            {toast}
          </button>
        )}
        {auth && <Auth account={account} close={() => setAuth(false)} />}
      </div>
    </Workspace.Provider>
  )
}

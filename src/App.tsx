import { useEffect, useState, useRef, Suspense, lazy } from 'react'
import { db } from './lib/cloud'
import { fresh, message, Workspace, type Desk } from './models'
import { Home } from './ui/Home'
import { Sprite, Modal, InlineError } from './ui/parts'
const Playground = lazy(() => import('./ui/Playground').then((m) => ({ default: m.Playground })))
import { VaultPage, useVault } from './ui/Vault'
const Challenges = lazy(() => import('./ui/Exchange').then((m) => ({ default: m.Challenges })))
const Observatory = lazy(() => import('./ui/Exchange').then((m) => ({ default: m.Observatory })))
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
    document.title = 'SOURCE · ' + (nav.find((v) => v.toLowerCase() === page) ?? 'Markets')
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
            <a
              className="brand"
              aria-label="SOURCE home"
              href="#markets"
              onClick={() => scrollTo(0, 0)}
            >
              <span className="pine-mark">
                <Sprite name="pine" size={36} />
              </span>
              <span className="brand-word">SOURCE</span>
            </a>
            <nav className="nav" aria-label="Main">
              {links}
            </nav>
            <div className="mast-tools">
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
              <Sprite name="pine" size={22} /> SOURCE / 01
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

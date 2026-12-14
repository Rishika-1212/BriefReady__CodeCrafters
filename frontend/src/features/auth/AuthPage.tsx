import { useState, type FormEvent } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Briefcase, CheckCircle2, Eye, EyeOff, Info, LogIn, Mail, ShieldCheck, UserRound, Zap } from 'lucide-react';
import { AuthRateLimitError, useAuth } from '../../context/AuthContext';
import { cn, errorMessage } from '../../lib/utils';
import { AuthArt, LeafLogo } from '../../components/Illustrations';
import { Button, Field, Segmented } from '../../components/ui/primitives';
import type { Role } from '../../types';

const ROLES: Array<{ value: Role; title: string; body: string; icon: typeof Briefcase }> = [
  { value: 'client', title: 'Client', body: 'I have work that needs doing', icon: Briefcase },
  { value: 'freelancer', title: 'Freelancer', body: 'I want to find verified projects', icon: UserRound },
  { value: 'admin', title: 'Admin', body: 'I moderate platform disputes', icon: ShieldCheck },
];

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden>
      <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5a5.6 5.6 0 0 1-2.4 3.7v3h3.9c2.3-2.1 3.5-5.2 3.5-8.9z" />
      <path fill="#34A853" d="M12 24c3.2 0 6-1.1 7.9-2.9l-3.9-3c-1.1.7-2.5 1.2-4 1.2-3.1 0-5.7-2.1-6.6-4.9H1.4v3.1A12 12 0 0 0 12 24z" />
      <path fill="#FBBC05" d="M5.4 14.4a7.2 7.2 0 0 1 0-4.8V6.5H1.4a12 12 0 0 0 0 10.9l4-3z" />
      <path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.5 1.8l3.4-3.4A12 12 0 0 0 1.4 6.5l4 3.1C6.3 6.9 8.9 4.8 12 4.8z" />
    </svg>
  );
}

export default function AuthPage() {
  const { user, loading, signInWithEmail, signInAsAdmin, signUpWithEmail, signInWithGoogle, continueAsGuest } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from ?? '/';

  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [role, setRole] = useState<Role>('client');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState<'email' | 'google' | 'guest' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Client-side backoff after repeated failed logins (UX only; Supabase Auth enforces the real per-IP limits).
  const [failedLogins, setFailedLogins] = useState(0);
  const [lockedUntil, setLockedUntil] = useState(0);

  const isAdminLogin = role === 'admin';

  // Hold the redirect while a sign-in is in flight so the admin role check can finish first.
  if (!loading && user && busy === null) return <Navigate to={from} replace />;

  const selectRole = (next: Role) => {
    setRole(next);
    setError(null);
    setNotice(null);
    if (next === 'admin') setMode('login');
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!isAdminLogin && mode === 'signup' && name.trim().length < 2) return setError('Tell us your name.');
    if (!/^\S+@\S+\.\S+$/.test(email)) return setError('Enter a valid email address.');
    if (password.length < 6) return setError('Use a password of at least 6 characters.');
    const isLogin = isAdminLogin || mode === 'login';
    const waitSecs = Math.ceil((lockedUntil - Date.now()) / 1000);
    if (isLogin && waitSecs > 0) {
      return setError(`Too many failed attempts. Please wait ${waitSecs} seconds before trying again.`);
    }
    setBusy('email');
    try {
      if (isAdminLogin) {
        await signInAsAdmin(email, password);
        navigate('/admin/disputes', { replace: true });
      } else if (mode === 'signup') {
        const res = await signUpWithEmail({ email, password, name: name.trim(), role });
        if (res.needsConfirmation) {
          setNotice('Almost there. Check your inbox and confirm your email, then log in.');
          setMode('login');
        } else navigate(role === 'freelancer' ? '/onboarding' : from, { replace: true });
      } else {
        await signInWithEmail(email, password);
        navigate(from, { replace: true });
      }
      setFailedLogins(0);
    } catch (err) {
      setError(errorMessage(err));
      if (isLogin) {
        const failures = failedLogins + 1;
        setFailedLogins(failures);
        // 3rd failure -> 15 s, then doubling up to 5 minutes; Supabase's own 429 -> at least 60 s.
        let lockSecs = failures >= 3 ? Math.min(300, 15 * 2 ** (failures - 3)) : 0;
        if (err instanceof AuthRateLimitError) lockSecs = Math.max(lockSecs, 60);
        if (lockSecs > 0) setLockedUntil(Date.now() + lockSecs * 1000);
      }
    } finally {
      setBusy(null);
    }
  };

  const google = async () => {
    setError(null);
    setBusy('google');
    try {
      await signInWithGoogle(role);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(null);
    }
  };

  const guest = async () => {
    setError(null);
    setBusy('guest');
    try {
      await continueAsGuest(role);
      navigate(from, { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="grid h-screen overflow-hidden bg-canvas lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <aside className="relative hidden overflow-hidden bg-forest text-white lg:flex lg:flex-col lg:justify-between lg:p-12">
        <AuthArt className="pointer-events-none absolute -right-16 top-10 h-[460px] w-[460px] opacity-90" />
        <div className="relative flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-canvas"><LeafLogo className="h-6 w-6" /></span>
          <span className="text-xl font-bold tracking-tight">BriefReady</span>
        </div>
        <div className="relative max-w-md">
          <h1 className="font-display text-[52px] font-bold leading-[1.05] tracking-tight">Clarity before commitment.</h1>
          <p className="mt-5 text-lg leading-relaxed text-white/75">From vague requests to verified briefs, matched freelancers and scope-guarded delivery.</p>
          <ul className="mt-8 space-y-3 text-[15px]">
            {['See what is confirmed, unclear and missing', 'Get matched on transparent, explainable scores', 'Deliverable-linked milestones, guarded against scope creep'].map((t) => (
              <li key={t} className="flex items-center gap-3"><CheckCircle2 className="h-5 w-5 shrink-0 text-[#9FD0AE]" /> {t}</li>
            ))}
          </ul>
        </div>
        <p className="relative text-sm text-white/50">© BriefReady</p>
      </aside>

      <main className="flex items-center justify-center overflow-y-auto px-5 py-6 sm:px-10">
        <div className="w-full max-w-[440px]">
          <div className="mb-4 flex items-center gap-2.5 lg:hidden">
            <LeafLogo />
            <span className="text-xl font-bold tracking-tight">BriefReady</span>
          </div>

          <h2 className="font-display text-[30px] font-semibold leading-tight text-forest">{isAdminLogin ? 'Admin sign in' : mode === 'login' ? 'Welcome back' : 'Create your account'}</h2>
          <p className="mt-1 text-sm text-muted">{isAdminLogin ? 'Restricted to platform administrators.' : mode === 'login' ? 'Log in to pick up where you left off.' : 'It takes under a minute.'}</p>

          {!isAdminLogin && (
            <div className="mt-4 flex gap-2.5 rounded-xl border border-[#F0DDB8] bg-[#FBF0DC] p-3 text-[13px] leading-relaxed text-[#7A4A08]">
              <Info className="mt-0.5 h-4 w-4 shrink-0" />
              <p>Guest sessions need no sign-in. Demo changes stay in this tab and clear when it closes.</p>
            </div>
          )}

          <div className="mt-4">
            <span className="label">I’m joining as</span>
            <div className="grid grid-cols-3 gap-2 sm:gap-2.5">
              {ROLES.map((r) => (
                <button
                  key={r.value}
                  type="button"
                  onClick={() => selectRole(r.value)}
                  aria-pressed={role === r.value}
                  className={cn('rounded-2xl border p-3 text-left transition-all', role === r.value ? 'border-forest bg-forest-mist ring-2 ring-forest/20' : 'border-line bg-white/70 hover:border-forest/40')}
                >
                  <r.icon className={cn('h-4 w-4', role === r.value ? 'text-forest' : 'text-muted')} />
                  <p className="mt-1.5 text-sm font-bold">{r.title}</p>
                  <p className="text-[11px] leading-snug text-muted sm:text-xs">{r.body}</p>
                </button>
              ))}
            </div>
          </div>

          {!isAdminLogin && (
            <div className="mt-4">
              <Segmented
                value={mode}
                onChange={(m) => { setMode(m); setError(null); setNotice(null); }}
                label="Log in or sign up"
                options={[{ value: 'login', label: 'Log in' }, { value: 'signup', label: 'Sign up' }]}
              />
            </div>
          )}

          <form onSubmit={(e) => void submit(e)} className="mt-3 space-y-3" noValidate>
            {!isAdminLogin && mode === 'signup' && (
              <Field label="Full name">
                <input className="field" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Asha Patil" />
              </Field>
            )}
            <Field label="Email">
              <input className="field" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" />
            </Field>
            <Field label="Password">
              <div className="relative">
                <input className="field pr-11" type={showPassword ? 'text' : 'password'} autoComplete={isAdminLogin || mode === 'login' ? 'current-password' : 'new-password'} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="At least 6 characters" />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  title={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-muted-soft hover:bg-black/5 hover:text-ink"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </Field>

            {error && <p className="rounded-lg bg-blush px-3.5 py-2.5 text-sm font-medium text-bad" role="alert">{error}</p>}
            {notice && <p className="rounded-lg bg-forest-mist px-3.5 py-2.5 text-sm font-medium text-forest" role="status">{notice}</p>}

            <Button type="submit" size="lg" className="w-full" loading={busy === 'email'} disabled={busy !== null} icon={isAdminLogin ? <LogIn className="h-4 w-4" /> : <Mail className="h-4 w-4" />}>
              {isAdminLogin ? 'Log in' : mode === 'login' ? 'Log in with email' : 'Create account'}
            </Button>
          </form>

          {!isAdminLogin && (
            <>
              <div className="my-3.5 flex items-center gap-3 text-xs text-muted-soft"><span className="h-px flex-1 bg-line" /> or <span className="h-px flex-1 bg-line" /></div>

              <div className="space-y-2.5">
                <Button variant="secondary" size="md" className="w-full" loading={busy === 'google'} disabled={busy !== null} icon={<GoogleMark />} onClick={() => void google()}>
                  Continue with Google
                </Button>
                <Button variant="soft" size="md" className="w-full" loading={busy === 'guest'} disabled={busy !== null} icon={<Zap className="h-4 w-4" />} onClick={() => void guest()}>
                  Continue as Guest
                </Button>
              </div>
              <p className="mt-2.5 text-center text-xs text-muted-soft">Guest mode skips sign-up so you can try everything right away.</p>
            </>
          )}
        </div>
      </main>
    </div>
  );
}

import { useEffect, useState, type ReactNode } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, CheckCircle2, Plus, Trash2 } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../lib/api';
import { SKILL_OPTIONS } from '../../lib/analysis';
import { EMPTY_FREELANCER_PROFILE, PREFERENCE_AREAS, cleanPhone, safeUrl, validPhone } from '../../lib/profileOptions';
import { cn, errorMessage } from '../../lib/utils';
import { LeafLogo } from '../../components/Illustrations';
import { Button, Card, Field, LoadingBlock } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';
import type { FreelancerProfile } from '../../types';

const STEPS = ['Your interests', 'About you', 'Your resume'] as const;

function Repeater<T>({ title, hint, items, onChange, blank, render, addLabel }: {
  title: string;
  hint?: string;
  items: T[];
  onChange: (next: T[]) => void;
  blank: T;
  render: (item: T, set: (patch: Partial<T>) => void) => ReactNode;
  addLabel: string;
}) {
  return (
    <section className="mt-6">
      <h3 className="font-sans text-base font-bold">{title}</h3>
      {hint && <p className="text-xs text-muted">{hint}</p>}
      <div className="mt-2 space-y-3">
        {items.map((item, i) => (
          <div key={i} className="rounded-xl border border-line bg-white/70 p-3">
            <div className="grid gap-3 sm:grid-cols-2">{render(item, (patch) => onChange(items.map((x, j) => (j === i ? { ...x, ...patch } : x))))}</div>
            <button type="button" className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-bad" onClick={() => onChange(items.filter((_, j) => j !== i))}>
              <Trash2 className="h-3.5 w-3.5" /> Remove
            </button>
          </div>
        ))}
      </div>
      <Button type="button" size="sm" variant="secondary" className="mt-2" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => onChange([...items, { ...blank }])}>
        {addLabel}
      </Button>
    </section>
  );
}

const input = (value: string, onChange: (v: string) => void, placeholder = '', max = 160) => (
  <input className="field" value={value} maxLength={max} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
);

export default function ProfileWizard() {
  const { user, loading, viewRole } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [params] = useSearchParams();
  const editing = params.get('edit') === '1';
  const [step, setStep] = useState(0);
  const [p, setP] = useState<FreelancerProfile | null>(null);
  const [skillInput, setSkillInput] = useState('');
  const [errors, setErrors] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!user || viewRole !== 'freelancer') return;
    void api.profile.get().then((saved) => setP({ ...EMPTY_FREELANCER_PROFILE, ...saved, display_name: saved.display_name || user.name, contact_email: saved.contact_email || user.email || '' }))
      .catch(() => setP({ ...EMPTY_FREELANCER_PROFILE, display_name: user.name, contact_email: user.email ?? '' }));
  }, [user, viewRole]);

  if (!loading && !user) return <Navigate to="/login" replace />;
  if (!loading && user && viewRole !== 'freelancer') return <Navigate to="/" replace />;
  if (!p) return <LoadingBlock />;

  const set = (patch: Partial<FreelancerProfile>) => setP({ ...p, ...patch });
  const toggleArea = (a: string) => set({ categories: p.categories.includes(a) ? p.categories.filter((x) => x !== a) : [...p.categories, a] });
  const addSkill = (raw: string) => {
    const v = raw.trim();
    if (v && !p.skills.some((s) => s.toLowerCase() === v.toLowerCase())) set({ skills: [...p.skills, v].slice(0, 25) });
    setSkillInput('');
  };

  const validate = (s: number): string | null => {
    if (s === 0 && p.categories.length === 0) return 'Pick at least one area you work in.';
    if (s === 1) {
      if (p.display_name.trim().length < 2) return 'Add your full name.';
      if (!validPhone(p.phone)) return 'Enter a phone number with digits only (7 to 15), with an optional + at the start.';
      if (!/^\S+@\S+\.\S+$/.test(p.contact_email)) return 'Add a valid contact email.';
      if (p.headline.trim().length < 3) return 'Add a one-line headline, for example "Full-stack developer for small business sites".';
      if (p.skills.length === 0) return 'Add at least one skill.';
    }
    if (s === 2) {
      const links = [p.portfolio_url, p.github_url, ...p.certificates.map((c) => c.link), ...p.project_links.map((x) => x.url)].filter((x) => x && x.trim());
      if (links.some((l) => !safeUrl(l))) return 'Links must start with http:// or https://';
    }
    return null;
  };

  const next = () => {
    const e = validate(step);
    setErrors(e);
    if (!e) setStep(step + 1);
  };

  const finish = async () => {
    const e = validate(2) ?? validate(1) ?? validate(0);
    setErrors(e);
    if (e) return;
    setBusy(true);
    try {
      const clean = (list: Array<Record<string, string>>) => list.filter((x) => Object.values(x).some((v) => v.trim()));
      await api.profile.save({
        ...p,
        education: clean(p.education as never) as never,
        experience: clean(p.experience as never) as never,
        extracurricular: clean(p.extracurricular as never) as never,
        certificates: clean(p.certificates as never) as never,
        project_links: clean(p.project_links as never) as never,
        portfolio_url: p.portfolio_url?.trim() || null,
        github_url: p.github_url?.trim() || null,
        complete: true,
      });
      toast.success(editing ? 'Profile updated.' : 'Your account is ready. Welcome to BriefReady!');
      navigate(editing ? '/settings' : '/', { replace: true });
    } catch (err) {
      setErrors(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-canvas px-5 py-8">
      <div className="mx-auto max-w-[760px]">
        <div className="flex items-center gap-2.5"><LeafLogo /><span className="text-xl font-bold tracking-tight">BriefReady</span></div>
        <h1 className="mt-5 font-display text-[34px] font-semibold leading-tight text-forest">{editing ? 'Edit your profile' : 'Set up your freelancer profile'}</h1>
        <p className="mt-1 text-sm text-muted">Clients see this when they look at your name. No resume upload is needed; just fill in the details below.</p>

        <ol className="mt-5 flex gap-2" aria-label="Progress">
          {STEPS.map((label, i) => (
            <li key={label} className={cn('flex-1 rounded-xl border px-3 py-2 text-xs font-semibold', i === step ? 'border-forest bg-forest-mist text-forest' : i < step ? 'border-line bg-white text-forest' : 'border-line bg-white/60 text-muted')}>
              {i < step ? <CheckCircle2 className="mr-1 inline h-3.5 w-3.5" /> : `${i + 1}. `}{label}
            </li>
          ))}
        </ol>

        <Card className="mt-4 p-6">
          {step === 0 && (
            <>
              <h2 className="font-sans text-lg font-bold">What kind of work do you want?</h2>
              <p className="text-sm text-muted">Pick every area that fits. We use this to show you the right projects.</p>
              <div className="mt-4 flex flex-wrap gap-2">
                {PREFERENCE_AREAS.map((a) => (
                  <button key={a} type="button" aria-pressed={p.categories.includes(a)} onClick={() => toggleArea(a)}
                    className={cn('rounded-full border px-3.5 py-1.5 text-sm font-semibold transition-colors', p.categories.includes(a) ? 'border-forest bg-forest text-white' : 'border-line bg-white text-muted hover:border-forest hover:text-forest')}>
                    {a}
                  </button>
                ))}
              </div>
            </>
          )}

          {step === 1 && (
            <div className="grid gap-4 sm:grid-cols-2">
              <h2 className="font-sans text-lg font-bold sm:col-span-2">About you</h2>
              <Field label="Full name">{input(p.display_name, (v) => set({ display_name: v }), '', 80)}</Field>
              <Field label="Phone number"><input className="field" type="tel" inputMode="tel" value={p.phone} maxLength={16} placeholder="+919876543210" onChange={(e) => set({ phone: cleanPhone(e.target.value) })} /></Field>
              <Field label="Contact email">{input(p.contact_email, (v) => set({ contact_email: v }), 'you@example.com', 120)}</Field>
              <Field label="Location">{input(p.location, (v) => set({ location: v }), 'Pune, India', 80)}</Field>
              <div className="sm:col-span-2"><Field label="Headline">{input(p.headline, (v) => set({ headline: v }), 'Full-stack developer for small business sites', 140)}</Field></div>
              <div className="sm:col-span-2"><Field label="About you"><textarea className="field min-h-[90px]" maxLength={1500} value={p.bio} onChange={(e) => set({ bio: e.target.value })} placeholder="A few lines on what you do best." /></Field></div>
              <div className="sm:col-span-2">
                <Field label="Skills" hint="Press Enter to add each one.">
                  <div className="rounded-xl border border-line bg-white p-2">
                    <div className="flex flex-wrap gap-1.5">
                      {p.skills.map((s) => (
                        <button key={s} type="button" aria-label={`Remove ${s}`} onClick={() => set({ skills: p.skills.filter((x) => x !== s) })} className="rounded-full bg-forest/10 px-2.5 py-1 text-xs font-semibold text-forest">{s} ×</button>
                      ))}
                      <input className="min-w-[140px] flex-1 bg-transparent px-1 text-sm outline-none" list="wizard-skills" value={skillInput} placeholder="Add a skill"
                        onChange={(e) => setSkillInput(e.target.value)} onBlur={() => addSkill(skillInput)}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addSkill(skillInput); } }} />
                      <datalist id="wizard-skills">{SKILL_OPTIONS.map((s) => <option key={s} value={s} />)}</datalist>
                    </div>
                  </div>
                </Field>
              </div>
              <Field label="Minimum project budget (₹)"><input className="field" type="number" min={0} value={p.min_project_budget || ''} onChange={(e) => set({ min_project_budget: Number(e.target.value) || 0 })} /></Field>
              <Field label="Availability">
                <select className="field" value={p.availability} onChange={(e) => set({ availability: e.target.value as FreelancerProfile['availability'] })}>
                  <option value="available">Available now</option>
                  <option value="part_time">Part-time</option>
                  <option value="busy">Busy (hidden from search)</option>
                </select>
              </Field>
            </div>
          )}

          {step === 2 && (
            <>
              <h2 className="font-sans text-lg font-bold">Your resume details</h2>
              <p className="text-sm text-muted">Everything here is optional, but a fuller profile gets more invitations.</p>
              <Repeater title="Education" items={p.education} onChange={(education) => set({ education })} blank={{ institution: '', degree: '', years: '', details: '' }} addLabel="Add education"
                render={(e, s) => (<>
                  <Field label="School or college">{input(e.institution, (v) => s({ institution: v }))}</Field>
                  <Field label="Degree or course">{input(e.degree, (v) => s({ degree: v }))}</Field>
                  <Field label="Years">{input(e.years, (v) => s({ years: v }), '2019 to 2023', 40)}</Field>
                  <Field label="Details">{input(e.details, (v) => s({ details: v }), 'Grade, subjects, honours', 1000)}</Field>
                </>)} />
              <Repeater title="Work experience" items={p.experience} onChange={(experience) => set({ experience })} blank={{ company: '', role: '', period: '', details: '' }} addLabel="Add experience"
                render={(e, s) => (<>
                  <Field label="Company or client">{input(e.company, (v) => s({ company: v }))}</Field>
                  <Field label="Your role">{input(e.role, (v) => s({ role: v }))}</Field>
                  <Field label="Period">{input(e.period, (v) => s({ period: v }), 'Jun 2022 to Aug 2024', 60)}</Field>
                  <Field label="What you did">{input(e.details, (v) => s({ details: v }), '', 1000)}</Field>
                </>)} />
              <Repeater title="Extracurricular activities" items={p.extracurricular} onChange={(extracurricular) => set({ extracurricular })} blank={{ title: '', details: '' }} addLabel="Add activity"
                render={(e, s) => (<>
                  <Field label="Activity">{input(e.title, (v) => s({ title: v }), 'Hackathon winner, club lead…')}</Field>
                  <Field label="Details">{input(e.details, (v) => s({ details: v }), '', 1000)}</Field>
                </>)} />
              <Repeater title="Training and certificates" hint="Paste the link to each certificate." items={p.certificates} onChange={(certificates) => set({ certificates })} blank={{ title: '', link: '' }} addLabel="Add certificate"
                render={(e, s) => (<>
                  <Field label="Course or certificate">{input(e.title, (v) => s({ title: v }))}</Field>
                  <Field label="Link">{input(e.link, (v) => s({ link: v }), 'https://…', 300)}</Field>
                </>)} />
              <Repeater title="Personal projects" hint="GitHub repositories or hosted links." items={p.project_links} onChange={(project_links) => set({ project_links })} blank={{ title: '', url: '' }} addLabel="Add project"
                render={(e, s) => (<>
                  <Field label="Project name">{input(e.title, (v) => s({ title: v }))}</Field>
                  <Field label="GitHub or live link">{input(e.url, (v) => s({ url: v }), 'https://…', 300)}</Field>
                </>)} />
              <div className="mt-6 grid gap-4 sm:grid-cols-2">
                <Field label="Portfolio link (optional)">{input(p.portfolio_url ?? '', (v) => set({ portfolio_url: v }), 'https://…', 300)}</Field>
                <Field label="GitHub profile (optional)">{input(p.github_url ?? '', (v) => set({ github_url: v }), 'https://github.com/…', 300)}</Field>
              </div>
            </>
          )}

          {errors && <p role="alert" className="mt-4 rounded-lg bg-blush px-3.5 py-2.5 text-sm font-medium text-bad">{errors}</p>}

          <div className="mt-6 flex items-center justify-between">
            <Button variant="ghost" icon={<ArrowLeft className="h-4 w-4" />} disabled={step === 0 || busy} onClick={() => { setErrors(null); setStep(step - 1); }}>Back</Button>
            {step < STEPS.length - 1 ? (
              <Button onClick={next} icon={<ArrowRight className="h-4 w-4" />}>Continue</Button>
            ) : (
              <Button loading={busy} onClick={() => void finish()}>{editing ? 'Save profile' : 'Create my account'}</Button>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}

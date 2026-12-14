import { useEffect, useState, type ReactNode } from 'react';
import { ExternalLink, Github, Globe, Mail, MapPin, Phone } from 'lucide-react';
import { api } from '../../lib/api';
import { safeUrl } from '../../lib/profileOptions';
import { errorMessage, formatINR } from '../../lib/utils';
import { Avatar, ErrorNotice, LoadingBlock, Pill } from '../../components/ui/primitives';
import { Modal } from '../../components/ui/overlays';
import type { PublicFreelancerProfile } from '../../types';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-5">
      <h3 className="text-xs font-bold uppercase tracking-wide text-muted">{title}</h3>
      <div className="mt-2 space-y-2.5">{children}</div>
    </section>
  );
}

function Link({ href, children }: { href?: string | null; children: ReactNode }) {
  const url = safeUrl(href);
  if (!url) return <span>{children}</span>;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold text-forest underline-offset-2 hover:underline">
      {children} <ExternalLink className="h-3 w-3" />
    </a>
  );
}

/** Everything a freelancer entered at sign-up. Shown to clients, and to the freelancer in Settings. */
export function ProfileDetails({ p }: { p: PublicFreelancerProfile }) {
  return (
    <div>
          <div className="flex items-center gap-3">
            <Avatar name={p.name} size={52} />
            <div className="min-w-0">
              <p className="font-sans text-lg font-bold">{p.name}</p>
              <p className="text-sm text-muted">{p.headline || 'No headline yet'}</p>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
                {p.location && <span className="inline-flex items-center gap-1"><MapPin className="h-3.5 w-3.5" />{p.location}</span>}
                {p.min_project_budget > 0 && <span>Min {formatINR(p.min_project_budget)}</span>}
                <Pill tone={p.availability === 'available' ? 'green' : p.availability === 'part_time' ? 'amber' : 'neutral'}>
                  {p.availability === 'available' ? 'Available now' : p.availability === 'part_time' ? 'Part-time' : 'Busy'}
                </Pill>
              </div>
            </div>
          </div>

          {p.bio && <p className="mt-4 text-sm leading-relaxed">{p.bio}</p>}

          {p.contact_hidden && (
            <Section title="Contact">
              <p className="text-sm text-muted">Phone and email are shared once a proposal is confirmed and your project starts.</p>
            </Section>
          )}
          {(p.phone || p.contact_email) && (
            <Section title="Contact">
              <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
                {p.phone && <span className="inline-flex items-center gap-1.5"><Phone className="h-3.5 w-3.5 text-muted" />{p.phone}</span>}
                {p.contact_email && <span className="inline-flex items-center gap-1.5"><Mail className="h-3.5 w-3.5 text-muted" />{p.contact_email}</span>}
              </div>
            </Section>
          )}

          {p.categories.length > 0 && <Section title="Works in"><div className="flex flex-wrap gap-1.5">{p.categories.map((c) => <Pill key={c} tone="green">{c}</Pill>)}</div></Section>}
          {p.skills.length > 0 && <Section title="Skills"><div className="flex flex-wrap gap-1.5">{p.skills.map((s) => <Pill key={s} tone="neutral">{s}</Pill>)}</div></Section>}

          {p.experience.length > 0 && (
            <Section title="Work experience">
              {p.experience.map((e, i) => (
                <div key={i} className="text-sm"><p className="font-semibold">{[e.role, e.company].filter(Boolean).join(' at ')}{e.period && <span className="ml-2 text-xs font-normal text-muted">{e.period}</span>}</p>{e.details && <p className="text-muted">{e.details}</p>}</div>
              ))}
            </Section>
          )}
          {p.education.length > 0 && (
            <Section title="Education">
              {p.education.map((e, i) => (
                <div key={i} className="text-sm"><p className="font-semibold">{[e.degree, e.institution].filter(Boolean).join(', ')}{e.years && <span className="ml-2 text-xs font-normal text-muted">{e.years}</span>}</p>{e.details && <p className="text-muted">{e.details}</p>}</div>
              ))}
            </Section>
          )}
          {p.extracurricular.length > 0 && (
            <Section title="Extracurricular activities">
              {p.extracurricular.map((e, i) => (<div key={i} className="text-sm"><p className="font-semibold">{e.title}</p>{e.details && <p className="text-muted">{e.details}</p>}</div>))}
            </Section>
          )}
          {p.certificates.length > 0 && (
            <Section title="Training and certificates">
              {p.certificates.map((c, i) => (<p key={i} className="text-sm"><Link href={c.link}>{c.title || c.link}</Link></p>))}
            </Section>
          )}
          {p.project_links.length > 0 && (
            <Section title="Personal projects">
              {p.project_links.map((c, i) => (<p key={i} className="text-sm"><Link href={c.url}>{c.title || c.url}</Link></p>))}
            </Section>
          )}
          {(safeUrl(p.portfolio_url) || safeUrl(p.github_url)) && (
            <Section title="Links">
              <div className="flex flex-wrap gap-4 text-sm">
                {safeUrl(p.portfolio_url) && <span className="inline-flex items-center gap-1.5"><Globe className="h-3.5 w-3.5 text-muted" /><Link href={p.portfolio_url}>Portfolio</Link></span>}
                {safeUrl(p.github_url) && <span className="inline-flex items-center gap-1.5"><Github className="h-3.5 w-3.5 text-muted" /><Link href={p.github_url}>GitHub</Link></span>}
              </div>
            </Section>
          )}
    </div>
  );
}

/** What a client sees when they open a freelancer. */
export function FreelancerProfileModal({ freelancerId, onClose }: { freelancerId: string | null; onClose: () => void }) {
  const [p, setP] = useState<PublicFreelancerProfile | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setP(null);
    setError(null);
    if (!freelancerId) return;
    let alive = true;
    api.profile.of(freelancerId).then((d) => alive && setP(d)).catch((e) => alive && setError(errorMessage(e)));
    return () => {
      alive = false;
    };
  }, [freelancerId]);

  return (
    <Modal open={Boolean(freelancerId)} onClose={onClose} title={p?.name ?? 'Freelancer profile'} size="lg">
      {error && <ErrorNotice message={error} />}
      {!p && !error && <LoadingBlock label="Loading profile…" />}
      {p && (
        <ProfileDetails p={p} />
      )}
    </Modal>
  );
}

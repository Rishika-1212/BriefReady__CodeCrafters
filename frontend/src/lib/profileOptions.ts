export const PREFERENCE_AREAS = [
  'Web Development', 'Software Development', 'Programming', 'Information Technology', 'AI / ML', 'Data & Analytics',
  'Mobile Apps', 'UI / UX Design', 'Graphic Design', 'Video Editing', 'Content Writing', 'Social Media Marketing',
  'Digital Marketing', 'Project Management', 'Finance & Accounting', 'HR & Recruiting', 'Mechanical Engineering',
  'Hardware & Electronics', 'Other',
];

export function safeUrl(u?: string | null): string | null {
  const v = (u ?? '').trim();
  return /^https?:\/\/\S+$/i.test(v) ? v : null;
}

/** Phone numbers are digits with an optional leading +. Everything else is dropped as the person types. */
export function cleanPhone(raw: string): string {
  const plus = raw.trim().startsWith('+') ? '+' : '';
  return plus + raw.replace(/\D/g, '').slice(0, 15);
}

export function validPhone(v: string): boolean {
  return /^\+?[0-9]{7,15}$/.test(v.trim());
}

export const EMPTY_FREELANCER_PROFILE = {
  display_name: '', headline: '', bio: '', skills: [] as string[], min_project_budget: 0, availability: 'available' as const,
  location: '', portfolio_url: '', github_url: '', categories: [] as string[], phone: '', contact_email: '',
  education: [], experience: [], extracurricular: [], certificates: [], project_links: [], onboarded: false,
};

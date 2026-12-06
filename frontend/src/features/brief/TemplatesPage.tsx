import { useNavigate } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { Button, Card, Pill } from '../../components/ui/primitives';
import { TEMPLATES } from './examples';

export default function TemplatesPage() {
  const navigate = useNavigate();
  return (
    <div className="mx-auto max-w-[1100px] px-5 pb-20 pt-8 sm:px-8">
      <h1 className="font-display text-[40px] font-semibold leading-tight text-forest">Templates</h1>
      <p className="mt-1 max-w-xl text-muted">Realistic client messages to try BriefReady on. Each one is deliberately vague in a different way.</p>

      <div className="mt-8 grid gap-4 md:grid-cols-2">
        {TEMPLATES.map((t) => (
          <Card key={t.id} className="flex flex-col p-5">
            <h2 className="font-sans text-lg font-bold">{t.title}</h2>
            <p className="mt-1 text-sm text-muted">{t.blurb}</p>
            <p className="mt-4 line-clamp-4 flex-1 rounded-xl border border-dashed border-[#D8D5C7] bg-sand px-4 py-3 text-[13px] leading-relaxed text-ink">{t.text}</p>
            <div className="mt-4 flex items-center justify-between gap-3">
              <div className="flex flex-wrap gap-1.5">
                {t.tags.map((tag) => (
                  <Pill key={tag}>{tag}</Pill>
                ))}
              </div>
              <Button size="sm" iconRight={<ArrowRight className="h-3.5 w-3.5" />} onClick={() => navigate('/', { state: { fresh: Date.now(), prefill: t.text } })}>
                Use template
              </Button>
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}

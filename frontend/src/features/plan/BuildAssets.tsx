import { useState } from 'react';
import { Copy, Lightbulb, Sparkles, Wand2 } from 'lucide-react';
import { api } from '../../lib/api';
import { copyText, errorMessage } from '../../lib/utils';
import { Button, Card, Pill } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';
import type { PlanAssets, ProjectPlan } from '../../types';
import { PlanDiagramView } from './PlanDiagramView';

/** Diagrams, build prompt and prototype idea. Unlocks once the client accepts the plan. */
export function BuildAssets({ plan, onPlan }: { plan: ProjectPlan; onPlan: (p: ProjectPlan) => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState<'gen' | 'improve' | null>(null);
  const [draft, setDraft] = useState<string | null>(null);

  if (plan.status !== 'accepted') {
    return (
      <Card tone="sand" className="p-5">
        <p className="flex items-center gap-2 text-sm font-bold"><Sparkles className="h-4 w-4" /> Diagrams, build prompt and prototype idea</p>
        <p className="mt-1 text-sm text-muted">These are generated once the client accepts your plan and price.</p>
      </Card>
    );
  }

  const assets = plan.assets;
  const withAssets = (a: PlanAssets) => onPlan({ ...plan, assets: a });

  const generate = async () => {
    setBusy('gen');
    try {
      withAssets(await api.plans.generateAssets(plan.server_id));
      setDraft(null);
      toast.success('Diagrams, prompt and prototype idea are ready.');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const improve = async () => {
    if (!assets || draft === null) return;
    setBusy('improve');
    try {
      const prompt = await api.plans.improvePrompt(plan.server_id, draft);
      withAssets({ ...assets, prompt });
      setDraft(null);
      toast.success('Prompt cleaned up and saved.');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  if (!assets) {
    return (
      <Card className="p-5">
        <p className="flex items-center gap-2 text-sm font-bold"><Sparkles className="h-4 w-4 text-forest" /> Ready to build</p>
        <p className="mt-1 text-sm text-muted">Generate architecture and roadmap diagrams, a build prompt and a prototype idea from the approved plan.</p>
        <Button className="mt-3" icon={<Sparkles className="h-4 w-4" />} loading={busy === 'gen'} onClick={() => void generate()}>
          Generate diagrams and prompt
        </Button>
      </Card>
    );
  }

  const promptText = draft ?? assets.prompt.text;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-sans text-lg font-bold">Build kit</h3>
        <Button size="sm" variant="ghost" className="ml-auto" loading={busy === 'gen'} onClick={() => void generate()}>Regenerate diagrams</Button>
      </div>

      {assets.diagrams.map((d) => (
        <Card key={d.id} className="p-4">
          <p className="text-sm font-bold">{d.title}</p>
          <p className="mb-3 text-xs text-muted">{d.description}</p>
          <PlanDiagramView diagram={d} />
        </Card>
      ))}

      <Card className="p-4">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-bold">Build prompt</p>
          {assets.prompt.improved && <Pill tone="green">Improved</Pill>}
          <Button size="sm" variant="ghost" className="ml-auto" icon={<Copy className="h-3.5 w-3.5" />} onClick={() => void copyText(promptText).then((ok) => (ok ? toast.success('Prompt copied.') : toast.error('Could not copy.')))}>
            Copy
          </Button>
        </div>
        <p className="mt-1 text-xs text-muted">Edit it freely. When you save, it is checked for spelling and weak wording and improved automatically.</p>
        <textarea
          className="field mt-3 min-h-[260px] resize-y font-mono text-[12.5px] leading-relaxed"
          aria-label="Build prompt"
          value={promptText}
          onChange={(e) => setDraft(e.target.value)}
        />
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button icon={<Wand2 className="h-4 w-4" />} disabled={draft === null || draft === assets.prompt.text} loading={busy === 'improve'} onClick={() => void improve()}>
            Save and improve
          </Button>
          {draft !== null && <Button variant="ghost" onClick={() => setDraft(null)}>Discard edits</Button>}
        </div>
        {assets.prompt.changes.length > 0 && draft === null && assets.prompt.improved && (
          <ul className="mt-3 list-disc space-y-0.5 pl-5 text-xs text-muted">
            {assets.prompt.changes.map((c) => <li key={c}>{c}</li>)}
          </ul>
        )}
      </Card>

      <Card tone="sand" className="p-4">
        <p className="flex items-center gap-2 text-sm font-bold"><Lightbulb className="h-4 w-4" /> {assets.prototype.title}</p>
        <p className="mt-2 text-sm">{assets.prototype.idea}</p>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wide text-muted-soft">Screens</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">{assets.prototype.screens.map((s) => <li key={s}>{s}</li>)}</ul>
          </div>
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wide text-muted-soft">Interactions to show</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">{assets.prototype.interactions.map((s) => <li key={s}>{s}</li>)}</ul>
          </div>
        </div>
      </Card>
    </div>
  );
}

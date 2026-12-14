import { useMemo } from 'react';
import type { PlanDiagram } from '../../types';

const NODE_W = 158;
const NODE_H = 40;
const COL_GAP = 52;
const ROW_GAP = 16;
const PAD = 14;

/** Layered left-to-right box-and-arrow diagram. Pure SVG, no dependencies. */
export function PlanDiagramView({ diagram }: { diagram: PlanDiagram }) {
  const layout = useMemo(() => {
    const layers = new Map<number, string[]>();
    diagram.nodes.forEach((n) => layers.set(n.layer, [...(layers.get(n.layer) ?? []), n.id]));
    const layerKeys = [...layers.keys()].sort((a, b) => a - b);
    const maxRows = Math.max(1, ...[...layers.values()].map((v) => v.length));
    const height = PAD * 2 + maxRows * NODE_H + (maxRows - 1) * ROW_GAP;
    const pos = new Map<string, { x: number; y: number }>();
    layerKeys.forEach((key, col) => {
      const ids = layers.get(key) ?? [];
      const colHeight = ids.length * NODE_H + (ids.length - 1) * ROW_GAP;
      ids.forEach((id, row) => {
        pos.set(id, { x: PAD + col * (NODE_W + COL_GAP), y: PAD + (height - PAD * 2 - colHeight) / 2 + row * (NODE_H + ROW_GAP) });
      });
    });
    return { pos, width: PAD * 2 + layerKeys.length * NODE_W + (layerKeys.length - 1) * COL_GAP, height };
  }, [diagram]);

  const markerId = `arrow-${diagram.id}`;
  return (
    <div className="scroll-thin overflow-x-auto rounded-xl border border-line bg-white p-2">
      <svg
        role="img"
        aria-label={`${diagram.title}: ${diagram.nodes.map((n) => n.label).join(', ')}`}
        width={layout.width}
        height={layout.height}
        viewBox={`0 0 ${layout.width} ${layout.height}`}
      >
        <defs>
          <marker id={markerId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0L10 5L0 10z" fill="#8A938D" />
          </marker>
        </defs>
        {diagram.edges.map((e, i) => {
          const a = layout.pos.get(e.from);
          const b = layout.pos.get(e.to);
          if (!a || !b) return null;
          const x1 = a.x + NODE_W;
          const y1 = a.y + NODE_H / 2;
          const x2 = b.x;
          const y2 = b.y + NODE_H / 2;
          const mx = (x1 + x2) / 2;
          return (
            <g key={`${e.from}-${e.to}-${i}`}>
              <path d={`M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`} fill="none" stroke="#8A938D" strokeWidth="1.3" markerEnd={`url(#${markerId})`} />
              {e.label && (
                <text x={mx} y={(y1 + y2) / 2 - 5} textAnchor="middle" fontSize="10" fill="#5C6660">
                  {e.label}
                </text>
              )}
            </g>
          );
        })}
        {diagram.nodes.map((n) => {
          const p = layout.pos.get(n.id);
          if (!p) return null;
          return (
            <g key={n.id}>
              <rect x={p.x} y={p.y} width={NODE_W} height={NODE_H} rx="10" fill="#E3EBDD" stroke="#234634" strokeWidth="1.2" />
              <text x={p.x + NODE_W / 2} y={p.y + NODE_H / 2 + 4} textAnchor="middle" fontSize="12" fontWeight="600" fill="#1C2420">
                {n.label.length > 24 ? `${n.label.slice(0, 23)}…` : n.label}
              </text>
              <title>{n.label}</title>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

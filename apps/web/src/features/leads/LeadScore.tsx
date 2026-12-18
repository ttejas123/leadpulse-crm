import type { LeadScore } from '@/lib/types';
import { Badge } from '@/components/ui';

const TONE = { hot: 'danger', warm: 'warning', cold: 'info' } as const;
const LABEL = { hot: 'Hot', warm: 'Warm', cold: 'Cold' } as const;

export function ScoreBadge({ score }: { score?: LeadScore | null }) {
  if (!score) return <span className="xs muted">—</span>;
  const why = score.reasons.map((r) => `${r.points > 0 ? '+' : ''}${r.points} ${r.label}`).join('\n');
  return (
    <span className="score-badge" title={`Score ${score.score}/100\n${why}`}>
      <Badge tone={TONE[score.label]}>{LABEL[score.label]}</Badge>
      <span className="num xs muted">{score.score}</span>
    </span>
  );
}

/** Lead detail card: the score and every reason that went into it. */
export function ScoreCard({ score }: { score?: LeadScore | null }) {
  return (
    <section className="card" aria-labelledby="score-h">
      <div className="row between" style={{ marginBottom: 12 }}>
        <h2 id="score-h" className="card-title">
          Lead score
        </h2>
        {score && <ScoreBadge score={score} />}
      </div>
      {!score ? (
        <p className="small muted" style={{ margin: 0 }}>
          Converted and disqualified leads are not scored.
        </p>
      ) : (
        <>
          <div className="meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={score.score} aria-label="Lead score" style={{ marginBottom: 12 }}>
            <span style={{ width: `${score.score}%` }} />
          </div>
          <ul className="score-reasons">
            {score.reasons.map((r) => (
              <li key={r.label}>
                <span>{r.label}</span>
                <span className={`num ${r.points < 0 ? 'neg' : ''}`}>
                  {r.points > 0 ? '+' : ''}
                  {r.points}
                </span>
              </li>
            ))}
            {!score.reasons.length && <li className="muted">Nothing yet. Add contact details, notes or a follow-up.</li>}
          </ul>
          <p className="xs muted" style={{ margin: '12px 0 0' }}>
            Hot is 60 or more, warm 35–59, cold below 35. The score updates as you work the lead.
          </p>
        </>
      )}
    </section>
  );
}

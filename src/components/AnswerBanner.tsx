import { useState } from 'react';
import { ProblemBriefDialog } from '@/components/brief/ProblemBriefDialog';
import { MustExplainGrid } from '@/components/diagnosis/MustExplainGrid';
import { Timeline } from '@/components/diagnosis/Timeline';
import { WhereToLook } from '@/components/diagnosis/WhereToLook';
import { factsOf } from '@/domain/diagnosis';
import { useMessages } from '@/i18n/useMessages';
import { useStore } from '@/store';

const BANNER_BTN =
  'shrink-0 rounded-md px-2 py-0.5 font-medium text-[11px] text-[#3f6fb0] hover:bg-[#e7eff8]';

/**
 * A slim editable banner above the canvas for the tree's **governing answer** —
 * the day-1 hypothesis the whole tree argues for. Answer-first problem solving
 * starts here; the answer flows into the synthesis (with a rolled-up verdict) and
 * the exports. A "Problem brief" button opens the doc-level framing card.
 */
export function AnswerBanner() {
  const m = useMessages();
  const doc = useStore((s) => s.doc);
  const setAnswer = useStore((s) => s.setAnswer);
  const [showBrief, setShowBrief] = useState(false);
  const [showGrid, setShowGrid] = useState(false);
  const [showLook, setShowLook] = useState(false);
  const [showTimeline, setShowTimeline] = useState(false);
  const hasFacts = factsOf(doc).length > 0;
  const hasBrief = doc.problemBrief !== undefined;

  return (
    <div className="flex shrink-0 items-center gap-2 border-neutral-200 border-b bg-[#f6f9fd] px-4 py-1.5">
      <span className="shrink-0 font-medium text-[10px] text-[#3f6fb0] uppercase tracking-wider">
        {m.app.answerHeading}
      </span>
      <input
        key={`${doc.id}-${doc.answer ?? ''}`}
        defaultValue={doc.answer ?? ''}
        placeholder={m.app.answerPlaceholder}
        aria-label={m.app.answerLabel}
        onBlur={(e) => setAnswer(e.target.value)}
        className="min-w-0 flex-1 bg-transparent text-[13px] text-neutral-800 placeholder:text-neutral-400 focus:outline-none"
      />
      <button
        type="button"
        onClick={() => setShowBrief(true)}
        title={m.app.problemBriefTitle}
        className={BANNER_BTN}
      >
        {hasBrief ? m.app.editProblemBrief : m.app.addProblemBrief}
      </button>
      {hasFacts && (
        <button type="button" onClick={() => setShowGrid(true)} className={BANNER_BTN}>
          {m.app.mustExplainGrid}
        </button>
      )}
      <button type="button" onClick={() => setShowLook(true)} className={BANNER_BTN}>
        {m.app.whereToLook}
      </button>
      <button type="button" onClick={() => setShowTimeline(true)} className={BANNER_BTN}>
        {m.app.timeline}
      </button>
      {showBrief && <ProblemBriefDialog onClose={() => setShowBrief(false)} />}
      {showGrid && <MustExplainGrid onClose={() => setShowGrid(false)} />}
      {showLook && <WhereToLook onClose={() => setShowLook(false)} />}
      {showTimeline && <Timeline onClose={() => setShowTimeline(false)} />}
    </div>
  );
}

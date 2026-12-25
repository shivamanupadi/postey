/**
 * The Cloudflare steps one capability still needs, in order. The one to do
 * now is laid out in full. Every step says what Postey is checking, so
 * nobody wonders whether to refresh. `then` lists what happens by itself
 * afterwards.
 */
import { useState, type ReactElement, type ReactNode } from 'react';
import { Check, X } from 'lucide-react';
import { TextButton } from '@/lib/ui';
import { StepBody, type StepContext } from './step-bodies';
import type { SetupStep, StepState } from './steps';

const DOT: Record<StepState, string> = { done: 'done', now: 'now', warn: 'bad', wait: 'wait' };

function Row({
  state,
  title,
  status,
  live = false,
  children,
}: {
  state: StepState;
  title: string;
  status: string;
  live?: boolean;
  children?: ReactNode;
}): ReactElement {
  return (
    <li className="k-step">
      <span className="k-dot" data-t={DOT[state]} aria-hidden>
        {state === 'done' && <Check />}
        {state === 'warn' && <X />}
      </span>
      <div className="min-w-0 flex-1">
        <b>{title}</b>
        <p className={`flex items-center gap-2 ${state === 'warn' ? 'text-bad' : 'text-mute'}`}>
          {live && <span aria-hidden className="k-pulse text-accent" />}
          {/* Spoken when it changes: Postey checks by itself. */}
          <span role="status">{status}</span>
        </p>
        {children}
      </div>
    </li>
  );
}

function Step({ step, ctx }: { step: SetupStep; ctx: StepContext }): ReactElement {
  const [peek, setPeek] = useState(false);
  const due = step.state === 'now' || step.state === 'warn';
  const later = step.hasBody && !due;
  return (
    <Row state={step.state} title={step.title} status={step.status} live={step.live}>
      {later && (
        <TextButton
          className="mt-1.5 text-sm"
          aria-expanded={peek}
          onClick={() => setPeek((p) => !p)}
        >
          {peek ? 'Hide' : 'See how'}
        </TextButton>
      )}
      {step.hasBody && (due || peek) && (
        <div className="k-rise mt-3.5 grid grid-cols-[minmax(0,1fr)] gap-3.5">
          <StepBody step={step.key} ctx={ctx} />
        </div>
      )}
    </Row>
  );
}

export function StepList({
  steps,
  then,
  ctx,
}: {
  steps: SetupStep[];
  then: { title: string; text: string }[];
  ctx: StepContext;
}): ReactElement {
  return (
    <ol className="mt-4">
      {steps.map((s) => (
        <Step key={s.key} step={s} ctx={ctx} />
      ))}
      {then.map((t) => (
        <Row key={t.title} state="wait" title={t.title} status={t.text} />
      ))}
    </ol>
  );
}

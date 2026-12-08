'use client';

import React from 'react';
import { Check, Loader2, AlertCircle, RotateCcw, ArrowRight } from 'lucide-react';

export interface PipelineStep {
  id: string;
  title: string;
  status: 'idle' | 'in_progress' | 'completed' | 'failed';
  detail?: string;
}

interface ProcessingPipelineProps {
  steps: PipelineStep[];
  overallStatus: 'idle' | 'processing' | 'completed' | 'error';
  progressOverride?: number | null;
  sourceName?: string;
  errorMessage?: string | null;
  onReset?: () => void;
  completedActionLabel?: string;
  onCompletedAction?: () => void;
}

export function ProcessingPipeline({
  steps,
  overallStatus,
  progressOverride,
  sourceName,
  errorMessage,
  onReset,
  completedActionLabel,
  onCompletedAction,
}: ProcessingPipelineProps) {
  const completedCount = steps.filter((s) => s.status === 'completed').length;
  const derivedPercent = steps.length > 0 ? Math.round((completedCount / steps.length) * 100) : 0;
  const progressPercent =
    typeof progressOverride === 'number'
      ? Math.max(0, Math.min(100, Math.round(progressOverride)))
      : derivedPercent;

  const statusLabel =
    overallStatus === 'processing'
      ? 'Running'
      : overallStatus === 'completed'
      ? 'Done'
      : overallStatus === 'error'
      ? 'Failed'
      : 'Idle';

  const statusBadgeClass =
    overallStatus === 'processing'
      ? 'bg-[var(--amber-bg)] border-[var(--amber-border)] text-[var(--amber)]'
      : overallStatus === 'completed'
      ? 'bg-[var(--success-bg)] border-[var(--success-border)] text-[var(--success)]'
      : overallStatus === 'error'
      ? 'bg-[var(--danger-bg)] border-[var(--danger-border)] text-[var(--danger)]'
      : 'bg-[var(--bg-subtle)] border-[var(--border-subtle)] text-[var(--text-muted)]';

  return (
    <div className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 flex flex-col gap-5 shadow-sm">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">Live Pipeline</h2>
          <span
            className={`px-2 py-0.5 rounded-full border text-[11px] font-medium ${statusBadgeClass}`}
          >
            {statusLabel}
          </span>
        </div>

        <div className="flex items-center gap-3">
          {(overallStatus === 'completed' || overallStatus === 'error') && onReset && (
            <button
              type="button"
              onClick={onReset}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset</span>
            </button>
          )}
          <span className="text-xs font-mono font-medium tabular-nums text-[var(--text-primary)]">
            {progressPercent}%
          </span>
        </div>
      </div>

      <div className="space-y-2">
        <div className="w-full h-2 bg-[var(--bg-subtle)] rounded-full overflow-hidden">
          <div
            className={`h-full transition-all duration-300 ease-out rounded-full ${
              overallStatus === 'error'
                ? 'bg-[var(--danger)]'
                : overallStatus === 'completed'
                ? 'bg-[var(--success)]'
                : 'bg-[var(--accent-solid)]'
            }`}
            style={{ width: `${progressPercent}%` }}
          />
        </div>

        {sourceName && (
          <p className="text-xs text-[var(--text-secondary)] truncate" title={sourceName}>
            {sourceName}
          </p>
        )}
      </div>

      <ol className="relative border-t border-[var(--border-subtle)] pt-3.5 space-y-1">
        {steps.map((step, idx) => {
          const isDone = step.status === 'completed';
          const isActive = step.status === 'in_progress';
          const isFailed = step.status === 'failed';
          const isLast = idx === steps.length - 1;

          return (
            <li
              key={step.id}
              className={`relative flex items-start gap-3 px-2.5 py-2 rounded-lg transition-colors ${
                isActive ? 'bg-[var(--amber-bg)]' : ''
              }`}
            >
              {!isLast && (
                <span
                  aria-hidden="true"
                  className="absolute left-[21px] top-8 bottom-[-8px] w-px bg-[var(--rail-line)]"
                />
              )}

              <div
                className={`relative z-10 mt-0.5 shrink-0 w-6 h-6 rounded-full border flex items-center justify-center text-[11px] font-mono tabular-nums ${
                  isDone
                    ? 'bg-[var(--success-bg)] border-[var(--success-border)] text-[var(--success)]'
                    : isActive
                    ? 'bg-[var(--bg-surface)] border-[var(--amber-border)] text-[var(--amber)]'
                    : isFailed
                    ? 'bg-[var(--danger-bg)] border-[var(--danger-border)] text-[var(--danger)]'
                    : 'bg-[var(--bg-subtle)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                }`}
              >
                {isDone ? (
                  <Check className="w-3.5 h-3.5" />
                ) : isActive ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : isFailed ? (
                  <AlertCircle className="w-3.5 h-3.5" />
                ) : (
                  <span>{idx + 1}</span>
                )}
              </div>

              <div className="flex-1 min-w-0 pt-0.5">
                <span
                  className={`text-[13px] font-medium block ${
                    isActive
                      ? 'text-[var(--amber)] font-semibold'
                      : isDone
                      ? 'text-[var(--text-primary)]'
                      : isFailed
                      ? 'text-[var(--danger)]'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  {step.title}
                </span>

                {step.detail && (
                  <p
                    className="text-xs text-[var(--text-secondary)] mt-0.5 truncate"
                    title={step.detail}
                  >
                    {step.detail}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ol>

      {overallStatus === 'completed' && completedActionLabel && onCompletedAction && (
        <div className="pt-3 border-t border-[var(--border-subtle)]">
          <button
            type="button"
            onClick={onCompletedAction}
            className="w-full h-10 px-4 rounded-lg bg-[var(--accent-solid)] hover:bg-[var(--accent-solid-hover)] text-[var(--accent-fg)] font-semibold text-xs inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            <span>{completedActionLabel}</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {errorMessage && overallStatus === 'error' && (
        <div
          role="alert"
          className="p-3 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] flex items-start gap-2 text-xs text-[var(--danger)]"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{errorMessage}</span>
        </div>
      )}
    </div>
  );
}
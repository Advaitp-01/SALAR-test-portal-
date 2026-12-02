import type { ExamAttempt, InstituteSettings } from '../types/portal';

export interface CbtSubmissionPolicy {
  autoSubmitOnExpiry: boolean;
  allowEarlySubmit: boolean;
  requireEarlySubmitConfirm: boolean;
  earlySubmitLockMinutes: number;
}

export interface ResumeAttemptEvaluation {
  hasValidFutureWindow: boolean;
  remainingSeconds: number;
  expiredWhileAway: boolean;
  savedAnswerCount: number;
}

export interface EarlySubmitAvailability {
  allowed: boolean;
  isEarly: boolean;
  needsCheckboxConfirm: boolean;
  lockRemainingSeconds: number;
  reason: string | null;
}

export function getSafeDurationMinutes(durationMinutes: unknown): number {
  const num = Number(durationMinutes);
  if (!Number.isFinite(num) || num <= 0) return 60;
  return Math.max(1, Math.round(num));
}

export function resolveCbtSubmissionPolicy(
  portalConfig?: Partial<InstituteSettings['portalConfig']> | Partial<CbtSubmissionPolicy> | null
): CbtSubmissionPolicy {
  const rawLock = Number(portalConfig?.earlySubmitLockMinutes);
  const cleanLock = Number.isFinite(rawLock) && rawLock > 0 ? Math.min(180, Math.floor(rawLock)) : 0;
  return {
    autoSubmitOnExpiry: portalConfig?.autoSubmitOnExpiry !== false,
    allowEarlySubmit: portalConfig?.allowEarlySubmit !== false,
    requireEarlySubmitConfirm: portalConfig?.requireEarlySubmitConfirm !== false,
    earlySubmitLockMinutes: cleanLock,
  };
}

export function computeRemainingSeconds(expiresAtMs: number, nowMs: number = Date.now()): number {
  if (!Number.isFinite(expiresAtMs)) return 0;
  return Math.max(0, Math.floor((expiresAtMs - nowMs) / 1000));
}

export function countSavedAnswers(answers?: ExamAttempt['answers'] | null): number {
  if (!answers || typeof answers !== 'object') return 0;
  return Object.values(answers).filter(
    (entry) => Boolean(entry && ((entry.response && entry.response.trim().length > 0) || entry.markedForReview))
  ).length;
}

export function evaluateResumeAttemptState(
  attempt: Partial<ExamAttempt> | null | undefined,
  durationMinutes: unknown,
  nowMs: number = Date.now()
): ResumeAttemptEvaluation {
  const safeMins = getSafeDurationMinutes(durationMinutes);
  const fullSeconds = safeMins * 60;
  const savedAnswerCount = countSavedAnswers(attempt?.answers);

  if (!attempt || attempt.status !== 'IN_PROGRESS') {
    return {
      hasValidFutureWindow: false,
      remainingSeconds: fullSeconds,
      expiredWhileAway: false,
      savedAnswerCount,
    };
  }

  const parsedExpiresMs = attempt.expiresAt ? new Date(attempt.expiresAt).getTime() : NaN;
  if (!Number.isFinite(parsedExpiresMs)) {
    return {
      hasValidFutureWindow: false,
      remainingSeconds: fullSeconds,
      expiredWhileAway: false,
      savedAnswerCount,
    };
  }

  const remaining = computeRemainingSeconds(parsedExpiresMs, nowMs);
  if (remaining <= 0) {
    return {
      hasValidFutureWindow: false,
      remainingSeconds: 0,
      expiredWhileAway: true,
      savedAnswerCount,
    };
  }

  return {
    hasValidFutureWindow: true,
    remainingSeconds: remaining,
    expiredWhileAway: false,
    savedAnswerCount,
  };
}

export function evaluateEarlySubmitAvailability(params: {
  policy: CbtSubmissionPolicy;
  totalDurationSeconds: number;
  secondsLeft: number;
  isPreviewMode?: boolean;
}): EarlySubmitAvailability {
  const { policy, totalDurationSeconds, secondsLeft, isPreviewMode = false } = params;
  if (isPreviewMode || secondsLeft <= 0) {
    return {
      allowed: true,
      isEarly: false,
      needsCheckboxConfirm: false,
      lockRemainingSeconds: 0,
      reason: null,
    };
  }

  if (!policy.allowEarlySubmit) {
    return {
      allowed: false,
      isEarly: true,
      needsCheckboxConfirm: false,
      lockRemainingSeconds: secondsLeft,
      reason:
        'Early submission before the exam timer finishes is disabled by your institute. Please review your answers until time expires.',
    };
  }

  const lockSeconds = Math.min(Math.max(0, totalDurationSeconds), policy.earlySubmitLockMinutes * 60);
  const elapsedSeconds = Math.max(0, totalDurationSeconds - secondsLeft);
  if (lockSeconds > 0 && elapsedSeconds < lockSeconds) {
    const waitSeconds = lockSeconds - elapsedSeconds;
    return {
      allowed: false,
      isEarly: true,
      needsCheckboxConfirm: false,
      lockRemainingSeconds: waitSeconds,
      reason: `Early submission unlocks after the first ${policy.earlySubmitLockMinutes} minute(s) of the exam.`,
    };
  }

  return {
    allowed: true,
    isEarly: true,
    needsCheckboxConfirm: policy.requireEarlySubmitConfirm && secondsLeft > 5,
    lockRemainingSeconds: 0,
    reason: null,
  };
}

export function formatCbtClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

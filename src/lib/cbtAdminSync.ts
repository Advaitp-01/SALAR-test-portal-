import { useCallback, useEffect, useState } from 'react';
import type { EvaluationLog, ExamAttempt, QuestionResultItem, StudentProfile } from '../types/portal';

const DEFAULT_ROOT_ORG_ID = 'SALAR-ORG-00001';
const REFRESH_EVENT = 'salar-cbt-admin-refresh';

function getAdminBearerForOrg(orgId: string): string {
  try {
    if (!orgId || orgId === DEFAULT_ROOT_ORG_ID) {
      return window.sessionStorage.getItem('salar_root_admin_bearer') || '';
    }
    return window.sessionStorage.getItem(`salar_tenant_bearer_${orgId}_admin`) || '';
  } catch {
    return '';
  }
}

export function triggerAdminCbtRefresh(): void {
  try {
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
  } catch {
    // ignore
  }
}

function statusRank(status?: string): number {
  if (status === 'EVALUATED') return 3;
  if (status === 'SUBMITTED') return 2;
  if (status === 'IN_PROGRESS') return 1;
  return 0;
}

export function mergeExamAttempts(primary: ExamAttempt[], secondary: ExamAttempt[]): ExamAttempt[] {
  const map = new Map<string, ExamAttempt>();
  const ingest = (item: ExamAttempt) => {
    if (!item?.id) return;
    const prev = map.get(item.id);
    if (!prev) {
      map.set(item.id, item);
      return;
    }
    const rPrev = statusRank(prev.status);
    const rItem = statusRank(item.status);
    if (rItem > rPrev) {
      map.set(item.id, {
        ...prev,
        ...item,
        questionResults: item.questionResults?.length ? item.questionResults : prev.questionResults,
      });
      return;
    }
    if (rItem < rPrev) {
      map.set(item.id, {
        ...item,
        ...prev,
        questionResults: prev.questionResults?.length ? prev.questionResults : item.questionResults,
      });
      return;
    }
    const prevTime = prev.updatedAt || prev.submittedAt || prev.startedAt || '';
    const itemTime = item.updatedAt || item.submittedAt || item.startedAt || '';
    const winner = itemTime > prevTime ? item : prev;
    const loser = itemTime > prevTime ? prev : item;
    map.set(item.id, {
      ...loser,
      ...winner,
      questionResults: winner.questionResults?.length ? winner.questionResults : loser.questionResults,
    });
  };

  primary.forEach(ingest);
  secondary.forEach(ingest);
  return Array.from(map.values());
}

export function mergeStudentsList(primary: StudentProfile[], secondary: StudentProfile[]): StudentProfile[] {
  const map = new Map<string, StudentProfile>();
  const ingest = (item: StudentProfile) => {
    if (!item?.id) return;
    const prev = map.get(item.id);
    if (!prev) {
      map.set(item.id, item);
      return;
    }
    const prevTime = prev.updatedAt || prev.createdAt || '';
    const itemTime = item.updatedAt || item.createdAt || '';
    const winner = itemTime > prevTime ? item : prev;
    const loser = itemTime > prevTime ? prev : item;
    map.set(item.id, {
      ...loser,
      ...winner,
      attemptsCount: Math.max(Number(prev.attemptsCount || 0), Number(item.attemptsCount || 0)),
    });
  };
  primary.forEach(ingest);
  secondary.forEach(ingest);
  return Array.from(map.values());
}

export function mergeEvaluationLogs(primary: EvaluationLog[], secondary: EvaluationLog[]): EvaluationLog[] {
  const byId = new Map<string, EvaluationLog>();
  const seenSignature = new Set<string>();

  const ingest = (item: EvaluationLog) => {
    if (!item?.id) return;
    const sig = `${item.attemptId}|${item.newScore}|${item.reason}|${(item.createdAt || '').slice(0, 19)}`;
    if (byId.has(item.id) || seenSignature.has(sig)) return;
    byId.set(item.id, item);
    seenSignature.add(sig);
  };

  primary.forEach(ingest);
  secondary.forEach(ingest);
  return Array.from(byId.values()).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

export interface ServerCbtAdminRecords {
  examAttempts: ExamAttempt[];
  students: StudentProfile[];
  evaluationLogs: EvaluationLog[];
}

export async function fetchServerCbtAdminRecords(
  orgId = DEFAULT_ROOT_ORG_ID
): Promise<ServerCbtAdminRecords | null> {
  const bearer = getAdminBearerForOrg(orgId);
  try {
    const res = await fetch(
      `/api/public/cbt/admin/records?orgId=${encodeURIComponent(orgId)}`,
      {
        credentials: 'include',
        cache: 'no-store',
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
        },
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      ok?: boolean;
      examAttempts?: ExamAttempt[];
      students?: StudentProfile[];
      evaluationLogs?: EvaluationLog[];
    };
    if (!data?.ok) return null;
    return {
      examAttempts: Array.isArray(data.examAttempts) ? data.examAttempts : [],
      students: Array.isArray(data.students) ? data.students : [],
      evaluationLogs: Array.isArray(data.evaluationLogs) ? data.evaluationLogs : [],
    };
  } catch {
    return null;
  }
}

export async function publishServerAttempts(params: {
  orgId?: string;
  attempts: ExamAttempt[];
  resultsPublished: boolean;
}): Promise<boolean> {
  const orgId = params.orgId || DEFAULT_ROOT_ORG_ID;
  const bearer = getAdminBearerForOrg(orgId);
  try {
    const res = await fetch('/api/public/cbt/admin/publish', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      body: JSON.stringify({
        orgId,
        resultsPublished: params.resultsPublished,
        attempts: params.attempts.map((a) => ({ id: a.id, stub: a })),
      }),
    });
    if (res.ok) {
      triggerAdminCbtRefresh();
    }
    return res.ok;
  } catch {
    return false;
  }
}

export async function evaluateServerAttempt(params: {
  orgId?: string;
  attempt: ExamAttempt;
  questionResults: QuestionResultItem[];
  manualAdjustment: number;
  finalScore: number;
  percentage: number;
  reason: string;
  evaluatorEmail: string;
}): Promise<boolean> {
  const orgId = params.orgId || DEFAULT_ROOT_ORG_ID;
  const bearer = getAdminBearerForOrg(orgId);
  try {
    const res = await fetch('/api/public/cbt/admin/evaluate', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      body: JSON.stringify({
        orgId,
        attemptId: params.attempt.id,
        attemptStub: params.attempt,
        questionResults: params.questionResults,
        manualAdjustment: params.manualAdjustment,
        finalScore: params.finalScore,
        percentage: params.percentage,
        reason: params.reason,
        evaluatorEmail: params.evaluatorEmail,
      }),
    });
    if (res.ok) {
      triggerAdminCbtRefresh();
    }
    return res.ok;
  } catch {
    return false;
  }
}

export async function mutateServerStudent(params: {
  orgId?: string;
  action: 'update' | 'assignBatch' | 'delete';
  studentId: string;
  data?: Record<string, unknown>;
}): Promise<boolean> {
  const orgId = params.orgId || DEFAULT_ROOT_ORG_ID;
  const bearer = getAdminBearerForOrg(orgId);
  try {
    const res = await fetch('/api/public/cbt/admin/student-action', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      body: JSON.stringify({
        orgId,
        action: params.action,
        studentId: params.studentId,
        data: params.data || {},
      }),
    });
    if (res.ok) {
      triggerAdminCbtRefresh();
    }
    return res.ok;
  } catch {
    return false;
  }
}

export function useAdminServerCbtSync(
  enabled: boolean,
  orgId = DEFAULT_ROOT_ORG_ID,
  paused = false
) {
  const [serverAttempts, setServerAttempts] = useState<ExamAttempt[]>([]);
  const [serverStudents, setServerStudents] = useState<StudentProfile[]>([]);
  const [serverLogs, setServerLogs] = useState<EvaluationLog[]>([]);
  const [serverLoaded, setServerLoaded] = useState(!enabled);

  const refreshServerRecords = useCallback(async () => {
    if (!enabled) return;
    const records = await fetchServerCbtAdminRecords(orgId);
    if (records) {
      setServerAttempts(records.examAttempts);
      setServerStudents(records.students);
      setServerLogs(records.evaluationLogs);
    }
    setServerLoaded(true);
  }, [enabled, orgId]);

  useEffect(() => {
    if (!enabled || paused) {
      setServerLoaded(true);
      return;
    }

    let active = true;
    const run = async () => {
      const records = await fetchServerCbtAdminRecords(orgId);
      if (!active) return;
      if (records) {
        setServerAttempts(records.examAttempts);
        setServerStudents(records.students);
        setServerLogs(records.evaluationLogs);
      }
      setServerLoaded(true);
    };

    void run();
    const timer = window.setInterval(() => {
      void run();
    }, 4500);
    const onRefresh = () => {
      void run();
    };
    const onFocus = () => {
      void run();
    };
    window.addEventListener(REFRESH_EVENT, onRefresh);
    window.addEventListener('focus', onFocus);

    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener(REFRESH_EVENT, onRefresh);
      window.removeEventListener('focus', onFocus);
    };
  }, [enabled, orgId, paused]);

  return {
    serverAttempts,
    serverStudents,
    serverLogs,
    serverLoaded,
    refreshServerRecords,
  };
}

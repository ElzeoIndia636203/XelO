import type { FacultyStepId } from './ask';

export interface NextBestAction {
  id: string;
  title: string;
  why: string;
  cta: string;
  step: FacultyStepId;
}

export function computeNextBestActions(input: {
  planStatus: 'draft' | 'sent' | 'approved' | 'declined';
  coCount: number;
  rubricTotal: number;
  batchesCount: number;
  sessionsCount: number;
  pickedSessionsCount?: number;
  banksReadySessionsCount?: number;
  activeSessionsCount: number;
}): NextBestAction[] {
  const actions: NextBestAction[] = [];

  if (input.planStatus === 'draft' || input.planStatus === 'declined') {
    if (input.coCount === 0) {
      actions.push({
        id: 'add-cos',
        title: 'Add or draft COs',
        why: 'At least 1 CO needed before HOD approval.',
        cta: 'Open setup',
        step: 'setup',
      });
    } else if (input.rubricTotal !== 50) {
      actions.push({
        id: 'fix-rubric',
        title: 'Set rubric to 50',
        why: `Currently ${input.rubricTotal}/50.`,
        cta: 'Fix rubric',
        step: 'setup',
      });
    } else {
      actions.push({
        id: 'send-hod',
        title:
          input.planStatus === 'declined'
            ? 'Resend plan to HOD'
            : 'Send plan to HOD',
        why: `${input.coCount} COs · 50-mark rubric ready.`,
        cta: 'Review setup',
        step: 'setup',
      });
    }
  } else if (input.planStatus === 'sent') {
    actions.push({
      id: 'wait-hod',
      title: 'Awaiting HOD approval',
      why: 'Locked under HOD review.',
      cta: 'View setup',
      step: 'setup',
    });
  }

  if (input.batchesCount === 0) {
    actions.push({
      id: 'import-roster',
      title: 'Import roster',
      why: 'Split into batches (≤ 65 each).',
      cta: 'Open batches',
      step: 'batches',
    });
  }

  if (input.sessionsCount === 0) {
    actions.push({
      id: 'save-plan',
      title: 'Build session plan',
      why: 'Set lab dates & test windows.',
      cta: 'Plan sessions',
      step: 'plan',
    });
  } else if (input.planStatus === 'approved' && input.activeSessionsCount < input.sessionsCount) {
    if (
      typeof input.pickedSessionsCount === 'number' &&
      input.pickedSessionsCount < input.sessionsCount
    ) {
      const remQ = input.sessionsCount - input.pickedSessionsCount;
      actions.push({
        id: 'prepare-questions',
        title: `Pick lab questions (${remQ} left)`,
        why: '2 validated questions per session.',
        cta: 'Open questions',
        step: 'questions',
      });
    }
    if (
      typeof input.banksReadySessionsCount === 'number' &&
      input.banksReadySessionsCount < input.sessionsCount
    ) {
      const remB = input.sessionsCount - input.banksReadySessionsCount;
      actions.push({
        id: 'prepare-banks',
        title: `Approve banks (${remB} left)`,
        why: '45 pre + 45 post MCQs per session.',
        cta: 'Open banks',
        step: 'banks',
      });
    }
    if (
      typeof input.pickedSessionsCount !== 'number' &&
      typeof input.banksReadySessionsCount !== 'number'
    ) {
      const remaining = input.sessionsCount - input.activeSessionsCount;
      actions.push({
        id: 'prepare-questions',
        title: `Prepare ${remaining} sessions`,
        why: 'Approve 2 questions + banks per session.',
        cta: 'Open questions',
        step: 'questions',
      });
    }
  }

  return actions.slice(0, 5);
}

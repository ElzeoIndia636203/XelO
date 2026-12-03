import { describe, expect, it } from 'vitest';
import {
  computeInstantQuestionScore,
  mapAuthorizeRunError,
} from '../../supabase/functions/_shared/judge';

describe('run-code instant scoring and error mapping', () => {
  it('computes visible + hidden earned marks capped at questionMarksCap', () => {
    expect(
      computeInstantQuestionScore({
        visPassed: 1,
        visTotal: 2,
        hidPassed: 2,
        hidTotal: 3,
        visPool: 5,
        hidPool: 5,
        questionMarksCap: 10,
      }),
    ).toEqual({
      visibleMarksEarned: 2.5,
      hiddenMarksEarned: 3.33,
      marksAwarded: 5.83,
    });

    expect(
      computeInstantQuestionScore({
        visPassed: 2,
        visTotal: 2,
        hidPassed: 3,
        hidTotal: 3,
        visPool: 10,
        hidPool: 10,
        questionMarksCap: 15,
      }).marksAwarded,
    ).toBe(15);
  });

  it('maps known authorize_run error codes and hides raw DB errors', () => {
    expect(mapAuthorizeRunError('not_found')).toEqual({ code: 'not_found', status: 404 });
    expect(mapAuthorizeRunError('absent_blocked')).toEqual({ code: 'absent_blocked', status: 403 });
    expect(mapAuthorizeRunError('column "foo" of relation "bar" does not exist')).toEqual({
      code: 'forbidden',
      status: 403,
    });
  });
});

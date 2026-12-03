import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('StudentInstantTestPage timer source', () => {
  it('does not read or write localStorage timer keys (xeio_q_timer_)', () => {
    const pageSrc = fs.readFileSync(
      path.resolve('src/app/pages/student/StudentInstantTestPage.tsx'),
      'utf8',
    );
    expect(pageSrc).not.toContain('xeio_q_timer_');
    expect(pageSrc).not.toContain('localStorage');
    expect(pageSrc).toContain('payload.deadline');
  });
});

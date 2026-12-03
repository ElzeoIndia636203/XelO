import type { FormEvent } from 'react';
import { Card } from '../../../../components/ui';

export function JoinCodeCard({
  joinTab,
  onTabChange,
  classCode,
  onClassCodeChange,
  liveTestCode,
  onLiveTestCodeChange,
  busyJoin,
  busyLiveTestJoin,
  onSubmitClass,
  onSubmitLiveTest,
}: {
  joinTab: 'class' | 'test';
  onTabChange: (tab: 'class' | 'test') => void;
  classCode: string;
  onClassCodeChange: (val: string) => void;
  liveTestCode: string;
  onLiveTestCodeChange: (val: string) => void;
  busyJoin: boolean;
  busyLiveTestJoin: boolean;
  onSubmitClass: (e: FormEvent) => void;
  onSubmitLiveTest: (e: FormEvent) => void;
}) {
  return (
    <Card title="Join a course or live test">
      <div className="home-join-box st-stack-sm">
        <div className="seg" role="tablist" aria-label="Join with code">
          <button
            type="button"
            role="tab"
            aria-selected={joinTab === 'class'}
            className="seg-btn"
            aria-pressed={joinTab === 'class'}
            onClick={() => onTabChange('class')}
          >
            Class code
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={joinTab === 'test'}
            className="seg-btn"
            aria-pressed={joinTab === 'test'}
            onClick={() => onTabChange('test')}
          >
            Live test code
          </button>
        </div>
        {joinTab === 'class' ? (
          <form onSubmit={onSubmitClass} className="home-join-form st-row-end">
            <input
              aria-label="Class code"
              className="field mono st-input-code"
              required
              value={classCode}
              onChange={(e) => onClassCodeChange(e.target.value)}
              placeholder="e.g. CS7Q4K"
            />
            <button type="submit" className="btn btn-primary" disabled={busyJoin}>
              {busyJoin ? 'Sending…' : 'Request join'}
            </button>
          </form>
        ) : (
          <form onSubmit={onSubmitLiveTest} className="home-join-form st-row-end">
            <input
              aria-label="Live test code"
              className="field mono st-input-code"
              required
              value={liveTestCode}
              onChange={(e) => onLiveTestCodeChange(e.target.value.toUpperCase())}
              placeholder="e.g. K7P9M2"
            />
            <button type="submit" className="btn btn-teal" disabled={busyLiveTestJoin}>
              {busyLiveTestJoin ? 'Sending…' : 'Request test'}
            </button>
          </form>
        )}
      </div>
    </Card>
  );
}

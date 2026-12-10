import { useCallback, useEffect, useRef, useState } from 'react';
import { Banner, Card, Chip } from '../../../../components/ui';
import {
  resolveEffectiveRules,
  type ProctorConfig,
  type StudentAccommodation,
} from '../../../../lib/logic/proctor';
import {
  checkSingleMonitor,
  getProctorStreams,
  requestCameraAndMic,
  requestEntireScreenShare,
  requestExamFullscreen,
} from '../../../../lib/proctor-runtime';

export interface PreflightStartRecord {
  browser: string;
  singleMonitor: boolean;
  vmDetected: boolean;
  rttMs: number;
  screenShareOk: boolean;
  cameraOk: boolean;
  micOk: boolean;
  consentAccepted: boolean;
}

const VIRTUAL_CAM_KEYWORDS = ['obs', 'manycam', 'snap camera', 'xsplit', 'droidcam'];
const VM_RENDERERS = ['swiftshader', 'vmware', 'virtualbox', 'llvmpipe', 'microsoft basic render'];

function detectVmRenderer(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (!gl) return false;
    const dbg = (gl as WebGLRenderingContext).getExtension('WEBGL_debug_renderer_info');
    if (!dbg) return false;
    const renderer = String((gl as WebGLRenderingContext).getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '').toLowerCase();
    return VM_RENDERERS.some((k) => renderer.includes(k));
  } catch {
    return false;
  }
}

export function PreflightChecklist({
  title,
  config,
  accommodation,
  submitLabel = 'Enter fullscreen & start',
  onReadyToStart,
}: {
  title?: string;
  config: ProctorConfig;
  accommodation?: Partial<StudentAccommodation>;
  submitLabel?: string;
  onReadyToStart: (record: PreflightStartRecord) => void | Promise<void>;
}) {
  const effective = resolveEffectiveRules(config, accommodation);
  const [singleMonitor, setSingleMonitor] = useState(() => checkSingleMonitor());
  const [vmDetected] = useState(() => detectVmRenderer());

  const [camOk, setCamOk] = useState(() => {
    if (!effective.cameraRequired) return true;
    const { camStream } = getProctorStreams();
    return Boolean(camStream?.active && camStream.getVideoTracks().some((t) => t.readyState === 'live'));
  });
  const [micOk, setMicOk] = useState(() => {
    if (!effective.micRequired) return true;
    const { camStream } = getProctorStreams();
    return Boolean(camStream?.active && camStream.getAudioTracks().some((t) => t.readyState === 'live'));
  });
  const [fullscreenOk, setFullscreenOk] = useState(() =>
    typeof document !== 'undefined' ? Boolean(document.fullscreenElement) : false,
  );
  const [screenOk, setScreenOk] = useState(() => {
    if (!effective.screenShareRequired) return true;
    const { screenStream } = getProctorStreams();
    return Boolean(screenStream?.active);
  });
  const [isOnline, setIsOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [checkingNet, setCheckingNet] = useState(false);

  const [consent, setConsent] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);

  const attachPreview = useCallback((stream: MediaStream | null) => {
    if (previewVideoRef.current && stream) {
      previewVideoRef.current.srcObject = stream;
      void previewVideoRef.current.play().catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    const { camStream } = getProctorStreams();
    if (camStream?.active) {
      attachPreview(camStream);
    }
  }, [attachPreview, camOk]);

  const measureNetwork = useCallback(async () => {
    setCheckingNet(true);
    const online = typeof navigator !== 'undefined' ? navigator.onLine : true;
    setIsOnline(online);
    if (!online) {
      setRttMs(null);
      setCheckingNet(false);
      return;
    }
    const t0 = performance.now();
    try {
      await fetch(window.location.origin, { method: 'HEAD', cache: 'no-store' });
      setRttMs(Math.round(performance.now() - t0));
    } catch {
      setRttMs(999);
    } finally {
      setCheckingNet(false);
    }
  }, []);

  useEffect(() => {
    const id = window.setTimeout(() => void measureNetwork(), 0);
    const mon = window.setInterval(() => setSingleMonitor(checkSingleMonitor()), 5000);
    const onFs = () => setFullscreenOk(Boolean(document.fullscreenElement));
    const onOnline = () => void measureNetwork();
    const onOffline = () => {
      setIsOnline(false);
      setRttMs(null);
    };
    document.addEventListener('fullscreenchange', onFs);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.clearTimeout(id);
      window.clearInterval(mon);
      document.removeEventListener('fullscreenchange', onFs);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [measureNetwork]);

  async function checkCameraAndMic() {
    setMsg(null);
    try {
      const stream = await requestCameraAndMic();
      const vTrack = stream.getVideoTracks()[0];
      const aTrack = stream.getAudioTracks()[0];
      const label = (vTrack?.label ?? '').toLowerCase();
      if (effective.cameraRequired && VIRTUAL_CAM_KEYWORDS.some((k) => label.includes(k))) {
        setCamOk(false);
        setMsg(`Virtual camera (${vTrack?.label}) is blocked. Select a physical webcam.`);
        return false;
      }
      const hasCam = !effective.cameraRequired || Boolean(vTrack && vTrack.readyState === 'live');
      const hasMic = !effective.micRequired || Boolean(aTrack && aTrack.readyState === 'live');
      setCamOk(hasCam);
      setMicOk(hasMic);
      attachPreview(stream);
      if (!hasCam || !hasMic) {
        setMsg('Both camera and microphone must be active to continue.');
        return false;
      }
      return true;
    } catch {
      if (effective.cameraRequired) setCamOk(false);
      if (effective.micRequired) setMicOk(false);
      setMsg('Camera and microphone permissions are required. Allow access in your browser and retry.');
      return false;
    }
  }

  async function checkFullscreen() {
    setMsg(null);
    const ok = await requestExamFullscreen();
    setFullscreenOk(ok);
    if (!ok) {
      setMsg('Fullscreen mode is required. Allow fullscreen when prompted and try again.');
    }
    return ok;
  }

  async function enableScreenShare() {
    setMsg(null);
    try {
      const res = await requestEntireScreenShare();
      if (!res.entireScreen) {
        setMsg('Share your Entire screen (not a single tab or window).');
        setScreenOk(false);
        return false;
      }
      setScreenOk(true);
      return true;
    } catch {
      setMsg('Entire-screen share permission was cancelled.');
      return false;
    }
  }

  async function runAllChecks() {
    setMsg(null);
    await measureNetwork();
    if (effective.cameraRequired || effective.micRequired) {
      await checkCameraAndMic();
    }
    if (effective.screenShareRequired && !screenOk) {
      await enableScreenShare();
    }
    if (!fullscreenOk) {
      await checkFullscreen();
    }
  }

  const networkOk = isOnline && rttMs !== null && rttMs < 999;

  const coreChecks = [
    { id: 'camera', ok: !effective.cameraRequired || camOk },
    { id: 'mic', ok: !effective.micRequired || micOk },
    { id: 'fullscreen', ok: fullscreenOk },
    { id: 'network', ok: networkOk },
  ];
  const readyCount = coreChecks.filter((c) => c.ok).length;

  const allChecksPass =
    singleMonitor &&
    (!effective.cameraRequired || camOk) &&
    (!effective.micRequired || micOk) &&
    (!effective.screenShareRequired || screenOk) &&
    fullscreenOk &&
    networkOk &&
    consent;

  async function handleStart() {
    if (!allChecksPass) return;
    setBusy(true);
    setMsg(null);
    try {
      const fs = document.fullscreenElement ? true : await requestExamFullscreen();
      setFullscreenOk(fs);
      if (!fs) {
        setMsg('Fullscreen mode is required to start. Allow fullscreen and try again.');
        setBusy(false);
        return;
      }
      await onReadyToStart({
        browser: navigator.userAgent.slice(0, 120),
        singleMonitor,
        vmDetected,
        rttMs: rttMs ?? 0,
        screenShareOk: screenOk,
        cameraOk: camOk,
        micOk,
        consentAccepted: consent,
      });
    } finally {
      setBusy(false);
    }
  }

  const levelLabel =
    config.level === 3 ? 'Level 3 · High' : config.level === 2 ? 'Level 2 · Moderate' : 'Level 1 · Minimum';

  return (
    <Card
      title={title ? `Pre-flight readiness · ${title}` : 'Pre-flight readiness checklist'}
      actions={
        <div className="st-row">
          <Chip tone={readyCount === 4 ? 'good' : 'warn'}>{readyCount}/4 ready</Chip>
          <Chip tone={config.level === 3 ? 'warn' : 'neutral'}>{levelLabel}</Chip>
        </div>
      }
    >
      <div className="st-stack-md st-text-md">
        <p className="st-muted-md">
          Verify your camera, microphone, fullscreen mode, and network connection before entering the proctored environment.
        </p>

        {msg ? <Banner tone="err">{msg}</Banner> : null}

        <div className="st-stack-xs">
          {/* 1. Camera */}
          <div className="st-list-item">
            <div className="st-row">
              {effective.cameraRequired && camOk ? (
                <video
                  ref={previewVideoRef}
                  muted
                  playsInline
                  style={{
                    width: 52,
                    height: 36,
                    borderRadius: 6,
                    background: '#0f172a',
                    objectFit: 'cover',
                    border: '1px solid var(--border)',
                  }}
                />
              ) : null}
              <div>
                <div className="st-bold">Camera</div>
                <div className="st-muted-sm">
                  {effective.cameraRequired ? 'Physical webcam required for face monitoring' : 'Not required for this level'}
                </div>
              </div>
            </div>
            <div className="st-row">
              <Chip tone={!effective.cameraRequired || camOk ? 'good' : 'warn'}>
                {!effective.cameraRequired ? 'Optional' : camOk ? 'Ready' : 'Pending'}
              </Chip>
              {effective.cameraRequired ? (
                <button type="button" className="btn field-sm" onClick={() => void checkCameraAndMic()}>
                  {camOk ? 'Re-check' : 'Enable camera'}
                </button>
              ) : null}
            </div>
          </div>

          {/* 2. Microphone */}
          <div className="st-list-item">
            <div>
              <div className="st-bold">Microphone</div>
              <div className="st-muted-sm">
                {effective.micRequired ? 'Audio input active during assessment' : 'Not required for this level'}
              </div>
            </div>
            <div className="st-row">
              <Chip tone={!effective.micRequired || micOk ? 'good' : 'warn'}>
                {!effective.micRequired ? 'Optional' : micOk ? 'Ready' : 'Pending'}
              </Chip>
              {effective.micRequired ? (
                <button type="button" className="btn field-sm" onClick={() => void checkCameraAndMic()}>
                  {micOk ? 'Re-check' : 'Enable mic'}
                </button>
              ) : null}
            </div>
          </div>

          {/* 3. Fullscreen */}
          <div className="st-list-item">
            <div>
              <div className="st-bold">Fullscreen</div>
              <div className="st-muted-sm">Assessment runs locked in fullscreen mode</div>
            </div>
            <div className="st-row">
              <Chip tone={fullscreenOk ? 'good' : 'warn'}>
                {fullscreenOk ? 'Ready' : 'Required'}
              </Chip>
              {!fullscreenOk ? (
                <button type="button" className="btn field-sm" onClick={() => void checkFullscreen()}>
                  Enter fullscreen
                </button>
              ) : null}
            </div>
          </div>

          {/* 4. Network */}
          <div className="st-list-item">
            <div>
              <div className="st-bold">Network</div>
              <div className="st-muted-sm">
                {!isOnline
                  ? 'Offline — connect to the internet to proceed'
                  : rttMs !== null
                    ? `Latency ${rttMs} ms${rttMs > 800 ? ' (slow connection)' : ' · Stable'}`
                    : 'Measuring connection latency…'}
              </div>
            </div>
            <div className="st-row">
              <Chip tone={!isOnline ? 'bad' : networkOk ? (rttMs !== null && rttMs > 800 ? 'warn' : 'good') : 'warn'}>
                {!isOnline ? 'Offline' : networkOk ? 'Ready' : 'Checking'}
              </Chip>
              <button
                type="button"
                className="btn field-sm"
                disabled={checkingNet}
                onClick={() => void measureNetwork()}
              >
                {checkingNet ? 'Testing…' : 'Re-test'}
              </button>
            </div>
          </div>

          {/* Screen share when required */}
          {effective.screenShareRequired ? (
            <div className="st-list-item">
              <div>
                <div className="st-bold">Entire-screen share</div>
                <div className="st-muted-sm">Share your full monitor surface (not a single tab or window)</div>
              </div>
              <div className="st-row">
                <Chip tone={screenOk ? 'good' : 'warn'}>{screenOk ? 'Shared' : 'Required'}</Chip>
                <button type="button" className="btn field-sm" onClick={() => void enableScreenShare()}>
                  {screenOk ? 'Re-share' : 'Share screen'}
                </button>
              </div>
            </div>
          ) : null}
        </div>

        <div className="st-row-wrap">
          <Chip tone={singleMonitor ? 'good' : 'bad'}>
            Single display: {singleMonitor ? 'Pass' : 'Extra display detected'}
          </Chip>
          <Chip tone={vmDetected ? 'warn' : 'good'}>
            Environment: {vmDetected ? 'VM/remote flagged' : 'Standard'}
          </Chip>
        </div>

        <label
          style={{
            display: 'flex',
            gap: 8,
            alignItems: 'flex-start',
            fontSize: 12.5,
            padding: 10,
            background: 'var(--bg-subtle)',
            borderRadius: 6,
          }}
        >
          <input
            type="checkbox"
            checked={consent}
            onChange={(e) => setConsent(e.target.checked)}
            style={{ marginTop: 3 }}
          />
          <span>
            <strong>Monitoring notice (DPDP Act 2023):</strong> This assessment uses {levelLabel}.
            No continuous video or audio is recorded; event snapshots are captured only on proctor alerts and retained for 90 days.
          </span>
        </label>

        <div className="st-row-between">
          <button type="button" className="btn" onClick={() => void runAllChecks()}>
            Run all checks
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!allChecksPass || busy}
            onClick={() => void handleStart()}
          >
            {busy ? 'Starting…' : submitLabel}
          </button>
        </div>
      </div>
    </Card>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from './supabase';

const ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];

export interface RaisedHand {
  studentId: string;
  name: string;
  ts: number;
}

export interface PresenterState {
  micOn: boolean;
  camOn: boolean;
  screenSharing: boolean;
  note: string;
  slideIndex: number;
}

export interface AnnotationStroke {
  color: string;
  width: number;
  points: Array<{ x: number; y: number }>;
  composite?: 'source-over' | 'destination-out';
}

export function renderAnnotationStrokes(
  canvas: HTMLCanvasElement,
  strokes: readonly AnnotationStroke[],
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  for (const stroke of strokes) {
    if (stroke.points.length < 2) continue;
    ctx.save();
    ctx.globalCompositeOperation = stroke.composite ?? 'source-over';
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = stroke.width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    const first = stroke.points[0]!;
    ctx.moveTo(first.x * canvas.width, first.y * canvas.height);
    for (let i = 1; i < stroke.points.length; i++) {
      const pt = stroke.points[i]!;
      ctx.lineTo(pt.x * canvas.width, pt.y * canvas.height);
    }
    ctx.stroke();
    ctx.restore();
  }
}

export interface QuickPollState {
  id: string;
  question: string;
}

export function useFacultyBroadcast(activityId: string | null, isLive: boolean) {
  const [micOn, setMicOn] = useState(false);
  const [camOn, setCamOn] = useState(false);
  const [screenSharing, setScreenSharing] = useState(false);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [peersCount, setPeersCount] = useState(0);
  const [connectedStudentIds, setConnectedStudentIds] = useState<Set<string>>(() => new Set());
  const [raisedHands, setRaisedHands] = useState<RaisedHand[]>([]);
  const [allowedSpeakers, setAllowedSpeakers] = useState<Set<string>>(() => new Set());
  const [studentStreams, setStudentStreams] = useState<Map<string, MediaStream>>(() => new Map());
  const [presenterNote, setPresenterNote] = useState('');
  const [slideIndex, setSlideIndex] = useState(0);
  const [quickPoll, setQuickPoll] = useState<QuickPollState | null>(null);
  const [pollVotes, setPollVotes] = useState<{ yes: number; confused: number }>({ yes: 0, confused: 0 });
  const [mediaError, setMediaError] = useState<string | null>(null);

  const channelRef = useRef<RealtimeChannel | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const pcsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const studentRecvPcsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const stateRef = useRef<PresenterState>({
    micOn: false,
    camOn: false,
    screenSharing: false,
    note: '',
    slideIndex: 0,
  });

  useEffect(() => {
    stateRef.current = { micOn, camOn, screenSharing, note: presenterNote, slideIndex };
    channelRef.current?.send({
      type: 'broadcast',
      event: 'presenter_state',
      payload: stateRef.current,
    });
  }, [micOn, camOn, screenSharing, presenterNote, slideIndex]);

  const createOfferForStudent = useCallback(async (studentId: string) => {
    const ch = channelRef.current;
    if (!ch) return;

    pcsRef.current.get(studentId)?.close();
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    pcsRef.current.set(studentId, pc);
    setPeersCount(pcsRef.current.size);

    const stream = streamRef.current;
    if (stream) {
      for (const track of stream.getTracks()) {
        pc.addTrack(track, stream);
      }
    }

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        void ch.send({
          type: 'broadcast',
          event: 'rtc_ice',
          payload: { target: studentId, from: 'faculty', candidate: ev.candidate.toJSON() },
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        pcsRef.current.delete(studentId);
        setPeersCount(pcsRef.current.size);
      }
    };

    const offer = await pc.createOffer({ offerToReceiveAudio: false, offerToReceiveVideo: false });
    await pc.setLocalDescription(offer);
    await ch.send({
      type: 'broadcast',
      event: 'rtc_offer',
      payload: { target: studentId, sdp: offer },
    });
  }, []);

  useEffect(() => {
    if (!activityId || !isLive) return;
    const pcs = pcsRef.current;
    const recvPcs = studentRecvPcsRef.current;
    const ch = supabase.channel(`meet-${activityId}`, {
      config: { broadcast: { self: false } },
    });
    channelRef.current = ch;

    ch.on('broadcast', { event: 'student_join' }, ({ payload }) => {
      const sid = String((payload as { studentId?: string })?.studentId ?? '');
      if (!sid) return;
      setConnectedStudentIds((prev) => {
        if (prev.has(sid)) return prev;
        const next = new Set(prev).add(sid);
        setPeersCount((p) => Math.max(p, next.size));
        return next;
      });
      void ch.send({
        type: 'broadcast',
        event: 'presenter_state',
        payload: stateRef.current,
      });
      if (streamRef.current) {
        void createOfferForStudent(sid);
      }
    });

    ch.on('broadcast', { event: 'student_leave' }, ({ payload }) => {
      const sid = String((payload as { studentId?: string })?.studentId ?? '');
      if (!sid) return;
      setConnectedStudentIds((prev) => {
        if (!prev.has(sid)) return prev;
        const next = new Set(prev);
        next.delete(sid);
        setPeersCount(Math.max(pcs.size, next.size));
        return next;
      });
      setRaisedHands((prev) => prev.filter((h) => h.studentId !== sid));
    });

    ch.on('broadcast', { event: 'rtc_answer' }, ({ payload }) => {
      const p = payload as { studentId?: string; sdp?: RTCSessionDescriptionInit };
      if (!p.studentId || !p.sdp) return;
      const pc = pcs.get(p.studentId);
      if (pc && pc.signalingState !== 'closed') {
        void pc.setRemoteDescription(new RTCSessionDescription(p.sdp));
      }
    });

    ch.on('broadcast', { event: 'student_offer' }, async ({ payload }) => {
      const p = payload as { studentId?: string; sdp?: RTCSessionDescriptionInit };
      if (!p.studentId || !p.sdp) return;
      const sid = p.studentId;
      recvPcs.get(sid)?.close();
      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      recvPcs.set(sid, pc);

      const remoteStream = new MediaStream();
      pc.ontrack = (ev) => {
        for (const t of ev.streams[0]?.getTracks() ?? [ev.track]) {
          remoteStream.addTrack(t);
        }
        setStudentStreams((prev) => new Map(prev).set(sid, new MediaStream(remoteStream.getTracks())));
      };

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          void ch.send({
            type: 'broadcast',
            event: 'student_ice',
            payload: { target: sid, from: 'faculty', candidate: ev.candidate.toJSON() },
          });
        }
      };

      await pc.setRemoteDescription(new RTCSessionDescription(p.sdp));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await ch.send({
        type: 'broadcast',
        event: 'faculty_answer',
        payload: { target: sid, sdp: answer },
      });
    });

    ch.on('broadcast', { event: 'student_ice' }, ({ payload }) => {
      const p = payload as { target?: string; from?: string; candidate?: RTCIceCandidateInit };
      if (p.target !== 'faculty' || !p.from || !p.candidate) return;
      const pc = recvPcs.get(p.from);
      if (pc && pc.signalingState !== 'closed') {
        void pc.addIceCandidate(new RTCIceCandidate(p.candidate));
      }
    });

    ch.on('broadcast', { event: 'rtc_ice' }, ({ payload }) => {
      const p = payload as { target?: string; from?: string; candidate?: RTCIceCandidateInit };
      if (p.target !== 'faculty' || !p.from || !p.candidate) return;
      const pc = pcs.get(p.from);
      if (pc && pc.signalingState !== 'closed') {
        void pc.addIceCandidate(new RTCIceCandidate(p.candidate));
      }
    });

    ch.on('broadcast', { event: 'raise_hand' }, ({ payload }) => {
      const p = payload as { studentId?: string; name?: string };
      if (!p.studentId) return;
      const sid = p.studentId;
      setConnectedStudentIds((prev) => {
        if (prev.has(sid)) return prev;
        const next = new Set(prev).add(sid);
        setPeersCount((c) => Math.max(c, next.size));
        return next;
      });
      setRaisedHands((prev) => {
        const filtered = prev.filter((h) => h.studentId !== p.studentId);
        return [{ studentId: p.studentId!, name: p.name || 'Student', ts: Date.now() }, ...filtered].slice(0, 20);
      });
    });

    ch.on('broadcast', { event: 'lower_hand' }, ({ payload }) => {
      const p = payload as { studentId?: string };
      if (!p.studentId) return;
      setRaisedHands((prev) => prev.filter((h) => h.studentId !== p.studentId));
    });

    ch.on('broadcast', { event: 'quick_poll_vote' }, ({ payload }) => {
      const p = payload as { choice?: 'yes' | 'confused' };
      if (p.choice === 'yes' || p.choice === 'confused') {
        const c = p.choice;
        setPollVotes((prev) => ({ ...prev, [c]: prev[c] + 1 }));
      }
    });

    ch.subscribe();

    return () => {
      for (const pc of pcs.values()) pc.close();
      for (const pc of recvPcs.values()) pc.close();
      pcs.clear();
      recvPcs.clear();
      setPeersCount(0);
      setConnectedStudentIds(new Set());
      setStudentStreams(new Map());
      channelRef.current = null;
      void supabase.removeChannel(ch);
    };
  }, [activityId, isLive, createOfferForStudent]);

  const startMedia = useCallback(async (wantAudio: boolean, wantVideo: boolean) => {
    setMediaError(null);
    try {
      const prev = streamRef.current;
      if (prev) {
        for (const t of prev.getTracks()) t.stop();
      }
      if (!wantAudio && !wantVideo) {
        streamRef.current = null;
        setLocalStream(null);
        setMicOn(false);
        setCamOn(false);
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: wantAudio,
        video: wantVideo ? { width: 480, height: 360, facingMode: 'user' } : false,
      });
      streamRef.current = stream;
      setLocalStream(stream);
      setMicOn(wantAudio);
      setCamOn(wantVideo);

      for (const sid of pcsRef.current.keys()) {
        void createOfferForStudent(sid);
      }
      await channelRef.current?.send({
        type: 'broadcast',
        event: 'faculty_stream_ready',
        payload: { micOn: wantAudio, camOn: wantVideo },
      });
    } catch (err) {
      setMediaError(err instanceof Error ? err.message : 'Camera/microphone permission denied.');
    }
  }, [createOfferForStudent]);

  const stopMedia = useCallback(() => {
    const prev = streamRef.current;
    if (prev) {
      for (const t of prev.getTracks()) t.stop();
    }
    streamRef.current = null;
    setLocalStream(null);
    setMicOn(false);
    setCamOn(false);
    setScreenSharing(false);
  }, []);

  const startScreenShare = useCallback(async () => {
    setMediaError(null);
    try {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: true,
      });
      const prev = streamRef.current;
      if (prev) {
        for (const t of prev.getTracks()) t.stop();
      }
      streamRef.current = displayStream;
      setLocalStream(displayStream);
      setScreenSharing(true);
      setCamOn(false);
      displayStream.getVideoTracks()[0]?.addEventListener('ended', () => {
        setScreenSharing(false);
      });
      for (const sid of pcsRef.current.keys()) {
        void createOfferForStudent(sid);
      }
      await channelRef.current?.send({
        type: 'broadcast',
        event: 'faculty_stream_ready',
        payload: { micOn: true, camOn: false, screenSharing: true },
      });
    } catch (err) {
      setMediaError(err instanceof Error ? err.message : 'Screen share cancelled.');
    }
  }, [createOfferForStudent]);

  const sendAnnotationStroke = useCallback((stroke: AnnotationStroke) => {
    void channelRef.current?.send({
      type: 'broadcast',
      event: 'annotation_stroke',
      payload: stroke,
    });
  }, []);

  const clearAnnotations = useCallback(() => {
    void channelRef.current?.send({
      type: 'broadcast',
      event: 'annotation_clear',
      payload: {},
    });
  }, []);

  const syncAnnotations = useCallback((strokes: AnnotationStroke[]) => {
    void channelRef.current?.send({
      type: 'broadcast',
      event: 'annotation_sync',
      payload: strokes,
    });
  }, []);

  const sendLaser = useCallback((pos: { x: number; y: number } | null) => {
    void channelRef.current?.send({
      type: 'broadcast',
      event: 'laser_pos',
      payload: pos ?? { off: true },
    });
  }, []);

  const launchQuickPoll = useCallback((question: string) => {
    const poll = { id: String(Date.now()), question };
    setQuickPoll(poll);
    setPollVotes({ yes: 0, confused: 0 });
    void channelRef.current?.send({
      type: 'broadcast',
      event: 'quick_poll',
      payload: poll,
    });
  }, []);

  const closeQuickPoll = useCallback(() => {
    setQuickPoll(null);
    void channelRef.current?.send({
      type: 'broadcast',
      event: 'quick_poll',
      payload: null,
    });
  }, []);

  const allowStudentToSpeak = useCallback(async (studentId: string) => {
    setAllowedSpeakers((prev) => new Set(prev).add(studentId));
    await channelRef.current?.send({
      type: 'broadcast',
      event: 'mic_permission',
      payload: { target: studentId, allowed: true },
    });
  }, []);

  const revokeStudentMic = useCallback(async (studentId: string) => {
    setAllowedSpeakers((prev) => {
      const next = new Set(prev);
      next.delete(studentId);
      return next;
    });
    setRaisedHands((prev) => prev.filter((h) => h.studentId !== studentId));
    await channelRef.current?.send({
      type: 'broadcast',
      event: 'mic_permission',
      payload: { target: studentId, allowed: false },
    });
  }, []);

  const clearHand = useCallback((studentId: string) => {
    setRaisedHands((prev) => prev.filter((h) => h.studentId !== studentId));
  }, []);

  return {
    micOn,
    camOn,
    screenSharing,
    localStream,
    peersCount,
    connectedStudentIds,
    raisedHands,
    allowedSpeakers,
    studentStreams,
    presenterNote,
    setPresenterNote,
    slideIndex,
    setSlideIndex,
    quickPoll,
    pollVotes,
    mediaError,
    startMedia,
    startScreenShare,
    stopMedia,
    allowStudentToSpeak,
    revokeStudentMic,
    clearHand,
    sendAnnotationStroke,
    clearAnnotations,
    syncAnnotations,
    sendLaser,
    launchQuickPoll,
    closeQuickPoll,
  };
}

export function useStudentMeetViewer(
  activityId: string | null,
  isLive: boolean,
  studentId: string,
  studentName: string,
) {
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [canSpeak, setCanSpeak] = useState(false);
  const [studentMicOn, setStudentMicOn] = useState(false);
  const [presenterState, setPresenterState] = useState<PresenterState>({
    micOn: false,
    camOn: false,
    screenSharing: false,
    note: '',
    slideIndex: 0,
  });
  const [remoteStrokes, setRemoteStrokes] = useState<AnnotationStroke[]>([]);
  const [remoteLaser, setRemoteLaser] = useState<{ x: number; y: number } | null>(null);
  const [activePoll, setActivePoll] = useState<QuickPollState | null>(null);
  const [pollVoted, setPollVoted] = useState(false);
  const [handRaised, setHandRaised] = useState(false);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const sendPcRef = useRef<RTCPeerConnection | null>(null);
  const camStreamRef = useRef<MediaStream | null>(null);
  const handRaisedRef = useRef(false);

  const sendStudentStreamToFaculty = useCallback(async (stream: MediaStream) => {
    const ch = channelRef.current;
    if (!ch || !studentId) return;
    sendPcRef.current?.close();
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    sendPcRef.current = pc;
    for (const track of stream.getTracks()) {
      pc.addTrack(track, stream);
    }
    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        void ch.send({
          type: 'broadcast',
          event: 'student_ice',
          payload: { target: 'faculty', from: studentId, candidate: ev.candidate.toJSON() },
        });
      }
    };
    const offer = await pc.createOffer({ offerToReceiveAudio: false, offerToReceiveVideo: false });
    await pc.setLocalDescription(offer);
    await ch.send({
      type: 'broadcast',
      event: 'student_offer',
      payload: { studentId, sdp: offer },
    });
  }, [studentId]);

  const startStudentCamera = useCallback(async () => {
    setCameraError(null);
    try {
      const prev = camStreamRef.current;
      if (prev) {
        for (const t of prev.getTracks()) t.stop();
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 320, height: 240, facingMode: 'user' },
        audio: true,
      });
      // Mic MUST start disabled; student cannot unmute until faculty allows
      for (const aTrack of stream.getAudioTracks()) {
        aTrack.enabled = false;
      }
      camStreamRef.current = stream;
      setCameraStream(stream);
      setStudentMicOn(false);
      void sendStudentStreamToFaculty(stream);
      return true;
    } catch (err) {
      setCameraError(
        err instanceof Error
          ? `${err.message} — Camera is compulsory to attend live engagements.`
          : 'Camera permission is compulsory to attend live engagements.',
      );
      return false;
    }
  }, [sendStudentStreamToFaculty]);

  useEffect(() => {
    if (!activityId || !isLive || !studentId) return;
    const ch = supabase.channel(`meet-${activityId}`, {
      config: { broadcast: { self: false } },
    });
    channelRef.current = ch;

    const announceJoin = () => {
      void ch.send({
        type: 'broadcast',
        event: 'student_join',
        payload: { studentId, name: studentName },
      });
      if (camStreamRef.current) {
        void sendStudentStreamToFaculty(camStreamRef.current);
      }
    };

    ch.on('broadcast', { event: 'presenter_state' }, ({ payload }) => {
      const st = payload as PresenterState;
      if (st) setPresenterState(st);
    });

    ch.on('broadcast', { event: 'annotation_stroke' }, ({ payload }) => {
      const stroke = payload as AnnotationStroke;
      if (stroke?.points) setRemoteStrokes((prev) => [...prev, stroke]);
    });

    ch.on('broadcast', { event: 'annotation_clear' }, () => {
      setRemoteStrokes([]);
    });

    ch.on('broadcast', { event: 'annotation_sync' }, ({ payload }) => {
      if (Array.isArray(payload)) {
        setRemoteStrokes(payload as AnnotationStroke[]);
      }
    });

    ch.on('broadcast', { event: 'laser_pos' }, ({ payload }) => {
      const p = payload as { x?: number; y?: number; off?: boolean };
      if (p?.off || typeof p?.x !== 'number' || typeof p?.y !== 'number') {
        setRemoteLaser(null);
      } else {
        setRemoteLaser({ x: p.x, y: p.y });
      }
    });

    ch.on('broadcast', { event: 'quick_poll' }, ({ payload }) => {
      const poll = payload as QuickPollState | null;
      setActivePoll(poll);
      setPollVoted(false);
    });

    ch.on('broadcast', { event: 'faculty_stream_ready' }, () => {
      announceJoin();
      if (handRaisedRef.current) {
        void ch.send({
          type: 'broadcast',
          event: 'raise_hand',
          payload: { studentId, name: studentName },
        });
      }
    });

    ch.on('broadcast', { event: 'mic_permission' }, ({ payload }) => {
      const p = payload as { target?: string; allowed?: boolean };
      if (p.target !== studentId) return;
      const allowed = Boolean(p.allowed);
      setCanSpeak(allowed);
      if (!allowed) {
        setStudentMicOn(false);
        handRaisedRef.current = false;
        setHandRaised(false);
        if (camStreamRef.current) {
          for (const t of camStreamRef.current.getAudioTracks()) t.enabled = false;
        }
      }
    });

    ch.on('broadcast', { event: 'rtc_offer' }, async ({ payload }) => {
      const p = payload as { target?: string; sdp?: RTCSessionDescriptionInit };
      if (p.target !== studentId || !p.sdp) return;

      pcRef.current?.close();
      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      pcRef.current = pc;

      const stream = new MediaStream();
      pc.ontrack = (ev) => {
        for (const t of ev.streams[0]?.getTracks() ?? [ev.track]) {
          stream.addTrack(t);
        }
        setRemoteStream(new MediaStream(stream.getTracks()));
      };

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          void ch.send({
            type: 'broadcast',
            event: 'rtc_ice',
            payload: { target: 'faculty', from: studentId, candidate: ev.candidate.toJSON() },
          });
        }
      };

      await pc.setRemoteDescription(new RTCSessionDescription(p.sdp));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await ch.send({
        type: 'broadcast',
        event: 'rtc_answer',
        payload: { studentId, sdp: answer },
      });
    });

    ch.on('broadcast', { event: 'faculty_answer' }, ({ payload }) => {
      const p = payload as { target?: string; sdp?: RTCSessionDescriptionInit };
      if (p.target !== studentId || !p.sdp) return;
      if (sendPcRef.current && sendPcRef.current.signalingState !== 'closed') {
        void sendPcRef.current.setRemoteDescription(new RTCSessionDescription(p.sdp));
      }
    });

    ch.on('broadcast', { event: 'student_ice' }, ({ payload }) => {
      const p = payload as { target?: string; candidate?: RTCIceCandidateInit };
      if (p.target !== studentId || !p.candidate) return;
      if (sendPcRef.current && sendPcRef.current.signalingState !== 'closed') {
        void sendPcRef.current.addIceCandidate(new RTCIceCandidate(p.candidate));
      }
    });

    ch.on('broadcast', { event: 'rtc_ice' }, ({ payload }) => {
      const p = payload as { target?: string; candidate?: RTCIceCandidateInit };
      if (p.target !== studentId || !p.candidate) return;
      if (pcRef.current && pcRef.current.signalingState !== 'closed') {
        void pcRef.current.addIceCandidate(new RTCIceCandidate(p.candidate));
      }
    });

    ch.subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        announceJoin();
      }
    });

    return () => {
      if (studentId) {
        void ch.send({
          type: 'broadcast',
          event: 'student_leave',
          payload: { studentId },
        });
      }
      pcRef.current?.close();
      pcRef.current = null;
      sendPcRef.current?.close();
      sendPcRef.current = null;
      if (camStreamRef.current) {
        for (const t of camStreamRef.current.getTracks()) t.stop();
        camStreamRef.current = null;
      }
      setCameraStream(null);
      setRemoteStream(null);
      setCanSpeak(false);
      setStudentMicOn(false);
      channelRef.current = null;
      void supabase.removeChannel(ch);
    };
  }, [activityId, isLive, studentId, studentName, sendStudentStreamToFaculty]);

  const raiseHand = useCallback(async () => {
    const next = !handRaisedRef.current;
    handRaisedRef.current = next;
    setHandRaised(next);
    await channelRef.current?.send({
      type: 'broadcast',
      event: next ? 'raise_hand' : 'lower_hand',
      payload: { studentId, name: studentName },
    });
  }, [studentId, studentName]);

  const toggleStudentMic = useCallback(() => {
    if (!canSpeak || !camStreamRef.current) return;
    const next = !studentMicOn;
    for (const aTrack of camStreamRef.current.getAudioTracks()) {
      aTrack.enabled = next;
    }
    setStudentMicOn(next);
  }, [canSpeak, studentMicOn]);

  const voteQuickPoll = useCallback(async (choice: 'yes' | 'confused') => {
    setPollVoted(true);
    await channelRef.current?.send({
      type: 'broadcast',
      event: 'quick_poll_vote',
      payload: { choice, studentId },
    });
  }, [studentId]);

  return {
    remoteStream,
    cameraStream,
    cameraError,
    canSpeak,
    studentMicOn,
    presenterState,
    remoteStrokes,
    remoteLaser,
    activePoll,
    pollVoted,
    handRaised,
    startStudentCamera,
    toggleStudentMic,
    raiseHand,
    voteQuickPoll,
  };
}

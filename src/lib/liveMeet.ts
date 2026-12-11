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
  note: string;
  slideIndex: number;
}

export function useFacultyBroadcast(activityId: string | null, isLive: boolean) {
  const [micOn, setMicOn] = useState(false);
  const [camOn, setCamOn] = useState(false);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [peersCount, setPeersCount] = useState(0);
  const [raisedHands, setRaisedHands] = useState<RaisedHand[]>([]);
  const [presenterNote, setPresenterNote] = useState('');
  const [slideIndex, setSlideIndex] = useState(0);
  const [mediaError, setMediaError] = useState<string | null>(null);

  const channelRef = useRef<RealtimeChannel | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const pcsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const stateRef = useRef<PresenterState>({ micOn: false, camOn: false, note: '', slideIndex: 0 });

  useEffect(() => {
    stateRef.current = { micOn, camOn, note: presenterNote, slideIndex };
    channelRef.current?.send({
      type: 'broadcast',
      event: 'presenter_state',
      payload: stateRef.current,
    });
  }, [micOn, camOn, presenterNote, slideIndex]);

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
    const ch = supabase.channel(`meet-${activityId}`, {
      config: { broadcast: { self: false } },
    });
    channelRef.current = ch;

    ch.on('broadcast', { event: 'student_join' }, ({ payload }) => {
      const sid = String((payload as { studentId?: string })?.studentId ?? '');
      if (!sid) return;
      void ch.send({
        type: 'broadcast',
        event: 'presenter_state',
        payload: stateRef.current,
      });
      if (streamRef.current) {
        void createOfferForStudent(sid);
      }
    });

    ch.on('broadcast', { event: 'rtc_answer' }, ({ payload }) => {
      const p = payload as { studentId?: string; sdp?: RTCSessionDescriptionInit };
      if (!p.studentId || !p.sdp) return;
      const pc = pcs.get(p.studentId);
      if (pc && pc.signalingState !== 'closed') {
        void pc.setRemoteDescription(new RTCSessionDescription(p.sdp));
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
      setRaisedHands((prev) => {
        const filtered = prev.filter((h) => h.studentId !== p.studentId);
        return [{ studentId: p.studentId!, name: p.name || 'Student', ts: Date.now() }, ...filtered].slice(0, 12);
      });
    });

    ch.subscribe();

    return () => {
      for (const pc of pcs.values()) pc.close();
      pcs.clear();
      setPeersCount(0);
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

      // Re-negotiate with all connected students
      for (const sid of pcsRef.current.keys()) {
        void createOfferForStudent(sid);
      }
      // Ask any listening students to re-join so they receive the new media tracks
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
  }, []);

  const clearHand = useCallback((studentId: string) => {
    setRaisedHands((prev) => prev.filter((h) => h.studentId !== studentId));
  }, []);

  return {
    micOn,
    camOn,
    localStream,
    peersCount,
    raisedHands,
    presenterNote,
    setPresenterNote,
    slideIndex,
    setSlideIndex,
    mediaError,
    startMedia,
    stopMedia,
    clearHand,
  };
}

export function useStudentMeetViewer(
  activityId: string | null,
  isLive: boolean,
  studentId: string,
  studentName: string,
) {
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [presenterState, setPresenterState] = useState<PresenterState>({
    micOn: false,
    camOn: false,
    note: '',
    slideIndex: 0,
  });
  const [handRaised, setHandRaised] = useState(false);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);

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
    };

    ch.on('broadcast', { event: 'presenter_state' }, ({ payload }) => {
      const st = payload as PresenterState;
      if (st) setPresenterState(st);
    });

    ch.on('broadcast', { event: 'faculty_stream_ready' }, () => {
      announceJoin();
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
      pcRef.current?.close();
      pcRef.current = null;
      setRemoteStream(null);
      channelRef.current = null;
      void supabase.removeChannel(ch);
    };
  }, [activityId, isLive, studentId, studentName]);

  const raiseHand = useCallback(async () => {
    setHandRaised(true);
    await channelRef.current?.send({
      type: 'broadcast',
      event: 'raise_hand',
      payload: { studentId, name: studentName },
    });
    window.setTimeout(() => setHandRaised(false), 8000);
  }, [studentId, studentName]);

  return {
    remoteStream,
    presenterState,
    handRaised,
    raiseHand,
  };
}

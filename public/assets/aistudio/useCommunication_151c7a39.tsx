import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  doc,
  onSnapshot,
  query,
  Timestamp,
  where,
} from 'firebase/firestore';
import { db } from '../lib/firebase';
import {
  addIceCandidateDoc,
  answerVoiceCallSession,
  createVoiceCallSession,
  deleteChatMessages,
  getChatThreadId,
  markMessagesRead,
  saveDeviceFcmToken,
  sendChatMessage,
  syncAllUsersToDirectory,
  syncOwnContactProfile,
  updateVoiceCallStatus,
} from '../services/communicationService';
import {
  ChatMessage,
  ContactProfile,
  IceCandidateDoc,
  Shop,
  UserProfile,
  VoiceCall,
} from '../types';
import {
  playCallConnectedTone,
  playCallEndedTone,
  playMessagePopTone,
  startIncomingRingtone,
  startOutgoingRingback,
  stopAllCallTones,
} from '../utils/callAudio';
import { sendAppPopupNotification } from '../utils/capacitorBridge';
import {
  clearIncomingCallNativeNotification,
  initFcmPushAndForegroundBridge,
  showIncomingCallNativeNotification,
} from '../utils/fcmPushBridge';
import { toBanglaDigits } from '../utils/format';

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
  iceCandidatePoolSize: 4,
};

function timestampToMs(val: unknown): number {
  if (!val) return 0;
  if (val instanceof Timestamp) return val.toMillis();
  if (typeof val === 'object' && val !== null && 'toMillis' in val) {
    const fn = (val as { toMillis?: () => number }).toMillis;
    if (typeof fn === 'function') return fn();
  }
  if (typeof val === 'object' && val !== null && 'seconds' in val) {
    return Number((val as { seconds: number }).seconds) * 1000;
  }
  if (typeof val === 'number') return val;
  return 0;
}

/**
 * Resolves reliable millisecond sort time for a chat message,
 * falling back to the embedded timestamp inside messageId (`msg_<ms>_...`)
 * while Firestore serverTimestamp() is still pending locally.
 */
function getMessageSortMs(msg: ChatMessage | undefined): number {
  if (!msg) return 0;
  const ts = timestampToMs(msg.createdAt) || timestampToMs(msg.updatedAt);
  if (ts > 0) return ts;
  const parts = (msg.messageId || '').split('_');
  const parsed = parts.length >= 2 ? Number(parts[1]) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : Date.now();
}

export function formatCallDurationBangla(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${toBanglaDigits(String(mins).padStart(2, '0'))}:${toBanglaDigits(
    String(secs).padStart(2, '0')
  )}`;
}

export function isContactOnline(contact: ContactProfile, nowMs: number): boolean {
  const onlineMs = timestampToMs(contact.onlineAt);
  if (!onlineMs) return false;
  return nowMs - onlineMs < 95_000;
}

export type ActiveCallPhase = 'idle' | 'outgoing' | 'incoming' | 'connecting' | 'connected';

export interface ActiveCallState {
  phase: ActiveCallPhase;
  callId: string;
  peerUid: string;
  peerName: string;
  peerPhone: string;
  peerRole?: string;
  direction: 'outgoing' | 'incoming';
  muted: boolean;
  speakerOn: boolean;
  durationSec: number;
  connectionNote: string;
}

export function useCommunication(
  profile: UserProfile | null,
  authReady: boolean,
  users: UserProfile[],
  shops: Shop[],
  onNotify: (type: 'success' | 'error' | 'warning', text: string) => void,
  activeChatUid: string | null,
  hubOpen: boolean
) {
  const [contacts, setContacts] = useState<ContactProfile[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const [callState, setCallState] = useState<ActiveCallState | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const activeCallDocUnsubRef = useRef<(() => void) | null>(null);
  const activeCandidatesUnsubRef = useRef<(() => void) | null>(null);
  const ringTimeoutRef = useRef<number | null>(null);
  const callTimerRef = useRef<number | null>(null);
  const callStartMsRef = useRef<number>(0);
  const callStateRef = useRef<ActiveCallState | null>(null);
  const remoteDescSetRef = useRef<boolean>(false);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const seenIceIdsRef = useRef<Set<string>>(new Set());
  const handledIncomingCallIdsRef = useRef<Set<string>>(new Set());
  const knownMessageIdsRef = useRef<Set<string> | null>(null);
  const activeChatUidRef = useRef<string | null>(activeChatUid);
  const hubOpenRef = useRef<boolean>(hubOpen);

  useEffect(() => {
    callStateRef.current = callState;
  }, [callState]);

  useEffect(() => {
    activeChatUidRef.current = activeChatUid;
    hubOpenRef.current = hubOpen;
  }, [activeChatUid, hubOpen]);

  // Lightweight 20s clock tick so online presence dots update smoothly
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 20_000);
    return () => window.clearInterval(id);
  }, []);

  const ownShopName = useMemo(() => {
    if (!profile) return '';
    return shops.find((s) => s.shopId === profile.shopId)?.shopName || profile.shopName || '';
  }, [profile, shops]);

  // Publish own presence to /contact_directory/{uid} + refresh every 35s
  useEffect(() => {
    if (!profile || profile.status !== 'active' || !authReady) return;
    const publish = () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      void syncOwnContactProfile(profile, ownShopName).catch((err) => {
        console.warn('Contact presence sync skipped:', err);
      });
    };
    publish();
    const interval = window.setInterval(publish, 35_000);
    const onVis = () => {
      if (document.visibilityState === 'visible') publish();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [profile, authReady, ownShopName]);

  // Super Admin authoritative 1-to-1 sync: keeps /contact_directory strictly identical to /users
  // (adds new users, updates edited info, and deletes any ghost/deleted contacts from Firebase)
  const lastSyncedSignatureRef = useRef<string>('');
  useEffect(() => {
    if (!profile || profile.status !== 'active' || !authReady || profile.role !== 'super_admin') return;
    if (users.length === 0) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

    const shopMap = new Map(shops.map((s) => [s.shopId, s.shopName]));
    const signature = users
      .map(
        (u) =>
          `${u.uid}|${u.name}|${u.phone || ''}|${u.role}|${u.shopId || ''}|${
            shopMap.get(u.shopId) || u.shopName || ''
          }|${u.status}`
      )
      .sort()
      .join(';');

    if (signature === lastSyncedSignatureRef.current) return;
    lastSyncedSignatureRef.current = signature;

    void syncAllUsersToDirectory(users, shops).catch((err) => {
      lastSyncedSignatureRef.current = '';
      console.warn('Directory reconciliation skipped:', err);
    });
  }, [profile, authReady, users, shops]);

  // Register FCM Push token + Android KeepAlive Foreground Service on native Capacitor builds
  useEffect(() => {
    if (!profile || profile.status !== 'active' || !authReady) return;
    return initFcmPushAndForegroundBridge({
      onToken: (token, platform) => {
        void saveDeviceFcmToken(profile.uid, token, platform).catch((err) => {
          console.warn('FCM token save failed:', err);
        });
      },
    });
  }, [profile, authReady]);

  // Cleanup all active WebRTC & timer resources
  const teardownCallResources = useCallback(() => {
    stopAllCallTones();
    void clearIncomingCallNativeNotification();

    if (ringTimeoutRef.current !== null) {
      window.clearTimeout(ringTimeoutRef.current);
      ringTimeoutRef.current = null;
    }
    if (callTimerRef.current !== null) {
      window.clearInterval(callTimerRef.current);
      callTimerRef.current = null;
    }
    if (activeCallDocUnsubRef.current) {
      activeCallDocUnsubRef.current();
      activeCallDocUnsubRef.current = null;
    }
    if (activeCandidatesUnsubRef.current) {
      activeCandidatesUnsubRef.current();
      activeCandidatesUnsubRef.current = null;
    }
    if (pcRef.current) {
      try {
        pcRef.current.ontrack = null;
        pcRef.current.onicecandidate = null;
        pcRef.current.onconnectionstatechange = null;
        pcRef.current.close();
      } catch {
        // Ignore close error
      }
      pcRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // Ignore
        }
      });
      localStreamRef.current = null;
    }

    remoteDescSetRef.current = false;
    pendingIceRef.current = [];
    seenIceIdsRef.current.clear();
    callStartMsRef.current = 0;
    setRemoteStream(null);
    setCallState(null);
  }, []);

  // Unmount cleanup
  useEffect(() => {
    return () => {
      teardownCallResources();
    };
  }, [teardownCallResources]);

  const startCallDurationTimer = useCallback(() => {
    if (callTimerRef.current !== null) {
      window.clearInterval(callTimerRef.current);
    }
    callStartMsRef.current = Date.now();
    callTimerRef.current = window.setInterval(() => {
      const elapsed = Math.floor((Date.now() - callStartMsRef.current) / 1000);
      setCallState((prev) => (prev ? { ...prev, durationSec: elapsed } : null));
    }, 1000);
  }, []);

  // Subscribe to /contact_directory, /chat_messages, and incoming /voice_calls
  useEffect(() => {
    if (!profile || profile.status !== 'active' || !authReady) {
      if (!profile || profile.status !== 'active') {
        setContacts([]);
        setMessages([]);
        knownMessageIdsRef.current = null;
        teardownCallResources();
      }
      return;
    }

    const unsubContacts = onSnapshot(
      query(collection(db, 'contact_directory'), where('status', '==', 'active')),
      (snap) => {
        const list = snap.docs
          .map((d) => d.data() as ContactProfile)
          .filter((c) => c.uid !== profile.uid);
        setContacts(list);
      },
      (err) => {
        console.warn('Contact directory listener error:', err);
      }
    );

    const unsubMessages = onSnapshot(
      query(collection(db, 'chat_messages'), where('participants', 'array-contains', profile.uid)),
      (snap) => {
        const list = snap.docs
          .map((d) => d.data() as ChatMessage)
          .sort((a, b) => getMessageSortMs(a) - getMessageSortMs(b));

        const idSet = new Set(list.map((m) => m.messageId));
        if (knownMessageIdsRef.current !== null) {
          const incomingNew = list.filter(
            (m) =>
              !knownMessageIdsRef.current!.has(m.messageId) &&
              m.receiverUid === profile.uid &&
              m.type !== 'call_log'
          );
          if (incomingNew.length > 0) {
            const latest = incomingNew[incomingNew.length - 1];
            const isViewingThread =
              hubOpenRef.current && activeChatUidRef.current === latest.senderUid;
            if (!isViewingThread) {
              playMessagePopTone();
              void sendAppPopupNotification(
                {
                  id: `chat_${latest.messageId}`,
                  title: `${latest.senderName} sent a message`,
                  body:
                    latest.type === 'voice'
                      ? `Voice message (${formatCallDurationBangla(latest.audioDurationSec)})`
                      : latest.text,
                  summaryText: 'New Message',
                  page: 'dashboard',
                },
                () => {}
              );
            }
          }
        }
        knownMessageIdsRef.current = idSet;
        setMessages(list);
      },
      (err) => {
        console.warn('Chat messages listener error:', err);
      }
    );

    const unsubCalls = onSnapshot(
      query(collection(db, 'voice_calls'), where('participants', 'array-contains', profile.uid)),
      (snap) => {
        const now = Date.now();
        const incomingRinging = snap.docs
          .map((d) => d.data() as VoiceCall)
          .filter((c) => {
            if (c.calleeUid !== profile.uid || c.status !== 'ringing') return false;
            const createdMs = timestampToMs(c.createdAt);
            // Ignore stale calls older than 90 seconds
            if (createdMs && now - createdMs > 90_000) return false;
            return true;
          })
          .sort((a, b) => timestampToMs(b.createdAt) - timestampToMs(a.createdAt));

        const current = callStateRef.current;

        // If we are currently showing an incoming ringing call and it's no longer ringing on server, close overlay
        if (current && current.phase === 'incoming') {
          const stillRinging = incomingRinging.some((c) => c.callId === current.callId);
          if (!stillRinging) {
            teardownCallResources();
            return;
          }
        }

        // Trigger full-screen incoming call overlay if idle
        if (!current && incomingRinging.length > 0) {
          const newest = incomingRinging[0];
          if (handledIncomingCallIdsRef.current.has(newest.callId)) return;
          handledIncomingCallIdsRef.current.add(newest.callId);

          setCallState({
            phase: 'incoming',
            callId: newest.callId,
            peerUid: newest.callerUid,
            peerName: newest.callerName,
            peerPhone: newest.callerPhone,
            peerRole: newest.callerRole,
            direction: 'incoming',
            muted: false,
            speakerOn: true,
            durationSec: 0,
            connectionNote: 'Incoming voice call...',
          });
          startIncomingRingtone();
          void showIncomingCallNativeNotification({
            callId: newest.callId,
            callerName: newest.callerName,
            callerPhone: newest.callerPhone,
          });
        }
      },
      (err) => {
        console.warn('Voice calls listener error:', err);
      }
    );

    return () => {
      unsubContacts();
      unsubMessages();
      unsubCalls();
    };
  }, [profile, authReady, teardownCallResources]);

  const acquireMicrophone = async (): Promise<MediaStream> => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Microphone support is not available on this device.');
    }
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
    } catch {
      throw new Error('Please allow microphone permission to make a call.');
    }
  };

  const attachPeerConnection = useCallback(
    (callId: string, participants: string[], localStream: MediaStream, myUid: string) => {
      const pc = new RTCPeerConnection(RTC_CONFIG);
      pcRef.current = pc;
      remoteDescSetRef.current = false;
      pendingIceRef.current = [];
      seenIceIdsRef.current.clear();

      localStream.getTracks().forEach((track) => {
        pc.addTrack(track, localStream);
      });

      const incomingStream = new MediaStream();
      pc.ontrack = (event) => {
        event.streams[0]?.getTracks().forEach((track) => {
          incomingStream.addTrack(track);
        });
        if (event.track && !incomingStream.getTracks().includes(event.track)) {
          incomingStream.addTrack(event.track);
        }
        setRemoteStream(new MediaStream(incomingStream.getTracks()));
      };

      pc.onicecandidate = (event) => {
        if (event.candidate) {
          void addIceCandidateDoc({
            callId,
            participants,
            senderUid: myUid,
            candidate: event.candidate.toJSON(),
          }).catch(() => {});
        }
      };

      pc.onconnectionstatechange = () => {
        const st = pc.connectionState;
        if (st === 'connected') {
          setCallState((prev) =>
            prev
              ? { ...prev, phase: 'connected', connectionNote: 'Connected' }
              : null
          );
        } else if (st === 'failed' || st === 'disconnected') {
          setCallState((prev) =>
            prev ? { ...prev, connectionNote: 'Reconnecting network...' } : null
          );
        }
      };

      // Subscribe to remote ICE candidates
      activeCandidatesUnsubRef.current = onSnapshot(
        query(
          collection(db, 'voice_calls', callId, 'candidates'),
          where('participants', 'array-contains', myUid)
        ),
        (snap) => {
          snap.docChanges().forEach((change) => {
            if (change.type !== 'added') return;
            const data = change.doc.data() as IceCandidateDoc;
            if (data.senderUid === myUid || seenIceIdsRef.current.has(data.candidateId)) return;
            seenIceIdsRef.current.add(data.candidateId);

            const iceInit: RTCIceCandidateInit = {
              candidate: data.candidate,
              sdpMid: data.sdpMid || null,
              sdpMLineIndex: data.sdpMLineIndex >= 0 ? data.sdpMLineIndex : null,
            };

            if (remoteDescSetRef.current && pc.remoteDescription) {
              void pc.addIceCandidate(new RTCIceCandidate(iceInit)).catch(() => {});
            } else {
              pendingIceRef.current.push(iceInit);
            }
          });
        },
        () => {}
      );

      return pc;
    },
    []
  );

  const flushPendingIce = useCallback(async (pc: RTCPeerConnection) => {
    remoteDescSetRef.current = true;
    const queued = [...pendingIceRef.current];
    pendingIceRef.current = [];
    for (const ice of queued) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(ice));
      } catch {
        // Ignore stale candidate
      }
    }
  }, []);

  // Outgoing voice call
  const startCall = useCallback(
    async (contact: ContactProfile) => {
      if (!profile || profile.status !== 'active') return;
      if (callStateRef.current) {
        onNotify('warning', 'A call is already in progress.');
        return;
      }

      try {
        const localStream = await acquireMicrophone();
        localStreamRef.current = localStream;

        const participants = [profile.uid, contact.uid].sort();
        // Create temp PC to generate offer SDP first
        const pc = new RTCPeerConnection(RTC_CONFIG);
        pcRef.current = pc;
        remoteDescSetRef.current = false;
        pendingIceRef.current = [];
        seenIceIdsRef.current.clear();

        localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));

        const incomingStream = new MediaStream();
        pc.ontrack = (event) => {
          event.streams[0]?.getTracks().forEach((track) => {
            incomingStream.addTrack(track);
          });
          if (event.track && !incomingStream.getTracks().includes(event.track)) {
            incomingStream.addTrack(event.track);
          }
          setRemoteStream(new MediaStream(incomingStream.getTracks()));
        };

        const earlyLocalIce: RTCIceCandidateInit[] = [];
        let createdCallId = '';

        pc.onicecandidate = (event) => {
          if (!event.candidate) return;
          const json = event.candidate.toJSON();
          if (createdCallId) {
            void addIceCandidateDoc({
              callId: createdCallId,
              participants,
              senderUid: profile.uid,
              candidate: json,
            }).catch(() => {});
          } else {
            earlyLocalIce.push(json);
          }
        };

        pc.onconnectionstatechange = () => {
          const st = pc.connectionState;
          if (st === 'connected') {
            setCallState((prev) =>
              prev ? { ...prev, phase: 'connected', connectionNote: 'Connected' } : null
            );
          } else if (st === 'failed' || st === 'disconnected') {
            setCallState((prev) =>
              prev ? { ...prev, connectionNote: 'Weak network, attempting to hold connection...' } : null
            );
          }
        };

        const offer = await pc.createOffer({ offerToReceiveAudio: true });
        await pc.setLocalDescription(offer);

        createdCallId = await createVoiceCallSession({
          caller: profile,
          callee: {
            uid: contact.uid,
            name: contact.name,
            phone: contact.phone,
          },
          offerSdp: offer.sdp || '',
        });

        // Push any early ICE candidates collected before doc creation
        for (const ice of earlyLocalIce) {
          void addIceCandidateDoc({
            callId: createdCallId,
            participants,
            senderUid: profile.uid,
            candidate: ice,
          }).catch(() => {});
        }

        setCallState({
          phase: 'outgoing',
          callId: createdCallId,
          peerUid: contact.uid,
          peerName: contact.name,
          peerPhone: contact.phone,
          peerRole: contact.role,
          direction: 'outgoing',
          muted: false,
          speakerOn: true,
          durationSec: 0,
          connectionNote: 'Ringing...',
        });
        startOutgoingRingback();

        // Listen for remote ICE candidates
        activeCandidatesUnsubRef.current = onSnapshot(
          query(
            collection(db, 'voice_calls', createdCallId, 'candidates'),
            where('participants', 'array-contains', profile.uid)
          ),
          (snap) => {
            snap.docChanges().forEach((change) => {
              if (change.type !== 'added') return;
              const data = change.doc.data() as IceCandidateDoc;
              if (data.senderUid === profile.uid || seenIceIdsRef.current.has(data.candidateId)) {
                return;
              }
              seenIceIdsRef.current.add(data.candidateId);
              const iceInit: RTCIceCandidateInit = {
                candidate: data.candidate,
                sdpMid: data.sdpMid || null,
                sdpMLineIndex: data.sdpMLineIndex >= 0 ? data.sdpMLineIndex : null,
              };
              if (remoteDescSetRef.current && pc.remoteDescription) {
                void pc.addIceCandidate(new RTCIceCandidate(iceInit)).catch(() => {});
              } else {
                pendingIceRef.current.push(iceInit);
              }
            });
          },
          () => {}
        );

        // Listen to call status changes (answered / rejected / ended)
        let answerApplied = false;
        activeCallDocUnsubRef.current = onSnapshot(
          doc(db, 'voice_calls', createdCallId),
          async (snap) => {
            if (!snap.exists()) return;
            const callDoc = snap.data() as VoiceCall;

            if (callDoc.status === 'answered' && callDoc.answerSdp && !answerApplied) {
              answerApplied = true;
              if (ringTimeoutRef.current !== null) {
                window.clearTimeout(ringTimeoutRef.current);
                ringTimeoutRef.current = null;
              }
              stopAllCallTones();
              playCallConnectedTone();
              setCallState((prev) =>
                prev ? { ...prev, phase: 'connected', connectionNote: 'In call' } : null
              );
              startCallDurationTimer();

              try {
                await pc.setRemoteDescription({
                  type: 'answer',
                  sdp: callDoc.answerSdp,
                });
                await flushPendingIce(pc);
              } catch (err) {
                console.warn('Error applying answer SDP:', err);
              }
            } else if (callDoc.status === 'rejected') {
              playCallEndedTone();
              teardownCallResources();
              onNotify('warning', `${contact.name} declined the call.`);
              void sendChatMessage({
                senderUid: profile.uid,
                senderName: profile.name,
                receiverUid: contact.uid,
                type: 'call_log',
                text: 'Call not answered',
              }).catch(() => {});
            } else if (callDoc.status === 'ended') {
              playCallEndedTone();
              teardownCallResources();
            }
          },
          () => {}
        );

        // Auto-timeout after 45s if unanswered
        ringTimeoutRef.current = window.setTimeout(() => {
          const cur = callStateRef.current;
          if (cur && cur.callId === createdCallId && cur.phase === 'outgoing') {
            void updateVoiceCallStatus(createdCallId, 'missed').catch(() => {});
            void sendChatMessage({
              senderUid: profile.uid,
              senderName: profile.name,
              receiverUid: contact.uid,
              type: 'call_log',
              text: 'Missed voice call',
            }).catch(() => {});
            playCallEndedTone();
            teardownCallResources();
            onNotify('warning', `${contact.name} did not answer the call.`);
          }
        }, 45_000);
      } catch (err) {
        teardownCallResources();
        onNotify(
          'error',
          err instanceof Error ? err.message : 'Failed to start the call.'
        );
      }
    },
    [profile, onNotify, teardownCallResources, startCallDurationTimer, flushPendingIce]
  );

  // Accept incoming call
  const acceptIncomingCall = useCallback(async () => {
    const current = callStateRef.current;
    if (!profile || !current || current.phase !== 'incoming') return;

    stopAllCallTones();
    void clearIncomingCallNativeNotification();

    setCallState((prev) =>
      prev ? { ...prev, phase: 'connecting', connectionNote: 'Connecting...' } : null
    );

    try {
      const localStream = await acquireMicrophone();
      localStreamRef.current = localStream;

      const participants = [profile.uid, current.peerUid].sort();
      const pc = attachPeerConnection(current.callId, participants, localStream, profile.uid);

      // Watch call doc for offerSdp & remote hangup
      let answeredOnce = false;
      activeCallDocUnsubRef.current = onSnapshot(
        doc(db, 'voice_calls', current.callId),
        async (snap) => {
          if (!snap.exists()) return;
          const callDoc = snap.data() as VoiceCall;

          if (!answeredOnce && callDoc.offerSdp && callDoc.status === 'ringing') {
            answeredOnce = true;
            try {
              await pc.setRemoteDescription({
                type: 'offer',
                sdp: callDoc.offerSdp,
              });
              await flushPendingIce(pc);
              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              await answerVoiceCallSession(current.callId, answer.sdp || '');

              playCallConnectedTone();
              setCallState((prev) =>
                prev ? { ...prev, phase: 'connected', connectionNote: 'In call' } : null
              );
              startCallDurationTimer();
            } catch (err) {
              console.warn('Error answering call:', err);
              teardownCallResources();
              onNotify('error', 'Failed to connect the call.');
            }
          } else if (callDoc.status === 'ended' || callDoc.status === 'missed') {
            playCallEndedTone();
            teardownCallResources();
          }
        },
        () => {}
      );
    } catch (err) {
      void updateVoiceCallStatus(current.callId, 'rejected').catch(() => {});
      teardownCallResources();
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Failed to enable microphone.'
      );
    }
  }, [profile, attachPeerConnection, flushPendingIce, startCallDurationTimer, teardownCallResources, onNotify]);

  // Reject incoming call
  const rejectIncomingCall = useCallback(async () => {
    const current = callStateRef.current;
    if (!current || current.phase !== 'incoming') return;
    const callId = current.callId;
    playCallEndedTone();
    teardownCallResources();
    try {
      await updateVoiceCallStatus(callId, 'rejected');
    } catch {
      // Ignore if caller already ended
    }
  }, [teardownCallResources]);

  // End active or outgoing call
  const endCurrentCall = useCallback(async () => {
    const current = callStateRef.current;
    if (!current || !profile) return;
    const { callId, phase, peerUid, durationSec, direction } = current;
    playCallEndedTone();
    teardownCallResources();

    try {
      if (phase === 'outgoing') {
        await updateVoiceCallStatus(callId, 'missed');
        await sendChatMessage({
          senderUid: profile.uid,
          senderName: profile.name,
          receiverUid: peerUid,
          type: 'call_log',
          text: 'Missed voice call',
        });
      } else if (phase === 'connected' || phase === 'connecting') {
        await updateVoiceCallStatus(callId, 'ended');
        if (durationSec > 0 && direction === 'outgoing') {
          await sendChatMessage({
            senderUid: profile.uid,
            senderName: profile.name,
            receiverUid: peerUid,
            type: 'call_log',
            text: `Voice call — ${formatCallDurationBangla(durationSec)}`,
          });
        }
      } else if (phase === 'incoming') {
        await updateVoiceCallStatus(callId, 'rejected');
      }
    } catch {
      // Ignore status race if other side already ended
    }
  }, [profile, teardownCallResources]);

  const toggleMute = useCallback(() => {
    setCallState((prev) => {
      if (!prev) return null;
      const nextMuted = !prev.muted;
      localStreamRef.current?.getAudioTracks().forEach((track) => {
        track.enabled = !nextMuted;
      });
      return { ...prev, muted: nextMuted };
    });
  }, []);

  const toggleSpeaker = useCallback(() => {
    setCallState((prev) => (prev ? { ...prev, speakerOn: !prev.speakerOn } : null));
  }, []);

  // Chat actions
  const sendText = useCallback(
    async (contact: ContactProfile, text: string) => {
      if (!profile) return;
      const trimmed = text.trim();
      if (!trimmed) return;
      await sendChatMessage({
        senderUid: profile.uid,
        senderName: profile.name,
        receiverUid: contact.uid,
        type: 'text',
        text: trimmed,
      });
    },
    [profile]
  );

  const sendVoice = useCallback(
    async (
      contact: ContactProfile,
      audioData: string,
      audioMime: string,
      audioDurationSec: number
    ) => {
      if (!profile) return;
      await sendChatMessage({
        senderUid: profile.uid,
        senderName: profile.name,
        receiverUid: contact.uid,
        type: 'voice',
        text: '',
        audioData,
        audioMime,
        audioDurationSec,
      });
    },
    [profile]
  );

  const markThreadRead = useCallback(
    async (peerUid: string) => {
      if (!profile) return;
      const unreadIds = messages
        .filter((m) => m.senderUid === peerUid && m.receiverUid === profile.uid && !m.read)
        .map((m) => m.messageId);
      if (unreadIds.length === 0) return;
      try {
        await markMessagesRead(unreadIds);
      } catch {
        // Ignore race condition
      }
    },
    [profile, messages]
  );

  const deleteMessages = useCallback(
    async (messageIds: string[]) => {
      if (!profile || messageIds.length === 0) return;
      await deleteChatMessages(messageIds);
    },
    [profile]
  );

  // Derived thread summaries & unread counts
  const unreadByContact = useMemo(() => {
    const map = new Map<string, number>();
    if (!profile) return map;
    for (const m of messages) {
      if (m.receiverUid === profile.uid && !m.read && m.type !== 'call_log') {
        map.set(m.senderUid, (map.get(m.senderUid) || 0) + 1);
      }
    }
    return map;
  }, [messages, profile]);

  const totalUnreadMessages = useMemo(() => {
    let sum = 0;
    unreadByContact.forEach((v) => {
      sum += v;
    });
    return sum;
  }, [unreadByContact]);

  const lastMessageByContact = useMemo(() => {
    const map = new Map<string, ChatMessage>();
    if (!profile) return map;
    for (const m of messages) {
      const peerUid = m.senderUid === profile.uid ? m.receiverUid : m.senderUid;
      map.set(peerUid, m);
    }
    return map;
  }, [messages, profile]);

  const getThreadMessages = useCallback(
    (peerUid: string): ChatMessage[] => {
      if (!profile) return [];
      const threadId = getChatThreadId(profile.uid, peerUid);
      return messages.filter((m) => m.threadId === threadId);
    },
    [messages, profile]
  );

  // Strictly align Call List with User Management (/users) when available,
  // merging live online presence from /contact_directory so counts & entries always match 1-to-1.
  const syncedContacts = useMemo(() => {
    if (!profile) return [];
    if ((profile.role === 'super_admin' || profile.role === 'tarek') && users.length > 0) {
      const dirByUid = new Map(contacts.map((c) => [c.uid, c]));
      const shopMap = new Map(shops.map((s) => [s.shopId, s.shopName]));
      return users
        .filter((u) => u.uid !== profile.uid && u.status === 'active')
        .map((u): ContactProfile => {
          const dir = dirByUid.get(u.uid);
          return {
            uid: u.uid,
            name: u.name,
            phone: u.phone || '',
            role: u.role,
            shopId: u.shopId || '',
            shopName: shopMap.get(u.shopId) || u.shopName || dir?.shopName || '',
            status: u.status,
            onlineAt: dir?.onlineAt,
            updatedAt: dir?.updatedAt ?? u.updatedAt,
          };
        });
    }
    return contacts;
  }, [profile, users, shops, contacts]);

  // WhatsApp-style sorting: most recent sent OR received message ALWAYS at the very top
  const sortedContacts = useMemo(() => {
    return [...syncedContacts].sort((a, b) => {
      const lastA = getMessageSortMs(lastMessageByContact.get(a.uid));
      const lastB = getMessageSortMs(lastMessageByContact.get(b.uid));
      if (lastA !== lastB) return lastB - lastA;
      const onA = isContactOnline(a, nowTick) ? 1 : 0;
      const onB = isContactOnline(b, nowTick) ? 1 : 0;
      if (onA !== onB) return onB - onA;
      return a.name.localeCompare(b.name);
    });
  }, [syncedContacts, lastMessageByContact, nowTick]);

  return {
    contacts: sortedContacts,
    nowTick,
    totalUnreadMessages,
    unreadByContact,
    lastMessageByContact,
    getThreadMessages,
    sendText,
    sendVoice,
    markThreadRead,
    deleteMessages,
    callState,
    remoteStream,
    startCall,
    acceptIncomingCall,
    rejectIncomingCall,
    endCurrentCall,
    toggleMute,
    toggleSpeaker,
  };
}

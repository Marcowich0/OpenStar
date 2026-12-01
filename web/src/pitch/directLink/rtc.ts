// The part of WebRTC a Direct link uses (ADR 0010), as interfaces, so the
// Phone's and the Stage's halves run on fakes in tests (`testRtc.ts`) and on
// `RTCPeerConnection` in the browser.

/** The part of `RTCDataChannel` a Direct link uses. */
export interface LinkChannel {
  readonly label: string;
  readonly readyState: RTCDataChannelState;
  /** Bytes sent that the channel has not yet put on the network. */
  readonly bufferedAmount: number;
  binaryType: BinaryType;
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  send: (data: ArrayBuffer) => void;
  close: () => void;
}

/** An ICE candidate as a Direct link step carries it. */
export interface LinkCandidate {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
}

/** The part of `RTCPeerConnection` a Direct link uses. */
export interface LinkPeer {
  readonly connectionState: RTCPeerConnectionState;
  readonly localDescription: { sdp: string } | null;
  onicecandidate:
    ((event: { candidate: Partial<LinkCandidate> | null }) => void) | null;
  ondatachannel: ((event: { channel: LinkChannel }) => void) | null;
  onconnectionstatechange: (() => void) | null;
  createDataChannel: (
    label: string,
    init: { ordered: boolean; maxRetransmits: number },
  ) => LinkChannel;
  createOffer: () => Promise<{ type: RTCSdpType; sdp?: string }>;
  createAnswer: () => Promise<{ type: RTCSdpType; sdp?: string }>;
  setLocalDescription: (description: {
    type: RTCSdpType;
    sdp?: string;
  }) => Promise<void>;
  setRemoteDescription: (description: {
    type: RTCSdpType;
    sdp: string;
  }) => Promise<void>;
  addIceCandidate: (candidate: LinkCandidate) => Promise<void>;
  close: () => void;
}

export type CreatePeer = () => LinkPeer;

/**
 * The browser's peer connections, or `null` where there is no WebRTC (then
 * readings always go over the WebSocket). No ICE servers: a Direct link
 * uses host candidates only, so nothing ever leaves the local network, and
 * it simply never opens across networks.
 */
export function browserPeers(): CreatePeer | null {
  if (typeof RTCPeerConnection === "undefined") return null;
  return () => new RTCPeerConnection({ iceServers: [] }) as unknown as LinkPeer;
}

/** A candidate step's `RTCIceCandidateInit`, or `null` for end-of-candidates. */
export function candidateOf(
  candidate: Partial<LinkCandidate> | null,
): LinkCandidate | null {
  if (!candidate?.candidate) return null;
  return {
    candidate: candidate.candidate,
    sdpMid: candidate.sdpMid ?? null,
    sdpMLineIndex: candidate.sdpMLineIndex ?? null,
  };
}

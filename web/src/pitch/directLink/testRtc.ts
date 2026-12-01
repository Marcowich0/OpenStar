// Tests only: an in-memory WebRTC for Direct links. Peers made by one fake
// network find each other by their SDP; the offerer's channel opens once it
// has applied the answer and each side has added one of the other's
// candidates. Channel messages are delivered at once, unless the test holds
// them (`hold`) to reorder or lose them, or the network is a black hole.

import type { LinkCandidate, LinkChannel, LinkPeer } from "./rtc";

export interface FakeNetwork {
  createPeer: () => LinkPeer;
  peers: FakePeer[];
  /** While true, every channel message is lost. */
  blackHole: boolean;
  /** While true, messages wait in `held` until the test delivers them. */
  hold: boolean;
  held: { to: FakeChannel; data: ArrayBuffer }[];
  /** Delivers the held messages in the order given (default: as sent). */
  deliver: (order?: (held: FakeNetwork["held"]) => FakeNetwork["held"]) => void;
  /** Never connects: offers and answers go through, the channel never opens. */
  unreachable: boolean;
}

export class FakeChannel implements LinkChannel {
  readyState: RTCDataChannelState = "connecting";
  /** Set by a test: bytes the channel has not yet put on the network. */
  bufferedAmount = 0;
  binaryType: BinaryType = "blob";
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  other: FakeChannel | null = null;
  sent: ArrayBuffer[] = [];

  constructor(
    readonly label: string,
    private readonly network: FakeNetwork,
  ) {}

  send(data: ArrayBuffer) {
    if (this.readyState !== "open") throw new Error("the channel is not open");
    this.sent.push(data);
    const to = this.other;
    if (!to || this.network.blackHole) return;
    if (this.network.hold) {
      this.network.held.push({ to, data });
      return;
    }
    to.receive(data);
  }

  receive(data: ArrayBuffer) {
    if (this.readyState === "open") this.onmessage?.({ data });
  }

  open() {
    this.readyState = "open";
    this.onopen?.();
  }

  close() {
    if (this.readyState === "closed") return;
    this.readyState = "closed";
    this.onclose?.();
    const other = this.other;
    this.other = null;
    if (other && other.readyState !== "closed") {
      other.other = null;
      other.close();
    }
  }
}

export class FakePeer implements LinkPeer {
  static next = 1;
  readonly id = FakePeer.next++;
  connectionState: RTCPeerConnectionState = "new";
  localDescription: { sdp: string } | null = null;
  onicecandidate:
    ((event: { candidate: Partial<LinkCandidate> | null }) => void) | null =
    null;
  ondatachannel: ((event: { channel: LinkChannel }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  channel: FakeChannel | null = null;
  remote: FakePeer | null = null;
  candidatesAdded = 0;
  answerApplied = false;
  closed = false;

  constructor(private readonly network: FakeNetwork) {}

  createDataChannel(label: string) {
    this.channel = new FakeChannel(label, this.network);
    return this.channel;
  }

  createOffer() {
    return Promise.resolve({
      type: "offer" as const,
      sdp: `fake:${String(this.id)}`,
    });
  }

  createAnswer() {
    return Promise.resolve({
      type: "answer" as const,
      sdp: `fake:${String(this.id)}`,
    });
  }

  setLocalDescription(description: { sdp?: string }) {
    this.localDescription = { sdp: description.sdp ?? "" };
    queueMicrotask(() => {
      if (this.closed) return;
      this.onicecandidate?.({
        candidate: {
          candidate: `candidate:${String(this.id)} 1 udp 1 192.168.1.${String(this.id)} 5000 typ host`,
          sdpMid: "0",
          sdpMLineIndex: 0,
        },
      });
      this.onicecandidate?.({ candidate: null });
    });
    return Promise.resolve();
  }

  setRemoteDescription(description: { type: RTCSdpType; sdp: string }) {
    const id = Number(description.sdp.replace("fake:", ""));
    const remote = this.network.peers.find((peer) => peer.id === id);
    if (!remote) return Promise.reject(new Error("no such peer"));
    this.remote = remote;
    if (description.type === "answer") this.answerApplied = true;
    this.tryConnect();
    return Promise.resolve();
  }

  addIceCandidate() {
    this.candidatesAdded += 1;
    this.tryConnect();
    return Promise.resolve();
  }

  /** The offerer connects once both sides have the other's candidate. */
  tryConnect() {
    const offerer = this.channel ? this : this.remote;
    const answerer = offerer?.remote;
    if (
      !offerer?.channel ||
      !answerer ||
      offerer.channel.other ||
      !offerer.answerApplied ||
      offerer.candidatesAdded === 0 ||
      answerer.candidatesAdded === 0 ||
      offerer.closed ||
      answerer.closed ||
      this.network.unreachable
    )
      return;
    const ours = offerer.channel;
    const theirs = new FakeChannel(ours.label, this.network);
    ours.other = theirs;
    theirs.other = ours;
    queueMicrotask(() => {
      if (offerer.closed || answerer.closed) return;
      for (const peer of [offerer, answerer]) {
        peer.connectionState = "connected";
        peer.onconnectionstatechange?.();
      }
      answerer.ondatachannel?.({ channel: theirs });
      theirs.readyState = "open";
      ours.open();
    });
  }

  /** Fails the connection, as ICE does when the network goes away. */
  fail() {
    this.connectionState = "failed";
    this.onconnectionstatechange?.();
  }

  close() {
    this.closed = true;
    this.connectionState = "closed";
    this.channel?.close();
  }
}

export function createFakeNetwork(): FakeNetwork {
  const network: FakeNetwork = {
    peers: [],
    blackHole: false,
    hold: false,
    held: [],
    unreachable: false,
    createPeer() {
      const peer = new FakePeer(network);
      network.peers.push(peer);
      return peer;
    },
    deliver(order = (held) => held) {
      const held = order(network.held);
      network.held = [];
      for (const { to, data } of held) to.receive(data);
    },
  };
  return network;
}

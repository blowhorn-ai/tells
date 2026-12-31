import { parseIceCandidate, sleep, unique } from "./utils.js";
import { collectPerformanceMemorySnapshot } from "./performance-memory.js";

const PING_TIMEOUT_MS = 1_000;

export async function collectNetwork(state) {
  const [ping, webrtc, dnsResolver] = await Promise.all([collectPing(state), collectWebRtcLeak(), collectDnsResolver()]);
  return { ping, webrtc, dnsResolver, connection: collectConnectionInfo() };
}

async function collectPing(state) {
  const timings = [];
  const memorySamples = [];
  for (let i = 0; i < 5; i += 1) {
    const start = performance.now();
    const memory = collectPerformanceMemorySnapshot(performance.now() - state.startedAt);
    if (memory.supported) memorySamples.push(memory);
    try {
      await fetch(buildPingUrl(i, memory), {
        cache: "no-store",
        signal: AbortSignal.timeout(PING_TIMEOUT_MS)
      });
      timings.push(performance.now() - start);
    } catch (error) {
      timings.push(null);
    }
    await sleep(80);
  }
  const good = timings.filter((value) => typeof value === "number").sort((a, b) => a - b);
  return {
    timingsMs: timings.map((value) => value == null ? null : Math.round(value * 10) / 10),
    minMs: good.length ? Math.round(good[0] * 10) / 10 : null,
    medianMs: good.length ? Math.round(good[Math.floor(good.length / 2)] * 10) / 10 : null,
    maxMs: good.length ? Math.round(good[good.length - 1] * 10) / 10 : null,
    memorySamples
  };
}

function buildPingUrl(index, memory) {
  const url = new URL("/api/ping", location.origin);
  url.searchParams.set("i", String(index));
  url.searchParams.set("t", String(Date.now()));
  if (memory.supported) {
    url.searchParams.set("heapUsed", String(memory.usedJSHeapSize));
    url.searchParams.set("heapTotal", String(memory.totalJSHeapSize));
    url.searchParams.set("heapLimit", String(memory.jsHeapSizeLimit));
    url.searchParams.set("heapRatio", String(memory.usedRatio));
  }
  return `${url.pathname}${url.search}`;
}

async function collectWebRtcLeak() {
  if (!window.RTCPeerConnection) return { supported: false };
  const candidates = [];
  let pc;
  try {
    pc = new RTCPeerConnection({ iceServers: [{ urls: ["stun:stun.l.google.com:19302"] }] });
    pc.createDataChannel("blowhorn-tells");
    pc.onicecandidate = (event) => {
      if (event.candidate?.candidate) candidates.push(event.candidate.candidate);
    };
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await sleep(2500);
  } catch (error) {
    return { supported: true, error: String(error && error.message ? error.message : error), candidates };
  } finally {
    if (pc) pc.close();
  }

  const parsed = candidates.map(parseIceCandidate).filter(Boolean);
  const publicIps = unique(parsed.filter((item) => item.isPublic).map((item) => item.address));
  const privateIps = unique(parsed.filter((item) => item.isPrivate).map((item) => item.address));
  const mdnsHosts = unique(parsed.filter((item) => item.isMdns).map((item) => item.address));
  return { supported: true, candidates: parsed, publicIps, privateIps, mdnsHosts };
}

// Asks a public service that answers from its own authoritative DNS server which resolver looked up a one-off
// name for this browser. The service sees the visitor's IP address, as any site the browser opens does; the page
// footer and README say so. A failure reads as "not checked", never as a clean result.
async function collectDnsResolver() {
  try {
    const res = await fetch("https://edns.ip-api.com/json", { cache: "no-store", signal: AbortSignal.timeout(5000) });
    const data = await res.json();
    const resolverIp = data?.dns?.ip;
    if (typeof resolverIp !== "string" || !resolverIp) return { supported: true, error: "The service named no resolver." };
    return { supported: true, resolverIp, label: typeof data.dns.geo === "string" ? data.dns.geo.slice(0, 120) : null };
  } catch (error) {
    return { supported: true, error: String(error && error.message ? error.message : error) };
  }
}

function collectConnectionInfo() {
  const c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  if (!c) return null;
  return {
    effectiveType: c.effectiveType || null,
    downlink: c.downlink || null,
    rtt: c.rtt || null,
    saveData: c.saveData || false,
    type: c.type || null
  };
}

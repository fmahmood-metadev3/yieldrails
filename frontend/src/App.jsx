import React, { useEffect, useMemo, useState, useCallback } from "react";
import { ethers } from "ethers";
import { VAULT_ABI, POLICY_ABI, PROTOCOL_ABI, STATUS, ACTION, MODE } from "./abis.js";

const fmt = (x) => Number(ethers.formatUnits(x ?? 0n, 6)).toLocaleString(undefined, { maximumFractionDigits: 0 });
const short = (a) => (a ? a.slice(0, 6) + "…" + a.slice(-4) : "");
const COLORS = ["#6366f1", "#22d3ee", "#a78bfa", "#f472b6", "#fbbf24"];
const IDLE_COLOR = "rgba(255,255,255,0.14)";

/* ---------- allocation donut ---------- */
function Donut({ segments, size = 132, stroke = 18 }) {
  const r = (size - stroke) / 2;
  const C = 2 * Math.PI * r;
  let acc = 0;
  return (
    <svg className="donut" width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      <g transform={`rotate(-90 ${size / 2} ${size / 2})`}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(0,0,0,0.3)" strokeWidth={stroke} />
        {segments.map((s, i) => {
          const len = s.frac * C;
          const el = (
            <circle key={i} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={s.color}
              strokeWidth={stroke} strokeDasharray={`${len} ${C - len}`} strokeDashoffset={-acc}
              style={{ transition: "stroke-dasharray 0.7s ease, stroke-dashoffset 0.7s ease" }} />
          );
          acc += len;
          return el;
        })}
      </g>
    </svg>
  );
}

export default function App() {
  const [cfg, setCfg] = useState(null);
  const [rpcInput, setRpcInput] = useState("http://127.0.0.1:8545");
  const [jsonInput, setJsonInput] = useState("");
  const [connectErr, setConnectErr] = useState("");
  const [wallet, setWallet] = useState(null);
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(null);
  const [pollErr, setPollErr] = useState("");
  const [toasts, setToasts] = useState([]);

  const toast = useCallback((kind, msg) => {
    const id = Math.random();
    setToasts((t) => [...t, { id, kind, msg }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3800);
  }, []);

  useEffect(() => {
    fetch("/deployment.json").then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (d && d.contracts) {
        const rpc = d.chainId === 421614 ? "https://sepolia-rollup.arbitrum.io/rpc" : "http://127.0.0.1:8545";
        setCfg({ rpc, deployment: d });
      }
    }).catch(() => {});
  }, []);

  const provider = useMemo(() => (cfg ? new ethers.JsonRpcProvider(cfg.rpc) : null), [cfg]);
  const protocolList = useMemo(() => {
    if (!cfg) return [];
    const c = cfg.deployment.contracts;
    return Object.keys(c).filter((k) => !["USDC", "Vault", "PolicyManager"].includes(k)).map((name) => ({ name, address: c[name] }));
  }, [cfg]);

  const poll = useCallback(async () => {
    if (!provider || !cfg) return;
    try {
      const c = cfg.deployment.contracts;
      const vault = new ethers.Contract(c.Vault, VAULT_ABI, provider);
      const policy = new ethers.Contract(c.PolicyManager, POLICY_ABI, provider);
      const [idle, deployed, total, count, mode, pol] = await Promise.all([
        vault.idleBalance(), vault.totalDeployed(), vault.totalTreasury(),
        vault.proposalCount(), vault.mode(), policy.policy(),
      ]);
      const protocols = await Promise.all(protocolList.map(async (p) => {
        const pc = new ethers.Contract(p.address, PROTOCOL_ABI, provider);
        const [exposure, cap, apy] = await Promise.all([
          vault.protocolExposure(p.address), policy.exposureCap(p.address), pc.currentApyBps(),
        ]);
        return { ...p, exposure, cap, apyBps: Number(apy) };
      }));
      const n = Number(count);
      const proposals = [];
      for (let i = n - 1; i >= 0 && i >= n - 15; i--) proposals.push(await vault.getProposal(i));
      setData({ idle, deployed, total, mode: Number(mode), pol, protocols, proposals, ts: Date.now() });
      setPollErr("");
    } catch (e) { setPollErr(e.shortMessage || e.message || "read failed"); }
  }, [provider, cfg, protocolList]);

  useEffect(() => {
    if (!provider) return;
    poll();
    const t = setInterval(poll, 4000);
    return () => clearInterval(t);
  }, [provider, poll]);

  async function connectWallet() {
    if (!window.ethereum) { toast("err", "No wallet found. Install MetaMask to act."); return; }
    const bp = new ethers.BrowserProvider(window.ethereum);
    await bp.send("eth_requestAccounts", []);
    const signer = await bp.getSigner();
    setWallet({ signer, address: await signer.getAddress() });
    toast("ok", "Wallet connected");
  }

  async function act(id, kind) {
    if (!wallet) return connectWallet();
    setBusy(id + kind);
    try {
      const vault = new ethers.Contract(cfg.deployment.contracts.Vault, VAULT_ABI, wallet.signer);
      const tx = kind === "approve" ? await vault.approve(id) : await vault.reject(id);
      await tx.wait();
      toast("ok", `Proposal #${id} ${kind === "approve" ? "approved & executed" : "rejected"}`);
      await poll();
    } catch (e) { toast("err", e.shortMessage || e.message || "transaction failed"); }
    finally { setBusy(null); }
  }

  function startManual() {
    setConnectErr("");
    try {
      const d = JSON.parse(jsonInput);
      if (!d.contracts || !d.contracts.Vault) throw new Error("missing contracts.Vault");
      setCfg({ rpc: rpcInput.trim(), deployment: d });
    } catch (e) { setConnectErr("Invalid deployment JSON: " + e.message); }
  }

  /* ---------- connect screen ---------- */
  if (!cfg) {
    return (
      <div className="wrap">
        <div className="connect">
          <div className="mark">Y</div>
          <h1>YieldRails</h1>
          <p>Treasury control panel. The agent proposes, the contract decides. Point it at a deployment to watch policy enforcement live.</p>
          <div className="form">
            <label>RPC URL</label>
            <input value={rpcInput} onChange={(e) => setRpcInput(e.target.value)} />
            <label>deployment.json (paste the output of scripts/deploy.js)</label>
            <textarea value={jsonInput} onChange={(e) => setJsonInput(e.target.value)} placeholder='{ "chainId": 421614, "contracts": { "Vault": "0x…", … } }' />
            <button className="grad" onClick={startManual}>Connect</button>
            {connectErr && <div className="err">{connectErr}</div>}
          </div>
          <div className="foot">Tip: copy deployment.json into frontend/public/ to skip this screen.</div>
        </div>
      </div>
    );
  }

  const d = data;
  const conc = d ? Number(d.pol.maxConcentrationBps) / 100 : 0;
  const segments = d ? [
    ...d.protocols.map((p, i) => ({ frac: Number(d.total) ? Number(p.exposure) / Number(d.total) : 0, color: COLORS[i % COLORS.length], name: p.name })),
    { frac: Number(d.total) ? Number(d.idle) / Number(d.total) : 0, color: IDLE_COLOR, name: "Idle" },
  ] : [];

  return (
    <>
      <header className="header">
        <div className="inner">
          <div className="logo">
            <div className="mark">Y</div>
            <div><div className="name">YieldRails</div><div className="sub">Treasury Control</div></div>
          </div>
          <div className="hgroup">
            <span className="chip"><span className="live-dot" /> live</span>
            <span className="chip">chain <b>{cfg.deployment.chainId}</b></span>
            <span className="chip">mode <b>{d ? MODE[d.mode] : "…"}</b></span>
            {wallet ? <span className="chip">gov <b>{short(wallet.address)}</b></span>
              : <button className="sm" onClick={connectWallet}>Connect wallet</button>}
          </div>
        </div>
      </header>

      <div className="wrap">
        <div className="hero">
          <div className="label">Total treasury</div>
          <div className="big"><span className="grad-text">{d ? fmt(d.total) : "—"}</span><span className="u">USDC</span></div>
          <div className="stats">
            <div className="stat"><div className="v pass">{d ? fmt(d.deployed) : "—"}</div><div className="k">Deployed</div></div>
            <div className="stat"><div className="v warn">{d ? fmt(d.idle) : "—"}</div><div className="k">Idle</div></div>
            <div className="stat"><div className="v">{d ? d.protocols.length : "—"}</div><div className="k">Venues</div></div>
            <div className="stat"><div className="v">{conc}%</div><div className="k">Max concentration</div></div>
          </div>
          <div className="thesis">The agent optimizes for yield and can be wrong, greedy, or manipulated. The PolicyManager reads live positions and rejects any breach onchain — safety is a property of the contract, not the agent.</div>
        </div>

        {pollErr && <div className="banner">⚠ {pollErr}</div>}

        <div className="cols">
          {/* LEFT */}
          <div className="stack">
            <div className="card">
              <h2>Allocation</h2>
              {d ? (
                <div className="donut-row">
                  <Donut segments={segments} />
                  <div className="legend">
                    {d.protocols.map((p, i) => (
                      <div className="item" key={p.address}>
                        <span className="sw" style={{ background: COLORS[i % COLORS.length] }} />
                        <span className="nm">{p.name}</span>
                        <span className="pc">{Number(d.total) ? Math.round((Number(p.exposure) / Number(d.total)) * 100) : 0}%</span>
                      </div>
                    ))}
                    <div className="item">
                      <span className="sw" style={{ background: IDLE_COLOR }} />
                      <span className="nm">Idle</span>
                      <span className="pc">{Number(d.total) ? Math.round((Number(d.idle) / Number(d.total)) * 100) : 0}%</span>
                    </div>
                  </div>
                </div>
              ) : <div className="skel" style={{ height: 132 }} />}
            </div>

            <div className="card">
              <h2>Exposure rails <span className="count">current / cap</span></h2>
              {!d && <div className="skel" style={{ height: 120 }} />}
              {d && d.protocols.map((p) => {
                const expo = Number(p.exposure), cap = Number(p.cap);
                const pct = cap ? Math.min((expo / cap) * 100, 100) : 0;
                const near = pct >= 80;
                return (
                  <div className="rail" key={p.address}>
                    <div className="top"><span className="nm">{p.name}</span><span className="apy">{(p.apyBps / 100).toFixed(2)}% APY</span></div>
                    <div className="track">
                      <div className={`fill ${near ? "near" : ""}`} style={{ width: pct + "%" }} />
                      <div className="wall" />
                    </div>
                    <div className="nums"><span>{fmt(p.exposure)} USDC</span><span className="cap">cap {fmt(p.cap)}</span></div>
                  </div>
                );
              })}
            </div>

            <div className="card">
              <h2>Policy</h2>
              {d && (
                <div className="pol">
                  <div><div className="k">Per-action cap</div><div className="v">{fmt(d.pol.perActionCap)} USDC</div></div>
                  <div><div className="k">Min idle balance</div><div className="v">{fmt(d.pol.minIdleBalance)} USDC</div></div>
                  <div><div className="k">Default exposure cap</div><div className="v">{fmt(d.pol.defaultExposureCap)} USDC</div></div>
                  <div><div className="k">Max concentration</div><div className="v">{conc}%</div></div>
                </div>
              )}
            </div>
          </div>

          {/* RIGHT: agent feed */}
          <div className="card">
            <h2>Agent activity <span className="count">{d ? d.proposals.length + " proposals" : ""}</span></h2>
            <div className="feed">
              {!d && [0, 1, 2].map((i) => <div className="skel" key={i} />)}
              {d && d.proposals.length === 0 && (
                <div className="empty"><div className="ico">◇</div>No proposals yet.<div className="hint">Run the agent: node agent/index.js --loop 3</div></div>
              )}
              {d && d.proposals.map((p) => {
                const st = STATUS[Number(p.status)];
                const id = Number(p.id);
                const proto = d.protocols.find((x) => x.address.toLowerCase() === p.protocol.toLowerCase())?.name || short(p.protocol);
                return (
                  <div className={`prop ${st.toLowerCase()}`} key={id}>
                    <div className="r1">
                      <span className="move"><span className="tag">#{id}</span><b>{ACTION[Number(p.action)]}</b> <span className="amt">{fmt(p.amount)} USDC</span><span className="arrow">→</span><span className="venue">{proto}</span></span>
                      <span className={`badge ${st}`}>{st}</span>
                    </div>
                    {p.rationale && <p className="why"><span className="ai">AI rationale</span>{p.rationale}</p>}
                    {st === "BLOCKED" && <div className="blockmsg"><span>⛔</span><span>Rejected onchain: {p.policyReason}</span></div>}
                    {st === "PENDING" && (
                      <div className="acts">
                        <button className="ok sm" disabled={busy === id + "approve"} onClick={() => act(id, "approve")}>{busy === id + "approve" ? "approving…" : "Approve"}</button>
                        <button className="no sm" disabled={busy === id + "reject"} onClick={() => act(id, "reject")}>{busy === id + "reject" ? "rejecting…" : "Reject"}</button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        <div className="foot">YieldRails · bounded agency for onchain treasuries · refreshes every 4s</div>
      </div>

      <div className="toasts">
        {toasts.map((t) => <div className={`toast ${t.kind}`} key={t.id}>{t.msg}</div>)}
      </div>
    </>
  );
}

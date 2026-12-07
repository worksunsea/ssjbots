import React, { useEffect, useState } from "react";

// On/off switch per stone supplier for the ssj.in diamond pages. Off = that supplier's
// files in the Drive folder "Cvdapp" are ignored and all its stones leave the website;
// on = they come back from its newest files. Each change re-syncs straight away.
export default function WebsiteSuppliers({ crmSecret }) {
  const [suppliers, setSuppliers] = useState([]);
  const [busyKey, setBusyKey] = useState("");
  const [msg, setMsg] = useState("");
  const headers = { "Content-Type": "application/json", "x-crm-secret": crmSecret };

  useEffect(() => {
    fetch("/api/cvd-sync?action=suppliers", { headers })
      .then((r) => r.json())
      .then((d) => { if (d.ok) setSuppliers(d.suppliers); else setMsg(`Could not load suppliers: ${d.error}`); })
      .catch((e) => setMsg(`Could not load suppliers: ${e.message}`));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function toggle(s) {
    const on = !s.on;
    const verb = on ? "show" : "hide";
    if (!window.confirm(`${verb.toUpperCase()} all ${s.label} stones on the website? The stock sync runs now (takes up to a minute).`)) return;
    setBusyKey(s.key); setMsg("");
    try {
      const r = await fetch("/api/cvd-sync?action=suppliers", { method: "POST", headers, body: JSON.stringify({ key: s.key, on }) });
      const d = await r.json();
      if (d.ok) { setSuppliers(d.suppliers); setMsg(d.sync_summary || "Saved."); }
      else setMsg(`Failed: ${d.error}`);
    } catch (e) { setMsg(`Failed: ${e.message}`); }
    setBusyKey("");
  }

  return (
    <div style={{ fontSize: 12, color: "#888", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 6 }}>
      Website stone suppliers:
      {suppliers.map((s) => (
        <button key={s.key} type="button" disabled={Boolean(busyKey)} onClick={() => toggle(s)}
          aria-pressed={s.on} title={s.on ? "Shown on the website. Click to hide." : "Hidden from the website. Click to show."}
          style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, cursor: "pointer", border: `1px solid ${s.on ? "#2e7d32" : "#ccc"}`, background: s.on ? "#e8f5e9" : "#f3f3f3", color: s.on ? "#1b5e20" : "#777" }}>
          {busyKey === s.key ? "Syncing..." : `${s.on ? "ON" : "OFF"} · ${s.label}${s.live_stones != null ? ` (${s.live_stones})` : ""}`}
        </button>
      ))}
      {msg && <span>{msg}</span>}
    </div>
  );
}

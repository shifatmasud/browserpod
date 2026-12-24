# Security model
Threat: a paired agent (or stolen token) driving a logged-in browser = session hijack power.
Mitigations: owner-only rotating pairing code, hashed tokens, per-client scopes,
evaluate/cookies as separate grants, pause kill switch in popup, revoke,
activity log without typed text, Chrome debugger banner visible.
Default relay: your own Cloudflare Worker (self-hosted, your quota) — device
secret generated in the extension, only its hash stored; pairing codes
single-use/5-min/burn after 10 tries; relay sees tool traffic in transit
(TLS both legs), which is why it runs in your account, not ours.
Optional companion: 127.0.0.1 bind + Tailscale Funnel TLS, Origin guard,
bridge secret between extension and companion.
Residual risk: control scope can click/type as you, including submitting forms.
Pair read-only first. Revoke tokens you don't recognise. Report issues privately to the owner.

# Security model
Threat: a paired agent (or stolen token) driving a logged-in browser = session hijack power.
Mitigations: owner-only rotating pairing code, hashed tokens, per-client scopes,
evaluate/cookies as separate grants, pause kill switch (popup + companion), revoke,
activity log without typed text, 127.0.0.1 bind + Tailscale Funnel TLS, Origin guard,
bridge secret between extension and companion, Chrome debugger banner visible.
Residual risk: control scope can click/type as you, including submitting forms.
Pair read-only first. Revoke tokens you don't recognise. Report issues privately to the owner.

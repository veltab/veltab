# Security Policy

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities privately via GitHub Security Advisories for `veltab/veltab` or email `security@veltab.app` with:
- A description of the vulnerability and affected component/version
- Steps to reproduce or a minimal proof of concept
- Any suggested remediation

We will acknowledge reports within 48 hours and coordinate a fix and disclosure timeline.

## Security Model Notes
- **Never expose port `8080` directly to the public internet.** Veltab holds Docker socket access (host-root equivalent). Always front it with a tunnel or reverse proxy you operate yourself, such as Tailscale Serve or an SSH tunnel.
- Profile containers publish **no host ports** and run with `CapDrop: ALL`, `no-new-privileges`, and default memory/CPU/PID limits.
- Prefer encrypted backups (`BACKUP_PASSWORD` set) because `registry.json` contains proxy and VNC credentials.

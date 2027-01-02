# Plan #85: LiveKit on the two Oracle servers

Refs shyden-labs/ShyTalk#85. Status: **draft, not approved**. Decision A is answered (option 1, 29 Dec 2026); Task 0
is measured (30 Dec 2026). The plan is reviewed again before approval, now that London is known to run LiveKit already.

## Goal

ShyTalk's voice server, LiveKit (Apache-2.0), runs on London `shytalk-api` for DEV and TEST and on Singapore
`shytalk-api-singapore` for live. Signalling goes through a proxied Cloudflare hostname per environment; media goes
straight to the server. Nothing in DEV or TEST can reach live.

## What is already true (read 28 Dec 2026)

- AC1 is half built: compartment `shytalk-dev` (London) is the DEV/TEST compartment; agent user `shytalk-dev-agent`
  may manage only that compartment (#85 comment of 28 Dec: root and `shytalk-prod` both answer 404 to it).
- London `shytalk-api` is **145.241.224.13** (private 10.0.0.211), the DEV server (#85 comment of 29 Dec). Shyden moved
  the instance, its boot volume and `shytalk-vcn` into `shytalk-dev` on 29 Dec; read back as the agent. The VCN's
  subnet, security list, route table and internet gateway are still in root (the agent gets 404 on the subnet, 30 Dec):
  his step, parked on #85. Task 1 needs them.
- Task 0, measured 30 Dec 2026 over SSH as `ubuntu` with `~/.ssh/shytalk-oci` (nothing changed):
  - Ubuntu 24.04.4 LTS, 2 CPUs, 954 MB memory (400 used, 553 available, idle), 4 GB swap (199 MB used); up 298 days.
  - Already running as systemd services, no Docker: **`livekit-server` 1.10.1** (`/etc/livekit.yaml`: port 7880,
    `rtc.tcp_port` 7881, UDP range 50000-50100, `use_external_ip`, TURN on with domain
    `livekit-eu.shytalk.shyden.co.uk`, TLS 5349, UDP 3478), **Caddy** 2.11.2 (sites `dev-api.shytalk.shyden.co.uk` and
    `livekit-eu.shytalk.shyden.co.uk`, ports 80 and 443), **LibreTranslate** on 127.0.0.1:5000. Memory held: LiveKit
    28 MB, Caddy 23 MB.
  - From outside (this Mac, TCP): 22, 80, 443, 5349 and 7881 open; 111 (rpcbind) and 7880 closed.
- Read 30 Dec 2026, pass 2 (SSH, read only):
  - Caddy's `dev-api.shytalk.shyden.co.uk` site proxies to `localhost:3000`, where nothing listens: the old app's
    Express API (ended 28 Oct 2026, #93) is gone; the site is dead.
  - Host firewall (iptables, no ufw): INPUT accepts 22, 80, 443 from anywhere, 7881/TCP, 5349/TCP, 3478/UDP,
    50000-50100/UDP, then rejects the rest. LiveKit listens on `*:7880` but the reject rule hides it.
  - `unattended-upgrades` is enabled. `rpcbind` runs and listens on 111 (rejected by the firewall).
  - LibreTranslate was the old app's translator (#93); no ShyTalk code or open ticket calls it (`git grep`, issue
    search). Its journal shows only starts, stops and a warning; its unit peaked at 189-198 MB, a fifth of London's
    memory. Memory now: 954 MB total, 333 used, 620 available.
- Latest LiveKit release, read 30 Dec 2026 from GitHub's API: **v1.14.1** (16 Dec 2026).
- Cloudflare's Universal SSL covers only the apex and first-level subdomains
  (https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/limitations/): `voice.dev.shytalk.app` would
  have no valid certificate without Advanced Certificate Manager, a paid product. First-level names are used instead.

## Sources (LiveKit's docs, read 28 Dec 2026)

- Ports, https://docs.livekit.io/home/self-hosting/ports-firewall/: API and WebSocket 7880/TCP (behind a TLS proxy, not
  exposed); ICE/TCP 7881 (exposed, fallback); ICE/UDP 50000-60000, or a UDP mux `rtc.udp_port` (7882) that replaces the
  range; TURN/TLS 5349 and TURN/UDP 3478, both optional.
- Config sample, https://github.com/livekit/livekit/blob/master/config-sample.yaml: port 7880 "should be placed behind
  a load balancer with TLS"; ICE/TCP "cannot be behind load balancer or TLS, and must be exposed on the node"; `keys:`
  holds several key/secret pairs; `use_external_ip` discovers the public IP by STUN.
- Deployment, https://docs.livekit.io/home/self-hosting/deployment/: "The scalability of LiveKit is bound by CPU and
  bandwidth"; HTTPS termination by a load balancer or reverse proxy; self-signed certificates do not work.
- VM guide, https://docs.livekit.io/home/self-hosting/vm/: Docker Compose plus Caddy, made by `livekit/generate`;
  pin the image as `livekit/livekit-server:v<version>`. Latest release read: v1.14.1.
- None of these pages gives a minimum memory, so London's 1 GB is measured (AC4), never assumed.
- Cloudflare's proxy carries HTTP and WebSocket only on its listed ports
  (https://developers.cloudflare.com/fundamentals/reference/network-ports/); media and ICE/TCP therefore use a
  DNS-only address or the bare IP. (To read again when Task 3 starts.)

## Decision A (Shyden's): how the agent reaches London

1. **Move `shytalk-api` into `shytalk-dev` (Recommended).** Oracle supports moving an instance between compartments
   (OCI docs, "Moving an Instance to a Different Compartment"; to read again before asking). Then the agent manages its
   firewall (security list), reboots and backups through OCI, read back as the agent, and AC1's "nothing in dev reaches
   live" holds by policy, not by habit. Cost: one move done by Shyden in the console; a short check that nothing else
   in root depends on the instance's compartment.
2. **Leave it in root; work over SSH only.** No console step, but firewall rules (security lists in root) stay out of
   the agent's reach, so every AC2 firewall rule needs Shyden's hands.

Industry standard: least privilege with resources grouped by compartment is Oracle's own guidance (OCI "Best practices
for compartments"); option 1 follows it.

## Tasks

Each task ends with its read-back written on #85.

0. **Measure the starting point.** Done 30 Dec 2026 (above, "What is already true"). What it changes for the tasks
   below: LiveKit, Caddy and a systemd unit already exist on London, so Task 2 upgrades and reconfigures them rather
   than installing from nothing; the old hostnames under `shytalk.shyden.co.uk` are replaced by Task 3's `shytalk.app`
   ones. Pass 2 places LibreTranslate: it is the old app's, unused, so Task 2 stops and disables it (not uninstalled),
   following the least-functionality standard (NIST SP 800-53 CM-7: turn off what is not needed). A translation
   feature, if one is ever ruled, gets its own ticket.
1. **(Decision A and the move are done: every shytalk-vcn part and `shytalk-api` are in `shytalk-dev`, read back 1 Jan 2027.)** London's network, security list and iptables alike, each rule
   read back: 443/TCP only from Cloudflare's published ranges (https://www.cloudflare.com/ips/, read when the task
   starts); 7881/TCP and the UDP mux ports 7882-7883 (Task 2) to the world; 22/TCP from the Cloud Shell or a named
   address only. Closed: 80, 3478/UDP, 5349/TCP, 50000-50100/UDP (TURN and the port range go, Task 2); `rpcbind`
   stopped and disabled (CM-7). The SSH change is made last, from a second open session, so a mistake cannot lock the
   agent out.
   Pass 3 read the starting rules (1 Jan 2027, as the agent and over SSH): the security list opens 22, 80, 443 and
   **7880-7881/TCP** to the world, plus 5349/TCP, 3478/UDP and 50000-50100/UDP; iptables accepts the same except 7880,
   which it rejects. So 7880 is closed at the security list too (the list and iptables must agree: defence in depth),
   leaving 7881/TCP alone. Oracle's default ICMP rules stay (type 3 code 4 from anywhere, type 3 from 10.0.0.0/16:
   path MTU discovery). Cloudflare's list is 15 IPv4 and 7 IPv6 ranges today, 22 rules per port, well inside a
   security list's limit; read again when the task starts.
2. **Upgrade and reconfigure London's LiveKit; no Docker.** LiveKit already runs as a systemd service (1.10.1), so
   this replaces its binary with the pinned **v1.14.1** release (still the latest on 1 Jan 2027; London is `x86_64`,
   so the asset is `livekit_1.14.1_linux_amd64.tar.gz`, checked against the release's `checksums.txt`) and edits
   `/etc/livekit.yaml` (old file kept as a dated backup, 30 days): `rtc.udp_port: 7882-7883` (a mux of at least one
   port per vCPU, as LiveKit's config sample recommends) replacing the 50000-50100 range, `tcp_port: 7881`,
   `use_external_ip: true`, TURN off (see "Not in this plan"), and two key pairs, DEV and TEST, whose secrets are made
   on the server and put in the GitHub `dev` and `test` environments only. TLS for 7880 stays with the Caddy already
   running (18 MB measured; Cloudflare Tunnel would add a process for nothing): Caddy serves a Cloudflare Origin CA
   certificate for the new hostnames, the zone's SSL mode for them is Full (strict), and `reverse_proxy localhost:7880`.
   The dead `dev-api` site is removed; the old `livekit-eu` site stays until Task 3's hostnames answer, then goes.
   LibreTranslate stopped and disabled. `unattended-upgrades`, already enabled, has its security origin read back.
   Memory read before and after.
3. **Hostnames.** `voice-dev.shytalk.app` and `voice-test.shytalk.app` (first level, so Universal SSL covers them),
   proxied, in the production account's `shytalk.app` zone, where every address lives; media uses the bare IP, which
   `use_external_ip` hands to clients. Live's `voice.shytalk.app` waits for Task 6. `voice-dev` matches DEV's Access
   pattern `*dev.shytalk.app`: read Cloudflare's Access docs on WebSockets and on cookies across subdomains when the
   task starts, and measure that a DEV page signed in through Access can open the signalling WebSocket; if it cannot,
   the choice goes to Shyden then. Check the bare IP's 7880 and 443 refuse from outside. The old
   `livekit-eu.shytalk.shyden.co.uk` record is in the shyden.co.uk zone, another project's: its session is asked to
   remove it once Task 3 is done.
4. **A real call on DEV, measured end to end** (AC3): two browsers join one room through the DEV hostname with a DEV
   token; audio arrives both ways; LiveKit's own stats show the media path is UDP or ICE/TCP straight to the server.
   Memory during the call written down (AC4).
5. **Idle-reclaim risk** (AC4): a week of Oracle's metrics (CPU, network, memory 95th percentile) read and written
   down, with what keeps London above 20% or how it is restored.
6. **Singapore for live**: the same steps in `shytalk-prod`, by Shyden or a separate prod agent (a prod credential
   needs his approval; never this agent). Planned as its own sitting.
7. **Backups and restore** (AC5): `livekit.yaml` (without secrets, which live in GitHub environments) copied off each
   server daily; one restore tested.
8. **Budget alert** (AC6): an OCI budget on the tenancy at today's measured monthly cost, alerting ShydenMcM; read back.

## Not in this plan

The app and website joining calls (later plans); TURN (London runs it today for the old hostname; it is turned off in
Task 2 and added back only if Task 4 measures a network that needs it).

## Review log

- Pass 3, 1 Jan 2027: the move finished (security list, subnets, route table, internet gateway and the instance all
  in `shytalk-dev`, read back as the agent, #85 comment 8275118204), so the reads Tasks 1-2 start with were run,
  changing nothing: security list and iptables rules, services, memory (954 MB, 527 available), architecture, LiveKit's
  latest release, Cloudflare's ranges. Findings: (1) the security list opens 7880 to the world, which iptables hides:
  Task 1 closes it at the list too; (2) the binary asset is amd64; (3) v1.14.1 is still the latest. Tasks 1-3 change
  the server and are run as the plan's work, each with its read-back on #85; nothing else could be run before them.
  No finding left: self-approved.

- Pass 2, 30 Dec 2026: read against London itself (SSH, read only), LiveKit's latest release and config sample, and
  Cloudflare's certificate limits. Findings: (1) `voice.dev.shytalk.app` is two levels deep, outside Universal SSL:
  renamed `voice-dev` / `voice-test`; (2) Task 2 was an install, it is now an upgrade of the running 1.10.1; (3) the
  Caddy already running replaces the "proxy or Tunnel" choice; (4) the dead `dev-api` site, LibreTranslate, TURN, the
  wide UDP range and `rpcbind` are removed or turned off; (5) `voice-dev` falls under DEV's Access pattern, measured
  in Task 3; (6) the old `livekit-eu` record belongs to the shyden.co.uk zone, asked of its session. Not yet run:
  Tasks 1-3 change the server and need the parked subnet move first; nothing in them could be run read-only beyond the
  reads above. Pass 3 runs the reads each task starts with once the subnet is in `shytalk-dev`.

- 30 Dec 2026: Task 0 measured (London's OS, memory, services and open ports); the next pass reworks Tasks 1-3
  around what already runs there.
- Pass 1, 28 Dec 2026: written from #85's ACs and LiveKit's docs. Not yet run: Task 0 needs to know which address is London (known_hosts holds two Oracle-looking addresses, unlabelled; SSH on a guess could reach live).

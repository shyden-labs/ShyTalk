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
   ones; LibreTranslate's place is decided in the next review pass (it is not LiveKit, and #85 does not name it).
1. **(After Decision A.)** London's network: security list opens 443/TCP only from Cloudflare's published ranges
   (https://www.cloudflare.com/ips/), 7881/TCP and one UDP mux port to the world, 22/TCP from nowhere but the Cloud
   Shell or a named address; host firewall the same. Read back every rule.
2. **LiveKit on London, one process, no Docker.** 1 GB is tight for Docker, Redis and Caddy; a single node needs no
   Redis. Install the pinned release binary as a systemd service with `livekit.yaml`: `rtc.udp_port`, `tcp_port 7881`,
   `use_external_ip: true`, two key pairs (DEV and TEST) whose secrets are made on the server and stored in the GitHub
   `dev` and `test` environments only. TLS for 7880 is Cloudflare's (origin certificate on a small reverse proxy, or
   Cloudflare Tunnel: chosen in Task 2 by measured memory, standard reasoning written down). Automatic OS security
   updates on (`unattended-upgrades` or `dnf-automatic`, whichever the OS uses).
3. **Hostnames.** `voice.dev.shytalk.app` and `voice.test.shytalk.app` proxied to London's signalling; media address
   DNS-only. Live's hostnames wait for Task 6. Check the bare IP's 7880 refuses from outside.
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

The app and website joining calls (later plans); TURN (added only if Task 4 measures a network that needs it).

## Review log

- 30 Dec 2026: Task 0 measured (London's OS, memory, services and open ports); the next pass reworks Tasks 1-3
  around what already runs there.
- Pass 1, 28 Dec 2026: written from #85's ACs and LiveKit's docs. Not yet run: Task 0 needs to know which address is London (known_hosts holds two Oracle-looking addresses, unlabelled; SSH on a guess could reach live).

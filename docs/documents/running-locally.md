# Running khatm locally, and fronting it with a gateway

`ens develop demo` brings up the whole demo on your machine: khatm, the console,
a sample service and a sample partner app, all reachable by name in a browser.
This guide explains what `ens develop` does around your manifest, and how the
demo's gateway is set up so it works the same on your laptop and on a Docker
server.

## What `ens develop` does

`ens develop <workload>` renders `ci/<workload>/delivery.yml` exactly as
`ens deploy` would, then adds three things around it:

- **Watching.** Each compute's `development.sync` and `sync+restart` rules keep
  the running container current as you rebuild an app.
- **A shared local proxy.** It starts one container, `ens-local-proxy`
  (caddy-docker-proxy), that owns ports **80 and 443** on your machine and
  routes hosts to whichever stack's gateway asks for them. Every stack brought
  up with `ens develop` shares it, so two stacks never fight over port 80.
- **Loopback-only ports.** Any port a stack still publishes binds to
  `127.0.0.1`, not to your network.

The demo's hosts end in `lvh.me`, a public domain whose every name, such as
`auth.khatm.lvh.me`, resolves to `127.0.0.1`. So they need no `/etc/hosts`
entries, and they get real subdomains for cookies. The proxy serves them over
HTTPS with its own local CA, so your browser will warn until you trust that CA.

## The gateway needs an ingress network

A `gateway` in `delivery.yml` behaves in one of two ways, depending on whether
it names a network:

| Gateway has…                     | What happens                                                                                                                                    |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| no `networks`                    | It publishes its own listener, `127.0.0.1:80` in development.                                                                                   |
| `networks:` (an ingress network) | It publishes nothing. Something on that network fronts it: `ens-local-proxy` under `ens develop`, a proxy or tunnel of your own on a real host. |

Without `networks`, the first stack works, but any host that already uses port
80 makes the next one fail with:

```
failed to set up container networking: driver failed programming external
connectivity on endpoint khatm-demo-gateway-1 …: Bind for 0.0.0.0:80 failed:
port is already allocated
```

The owner of port 80 is usually `ens-local-proxy` itself, started by another
stack. Check with `docker ps --format '{{.Names}}\t{{.Ports}}' | grep ':80->'`.

## How the demo is configured

[`ci/demo/delivery.yml`](../../ci/demo/delivery.yml) declares the ingress
network as an external one and puts the gateway on it:

```yaml
deploy:
  networking:
    gateway:
      type: gateway
      networks:
        - ${external.ingress.name}
      routes:
        - host: auth.khatm.lvh.me
          path: /*
          target:
            service: khatm
            port: ${compute.khatm.http}

  external:
    ingress:
      type: network
      name: ingress
```

Three things to know:

- Outside `ens develop`, `ens` does not create an `external` network, so it must
  already exist. Under `ens develop` it is created for you if missing. On a
  server, create it once with `docker network create ingress`.
- A gateway on an ingress network carries labels naming its hosts. Without a
  proxy on the host they do nothing, so the same manifest is safe on a server.
- The proxy reads the networks it is on when it starts, and the kit restarts it
  when a stack needs a new one. If a host still doesn't answer, run
  `docker rm -f ens-local-proxy` and run `ens develop` again.

## On a Docker server

Prefer this setup to a gateway that publishes its own port, even for a single
stack. The server then has one reverse proxy, which owns 80 and 443, terminates
TLS and issues certificates. Each stack's gateway only routes inside its own
network, so stacks can be added, moved or removed without touching ports.

1. Run a reverse proxy on the server and attach it to the `ingress` network.
2. Deploy with `ens deploy demo compose`. The gateway joins `ingress` and
   publishes nothing.
3. Point DNS at the proxy and route each host to the stack's gateway. On the
   ingress network the gateway answers on port 80 under the deployment's name,
   which is `khatm-demo` here, so the proxy sends `auth.khatm.example` to
   `khatm-demo:80`. A gateway with `tls: internal` answers on 443 instead.

`ens deploy demo compose --plan` shows exactly what would change first, and
`--eject` writes the rendered compose file.

## Choosing hosts

Two stacks can't both claim the same hosts. The demo uses `khatm.lvh.me` (with
`auth.`, `console.` and `service.` in front) and `partner.lvh.me`. If you run a
second copy, pick another name under `lvh.me`, and update the manifest's
`baseURL`, `cookieDomain` and each application's `origin` to match (see
[the manifest guide](manifest.md)).

khatm accepts plain `http` redirect URIs only on loopback hosts: `localhost`,
`*.localhost`, `lvh.me` and its subdomains, `127.x.x.x` and `[::1]`.

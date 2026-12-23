# Bare-metal providers for relays (spike S9)

Issue [#72](https://github.com/subculture-collective/zaal/issues/72). All prices and policies were read on **2026-12-23** from the pages linked. Prices are USD list prices before tax unless stated. Nothing was bought, and no provider has been asked anything.

Question: which two or three providers give flat-rate 10–25 Gbps ports in three to five regions near our viewers, at what monthly cost, and do they rate-limit or filter UDP?

## Answer

1. **OVHcloud** first. It is the only provider found that publishes a price for guaranteed unmetered 10 and 25 Gbps ports in the US, Canada and Europe. It has no central US or South American site, and its DDoS filter is the main risk: one of its filter profiles discards QUIC during an attack.
2. **DataPacket** second: central US, South America and Asia, unshared uplinks, no contract, trials on request. Its bandwidth price is not published.
3. **Leaseweb** as the third quote: it sells unmetered 10 and 25 Gbps ports, with public prices only for Europe and Montreal.

None of the pages read promises that QUIC passes a provider's DDoS filter. Test that before paying for a term.

## What the fleet has to carry

Plan [§6](../architecture-plan.md#6-cost-model) assumes 2.5 Mbps a viewer (1.125 GB a viewer-hour) and 30% headroom. §9 uses 3 Mbps for the home uplink, so both are shown.

Installed capacity = viewers × bitrate × 1.3.

| Viewers | Peak at 2.5 Mbps | with 30% | Peak at 3 Mbps | with 30% |
|---|---|---|---|---|
| 30,000 | 75 Gbps | 97.5 Gbps | 90 Gbps | 117 Gbps |
| 300,000 | 750 Gbps | 975 Gbps | 900 Gbps | 1,170 Gbps |

This assumes a server can fill its port with QUIC. **That is not measured.** The [phase 1 test](../phase-1-exit.md) ran 500 MoQ viewers over loopback and did not measure the relay's CPU on its own. [S11](300k-sizing-2026-12.md#2-what-one-relay-carries) has since estimated about 18 Gbps for a SCALE-a1. If a box tops out at 10 Gbps, a fleet of 25 Gbps ports costs about 2.5 times as much as shown here.

## Providers

| Provider | Flat-rate 10–25 Gbps? | Public price | Setup and term | Regions that matter to us |
|---|---|---|---|---|
| OVHcloud | Yes in US, Canada, Europe. Asia-Pacific is mostly by traffic allowance | Yes | Setup = one month of the server on monthly; none with 12 months paid up front | US: Vint Hill (VA), Hillsboro (OR). Canada: Beauharnois, Toronto. Europe: several. Singapore, Sydney, Mumbai. No South America |
| DataPacket | Yes (unmetered is one of three billing plans) | Servers only, from $207/month; no bandwidth price | No setup fee, no contract | 67 sites, including Chicago, Dallas, Ashburn, São Paulo, Santiago, Bogotá, Buenos Aires |
| Leaseweb | Yes | Europe and Montreal only | Not found | US (metered by default), Montreal, Frankfurt, Amsterdam, London |
| FDC Servers | Claimed | "10Gbps from $199/month" | Term discounts from 3 months; setup not found | Chicago, Dallas, Ashburn, Los Angeles, São Paulo, Europe, Singapore, Tokyo |
| Zenlayer | Yes ("Flat Rate Bandwidth") | No bandwidth price | Not found | 60+ cities |
| Latitude.sh | No: 20 TB, then per TB | Yes | Hourly, monthly or yearly; setup not stated | Chicago, Dallas, Ashburn, São Paulo, Santiago, Buenos Aires, Europe, Tokyo, Sydney |
| Hetzner | No: 20 TB, then €1/TB | Yes | Setup €49–129 on the servers checked | Dedicated servers only in Germany and Finland |
| Vultr bare metal | No: allowance, then $0.01/GB | Yes | Not found | Many, including São Paulo |
| i3D.net | No: up to 20 TB included | Not found | Not found | Ashburn, Chicago, Dallas, Los Angeles, São Paulo, Frankfurt, Asia |

### UDP, DDoS filtering and live video

| Provider | UDP and QUIC | Live video allowed? |
|---|---|---|
| OVHcloud | Always-on filter. Documented false positives for live streaming; QUIC discarded during attacks under one profile; user reports of UDP cut-offs | Yes; markets bandwidth options for "VOD and live streaming" |
| DataPacket | Volumetric filter always on; per-server rules adjustable or off. No QUIC policy or report found | Yes; markets video streaming. No excessive use that harms others |
| Leaseweb | Free tier null-routes beyond its limits (5 Gbps above the uplink, 1.5 Mpps). No QUIC policy or report found | Acceptable-use text not retrieved |
| FDC | May filter, rate-limit or null-route. No QUIC policy found | Yes; lawful adult content allowed |
| Zenlayer | Not found | Policy bans content with nudity or sexual acts, which conflicts with mature streams |
| Latitude.sh | May null-route an attacked address for about two hours. No QUIC report found | No restriction found |
| Hetzner | Automatic filter; one [incident on 2026-02-25](https://status.hetzner.com/incident/5e901309-0873-42af-90c5-84f38304f592) over-blocked UDP for 90 minutes | Nothing against video found |
| Vultr | DDoS add-on is not offered for bare metal | Policy not retrieved (site refused the request) |
| i3D.net | Filter with ACL and null-route | Fair use is written for game hosting; unsuitable for video |

### Hardware offered

| Provider | Servers seen |
|---|---|
| OVHcloud | EPYC 4244P (ADVANCE-1), EPYC 9135 (SCALE-a1 gen3), HGR high-grade range |
| DataPacket | EPYC 4245P to 9355; 50 Gbps uplinks standard |
| Leaseweb | Listed unmetered servers: Xeon E5-2630v4 pairs, EPYC 7313P |
| FDC | AMD EPYC and Xeon |
| Zenlayer | Xeon E and Scalable; 1–25 Gbps NICs |
| Latitude.sh | EPYC 4244P with 2×10 Gbps and up; 2×100 Gbps on larger models |
| Hetzner | Ryzen 7 PRO 8700GE (AX42, €99/month), Ryzen 9 7950X3D (AX102, €259/month) |
| Vultr | Xeon E-2286G ($185), EPYC 4245P ($295), EPYC 9254 ($825) |
| i3D.net | 2×25 Gbps standard |

## Notes per provider

### OVHcloud

Prices from the [public order catalogue](https://api.us.ovhcloud.com/1.0/order/catalog/public/baremetalServers?ovhSubsidiary=US), US subsidiary. Each bandwidth option is named "unmetered and guaranteed" public bandwidth.

| Server | Server a month | Bandwidth | Total a month |
|---|---|---|---|
| ADVANCE-1 (EPYC 4244P) | $147 | 3 Gbps included | $147 |
| ADVANCE-1 | $147 | 5 Gbps, +$280 | $427 |
| SCALE-a1 gen3 (EPYC 9135) | $765 | 10 Gbps, +$621 | $1,386 |
| SCALE-a1 gen3 | $765 | 25 Gbps, +$1,400 | $2,165 |
| Scale-a1 gen2 | $689 | 10 / 25 Gbps | $1,310 / $2,089 |
| HGR-HCI-a1 gen2 | $1,655 | 10 Gbps included; 25 Gbps +$1,500 | $1,655 / $3,155 |

The same add-on prices apply in Canada and Europe. On monthly billing the setup fee is one month of the server, none on the bandwidth option. Paying 12 months up front takes 5% off the server, not the bandwidth, and removes the setup fee. In Asia-Pacific the options are traffic allowances; "unlimited" 10 Gbps is $6,088 a month.

Fair use, from the [service-specific terms](https://us.ovhcloud.com/legal/service-specific-terms/) (effective 2026-08-21):

> "the Customer undertakes not to use the public bandwidth in an intensive manner. In such a situation, OVHcloud reserves the right to apply limitations to this bandwidth. The Customer may, if it so wishes, subscribe to additional bandwidth options for the purpose of having unrestricted use of guaranteed public bandwidth."

So the guaranteed add-on is the thing to buy. The [bandwidth page](https://us.ovhcloud.com/bare-metal/bandwidth/) says traffic is "unlimited and unmetered".

UDP:

- The [profiling guide](https://docs.ovhcloud.com/en/guides/bare-metal-cloud/dedicated-servers/anti-ddos-vac-profiling) (beta) says that without a profile, "live-event audience spikes look like a volumetric attack", and lists live streaming among common false positives.
- On its "WebServer - Generic" profile: "QUIC (HTTP/3) is not supported yet: QUIC traffic is discarded during an attack." A relay must not use that profile.
- The guide is missing from the US documentation site, so whether OVHcloud US offers profiling is unconfirmed.
- [A 2021 user report](https://lowendtalk.com/discussion/170661/ovh-anti-ddos-detecting-wireguard-as-ddos) says UDP VPN traffic was cut to 8–30 Mbps during attacks. [A 2023 report](https://community.ovhcloud.com/t/http-3-quic-firewall-ovh/7041) says HTTP/3 failed with the OVH firewall on.

### DataPacket

[Pricing](https://www.datapacket.com/pricing): servers from $207 (EPYC 4245P), $406 (4585PX) and $1,224 (9355) a month. The page gives no price for an unmetered port.

[FAQ](https://www.datapacket.com/faq): "Each DataPacket server is deployed with an unshared uplink dedicated exclusively to you", 50 Gbps standard, up to 200. Billing is 95th percentile, unmetered ("a flat fee for unlimited use at a given speed") or metered. No setup fee, no contract, trials through sales, and on over-commit "we won't suspend or limit your service".

[Acceptable use](https://www.datapacket.com/acceptable-use-policy) (effective 2025-11-13) bans "utilizing excessive bandwidth that may negatively impact other customers or the network". [DDoS protection](https://datapacket.com/ddos-protection) allows custom packet and bit-rate thresholds.

### Leaseweb

[Knowledge base](https://kb.leaseweb.com/kb/network/network-metering-and-billing/): "We offer 100Mbps, 1Gbps, 10Gbps and 25Gbps unmetered ports. With these plans, you can use as much bandwidth as your port allows, with no overage charges."

The shop's public listing API showed unmetered 10 Gbps servers from $813 a month in Frankfurt (older Xeon E5-2630v4 hardware), $910 in Amsterdam, $939 in London and $1,561 in Montreal (EPYC 7313P). US listings default to 30 TB metered; no US unmetered price was found. [DDoS protection tiers](https://kb.leaseweb.com/kb/ddos-ip-protection/ddos-ip-protection-overview/).

### The others

- **Latitude.sh** ([pricing](https://www.latitude.sh/pricing), [network](https://latitude.sh/network/pricing)): m4.metal.small (EPYC 4244P, 2×10 Gbps) is $296 a month or $0.81 an hour in the US, $405 in São Paulo. On 2026-12-23 it was in stock in Chicago and Los Angeles, not in São Paulo. 20 TB of egress is included; extra is $1.25/TB in the US and Europe and $5.40/TB in South America and Asia. [Fair use](https://www.latitude.sh/legal/fair-usage) allows null-routing above a "pre-determined" threshold that the page does not state.
- **Hetzner** ([traffic](https://docs.hetzner.com/robot/general/traffic/)): a 10 Gbit uplink costs [€43 ($48) a month](https://docs.hetzner.com/robot/general/pricing/price-list-for-additional-products) and includes 20 TB, then €1/TB. No 25 Gbps uplink found. [Data centres](https://docs.hetzner.com/general/infrastructure-and-availability/data-centers-and-connection/).
- **Vultr** ([plans API](https://api.vultr.com/v2/plans-metal)): bare metal from $185 with 5,120 GB; [overage $0.01/GB](https://docs.vultr.com/support/platform/billing/what-is-the-bandwidth-overage-rate). Port speed not found. The [DDoS add-on](https://docs.vultr.com/ddos-protection) covers cloud instances only.
- **i3D.net** ([bare metal](https://www.i3d.net/bare-metal-cloud/)): 2×25 Gbps servers with "up to 20 TB" included. [Fair use](https://www.i3d.net/legal/acceptable-use-policy/): 20 TB per server in North America and Europe, 2 TB in Latin America, judged against game hosting. Ruled out.
- **Zenlayer** ([pricing](https://docs.console.zenlayer.com/welcome/pricing/bare-metal-cloud-pricing), [bare metal](https://www.zenlayer.com/bare-metal/)): sells a flat-rate bandwidth cap; offer servers from $519 a month. Its [acceptable use policy](https://www.zenlayer.com/acceptable-use-policy/) bans content that "contains nudity or sexual acts". Ruled out unless Zenlayer confirms in writing that mature streams are fine.
- **FDC Servers** ([unmetered](https://fdcservers.net/unmetered-bandwidth-for-global-dedicated-servers-vps-colocation-and-ip-transit), [policy](https://fdcservers.net/acceptable-use-policy)): says "no soft caps", 10 Gbps from $199. The only reports found are forum opinions that the network is oversold, with no measurements. Worth a trial for South America if DataPacket's quote is high.

## Recommendation

### Pilot: one region, about $147 a month

One OVHcloud ADVANCE-1 in Vint Hill with the included 3 Gbps: $147 a month, plus $147 setup on monthly billing. By the formula above it holds about 920 viewers at 2.5 Mbps (3,000 ÷ 2.5 ÷ 1.3). It exists to answer whether QUIC gets through OVHcloud's filter and what one core costs per Gbps. It does not answer whether a box fills 25 Gbps: rent a SCALE-a1 with 25 Gbps for one month ($2,165, plus $765 setup) before any term.

For a central-US comparison near the origin, a Latitude.sh m4.metal.small in Chicago costs $0.81 an hour.

### 30,000 viewers

Six SCALE-a1 boxes with 25 Gbps: two in Vint Hill, two in Hillsboro, two in Europe. 150 Gbps installed, **$12,990 a month** at list, plus $4,590 setup on monthly billing.

| Check | Arithmetic |
|---|---|
| Minimum boxes | 97.5 Gbps ÷ 25 = 3.9, so 4 ($8,660 a month) with no spare |
| Lose one box | 125 Gbps, above 97.5 (2.5 Mbps) and 117 (3 Mbps) |
| Lose one region | 100 Gbps, above 97.5 but below 117. The second vendor takes the rest |
| Same capacity in 10 Gbps boxes | 10 × $1,386 = $13,860, with no spare |

The split assumes a North American audience with Europe second. Add South America (DataPacket or FDC São Paulo) and Asia when measured viewers ask for it; neither is priced here.

Each region takes one copy of each stream from the origin. At the plan's ladder (6 + 3.5 + 1.5 + 0.8 Mbps), 200 streams with every rung pulled is 2.4 Gbps a region, so the same boxes can be the region's origin relay.

### 300,000 viewers

975 Gbps is **39 boxes with 25 Gbps, $84,435 a month** (98 with 10 Gbps: $135,828), split over at least two providers. Do not buy this for the peak. One hour at 300,000 viewers is 337.5 TB:

| Alternative (plan §6) | Cost of one such hour | Peak hours a month that equal 39 boxes |
|---|---|---|
| Cloudflare MoQ at $0.05/GB | $16,875 | 5 |
| Committed CDN at $0.02/GB | $6,750 | 12.5 |
| Committed CDN at $0.005/GB | $1,688 | 50 |

Size our own relays for the usual evening and send large events to Cloudflare or the CDN, as §6 says.

### When a flat port is not worth it

A 25 Gbps port moves up to 8,100 TB in 30 days. A $2,165 box is cheaper than $0.05/GB above 43 TB a month (0.5% of the port), and cheaper than $0.005/GB above 433 TB (5%). Cloudflare charges nothing during the beta.

Against metered bare metal the bar is higher. Latitude.sh at $296 with 20 TB and $1.25/TB after matches an OVHcloud 10 Gbps box ($1,386) at about 890 TB a month, 28% of that port. Below that, the metered box is cheaper. The 3 Gbps ADVANCE-1 at $147 is cheaper than both at any volume it can carry.

## Questions for sales

Ask every provider:

1. Is inbound and outbound UDP on port 443 rate-limited, shaped or filtered at any point, with or without an attack? What are the packets-per-second limits per server, both ways?
2. During mitigation, is QUIC passed, rate-limited or dropped? Can we allow-list our port, and who changes it, how fast?
3. Is the port guaranteed at line rate 24 hours a day? Is there any fair-use, 95th-percentile or ratio rule besides the written policy?
4. What triggers a null route, how long does it last, and are we told?
5. Is public live video, including streams marked mature, allowed? Please confirm in writing.
6. How many 25 Gbps servers can you deliver in each region, and in how long?
7. Setup fee, minimum term, notice to cancel, and the price after the first term.
8. Can we have a one-week trial server, and permission to run load tests against it?

And:

- **OVHcloud:** Does OVHcloud US offer anti-DDoS profiling on SCALE and ADVANCE? Which profile should a QUIC relay use? Does "intensive use" apply to a guaranteed bandwidth option?
- **DataPacket:** Monthly price of unmetered 10 and 25 Gbps in Chicago or Dallas, Ashburn, Frankfurt, São Paulo and Singapore. What does the default Shield do to a sudden rise in QUIC sessions?
- **Leaseweb:** Unmetered 10 and 25 Gbps price in the US. Which DDoS tier avoids the 5 Gbps threshold?

## Tests on a trial box, before paying for a term

Run them at the region's busy hour, from a second server rented by the hour, only against our own boxes.

1. **Line rate:** `iperf3` UDP at 1, 5, 10 and 25 Gbps, both directions, 10 minutes each. Record loss and jitter.
2. **Packet rate:** at 1,350-byte packets (an assumption), 10 Gbps is 0.93 million packets a second and 25 Gbps is 2.3 million. Repeat at 300-byte packets to find the limit.
3. **Relay capacity:** run the relay on the box and `tools/load` viewers elsewhere. A headless viewer costs about 0.5% of a core and 4 MB ([tools/load](../../tools/load/README.md#the-viewers)), so filling 10 Gbps at 2.5 Mbps (4,000 viewers) needs about 20 cores and 16 GB of load generators. Record relay CPU per Gbps.
4. **Surge:** start all viewers within 60 seconds. Watch for drops that look like the DDoS filter engaging.
5. **Filter during mitigation:** ask the provider to force mitigation on the address, or to run their own test, while viewers watch. Do not generate attack traffic ourselves.
6. **A day under load:** hold 50% of line rate for 24 hours and look for throttling.
7. **Real networks:** play from home and mobile connections. Check QUIC and the WebSocket fallback on TCP 443.

## Not found

- DataPacket, Zenlayer and Latitude.sh port prices at 25 Gbps.
- Leaseweb US unmetered price, setup fee, term and acceptable-use text.
- Any measured report of MoQ or WebRTC at scale behind any of these filters.
- i3D.net prices. Vultr port speed and acceptable-use policy.
- Whether any provider can deliver 39 servers with 25 Gbps at once.

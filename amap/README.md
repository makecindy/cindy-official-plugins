# Amap

Look up places, distances, routes and weather in China using Amap Web Services. This independently developed Cindy integration requires your own key.

## Connect

1. Create a **Web Service** key in the [Amap console](https://console.amap.com/dev/key/app). Check API access and quota.
2. Save the key in Cindy plugin settings. Optionally save home and work as full addresses including city or Amap longitude,latitude. Save a blank field to clear it.
3. Ask in chat. Confirm ambiguous branches before comparing routes. Include the city for transit and both cities for intercity trips.

## Examples

- Find cafés within 800 m of Jing'an Temple in Shanghai. Distance from the search center differs from walking distance.
- Compare driving and transit from home to work. Show times, transfers and map links. Links contain both coordinates and may recalculate routes. Cycling links work on mobile only.
- Compare three restaurants in one city for people starting in Xujiahui and Wujiaochang. Rank by the longest individual journey, then total time. Two to four origins and two to four candidates take up to 16 route requests. Incomplete candidates appear separately.
- Ask Cindy to schedule weekday checks at 8 am for a drive that usually takes 30 minutes. Notify only if at least 15 minutes slower. Supply both thresholds. The plugin evaluates each check without creating a schedule or running a background monitor. A failed check is not an on-time result.

Also supports geocoding, reverse geocoding, place details, district weather, multi-origin distance and city-level lookup for an explicitly supplied public IPv4 address.

## Privacy and access

No device geolocation. Saved places stay in local plugin settings. Cindy stores the key and injects it into the bundled Node worker for queries. Requested locations, coordinates, cities, keywords or IP addresses go to restapi.amap.com over HTTPS. Results and route links may appear in chat. Review them before sharing. [Amap](https://lbs.amap.com/api/webservice/summary) terms, API entitlements and quotas apply. No upstream plugin code or brand artwork is bundled.

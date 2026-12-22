// https://cloud.google.com/vpc/network-pricing#ipaddress
// Assume 730 hours with the default external IPv4 before any account-wide credits.
export const GCP_IPV4_MONTHLY_USD = 730 * 0.005;
export const GCP_FREE_TIER_REGIONS = new Set(["us-east1", "us-central1", "us-west1"]);

// https://developers.cloudflare.com/containers/platform/pricing/
export const CLOUDFLARE_WORKERS_MONTHLY_USD = 5;

// https://aws.amazon.com/lightsail/pricing/ (Linux with public IPv4)
export const LIGHTSAIL_BUNDLES: Record<string, { ramMb: number; usd: number }> = {
  nano_3_0: { ramMb: 512, usd: 5 },
  micro_3_0: { ramMb: 1024, usd: 7 },
  small_3_0: { ramMb: 2048, usd: 12 },
  medium_3_0: { ramMb: 4096, usd: 24 },
  large_3_0: { ramMb: 8192, usd: 44 },
  xlarge_3_0: { ramMb: 16384, usd: 84 },
  "2xlarge_3_0": { ramMb: 32768, usd: 164 },
};

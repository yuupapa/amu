import { resolveDesktopPairingUrl } from "../../components/settings/pairingUrls";
export function pairDestination(value: unknown) {
  return value === "/m" ? ("/m" as const) : ("/" as const);
}
export function phonePairUrl(endpoint: string, credential: string) {
  const url = new URL(resolveDesktopPairingUrl(new URL(endpoint).origin, credential));
  url.searchParams.set("returnTo", "/m");
  return url.toString();
}

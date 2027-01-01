import { createHmac, hkdfSync } from "node:crypto";
import { isIPv4, isIPv6 } from "node:net";

function network(ip: string | null) {
  if (!ip) return "unknown";
  if (isIPv4(ip)) return ip;
  if (!isIPv6(ip)) return "unknown";
  // URL canonicalizes embedded IPv4, leading zeroes and equivalent IPv6 spellings.
  const host = new URL("http://[" + ip + "]").hostname.slice(1, -1);
  const [left, right] = host.split("::");
  const head = left ? left.split(":") : [];
  const tail = right ? right.split(":") : [];
  const words = [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail];
  if (words.slice(0, 6).join(":") === "0:0:0:0:0:ffff") {
    return words.slice(6).flatMap(w => [parseInt(w, 16) >> 8, parseInt(w, 16) & 255]).join(".");
  }
  return words.slice(0, 4).join(":") + "::/64";
}

export function invitationBucket(ip: string | null, secret = process.env.REGISTER_SECRET, now = new Date()) {
  if (!secret) throw Error("Invitation key unavailable");
  const key = hkdfSync("sha256", secret, "", "bestonlineclassroom/invitation-bucket/v1", 32);
  return createHmac("sha256", Buffer.from(key)).update(now.toISOString().slice(0, 10) + "/" + network(ip)).digest("hex");
}

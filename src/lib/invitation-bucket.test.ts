import assert from "node:assert/strict";
import { test } from "node:test";
import { invitationBucket } from "./invitation-bucket.ts";

test("1,000 rotating IPv6 addresses share one /64 budget, IPv4 uses the full address", () => {
  const day = new Date("2027-01-01");
  const key = (ip: string) => invitationBucket(ip, "fixture", day);
  const addresses = Array.from({ length: 1000 }, (_, i) => key("2001:db8:0:4::" + i.toString(16)));
  assert.equal(new Set(addresses).size, 1);
  assert.equal(key("2001:0DB8:0000:0004:1:2:3:4"), addresses[0]);
  assert.notEqual(key("2001:db8:0:5::1"), addresses[0]);
  assert.equal(key("2001:db8::1"), key("2001:db8:0:0:12::1"));
  assert.equal(key("::ffff:192.0.2.1"), key("192.0.2.1"));
  assert.notEqual(key("192.0.2.2"), key("192.0.2.1"));
  assert.notEqual(key("::1"), invitationBucket("::1", "other", day));
  assert.notEqual(key("::1"), invitationBucket("::1", "fixture", new Date("2027-01-02")));
  assert.throws(() => invitationBucket("::1", ""));
});
